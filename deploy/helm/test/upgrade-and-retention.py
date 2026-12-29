#!/usr/bin/env python3
"""Drive the temporary-namespace Helm tests and report redacted failures."""

import argparse
import base64
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import shlex
import signal
import subprocess
import sys
import time
import urllib.parse

import external_fixture
from recurring_test import RecurringTest
from root_volumes_test import RootVolumesTest
from scale_test import ScaleTest


TEST_DIR = Path(__file__).resolve().parent
AUTH_KEYS = {"postgres-password", "default-password", "nextauth-secret"}
HELM = shlex.split(os.environ.get("HELM", "helm"))
KUBECTL = shlex.split(os.environ.get("KUBECTL", "kubectl"))
DOCKER = shlex.split(os.environ.get("DOCKER", "docker"))
WAIT_SECONDS = 480
COPIES_LIMIT_SECONDS = 30 * 60
NAMESPACE_OWNER_LABEL = "chorus-test-owner"
ENFORCE_LABEL = "pod-security.kubernetes.io/enforce"
# These modes prove the "restricted" level: every pod of the release starts in a namespace that enforces it.
RESTRICTED_FROM_START = {"install", "scale", "external"}
TIME_LIMITED = {"scale", "recurring", "root-volumes"}
# Every process of a container, and every folder that it can write to. With a read-only root file system
# such a folder is always a mount of its own, also one that only the image declares.
INSPECT = r'''for status in /proc/[0-9]*/status; do
  grep -E "^(Uid|Gid|CapPrm|CapEff|CapBnd):" "$status" 2>/dev/null | tr "\n\t" "  " && echo
done
while read -r _ folder _; do
  if [ -d "$folder" ] && touch "$folder/.chorus-test" 2>/dev/null; then
    echo "writable $folder"
    rm -f "$folder/.chorus-test"
  fi
done < /proc/mounts'''
PROCESS_FIELD = re.compile(r"(Uid|Gid|CapPrm|CapEff|CapBnd):\s*([0-9a-f ]*?)\s*(?=(?:Uid|Gid|CapPrm|CapEff|CapBnd):|$)")
# As the mount table names them: /var/run is a link to /run in the postgres images.
WRITABLE = {
    "chorus": {"/tmp", "/app/.next/cache", "/app/data"},
    "postgresql": {"/tmp", "/run/postgresql", "/var/lib/postgresql/data"},
    "redis": set(),
}
# Memory-backed folders that the container runtime gives to every container.
RUNTIME_WRITABLE = {"/dev/shm", "/dev/mqueue"}
# The Helm notes print this for an external database only, without asking the cluster.
EARLIER_VOLUME_NOTE = ("If this release used the bundled database before, the volume of that database is kept.",
                       "get pvc data-chorus-postgresql-0")


class CheckFailed(Exception):
    """A failed check with a message safe to display."""


class TimeLimitReached(Exception):
    """Not an OSError, which command() would swallow."""


def result(label, passed):
    print(f"{'PASS' if passed else 'FAIL'} {label}", flush=True)
    return passed


def require(label, passed):
    if not result(label, passed):
        raise CheckFailed()


def require_api(value):
    if value is None or value is False:
        raise CheckFailed()


def command(args, *, timeout=30, payload=None):
    try:
        return subprocess.run(
            args, input=payload, capture_output=True, text=True, timeout=timeout,
        )
    except (OSError, subprocess.TimeoutExpired):
        # Subprocess errors may contain URLs, Helm output, or command arguments.
        return subprocess.CompletedProcess(args, 1, "", "")


