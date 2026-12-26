#!/usr/bin/env python3
"""Prove upgrade and retained data on a disposable cluster.

Pass two chart paths: a copy with version 0.0.1 and appVersion v0.24.1,
then the current chart. Use a disposable cluster without a 'chorus' namespace.
HELM, KUBECTL and CURL may point to command wrappers for kind.
The test creates its own namespace before installing anything.
"""

import base64
from contextlib import contextmanager
from http.cookies import SimpleCookie
import json
import os
import select
import shlex
import subprocess
import sys
import time


HELM = shlex.split(os.environ.get("HELM", "helm"))
KUBECTL = shlex.split(os.environ.get("KUBECTL", "kubectl")) + ["-n", "chorus"]
CURL = shlex.split(os.environ.get("CURL", "curl"))
AUTH = "chorus-auth"
CLAIM = "data-chorus-postgresql-0"
WAIT = ["--wait", "--timeout", "10m"]


def run(command, *args, input_text=None, ok=True, include_stderr=False):
    result = subprocess.run(
        [*command, *args], input=input_text, capture_output=True, text=True
    )
    if (result.returncode == 0) != ok:
        raise RuntimeError(f"Unexpected exit status {result.returncode} from {args[0]}")
    if not ok:
        return result.stderr
    return result.stdout + result.stderr if include_stderr else result.stdout


def k(*args, **kwargs):
    return run(KUBECTL, *args, **kwargs)


def helm(*args, **kwargs):
    return run(HELM, args[0], "-n", "chorus", *args[1:], include_stderr=True, **kwargs)


def request(path, *, payload=None, cookie=None):
    options = ['url = "http://localhost:8637' + path + '"']
    if payload is not None:
        options.extend(
            ['header = "Content-Type: application/json"',
             "data-binary = " + json.dumps(json.dumps(payload))]
        )
    if cookie is not None:
        options.append("cookie = " + json.dumps(cookie))
    response = run(
        CURL, "--silent", "--show-error", "--fail", "--include", "--max-time",
        "5", "--config", "-", input_text="\n".join(options) + "\n",
    )
    headers, _, body = response.partition("\n\n")
    cookies = SimpleCookie()
    for header in headers.splitlines():
        if header.lower().startswith("set-cookie:"):
            cookies.load(header.split(":", 1)[1].strip())
    return json.loads(body), cookies


