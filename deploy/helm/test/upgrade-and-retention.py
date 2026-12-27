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


TEST_DIR = Path(__file__).resolve().parent
AUTH_KEYS = {"postgres-password", "default-password", "nextauth-secret"}
HELM = shlex.split(os.environ.get("HELM", "helm"))
KUBECTL = shlex.split(os.environ.get("KUBECTL", "kubectl"))
WAIT_SECONDS = 480
NAMESPACE_OWNER_LABEL = "chorus-test-owner"


class CheckFailed(Exception):
    """A failed check with a message safe to display."""


def result(label, passed):
    print(f"{'PASS' if passed else 'FAIL'} {label}", flush=True)
    return passed


def require(label, passed):
    if not result(label, passed):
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

    def k(self, *args, **kwargs):
        return command([*self.kube, *args], **kwargs)

    def helm(self, *args, **kwargs):
        return command([*self.helm_cli, *args], **kwargs)

    def remember(self, value):
        if not value:
            return
        for form in (value, base64.b64encode(value.encode()).decode()):
            if form in self.sensitive:
                continue
            self.sensitive.add(form)
            if os.environ.get("GITHUB_ACTIONS") == "true":
                escaped = form.replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
                print(f"::add-mask::{escaped}", flush=True)
        self.sensitive.add(urllib.parse.quote(value, safe=""))

    def read_secret(self):
        reply = self.k("get", "secret", "chorus-auth", "-o", "json")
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
        self.has_secret_snapshot |= all(values.get(key) for key in AUTH_KEYS)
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

    def expected_image(self, chart):
        render = self.helm("template", self.release, chart,
                           "--show-only", "templates/deployment.yaml", timeout=120)
        match = re.search(r'^\s*image:\s*"([^"]+)"\s*$', render.stdout, re.MULTILINE)
        if render.returncode:
            self.require_helm("render default Chorus image from chart", render)
        require("read default Chorus image from chart", match)
        return match[1]

    def pods(self):
        reply = self.k("get", "pods", "-l", "app.kubernetes.io/instance=chorus", "-o", "json")
        return json.loads(reply.stdout)["items"] if reply.returncode == 0 else []

    def check_image(self, image):
        chorus = [
            container
            for pod in self.pods()
            if not pod["metadata"].get("deletionTimestamp")
            for container in pod.get("status", {}).get("containerStatuses", [])
            if container["name"] == "chorus" and container["ready"]
        ]
        require("running Chorus image matches chart default",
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
                            f"{WAIT_SECONDS}s", timeout=WAIT_SECONDS + 2)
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

    @contextmanager
    def forward(self):
        process = subprocess.Popen(
            [*self.kube, "port-forward", "--address", "127.0.0.1", "svc/chorus", ":8637"],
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

    def api(self, label, action, base, **payload):
        reply = command(
            ["node", str(TEST_DIR / "check.mjs"), action, base],
            payload=json.dumps(payload), timeout=8,
        )
        if not result(label, reply.returncode == 0):
            return None
        value = reply.stdout
        if action == "login":
            self.remember(value)
        return value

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

    def exercise(self):
        upgrade = self.options.mode in {"upgrade", "retention"}
        first = self.options.previous if upgrade else self.options.chart
        self.install(first, "wait for initial install readiness", check_notes=self.options.mode != "upgrade")
        state = self.prepare(upgrade)
        if not upgrade:
            return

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
            print(f"--- {title} ---", flush=True)
            print(self.redact(diagnostic.stdout + diagnostic.stderr), flush=True)

    def run(self):
        manifest = {"apiVersion": "v1", "kind": "Namespace", "metadata": {
            "name": self.namespace, "labels": {NAMESPACE_OWNER_LABEL: self.namespace_owner},
        }}
        created = False
        passed = False
        try:
            created = self.k("create", "-f", "-", payload=json.dumps(manifest)).returncode == 0
            require("create isolated test namespace", created)
            self.exercise()
            passed = True
        except CheckFailed:
            pass
        except (KeyError, ValueError, OSError, InterruptedError):
            result("cluster test driver", False)
        finally:
            try:
                if created and not passed:
                    self.diagnostics()
            finally:
                # The API server may have created the namespace even when the
                # client timed out. Verify ownership before deleting it.
                owner = self.k("get", "namespace", self.namespace, "--ignore-not-found",
                               "-o", f"jsonpath={{.metadata.labels.{NAMESPACE_OWNER_LABEL}}}")
                cleaned = owner.returncode == 0 and not owner.stdout and not created
                if owner.returncode == 0 and owner.stdout == self.namespace_owner:
                    cleanup = self.k("delete", "namespace", self.namespace,
                                     "--timeout=120s", timeout=125)
                    cleaned = cleanup.returncode == 0
                result("remove isolated test namespace", cleaned)
        return passed and cleaned


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("install", "upgrade", "retention"))
    parser.add_argument("--from", dest="previous", metavar="CHART")
    parser.add_argument("--chart", default=str(TEST_DIR.parent / "chorus"), metavar="CHART")
    parser.add_argument("--allow-non-kind", action="store_true",
                        help="allow the current context on another disposable cluster")
    # Keep the earlier proof's two-chart invocation.
    if len(argv) == 2 and argv[0] not in {"install", "upgrade", "retention"} and not argv[0].startswith("-"):
        argv = ["retention", "--from", argv[0], "--chart", argv[1]]
    options = parser.parse_args(argv)
    if bool(options.previous) != (options.mode != "install"):
        parser.error("--from CHART is required for upgrade and retention only")

    current = command([*KUBECTL, "config", "current-context"])
    context = current.stdout.strip()
    require("read Kubernetes context", current.returncode == 0 and context)
    require("disposable kind context or explicit --allow-non-kind",
            context.startswith("kind-") or options.allow_non_kind)
    return ClusterTest(options, context).run()


def interrupt(_signum, _frame):
    raise InterruptedError()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, interrupt)
    signal.signal(signal.SIGINT, interrupt)
    try:
        sys.exit(0 if main(sys.argv[1:]) else 1)
    except (CheckFailed, InterruptedError):
        sys.exit(1)
