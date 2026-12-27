"""Check that recurring tasks run once with two Chorus copies, also when a copy stops."""

from collections import Counter
from contextlib import contextmanager
import json
import re
import subprocess
import tempfile
import time

from scale_test import ScaleTest, _target, _uid


MINUTE = 60
# Every copy looks for due schedules twice per minute, so by then both have looked again.
SETTLE_SECONDS = 75


def _minute(epoch):
    return time.strftime("%Y-%m-%d %H:%M", time.gmtime(epoch))


def _failed_schedule_lines(log):
    """Chorus logs JSON with a level from 40 for warnings. Other lines come from its start script."""
    failed = []
    for line in log.splitlines():
        if not re.search("schedul", line, re.IGNORECASE):
            continue
        level = re.search(r'"level":(\d+)', line)
        if int(level[1]) >= 40 if level else re.search("fail|error|could not", line, re.IGNORECASE):
            failed.append(line)
    return failed


class RecurringTest(ScaleTest):
    def values(self, **extra):
        repository, _, tag = self.test.options.image.rpartition(":")
        # Never: the image exists only in this cluster and must not be looked up elsewhere.
        return {"replicaCount": 2, "redis": {"enabled": True},
                "image": {"repository": repository, "tag": tag, "pullPolicy": "Never"}, **extra}

    def check_log(self, name, log):
        self.test.check_private_logs(name, log)
        self.require(f"{name}: log covers the start of Chorus", "Ready in" in log)
        failed = _failed_schedule_lines(log)
        for line in failed[:5]:
            print(self.test.redact(line), flush=True)
        self.require(f"{name}: log shows no failed schedule run", not failed)

    @contextmanager
    def whole_log(self, pod):
        """Follow the log of a copy that is stopped inside this block, up to its last line."""
        name = pod["metadata"]["name"]
        with tempfile.TemporaryFile("w+") as log:
            process = subprocess.Popen([*self.test.kube, "logs", "--follow", name, "-c", "chorus"],
                                       stdout=log, stderr=subprocess.DEVNULL)
            try:
                yield
                try:
                    process.wait(timeout=90)
                except subprocess.TimeoutExpired:
                    self.require(f"{name}: log ends with the copy", False)
                self.require(f"{name}: log read up to its end", process.returncode == 0)
                log.seek(0)
                output = log.read()
                self.test.saved_logs[name] = "\n".join(output.splitlines()[-80:])
                self.check_log(name, output)
            finally:
                if process.poll() is None:
                    process.kill()
                    process.wait()

    def read(self, base):
        reply = self.test.request("recurring", base, cookie=self.cookie, recurring=self.recurring)
        return json.loads(reply.stdout) if reply.returncode == 0 else None

    def check_once(self, stage, label, minutes, found, last):
        # Runs after the last minute may still be under way.
        counts = Counter(minute for minute in found if not minute[0].isdigit() or minute <= last)
        for minute in sorted(set(minutes) | set(counts)):
            if counts[minute] != (minute in minutes):
                print(f"     {minute}: {counts[minute]} instead of {int(minute in minutes)}", flush=True)
        self.require(f"{stage}: {label} ({sum(counts.values())} in {len(minutes)} minutes)",
                     counts == Counter(minutes))

    def check_runs(self, stage, base, last):
        """Close the tasks of the first schedule until this minute is over, then count."""
        state = None
        while time.time() < last + SETTLE_SECONDS:
            state = self.read(base) or state
            time.sleep(3)
        state = self.until(lambda: self.read(base), 30)
        self.require(f"{stage}: read tasks and comments", state)
        minutes = [_minute(at) for at in range(self.first, last + 1, MINUTE)]
        for schedule, kind, label, expected in (
            ("closed", "created", "first schedule created exactly one task per minute", minutes),
            ("closed", "skipped", "first schedule skipped nothing", []),
            ("open", "created", "second schedule created one task and left it open", minutes[:1]),
            ("open", "skipped", 'second schedule wrote exactly one "skipped" comment per later minute', minutes[1:]),
        ):
            self.check_once(stage, label, expected, state[schedule][kind], minutes[-1])
        self.require(f"{stage}: no run is recorded as failed or missed",
                     not state["closed"]["problems"] + state["open"]["problems"])

    def stop_copy(self, name, stopped, kept):
        stage = f"after copy {name} was deleted"
        with self.test.forward(_target(kept)) as base, self.whole_log(stopped):
            self.require(f"delete copy {name}", self.test.k(
                "delete", _target(stopped), "--wait=false").returncode == 0)
            deleted = int(time.time())
            self.check_runs(stage, base, deleted - deleted % MINUTE + 2 * MINUTE)
        pods = self.copies(stage, 2, self.test.options.image, replaced=(_uid(stopped),))
        return next(pod for pod in pods if _uid(pod) != _uid(kept))

    def run(self):
        test = self.test
        image = test.options.image
        self.step("1. Two copies with recurring tasks")
        test.apply_values("install", self.values(), "install two copies")
        pods = self.copies("two copies", 2, image)
        password = test.read_secret()["default-password"]
        with test.forward(_target(pods[0])) as base:
            self.cookie = self.api("generated password signs in", "login", base,
                                   email="admin@example.com", password=password)
            user = self.api("read the user", "session", base, cookie=self.cookie)
        # Only users on this list may create recurring tasks, and the first sign-in creates the user.
        test.apply_values("upgrade", self.values(extraEnv=[
            {"name": "CHORUS_AGENT_DASHBOARD_ADMINS", "value": user}]), "allow the user to create recurring tasks")
        a, b = self.copies("allowed user", 2, image, replaced=tuple(map(_uid, pods)))

        self.step("2. Two schedules, at least five runs")
        with test.forward(_target(a)) as base:
            # Both schedules must start in the same minute.
            if time.time() % MINUTE > 40:
                time.sleep(MINUTE + 1 - time.time() % MINUTE)
            created = int(time.time())
            self.recurring = json.loads(self.api(
                "create two schedules that run every minute", "create-recurring", base, cookie=self.cookie))
            self.first = created - created % MINUTE + MINUTE
            self.check_runs("two copies", base, self.first + 5 * MINUTE)

        self.step("3. Copy A deleted")
        new = self.stop_copy("A", a, b)
        self.step("4. Copy B deleted")
        self.stop_copy("B", b, new)

        self.step("5. Logs of the running copies")
        for pod in self.pods():
            name = pod["metadata"]["name"]
            logs = test.k("logs", name, "-c", "chorus")
            self.require(f"read the log of {name}", logs.returncode == 0)
            self.check_log(name, logs.stdout + logs.stderr)
        test.check_runtime_logs()
        self.step("Finished")