@contextmanager
def forward():
    process = subprocess.Popen(
        [*KUBECTL, "port-forward", "svc/chorus", "8637:8637"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
    )
    try:
        readable, _, _ = select.select([process.stdout], [], [], 30)
        if not readable or not process.stdout.readline().startswith("Forwarding from "):
            raise RuntimeError("kubectl did not open the port forward")
        for _ in range(30):
            if process.poll() is not None:
                raise RuntimeError("Port forward exited")
            try:
                request("/api/health")
                break
            except (RuntimeError, ValueError):
                time.sleep(1)
        else:
            raise RuntimeError("Chorus did not answer through the port forward")
        yield
    finally:
        process.terminate()
        process.wait(timeout=10)


def secret():
    return json.loads(k("get", "secret", AUTH, "-o", "json"))["data"]


def login(password, *, email="admin@example.com", path="/api/auth/default-login",
          cookie_name="user_session", secure=False):
    reply, cookies = request(path, payload={"email": email, "password": password})
    assert reply["success"], "Login failed"
    cookie = cookies[cookie_name]
    assert bool(cookie["secure"]) == secure, "Unexpected Secure cookie flag"
    return f"{cookie_name}={cookie.value}"


def pod(version):
    pods = json.loads(k(
        "get", "pod", "-l", "app.kubernetes.io/component=chorus", "-o", "json"
    ))["items"]
    assert len(pods) == 1, "Expected one Chorus pod"
    current = pods[0]
    container = current["status"]["containerStatuses"][0]
    assert container["ready"], "Chorus pod is not ready"
    assert container["image"].endswith(":" + version), "Unexpected running image"
    return current["metadata"]["uid"]


def assert_project(uuid, cookie):
    reply, _ = request("/api/projects/" + uuid, cookie=cookie)
    assert reply["data"]["uuid"] == uuid, "Project missing"


def assert_private_output(output, passwords):
    assert all(
        password and password not in output
        and base64.b64encode(password.encode()).decode() not in output
        for password in passwords
    ), "Unexpected credential in Helm output"


def timed_helm(*args, passwords):
    started = time.monotonic()
    output = helm(*args)
    assert_private_output(output, passwords)
    print(f"helm {args[0]} ready in {time.monotonic() - started:.0f}s", flush=True)


def check_guard(chart):
    error = helm("install", "chorus", chart, *WAIT, ok=False)
    assert "has no postgres-password" in error, "Expected missing-password guard"
    for hint in (
        "Helm labels and annotations",
        "auth.existingSecret",
        "delete only the database volume and any remaining auth Secret named above",
    ):
        assert hint in error, "Missing recovery instruction"


def main(previous, chart):
    k("create", "namespace", "chorus")
    started = time.monotonic()
    output = helm("install", "chorus", previous, "--create-namespace", *WAIT)
    print(f"helm install v0.24.1 ready in {time.monotonic() - started:.0f}s", flush=True)
    old_pod = pod("v0.24.1")
    old_secret = secret()
    passwords = [base64.b64decode(value).decode() for value in old_secret.values()]
    assert_private_output(output, passwords)
    assert "port-forward svc/chorus 8637:8637" in output
    assert "admin@example.com" in output and "get secret chorus-auth" in output
    password = base64.b64decode(old_secret["default-password"]).decode()
    with forward():
        cookie = login(password)
        project, _ = request("/api/projects", cookie=cookie, payload={"name": "Helm proof"})
        project_id = project["data"]["uuid"]
    print("v0.24.1 sign-in through port-forward and project creation passed", flush=True)

    timed_helm("upgrade", "chorus", chart, *WAIT, passwords=passwords)
    assert pod("v0.25.0") != old_pod, "Upgrade did not replace the Chorus pod"
    assert secret() == old_secret, "Upgrade changed auth keys"
    with forward():
        assert_project(project_id, cookie)
    print("v0.25.0 running, new pod, original credentials, session and project passed", flush=True)

    helm("uninstall", "chorus", *WAIT)
    claim_uid = k("get", "pvc", CLAIM, "-o", "jsonpath={.metadata.uid}")
    assert secret() == old_secret, "Uninstall changed auth keys"
    print("Uninstall retained database PVC and auth Secret", flush=True)

    timed_helm("install", "chorus", chart, "--create-namespace", *WAIT, passwords=passwords)
    assert k("get", "pvc", CLAIM, "-o", "jsonpath={.metadata.uid}") == claim_uid
    assert secret() == old_secret, "Reinstall changed auth keys"
    with forward():
        assert_project(project_id, login(password))
    print("Reinstall retained claim, sign-in password and project", flush=True)

    helm("uninstall", "chorus", *WAIT)
    k("delete", "secret", AUTH)
    check_guard(chart)
    k("create", "secret", "generic", AUTH)
    check_guard(chart)
    print("Install refused both absent Secret and absent postgres-password", flush=True)

    k("delete", "pvc", CLAIM, "chorus-app-data", "--ignore-not-found")
    k("delete", "secret", AUTH, "--ignore-not-found")
    assert not k(
        "get", "deployment,statefulset,pod,svc,pvc,secret,ingress",
        "-l", "app.kubernetes.io/instance=chorus", "-o", "name",
    ).strip()
    assert not k("get", "secret", "-l", "owner=helm,name=chorus", "-o", "name").strip()
    assert not k("get", "secret", AUTH, "--ignore-not-found", "-o", "name").strip()
    assert not k("get", "pvc", CLAIM, "--ignore-not-found", "-o", "name").strip()
    print("README deletion commands left no release resources", flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(f"Usage: {sys.argv[0]} PREVIOUS_CHART CURRENT_CHART")
    main(sys.argv[1], sys.argv[2])
