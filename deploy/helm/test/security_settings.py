"""Check the security settings of every workload in a rendered chart.

Usage: security_settings.py RENDERED.yaml PART=SETTINGS...

SETTINGS is "off" when the chart must set nothing, or USER:GROUP:POLICY:FILES.
USER and GROUP are numbers, or "-" when the cluster assigns them. FILES is
"ro" or "rw" for the root file system.
"""

import json
import sys
from pathlib import Path

import yaml

COMPONENT = "app.kubernetes.io/component"
TEMPORARY = {
    "chorus": {"/tmp", "/app/.next/cache"},
    "postgresql": {"/tmp", "/var/run/postgresql"},
    # The redis image declares /data as a volume. The chart puts an empty folder over it.
    "redis": {"/data"},
}


def expected_pod(user, group, policy):
    context = {"runAsNonRoot": True, "seccompProfile": {"type": "RuntimeDefault"}}
    if user != "-":
        context["runAsUser"] = int(user)
    if group != "-":
        context.update(runAsGroup=int(group), fsGroup=int(group), fsGroupChangePolicy=policy)
    return context


def same(found, expected):
    """Equal, and a number is a whole number: 1.0e+09 must not pass as 1000000000."""
    return json.dumps(found, sort_keys=True) == json.dumps(expected, sort_keys=True)


def problems(workload, part, settings):
    pod = workload["spec"]["template"]["spec"]
    containers = pod.get("initContainers", []) + pod["containers"]
    if settings == "off":
        if "securityContext" in pod or any("securityContext" in item for item in containers):
            yield "has security settings although the protection is off"
    else:
        user, group, policy, files = settings.split(":")
        if not same(pod.get("securityContext"), expected_pod(user, group, policy)):
            yield f"pod settings are {json.dumps(pod.get('securityContext'), sort_keys=True)}"
        container = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]},
                     "readOnlyRootFilesystem": files == "ro"}
        for item in containers:
            if not same(item.get("securityContext"), container):
                yield f"container {item['name']} has {json.dumps(item.get('securityContext'), sort_keys=True)}"
    empty = {volume["name"] for volume in pod.get("volumes", []) if volume.get("emptyDir") == {}}
    mounts = [mount for mount in pod["containers"][0].get("volumeMounts", []) if mount["name"] in empty]
    mounted = {mount["mountPath"] for mount in mounts}
    # /app/data is temporary too when it is not kept.
    if mounted - {"/app/data"} != TEMPORARY[part]:
        yield f"temporary folders are {sorted(mounted)}"
    # Redis keeps nothing, so its folder is closed together with the root file system.
    closed = {"/data"} if part == "redis" and settings.endswith(":ro") else set()
    if {mount["mountPath"] for mount in mounts if mount.get("readOnly")} != closed:
        yield f"read-only temporary folders are not {sorted(closed)}"
    fixed = json.dumps([workload["spec"]["selector"], workload["spec"].get("volumeClaimTemplates")])
    if any(word in fixed for word in ("securityContext", "runAs", "fsGroup")):
        yield "the selector or the volume template has security settings, which Kubernetes does not let change"


def main(rendered, *expectations):
    expected = dict(item.split("=", 1) for item in expectations)
    failed = False
    for document in yaml.safe_load_all(Path(rendered).read_text()):
        if not document or document.get("kind") not in {"Deployment", "StatefulSet"}:
            continue
        part = document["metadata"]["labels"][COMPONENT]
        if part not in expected:
            print(f"{part}: rendered but not expected", file=sys.stderr)
            failed = True
            continue
        for problem in problems(document, part, expected.pop(part)):
            print(f"{part}: {problem}", file=sys.stderr)
            failed = True
    for part in expected:
        print(f"{part}: expected but not rendered", file=sys.stderr)
        failed = True
    return failed


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