class ClusterTest:
    def __init__(self, options, context):
        self.options = options
        self.context = context
        self.namespace = f"chorus-test-{secrets.token_hex(6)}"
        self.namespace_owner = secrets.token_hex(8)
        self.release = "chorus"
        self.kube = [*KUBECTL, "--context", context, "--namespace", self.namespace]
        self.helm_cli = [
            *HELM, "--kube-context", context, "--namespace", self.namespace,
        ]
        self.sensitive = set()
        self.has_secret_snapshot = False
        self.saved_logs = {}
        self.created = False

    def k(self, *args, **kwargs):
        return command([*self.kube, *args], **kwargs)

    def helm(self, *args, **kwargs):
        return command([*self.helm_cli, *args], **kwargs)

    def remember(self, value, *, mask_on_runner=True):
        if not value:
            return
        for form in (value, base64.b64encode(value.encode()).decode()):
            if form in self.sensitive:
                continue
            self.sensitive.add(form)
            if mask_on_runner and os.environ.get("GITHUB_ACTIONS") == "true":
                escaped = form.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
                print(f"::add-mask::{escaped}", flush=True)
        self.sensitive.add(urllib.parse.quote(value, safe=""))

    def read_secret(self, release="chorus"):
        reply = self.k("get", "secret", f"{release}-auth", "-o", "json")
        try:
            data = json.loads(reply.stdout)["data"]
            values = {
                key: base64.b64decode(value, validate=True).decode()
                for key, value in data.items()
            }
        except (KeyError, ValueError, AttributeError, TypeError):
            return {}
        for value in values.values():
            self.remember(value)
        required = AUTH_KEYS - {"postgres-password"} if self.options.mode == "external" else AUTH_KEYS
        self.has_secret_snapshot |= all(values.get(key) for key in required)
        return values

    def redact(self, output):
        replacements = sorted(self.sensitive, key=len, reverse=True)
        if replacements:
            matcher = re.compile("|".join(map(re.escape, replacements)))
            output = matcher.sub("[redacted]", output)
        # A tool may quote fresh rendered values that never reached the cluster.
        return re.sub(r"[A-Za-z0-9+/]{32,}={0,2}", "[redacted]", output)

    def require_helm(self, label, reply):
        if result(label, reply.returncode == 0):
            return
        self.read_secret()
        diagnostic = self.redact(reply.stderr.strip())
        if diagnostic:
            print(diagnostic, flush=True)
        raise CheckFailed()

    def restrict(self, enforce=True):
        """Kubernetes checks only new pods, so pods that already run stay."""
        reply = self.k("label", "namespace", self.namespace, "--overwrite",
                       f"{ENFORCE_LABEL}=restricted" if enforce else f"{ENFORCE_LABEL}-")
        require(f"namespace {'enforces' if enforce else 'no longer enforces'} the restricted level",
                reply.returncode == 0)
        if enforce:
            self.check_restricted()

    def check_restricted(self):
        """A misspelled label would enforce nothing, and every later check would prove nothing."""
        pod = {"apiVersion": "v1", "kind": "Pod", "metadata": {"name": "no-security-settings"},
               "spec": {"containers": [{"name": "probe", "image": "probe"}]}}
        reply = self.k("create", "--dry-run=server", "-f", "-", payload=json.dumps(pod))
        require("the namespace refuses a pod without security settings",
                reply.returncode != 0 and 'violates PodSecurity "restricted' in reply.stderr)

    def check_protection(self, stage, users=None):
        """Init containers have ended, so their settings are read from the pod. Running containers show their processes."""
        problems = []
        pods = [pod for pod in self.pods() if not pod["metadata"].get("deletionTimestamp")]
        for pod in pods:
            name = pod["metadata"]["name"]
            part = pod["metadata"]["labels"]["app.kubernetes.io/component"]
            spec = pod["spec"]
            context = spec.get("securityContext", {})
            if context.get("runAsNonRoot") is not True or context.get("seccompProfile") != {"type": "RuntimeDefault"}:
                problems.append(f"{name}: the pod may run as root or has no seccomp profile")
            for container in spec.get("initContainers", []) + spec["containers"]:
                settings = container.get("securityContext", {})
                if (settings.get("allowPrivilegeEscalation") is not False
                        or settings.get("capabilities", {}).get("drop") != ["ALL"]
                        or settings.get("readOnlyRootFilesystem") is not True):
                    problems.append(f"{name}/{container['name']}: settings allow extra rights or a writable file system")
            for container in spec["containers"]:
                where = f"{name}/{container['name']}"
                reply = self.k("exec", name, "-c", container["name"], "--", "sh", "-c", INSPECT)
                lines = reply.stdout.splitlines()
                processes = [dict(re.findall(PROCESS_FIELD, line)) for line in lines if line.startswith("Uid:")]
                if reply.returncode or not processes or any(len(process) != 5 for process in processes):
                    problems.append(f"{where}: could not read its processes")
                    continue
                user, group = (users or {}).get(part, (None, None))
                for process in processes:
                    uids, gids = process["Uid"].split(), process["Gid"].split()
                    if "0" in uids or (user is not None and set(uids) != {str(user)}):
                        problems.append(f"{where}: a process runs as user {'/'.join(sorted(set(uids)))}")
                    if group is not None and set(gids) != {str(group)}:
                        problems.append(f"{where}: a process runs as group {'/'.join(sorted(set(gids)))}")
                    if any(int(process[kind], 16) for kind in ("CapPrm", "CapEff", "CapBnd")):
                        problems.append(f"{where}: a process has extra rights")
                writable = {line.removeprefix("writable ") for line in lines if line.startswith("writable ")}
                if writable - RUNTIME_WRITABLE != WRITABLE[part]:
                    problems.append(f"{where}: writable folders are {sorted(writable)}")
        for problem in sorted(set(problems)):
            print(f"     {problem}", flush=True)
        require(f"{stage}: no process is root or has extra rights, and only the temporary and data folders "
                f"can be written ({len(pods)} pods)", pods and not problems)

    @staticmethod
    def hashes(values):
        return {key: hashlib.sha256(value.encode()).digest() for key, value in values.items()}

    def workloads_ready(self, deadline):
        for workload in ("statefulset/chorus-postgresql", "deployment/chorus"):
            remaining = int(deadline - time.monotonic())
            if remaining < 1:
                return False
            if self.k("rollout", "status", workload, f"--timeout={remaining}s",
                      timeout=remaining + 1).returncode:
                return False
        return True

    def local_image_options(self):
        if self.options.mode == "recurring" or not self.options.image:
            return ()
        repository, tag = self.options.image.rsplit(":", 1)
        return ("--set-string", f"image.repository={repository}", "--set-string", f"image.tag={tag}",
                "--set-string", "image.pullPolicy=Never")

    def expected_image(self, chart):
        render = self.helm("template", self.release, chart,
                           "--show-only", "templates/deployment.yaml", *self.local_image_options(), timeout=120)
        match = re.search(r'^\s*image:\s*"([^"]+)"\s*$', render.stdout, re.MULTILINE)
        if render.returncode:
            self.require_helm("render Chorus image from chart", render)
        require("read Chorus image from chart", match)
        return match[1]

    def pods(self):
        reply = self.k("get", "pods", "-l", "app.kubernetes.io/instance=chorus", "-o", "json")
        return json.loads(reply.stdout)["items"] if reply.returncode == 0 else []

    def check_image(self, image):
        # A side-loaded image can have a runtime-generated name in status,
        # so use the declared image and the ready status from the same pod.
        if self.local_image_options():
            chorus = [
                container
                for pod in self.pods()
                if not pod["metadata"].get("deletionTimestamp")
                for container in pod["spec"]["containers"]
                if container["name"] == "chorus"
                and any(status["name"] == "chorus" and status["ready"]
                        for status in pod.get("status", {}).get("containerStatuses", []))
            ]
            require("ready Chorus container uses the side-loaded image",
                    len(chorus) == 1 and chorus[0]["image"] == image)
            return

        chorus = [
            container
            for pod in self.pods()
            if not pod["metadata"].get("deletionTimestamp")
            for container in pod.get("status", {}).get("containerStatuses", [])
            if container["name"] == "chorus" and container["ready"]
        ]
        require("running Chorus image matches the chart values",
                len(chorus) == 1
                and chorus[0]["image"].removeprefix("docker.io/") == image.removeprefix("docker.io/"))

    def check_private_helm_output(self, reply):
        output = reply.stdout + reply.stderr
        require("Helm output contains no generated credentials",
                not any(value in output for value in self.sensitive))

    def install(self, chart, label, *, check_notes=False):
        image = self.expected_image(chart)
        deadline = time.monotonic() + WAIT_SECONDS
        install = self.helm("install", self.release, chart, "--wait", "--timeout",
                            f"{WAIT_SECONDS}s", *self.local_image_options(), timeout=WAIT_SECONDS + 2)
        if install.returncode:
            self.require_helm(label, install)
        require(label, self.workloads_ready(deadline))
        self.check_image(image)
        self.read_secret()
        self.check_private_helm_output(install)
        if check_notes:
            require("Helm notes explain local access and sign-in",
                    all(hint in install.stdout for hint in
                        ("port-forward svc/chorus 8637:8637", "admin@example.com",
                         "get secret chorus-auth")))
            require("with the bundled database, the Helm notes name no earlier database volume",
                    not any(text in install.stdout for text in EARLIER_VOLUME_NOTE))

    @contextmanager
    def forward(self, target="svc/chorus"):
        process = subprocess.Popen(
            [*self.kube, "port-forward", "--address", "127.0.0.1", target, ":8637"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        try:
            readable, _, _ = select.select([process.stdout], [], [], 30)
            line = process.stdout.readline() if readable else ""
            match = re.fullmatch(r"Forwarding from 127\.0\.0\.1:(\d+) -> \d+\n", line)
            require("open Chorus port forward", match)
            yield f"http://127.0.0.1:{match[1]}"
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            process.stdout.close()

    @staticmethod
    def request(action, base, **payload):
        return command(
            ["node", str(TEST_DIR / "check.mjs"), action, base],
            payload=json.dumps(payload), timeout=22 if action in {"live", "recurring"} else 8,
        )

    def api(self, label, action, base, **payload):
        reply = self.request(action, base, **payload)
        if not result(label, reply.returncode == 0):
            return None
        value = reply.stdout
        if action == "login":
            self.remember(value)
        return value

    def require_live(self, label, source, target, cookie):
        # Chorus drops events for other copies until its Redis publisher connects,
        # which can be a few seconds after the copy is ready.
        deadline = time.monotonic() + 60
        while self.request("live", source, peer=target, cookie=cookie).returncode:
            if time.monotonic() >= deadline:
                require(label, False)
            time.sleep(1)
        require(label, True)

    def prepare(self, upgrade):
        values = self.read_secret()
        require("generated auth Secret contains all required values",
                all(values.get(key) for key in AUTH_KEYS))
        with self.forward() as base:
            if self.api("health returns 200 and database connected", "health", base) is None:
                raise CheckFailed()
            login = {"email": "admin@example.com", "password": values["default-password"]}
            cookie = self.api("generated password signs in", "login", base, **login)
            if not cookie:
                raise CheckFailed()
            if not upgrade:
                return
            uuid = self.api("create project before upgrade", "create", base, cookie=cookie)
            if not uuid:
                raise CheckFailed()
        return self.hashes(values), login, cookie, uuid

    def verify_state(self, stage, original, login, cookie, uuid):
        unchanged = result(f"{stage}: auth Secret hashes unchanged",
                           self.hashes(self.read_secret()) == original)
        labels = (
            f"{stage}: old password signs in",
            f"{stage}: project found with new sign-in",
            f"{stage}: original cookie still works",
        )
        try:
            with self.forward() as base:
                fresh = self.api(labels[0], "login", base, **login)
                if fresh:
                    saved = self.api(labels[1], "find", base, cookie=fresh, uuid=uuid) is not None
                else:
                    saved = result(f"{labels[1]} (sign-in failed)", False)
                old = self.api(labels[2], "session", base, cookie=cookie) is not None
        except CheckFailed:
            for label in labels:
                result(f"{label} (port forward unavailable)", False)
            return False
        return unchanged and bool(fresh) and saved and old

    def replace_pods(self):
        before = {pod["metadata"]["uid"] for pod in self.pods()}
        require("find both release pods to replace", len(before) == 2)
        deadline = time.monotonic() + WAIT_SECONDS
        deletion = self.k("delete", "pods", "-l", "app.kubernetes.io/instance=chorus",
                          f"--timeout={WAIT_SECONDS}s", timeout=WAIT_SECONDS + 1)
        require("delete all release pods", deletion.returncode == 0)
        while time.monotonic() < deadline:
            pods = self.pods()
            if (len(pods) == 2
                and not any(pod["metadata"]["uid"] in before for pod in pods)
                and all(any(c["type"] == "Ready" and c["status"] == "True"
                            for c in pod.get("status", {}).get("conditions", [])) for pod in pods)):
                require("replacement pods ready", self.workloads_ready(deadline))
                return
            time.sleep(2)
        require("replacement pods ready", False)

    def apply_values(self, action, values, label, *, files=(), release=None, wait=True):
        wait_options = ("--wait", "--timeout", f"{WAIT_SECONDS}s") if wait else ()
        reply = self.helm(action, release or self.release, self.options.chart,
                          *(argument for file in files for argument in ("-f", str(file))),
                          "-f", "-", *wait_options, *self.local_image_options(), payload=json.dumps(values),
                          timeout=WAIT_SECONDS + 2 if wait else 120)
        self.require_helm(label, reply)
        self.read_secret(release or self.release)
        self.check_private_helm_output(reply)
        return reply

    def check_release_workloads(self, expected):
        reply = self.k("get", "deployment,statefulset,svc", "-l",
                       "app.kubernetes.io/instance=chorus", "-o", "name")
        require("release contains the expected workloads and Services",
                reply.returncode == 0 and set(reply.stdout.split()) == expected)

    def check_external_replicas(self):
        pods = self.pods()
        require("two distinct Chorus pods are running", len(pods) == 2)
        targets = [f"pod/{pod['metadata']['name']}" for pod in pods]
        login = {"email": "admin@example.com", "password": self.read_secret()["default-password"]}
        with self.forward(targets[0]) as first, self.forward(targets[1]) as second:
            for label, base in (("first copy", first), ("second copy", second)):
                require_api(self.api(f"{label}: health returns 200 and database connected", "health", base))
            cookie = self.api("sign in through first copy", "login", first, **login)
            require_api(cookie)
            require_api(self.api("same session works on second copy", "session", second, cookie=cookie))
            self.require_live("live idea creation crosses to second copy", first, second, cookie)

    def check_redis_rejection(self, label, values, *reasons):
        release = f"chorus-{label}"
        self.apply_values("install", values, f"install {label} test release", release=release, wait=False)
        selector = f"app.kubernetes.io/instance={release},app.kubernetes.io/component=chorus"
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            logs = self.k("logs", "-l", selector, "-c", "wait-for-redis", "--tail=15")
            reason = next((reason for reason in reasons
                           if f"Waiting for Redis: {reason}" in logs.stdout.splitlines()), None)
            if reason:
                self.check_private_logs(f"{label}: Redis init", logs.stdout + logs.stderr)
                reply = self.k("get", "pods", "-l", selector, "-o", "json")
                pods = json.loads(reply.stdout)["items"]
                require(f"{label}: init reports {reason} and blocks Chorus",
                        logs.returncode == 0 and len(pods) == 1
                        and any(status["state"].get("running") is not None
                                for status in pods[0].get("status", {}).get("initContainerStatuses", [])
                                if status["name"] == "wait-for-redis")
                        and not any(status.get("started")
                                    for status in pods[0].get("status", {}).get("containerStatuses", [])))
                return
            time.sleep(2)
        require(f"{label}: Redis init reports one of {', '.join(reasons)}", False)

    def check_database_rejection(self, values):
        """The migration step reads the address with its own client, so it needs its own check."""
        release = "chorus-wrong-database"
        self.apply_values("install", values, "install wrong-database test release", release=release, wait=False)
        selector = f"app.kubernetes.io/instance={release},app.kubernetes.io/component=chorus"
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            output = self.k("logs", "-l", selector, "-c", "chorus", "--tail=-1").stdout
            if "Migration failed" in output or "Migration completed" in output:
                self.check_private_logs("wrong-database: Chorus", output)
                require("wrong-database: migration refuses a certificate for another server name",
                        "certificate verify failed" in output and "Migration completed" not in output)
                return
            time.sleep(2)
        require("wrong-database: migration reports a result", False)

    def check_app_database_rejection(self, image):
        """The running app reads the address with another client than the migration step.

        The start script would stop at the migration, so these pods start the app itself. The first one
        uses the right name: it shows that such a pod works, and that only the name makes the difference.
        """
        def pod(name, secret):
            env = [
                {"name": "DATABASE_URL", "valueFrom": {"secretKeyRef": {"name": secret, "key": "database-url"}}},
                {"name": "NEXTAUTH_SECRET", "valueFrom": {"secretKeyRef": {
                    "name": "chorus-auth", "key": "nextauth-secret"}}},
                {"name": "NODE_EXTRA_CA_CERTS", "value": "/etc/chorus-ca/ca.crt"},
                {"name": "HOSTNAME", "value": "0.0.0.0"},
                {"name": "PORT", "value": "8637"},
            ]
            return {"apiVersion": "v1", "kind": "Pod", "metadata": {"name": name}, "spec": {
                "restartPolicy": "Never", "automountServiceAccountToken": False, "enableServiceLinks": False,
                "securityContext": {"runAsNonRoot": True, "runAsUser": 1000,
                                    "seccompProfile": {"type": "RuntimeDefault"}},
                "containers": [{
                    "name": "chorus", "image": image, "command": ["node", "server.js"], "env": env,
                    # Ready means that the app listens. A request before that ends the port forward for good.
                    "readinessProbe": {"tcpSocket": {"port": 8637}, "periodSeconds": 2},
                    "securityContext": {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}},
                    "volumeMounts": [{"name": "trusted-ca", "mountPath": "/etc/chorus-ca", "readOnly": True}],
                }],
                "volumes": [{"name": "trusted-ca", "secret": {"secretName": external_fixture.CA_SECRET}}],
            }}

        right, wrong = "app-right-database-name", "app-wrong-database-name"
        created = self.k("create", "-f", "-", payload=json.dumps({"apiVersion": "v1", "kind": "List", "items": [
            pod(right, external_fixture.POSTGRES), pod(wrong, external_fixture.POSTGRES_WRONG_HOST_SECRET)]}))
        started = self.k("wait", "--for=condition=Ready", f"pod/{right}", f"pod/{wrong}",
                         "--timeout=120s", timeout=122)
        require("start the app with the right and with a wrong database server name",
                created.returncode == 0 and started.returncode == 0)
        for name, action, label in (
            (right, "health", "right-database-name: the app reaches the database"),
            (wrong, "database-refused", "wrong-database-name: the health call reports that the database is not connected"),
        ):
            with self.forward(f"pod/{name}") as base:
                deadline = time.monotonic() + 60
                while self.request(action, base).returncode and time.monotonic() < deadline:
                    time.sleep(2)
                require_api(self.api(label, action, base))
        output = self.k("logs", wrong, "--tail=-1").stdout
        self.check_private_logs("wrong-database-name: app", output)
        require("wrong-database-name: the running app refuses a certificate for another server name",
                "Health check failed" in output and "altnames" in output)
        require("the app with the right name logged no such refusal",
                "altnames" not in self.k("logs", right, "--tail=-1").stdout)
        require("remove the two app pods", self.k("delete", "pod", right, wrong, "--wait=false").returncode == 0)

    def check_private_logs(self, label, output):
        require(f"{label}: logs contain no test credentials or private keys",
                not any(value in output for value in self.sensitive)
                and "PRIVATE KEY-----" not in output)

    def save_log(self, name):
        """Keep the log of a pod that is about to be deleted."""
        logs = self.k("logs", name, "--all-containers")
        require(f"read the log of {name} before it is deleted", logs.returncode == 0)
        self.keep_log(name, logs.stdout + logs.stderr)

    def keep_log(self, name, output):
        self.check_private_logs(name, output)
        self.saved_logs[name] = "\n".join(output.splitlines()[-80:])

    def check_runtime_logs(self):
        for pod in self.pods():
            name = pod["metadata"]["name"]
            logs = self.k("logs", name, "--all-containers")
            require("read release pod logs", logs.returncode == 0)
            self.check_private_logs(name, logs.stdout + logs.stderr)

    def check_external(self):
        try:
            values = external_fixture.create(self)
        except ValueError as error:
            require(str(error), False)
        notes = self.apply_values("install", values, "install Chorus with TLS-only external services").stdout
        require("on a new install with an external database, the Helm notes say how to find an earlier database volume",
                all(text in notes for text in EARLIER_VOLUME_NOTE))
        self.check_release_workloads({"deployment.apps/chorus", "service/chorus"})
        require("external install does not generate a database password",
                set(self.read_secret()) == AUTH_KEYS - {"postgres-password"})
        self.check_external_replicas()
        self.check_protection("with external services")
        self.check_runtime_logs()
        for label, changes, *reasons in (
            ("missing-ca", {"caCertificates": {}},
             "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE"),
            ("wrong-password", {"externalRedis": {"existingSecret": external_fixture.REDIS_WRONG_PASSWORD_SECRET}},
             "Redis answered WRONGPASS"),
            ("wrong-host", {"externalRedis": {"existingSecret": external_fixture.REDIS_WRONG_HOST_SECRET}},
             "ERR_TLS_CERT_ALTNAME_INVALID"),
        ):
            self.check_redis_rejection(label, {**values, "replicaCount": 1, **changes}, *reasons)
        self.check_database_rejection({
            **values, "replicaCount": 1,
            "externalDatabase": {"existingSecret": external_fixture.POSTGRES_WRONG_HOST_SECRET}})
        self.check_app_database_rejection(self.expected_image(self.options.chart))

    def check_service_switch(self):
        self.install(self.options.previous, "install baseline before switching services")
        original, login, cookie, uuid = self.prepare(True)
        claim = ("pvc", "data-chorus-postgresql-0", "-o", "jsonpath={.metadata.uid}")
        uid = self.k("get", *claim).stdout
        require("capture original database claim identity", uid)
        redis_values = {"redis": {"enabled": True}}
        self.apply_values("upgrade", redis_values, "enable chart Redis on the existing Chorus install")
        with_redis = self.hashes(self.read_secret())
        require("enabling Redis adds only redis-password",
                set(with_redis) == set(original) | {"redis-password"}
                and all(with_redis[key] == value for key, value in original.items()))
        require_api(self.verify_state("with chart Redis", with_redis, login, cookie, uuid))
        redis = json.loads(self.k("get", "deployment", "chorus-redis", "-o", "json").stdout)
        require("chart Redis keeps no data: its only volume is an empty folder",
                redis["spec"]["template"]["spec"].get("volumes") == [{"name": "data", "emptyDir": {}}])
        chorus = json.loads(self.k("get", "deployment", "chorus", "-o", "json").stdout)
        require("Chorus waits for Redis in an init container",
                [container["name"] for container in chorus["spec"]["template"]["spec"]["initContainers"]]
                == ["wait-for-redis"])
        self.check_protection("with chart Redis", {"redis": (999, 1000)})
        self.check_runtime_logs()
        try:
            values = external_fixture.create(self)
        except ValueError as error:
            require(str(error), False)
        # Keep the same Redis and one copy while changing only the database.
        del values["externalRedis"]
        values.update(redis_values, replicaCount=1)
        notes = self.apply_values("upgrade", values, "switch the existing release to an external database").stdout
        require("Helm notes say that the volume of the earlier bundled database is kept, and how to find it",
                all(text in notes for text in EARLIER_VOLUME_NOTE))
        require("external switch preserves auth and the original database claim",
                self.hashes(self.read_secret()) == with_redis and self.k("get", *claim).stdout == uid)
        self.check_release_workloads({"deployment.apps/chorus", "service/chorus",
                                      "deployment.apps/chorus-redis", "service/chorus-redis"})
        with self.forward() as base:
            require_api(self.api("after external switch: health returns 200", "health", base))
            require_api(self.api("after external switch: original password signs in", "login", base, **login))
        notes = self.apply_values("upgrade", redis_values, "switch back to the original database").stdout
        require("back on the bundled database, the Helm notes name no earlier database volume",
                not any(text in notes for text in EARLIER_VOLUME_NOTE))
        require("return to bundled PostgreSQL reuses the original claim", self.k("get", *claim).stdout == uid)
        require_api(self.verify_state("back on bundled PostgreSQL", with_redis, login, cookie, uuid))
        self.check_runtime_logs()

    def exercise(self):
        if self.options.mode == "external":
            self.check_external()
            return
        if self.options.mode == "service-switch":
            self.check_service_switch()
            return
        if self.options.mode == "scale":
            ScaleTest(self, require, require_api, WAIT_SECONDS).run()
            return
        if self.options.mode == "recurring":
            RecurringTest(self, require, require_api, WAIT_SECONDS).run()
            return
        if self.options.mode == "root-volumes":
            RootVolumesTest(self.parts, self.node, require, require_api, WAIT_SECONDS).run()
            return
        upgrade = self.options.mode in {"upgrade", "retention"}
        first = self.options.previous if upgrade else self.options.chart
        self.install(first, "wait for initial install readiness", check_notes=self.options.mode != "upgrade")
        state = self.prepare(upgrade)
        if not upgrade:
            self.check_protection("fresh install")
            return

        # The chart that is installed first may still run as root. Its pods stay, and the new ones are checked.
        self.restrict()
        image = self.expected_image(self.options.chart)
        upgrade_reply = self.helm("upgrade", self.release, self.options.chart, timeout=120)
        self.require_helm("apply Helm upgrade", upgrade_reply)
        # Fail before rollout if new credentials would break the existing database.
        require("immediately after upgrade: auth Secret hashes unchanged",
                self.hashes(self.read_secret()) == state[0])
        self.check_private_helm_output(upgrade_reply)
        require("wait for upgrade rollout", self.workloads_ready(time.monotonic() + WAIT_SECONDS))
        self.check_image(image)
        if not self.verify_state("after upgrade", *state):
            raise CheckFailed()
        self.check_protection("after upgrade")

        self.replace_pods()
        if not self.verify_state("after pod replacement", *state):
            raise CheckFailed()
        if self.options.mode == "retention":
            self.check_retention(state)
            self.check_legacy_claim_guard()

    def check_retention(self, state):
        claim = ("pvc", "data-chorus-postgresql-0")
        claim_uid = ("-o", "jsonpath={.metadata.uid}")
        uid = self.k("get", *claim, *claim_uid).stdout
        require("uninstall release",
                self.helm("uninstall", self.release, "--wait", "--timeout", "8m",
                          timeout=WAIT_SECONDS + 1).returncode == 0)
        require("uninstall retained database claim and Secret",
                bool(uid) and self.k("get", *claim, *claim_uid).stdout == uid
                and self.hashes(self.read_secret()) == state[0])
        self.install(self.options.chart, "wait for reinstall readiness", check_notes=True)
        require("reinstall retained database claim",
                self.k("get", *claim, *claim_uid).stdout == uid)
        if not self.verify_state("after reinstall", *state):
            raise CheckFailed()
        require("uninstall before guard check",
                self.helm("uninstall", self.release, "--wait", "--timeout", "8m",
                          timeout=WAIT_SECONDS + 1).returncode == 0)
        require("remove test credentials",
                self.k("delete", "secret", "chorus-auth").returncode == 0)
        for case in ("absent Secret", "absent postgres-password"):
            if case == "absent postgres-password":
                require("create incomplete test Secret",
                        self.k("create", "secret", "generic", "chorus-auth").returncode == 0)
            rejected = self.helm("install", self.release, self.options.chart, timeout=120)
            hints = ("has no postgres-password", "Helm labels and annotations", "auth.existingSecret",
                     "delete only the database volume and any remaining auth Secret named above")
            require(f"install guard rejects {case}",
                    rejected.returncode != 0 and all(hint in rejected.stderr for hint in hints))

        require("delete retained release data as documented",
                self.k("delete", "pvc", claim[1], "chorus-app-data",
                       "--ignore-not-found").returncode == 0
                and self.k("delete", "secret", "chorus-auth",
                           "--ignore-not-found").returncode == 0)
        # Deployment garbage collection can outlive Helm's wait on uninstall.
        removed_pods = self.k("wait", "--for=delete", "pod", "-l",
                              "app.kubernetes.io/instance=chorus", "--timeout=90s",
                              timeout=92)
        require("uninstalled release pods are gone", removed_pods.returncode == 0)
        for resources in (
            ("deployment,statefulset,pod,svc,pvc,secret,ingress", "-l", "app.kubernetes.io/instance=chorus"),
            ("secret", "-l", "owner=helm,name=chorus"),
            ("secret", "chorus-auth", "--ignore-not-found"),
            (*claim, "--ignore-not-found"),
        ):
            remaining = self.k("get", *resources, "-o", "name")
            require(f"README deletion leaves no resources for {resources[0]}",
                    remaining.returncode == 0 and not remaining.stdout.strip())

    def check_legacy_claim_guard(self):
        # The old chart kept the full release name in the database claim name.
        release = "chorus-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        claim = f"data-{release}-postgresql-0"
        self.require_helm("install long-name release for legacy guard",
                          self.helm("install", release, self.options.chart, timeout=120))
        manifest = {
            "apiVersion": "v1", "kind": "PersistentVolumeClaim", "metadata": {"name": claim},
            "spec": {"accessModes": ["ReadWriteOnce"], "storageClassName": "",
                     "resources": {"requests": {"storage": "1Mi"}}},
        }
        created = self.k("create", "-f", "-", "-o", "jsonpath={.metadata.uid}",
                         payload=json.dumps(manifest))
        uid = created.stdout.strip()
        require("create claim with the old PostgreSQL name", created.returncode == 0 and uid)

        rejected = self.helm("upgrade", release, self.options.chart, timeout=120)
        require("upgrade rejects a retained PostgreSQL claim under the old name",
                rejected.returncode != 0
                and f"Retained resources for the old Chorus name {release} exist" in rejected.stderr)
        remaining = self.k("get", "pvc", claim, "-o", "jsonpath={.metadata.uid}")
        require("refused upgrade leaves the original claim intact",
                remaining.returncode == 0 and remaining.stdout.strip() == uid)

    def diagnostics(self):
        # Capture the live values before displaying any diagnostics. Previous snapshots
        # remain in the redaction set when an upgrade changed or removed the Secret.
        self.read_secret()
        pod_status = "custom-columns=NAME:.metadata.name,PHASE:.status.phase"
        event_status = "custom-columns=TYPE:.type,REASON:.reason,OBJECT:.involvedObject.name"
        sections = [
            ("Pods", ("get", "pods", "-o", "wide" if self.has_secret_snapshot else pod_status)),
            ("Events", ("get", "events", "--sort-by=.metadata.creationTimestamp", "-o",
                        "wide" if self.has_secret_snapshot else event_status)),
        ]
        if self.has_secret_snapshot:
            sections.append(("Pod descriptions", ("describe", "pods")))
            for pod in self.pods():
                name = pod["metadata"]["name"]
                sections.append((f"Logs for {name}", ("logs", name, "--all-containers", "--tail=80")))
        else:
            print("Pod descriptions and logs omitted: credential snapshot unavailable", flush=True)
        for title, args in sections:
            diagnostic = self.k(*args, timeout=15)
            print(f"--- {title} in {self.namespace} ---", flush=True)
            print(self.redact(diagnostic.stdout + diagnostic.stderr), flush=True)
        # A refused pod does not exist, so only its ReplicaSet or StatefulSet says why.
        # It tries again and again: show the newest reason of each once.
        events = self.k("get", "events", "--field-selector", "reason=FailedCreate",
                        "--sort-by=.metadata.creationTimestamp", "-o", "json", timeout=15)
        try:
            refused = {f"{event['involvedObject']['kind']} {event['involvedObject']['name']}": event["message"]
                       for event in json.loads(events.stdout)["items"]}
        except (KeyError, ValueError, TypeError):
            refused = {"(could not read the events)": ""}
        print(f"--- Pods that could not be created in {self.namespace} ---", flush=True)
        for owner, message in refused.items() or {"none": ""}.items():
            print(self.redact(f"{owner}: {message}" if message else owner), flush=True)
        if self.has_secret_snapshot:
            for name, log in self.saved_logs.items():
                print(f"--- Saved log of deleted pod {name} ---\n{self.redact(log)}", flush=True)

    def node(self, *args):
        """Run a command on the kind node, which is a container."""
        return command([*DOCKER, "exec", *args])

    def create_namespace(self):
        labels = {NAMESPACE_OWNER_LABEL: self.namespace_owner}
        if self.options.mode in RESTRICTED_FROM_START:
            labels[ENFORCE_LABEL] = "restricted"
        manifest = {"apiVersion": "v1", "kind": "Namespace",
                    "metadata": {"name": self.namespace, "labels": labels}}
        self.created = self.k("create", "-f", "-", payload=json.dumps(manifest)).returncode == 0
        require("create isolated test namespace", self.created)
        if self.options.mode in RESTRICTED_FROM_START:
            self.check_restricted()

    def remove_namespace(self):
        # The API server may have created the namespace even when the
        # client timed out. Verify ownership before deleting it.
        owner = self.k("get", "namespace", self.namespace, "--ignore-not-found",
                       "-o", f"jsonpath={{.metadata.labels.{NAMESPACE_OWNER_LABEL}}}")
        cleaned = owner.returncode == 0 and not owner.stdout and not self.created
        if owner.returncode == 0 and owner.stdout == self.namespace_owner:
            cleanup = self.k("delete", "namespace", self.namespace,
                             "--timeout=120s", timeout=125)
            cleaned = cleanup.returncode == 0
        return result("remove isolated test namespace", cleaned)

    def run(self):
        # root-volumes installs several releases at the same time, each in its own namespace.
        self.parts = [self]
        if self.options.mode == "root-volumes":
            self.parts += [ClusterTest(self.options, self.context) for _ in RootVolumesTest.PARTS[1:]]
        passed = False
        try:
            for part in self.parts:
                part.create_namespace()
            if self.options.mode in TIME_LIMITED:
                signal.alarm(COPIES_LIMIT_SECONDS)
            self.exercise()
            passed = True
        except CheckFailed:
            pass
        except TimeLimitReached:
            result(f"finish within {COPIES_LIMIT_SECONDS // 60} minutes", False)
        except (KeyError, ValueError, OSError, InterruptedError):
            result("cluster test driver", False)
        finally:
            signal.alarm(0)
            cleaned = []
            try:
                for part in self.parts:
                    if part.created and not passed:
                        part.diagnostics()
            finally:
                cleaned = [part.remove_namespace() for part in self.parts]
                if self.options.mode == "root-volumes":
                    # After the namespaces: a claim that still exists keeps its volume.
                    cleaned.append(RootVolumesTest.remove_volumes(self.parts, self.node))
        return passed and all(cleaned)


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    modes = ("install", "upgrade", "retention", "external", "service-switch", "scale", "recurring",
             "root-volumes")
    parser.add_argument("mode", choices=modes)
    parser.add_argument("--from", dest="previous", metavar="CHART")
    parser.add_argument("--chart", default=str(TEST_DIR.parent / "chorus"), metavar="CHART")
    parser.add_argument("--image", metavar="REPOSITORY:TAG",
                        help="image already loaded into the cluster (install, root-volumes, or recurring)")
    parser.add_argument("--allow-non-kind", action="store_true",
                        help="allow the current context on another disposable cluster")
    # Keep the earlier proof's two-chart invocation.
    if len(argv) == 2 and argv[0] not in modes and not argv[0].startswith("-"):
        argv = ["retention", "--from", argv[0], "--chart", argv[1]]
    options = parser.parse_args(argv)
    if bool(options.previous) != (options.mode in {"upgrade", "retention", "service-switch"}):
        parser.error("--from CHART is required for upgrade, retention, and service-switch only")

    if options.mode == "recurring" and not options.image:
        parser.error("--image REPOSITORY:TAG is required for recurring")
    if options.image and options.mode not in {"install", "root-volumes", "recurring"}:
        parser.error("--image is supported for install, root-volumes, and recurring")
    if options.image and not re.fullmatch(r"[^@]+:[A-Za-z0-9_][A-Za-z0-9_.-]*", options.image):
        parser.error("--image needs a tag, and no digest")

    current = command([*KUBECTL, "config", "current-context"])
    context = current.stdout.strip()
    require("read Kubernetes context", current.returncode == 0 and context)
    require("disposable kind context or explicit --allow-non-kind",
            context.startswith("kind-") or (options.allow_non_kind and options.mode in {"install", "upgrade", "retention"}))
    return ClusterTest(options, context).run()


def interrupt(_signum, _frame):
    raise InterruptedError()


def time_limit(_signum, _frame):
    raise TimeLimitReached()


if __name__ == "__main__":
    signal.signal(signal.SIGALRM, time_limit)
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    try:
        sys.exit(0 if main(sys.argv[1:]) else 1)
    except (CheckFailed, InterruptedError):
        sys.exit(1)
