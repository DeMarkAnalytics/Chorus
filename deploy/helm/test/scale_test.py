"""Check several Chorus copies: shared state, upgrades and the way back to one."""

from datetime import datetime
import json
from pathlib import Path
import time


TEST_DIR = Path(__file__).resolve().parent
PREVIOUS_IMAGE = "chorusaidlc/chorus-app:v0.24.1"
# Helm forgets settings that are not repeated, so every upgrade passes all its files.
DIGEST, PREVIOUS, COPIES = (
    TEST_DIR / "values" / f"{name}.yaml"
    for name in ("digest-hour", "previous-chorus", "several-copies")
)
PROBE = "health-probe"
FIRST_DIGEST_SECONDS = 60


def _uid(pod):
    return pod["metadata"]["uid"]


def _target(pod):
    return f"pod/{pod['metadata']['name']}"


def _ready_time(pod):
    """When the pod became ready, or None."""
    return next((_epoch(condition["lastTransitionTime"])
                 for condition in pod.get("status", {}).get("conditions", [])
                 if condition["type"] == "Ready" and condition["status"] == "True"), None)


def _epoch(value):
    return datetime.strptime(value.replace("Z", "+0000"), "%Y-%m-%dT%H:%M:%S%z").timestamp()


def _image(pod):
    # Kubernetes reports the full name: docker.io/library/name:tag for a local image.
    image = _container(pod, "chorus").get("image", "")
    return image.removeprefix("docker.io/").removeprefix("library/")


def _container(pod, name, kind="containerStatuses"):
    return next((status for status in pod.get("status", {}).get(kind, [])
                 if status["name"] == name), {})


class ScaleTest:
    def __init__(self, test, require, require_api, wait_seconds):
        self.test = test
        self.require = require
        self.require_api = require_api
        self.wait_seconds = wait_seconds
        self.started = time.monotonic()

    def step(self, title):
        elapsed = int(time.monotonic() - self.started)
        print(f"--- {elapsed // 60:02}:{elapsed % 60:02} {title}", flush=True)

    def until(self, check, seconds=None):
        deadline = time.monotonic() + (seconds or self.wait_seconds)
        while True:
            value = check()
            if value or time.monotonic() >= deadline:
                return value
            time.sleep(1)

    def apply(self, action, label, *files):
        for pod in self.pods():
            self.test.save_log(pod["metadata"]["name"])
        self.test.apply_values(action, {}, label, files=files)

    def pods(self, component="chorus"):
        return [pod for pod in self.test.pods()
                if pod["metadata"]["labels"]["app.kubernetes.io/component"] == component]

    def copies(self, label, count, image, *, replaced=()):
        """Wait until exactly these copies exist, with no old pod left over."""
        def settled():
            pods = self.pods()
            return pods if (
                len(pods) == count
                and all(_ready_time(pod) and not pod["metadata"].get("deletionTimestamp")
                        and _uid(pod) not in replaced for pod in pods)
            ) else None

        pods = self.until(settled)
        self.require(f"{label}: {count} ready", pods)
        self.require(f"{label}: running {image.rpartition(':')[2]}", all(
            _image(pod) == image for pod in pods))
        return pods

    def redis_ready(self, label, replaced=()):
        self.require(label, self.until(lambda: any(
            _ready_time(pod) and _uid(pod) not in replaced for pod in self.pods("redis"))))

    def scale_redis(self, count):
        self.require(f"scale Redis to {count}", self.test.k(
            "scale", "deployment/chorus-redis", f"--replicas={count}").returncode == 0)

    def delete(self, label, pods):
        for pod in pods:
            self.test.save_log(pod["metadata"]["name"])
        self.require(label, self.test.k(
            "delete", *(_target(pod) for pod in pods), "--wait=false").returncode == 0)

    def api(self, label, action, base, **payload):
        value = self.test.api(label, action, base, **payload)
        self.require_api(value)
        return value

    def check_sharing(self, stage, pods, login, *, old_cookie=None):
        """Address each pod directly. Through the Service, both calls could reach one copy."""
        with self.test.forward(_target(pods[0])) as a, self.test.forward(_target(pods[1])) as b:
            cookie = self.api(f"{stage}: sign in on copy A", "login", a, **login)
            self.api(f"{stage}: session from copy A works on copy B", "session", b, cookie=cookie)
            if old_cookie:
                for name, base in (("A", a), ("B", b)):
                    self.api(f"{stage}: session from before works on copy {name}",
                             "session", base, cookie=old_cookie)
            self.test.require_live(f"{stage}: live update from copy A reaches copy B", a, b, cookie)
            self.test.require_live(f"{stage}: live update from copy B reaches copy A", b, a, cookie)

    def check_redis_outage(self, pods, login):
        stopped, kept = pods
        self.scale_redis(0)
        self.require("Redis is down", self.until(lambda: not self.pods("redis"), 90))
        self.delete("delete one Chorus copy while Redis is down", [stopped])

        def new_pod():
            return next((pod for pod in self.pods() if _uid(pod) not in map(_uid, pods)), None)

        def waits():
            pod = new_pod()
            return pod and _container(pod, "wait-for-redis", "initContainerStatuses").get(
                "state", {}).get("running") and "Waiting for Redis:" in self.test.k(
                    "logs", pod["metadata"]["name"], "-c", "wait-for-redis").stdout

        def started():
            return _container(new_pod() or {}, "chorus").get("started")

        self.until(lambda: waits() or started(), 120)
        self.require("new copy waits for Redis before it starts Chorus", waits() and not started())
        with self.test.forward(_target(kept)) as base:
            self.api("the other copy still answers while Redis is down", "health", base)
            self.api("the other copy still accepts a sign-in", "login", base, **login)
        self.require("the other copy stayed ready", any(
            _uid(pod) == _uid(kept) and _ready_time(pod) for pod in self.pods()))
        self.require("new copy is still waiting", waits() and not started())
        self.scale_redis(1)
        self.redis_ready("Redis is back")
        pods = self.copies("after the Redis outage", 2, PREVIOUS_IMAGE, replaced=(_uid(stopped),))
        self.check_sharing("after the Redis outage", pods, login)
        return pods

    def start_probe(self):
        manifest = {
            "apiVersion": "v1", "kind": "Pod", "metadata": {"name": PROBE},
            "spec": {
                "restartPolicy": "Never",
                "automountServiceAccountToken": False,
                # The namespace enforces the "restricted" level.
                "securityContext": {"runAsNonRoot": True, "runAsUser": 1000,
                                    "seccompProfile": {"type": "RuntimeDefault"}},
                "containers": [{
                    "name": PROBE,
                    "image": PREVIOUS_IMAGE,
                    "securityContext": {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}},
                    "command": ["node", "-e", (TEST_DIR / "health-probe.cjs").read_text(encoding="utf8")],
                    "resources": {"requests": {"cpu": "100m"}},
                    "env": [{"name": "HEALTH_URL", "value": "http://chorus:8637/api/health"}],
                }],
            },
        }
        self.require("start the health calls", self.test.k(
            "create", "-f", "-", payload=json.dumps(manifest)).returncode == 0)
        self.require("health calls run before the upgrade", self.until(
            lambda: len(self.test.k("logs", PROBE).stdout.splitlines()) >= 10, 90))

    def check_probe(self, begin, end):
        # Stopping at once could leave no call after the upgrade to compare with.
        self.require("health calls run after the upgrade", self.until(lambda: any(
            int(line.split()[0]) / 1000 > end for line in self.test.k("logs", PROBE, "--tail=5").stdout.splitlines()), 30))
        # The exec can fail although it worked, because the container ends with its main process.
        self.test.k("exec", PROBE, "--", "sh", "-c", "kill -TERM 1")
        lines = self.until(lambda: next((
            output for output in [self.test.k("logs", PROBE).stdout.splitlines()]
            if output and output[-1] == "finished"), None), 30)
        self.require("health calls stopped and were all read", lines)
        calls = sorted((int(started) / 1000, outcome)
                       for started, outcome in (line.split() for line in lines[:-1]))
        failed = [(started, outcome) for started, outcome in calls if outcome != "200"]
        for started, outcome in failed[:10]:
            print(f"     {started - begin:.1f} s after the upgrade began: {outcome}", flush=True)
        self.require(f"during the upgrade every /api/health call through the Service answers 200 "
                     f"({len(calls) - len(failed)} of {len(calls)})", not failed)
        gap = max(after[0] - before[0] for before, after in zip(calls, calls[1:]))
        self.require(f"health calls covered the whole upgrade, at least two per second "
                     f"(longest pause {gap:.2f} s)",
                     calls[0][0] < begin and calls[-1][0] > end and gap <= 0.5)

    def check_rolling_upgrade(self, image, login):
        old = self.copies("before the upgrade", 2, PREVIOUS_IMAGE)
        self.start_probe()
        begin = time.time()
        self.apply("upgrade", "upgrade both copies to the default Chorus version", DIGEST, COPIES)
        # Old pods must be gone too: a stopping copy is where a call could fail.
        pods = self.copies("after the upgrade, both pods new", 2, image, replaced=tuple(map(_uid, old)))
        self.check_probe(begin, time.time())
        self.check_sharing("after the upgrade", pods, login)
        return pods

    def check_digest(self, pods, image, login):
        # Chorus sends one digest per user, project and day, and its day ends at midnight UTC.
        until_midnight = 86400 - time.time() % 86400
        if until_midnight < 300:
            print("     Waiting for midnight UTC to pass", flush=True)
            time.sleep(until_midnight + 5)
        self.delete("delete both copies together", pods)
        pods = self.copies("restarted together", 2, image, replaced=tuple(map(_uid, pods)))
        with self.test.forward(_target(pods[0])) as base:
            cookie = self.api("sign in after the restart", "login", base, **login)
            project = self.api("create a task that waits for the user", "waiting", base, cookie=cookie)
        # The container starts before Chorus sets its timer, so this bound is on the safe side.
        first_pass = FIRST_DIGEST_SECONDS + min(
            _epoch(_container(pod, "chorus")["state"]["running"]["startedAt"]) for pod in pods)
        margin = first_pass - time.time()
        self.require(f"the task was waiting before the first digest pass ({margin:.0f} s earlier)", margin > 0)
        # A ready copy has set its timer, so both passes are over by then.
        time.sleep(max(0, max(map(_ready_time, pods)) + FIRST_DIGEST_SECONDS + 15 - time.time()))
        same = self.copies("after both digest passes", 2, image)
        self.require("no copy restarted during the digest passes",
                     set(map(_uid, same)) == set(map(_uid, pods))
                     and not any(_container(pod, "chorus")["restartCount"] for pod in same))
        passes = sum("Pending digest pass finished" in self.test.k(
            "logs", pod["metadata"]["name"], "-c", "chorus").stdout for pod in same)
        # A copy that finds the lock taken logs nothing, so one is enough.
        self.require(f"a digest pass ran ({passes} of 2 copies logged one)", passes)
        with self.test.forward(_target(same[1])) as base:
            count = self.api("read the digests of the user", "digests", base, cookie=cookie, uuid=project)
        self.require(f"the user has exactly one digest for the project (found {count})", count == "1")

    def run(self):
        test = self.test
        default_image = test.expected_image(test.options.chart)
        self.step("1. One copy with the previous Chorus version")
        self.apply("install", "install one copy", DIGEST, PREVIOUS)
        self.copies("one copy", 1, PREVIOUS_IMAGE)
        original, login, cookie, project = test.prepare(True)

        self.step("2. Redis and two copies")
        self.apply("upgrade", "turn on Redis and two copies", DIGEST, PREVIOUS, COPIES)
        pods = self.copies("two copies", 2, PREVIOUS_IMAGE)
        with_redis = test.hashes(test.read_secret())
        self.require("scaling up adds only redis-password",
                     set(with_redis) == set(original) | {"redis-password"}
                     and all(with_redis[key] == value for key, value in original.items()))
        with test.forward(_target(pods[0])) as base:
            fresh = self.api("two copies: old password signs in", "login", base, **login)
            self.api("two copies: project is there", "find", base, cookie=fresh, uuid=project)

        test.check_protection("two copies", {"redis": (999, 1000)})

        self.step("3. Shared sign-in and live updates")
        self.check_sharing("two copies", pods, login, old_cookie=cookie)

        self.step("4. Redis pod replaced")
        redis = self.pods("redis")
        self.delete("delete the Redis pod", redis)
        self.redis_ready("new Redis pod is ready", tuple(map(_uid, redis)))
        self.check_sharing("after the Redis restart", pods, login)

        self.step("5. Chorus copy started while Redis is down")
        self.check_redis_outage(pods, login)

        self.step("6. Upgrade to the default Chorus version")
        pods = self.check_rolling_upgrade(default_image, login)

        test.check_protection("after the upgrade")

        self.step("7. Daily digest")
        self.check_digest(pods, default_image, login)

        self.step("8. Back to one copy")
        self.apply("upgrade", "go back to one copy", DIGEST)
        self.copies("back to one copy", 1, default_image)
        self.require("one copy again: credentials and data are unchanged",
                     test.verify_state("one copy again", with_redis, login, cookie, project))
        test.check_runtime_logs()
        self.step("Finished")
