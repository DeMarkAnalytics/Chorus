"""Check volumes that belong to root: a new install with own user numbers, and the switch from root and back."""

import json
from pathlib import Path
import time


TEST_DIR = Path(__file__).resolve().parent
PROTECTION_OFF, DEBIAN = (TEST_DIR / "values" / f"{name}.yaml" for name in ("protection-off", "debian-postgres"))
NODE_FOLDER = "/mnt/chorus-test"
VOLUME_OWNER_LABEL = "chorus-test-volume"
# User and group of each part. They differ from the defaults and from each other.
OWN_NUMBERS = {"chorus": (12345, 23456), "postgresql": (34567, 45678)}
# The chart asks for these sizes by default. A folder has no size, but the claim only binds to a volume that names enough.
VOLUMES = {"database": "8Gi", "app-data": "1Gi"}
ROOT_FILE = "/app/data/only-root-can-read"


def _volume(part, kind):
    return f"{part.namespace}-{kind}"


class RootVolumesTest:
    """The normal storage of kind creates folders that everybody can write to, so a missing storage group
    is never noticed there. These volumes are folders on the node that belong to root, like a new cloud disk."""

    PARTS = ("new install with own numbers", "switch", "Debian image")

    def __init__(self, parts, node, require, require_api, wait_seconds):
        self.own, self.switch, self.debian = parts
        self.parts = parts
        self.node = node
        self.require = require
        self.require_api = require_api
        self.wait_seconds = wait_seconds
        self.started = time.monotonic()

    def step(self, title):
        elapsed = int(time.monotonic() - self.started)
        print(f"--- {elapsed // 60:02}:{elapsed % 60:02} {title}", flush=True)

    @staticmethod
    def node_name(test):
        """A node that accepts pods. kind names the container like the node."""
        reply = test.k("get", "nodes", "-o", "json")
        nodes = json.loads(reply.stdout)["items"] if reply.returncode == 0 else []
        return next((node["metadata"]["name"] for node in nodes
                     if not any(taint.get("effect") == "NoSchedule" for taint in node["spec"].get("taints", []))), None)

    def create_volumes(self):
        node = self.node_name(self.own)
        self.require("find the kind node for the volumes", node)
        volumes = []
        for part in self.parts:
            for kind, size in VOLUMES.items():
                name = _volume(part, kind)
                folder = f"{NODE_FOLDER}/{name}"
                made = self.node(node, "sh", "-ec", f"mkdir -p {folder}/lost+found && chmod 755 {folder} && "
                                 f"chmod 700 {folder}/lost+found && stat -c '%u:%g %a' {folder}")
                self.require(f"create the root-owned folder of volume {kind} on the node",
                             made.returncode == 0 and made.stdout.strip() == "0:0 755")
                volumes.append({
                    "apiVersion": "v1", "kind": "PersistentVolume",
                    "metadata": {"name": name, "labels": {VOLUME_OWNER_LABEL: part.namespace_owner}},
                    "spec": {
                        "capacity": {"storage": size}, "accessModes": ["ReadWriteOnce"],
                        "persistentVolumeReclaimPolicy": "Retain", "storageClassName": name,
                        # Kubernetes ignores the storage group on a hostPath volume.
                        "local": {"path": folder},
                        "nodeAffinity": {"required": {"nodeSelectorTerms": [{"matchExpressions": [{
                            "key": "kubernetes.io/hostname", "operator": "In", "values": [node]}]}]}},
                    },
                })
        created = self.own.k("create", "-f", "-", payload=json.dumps(
            {"apiVersion": "v1", "kind": "List", "items": volumes}))
        self.require(f"create {len(volumes)} volumes of the type local", created.returncode == 0)

    @staticmethod
    def remove_volumes(parts, node_exec):
        """Runs after every test, also a failed one. Only removes what this run created."""
        cleaned = True
        node = RootVolumesTest.node_name(parts[0])
        for part in parts:
            reply = part.k("delete", "persistentvolume", "-l", f"{VOLUME_OWNER_LABEL}={part.namespace_owner}",
                           "--ignore-not-found", "--timeout=60s", timeout=65)
            cleaned &= reply.returncode == 0
            for kind in VOLUMES:
                # The name holds the random part of the namespace, so no other run has this folder.
                cleaned &= bool(node) and node_exec(
                    node, "rm", "-rf", f"{NODE_FOLDER}/{_volume(part, kind)}").returncode == 0
        print(f"{'PASS' if cleaned else 'FAIL'} remove the volumes and their folders on the node", flush=True)
        return cleaned

    @staticmethod
    def storage(part):
        return {"persistence": {"enabled": True, "storageClass": _volume(part, "app-data")},
                "postgresql": {"persistence": {"storageClass": _volume(part, "database")}}}

    def apply(self, part, action, label, *files, values=None):
        """Without waiting, so that the releases start at the same time."""
        merged = self.storage(part)
        for key, value in (values or {}).items():
            merged[key] = {**merged.get(key, {}), **value}
        part.apply_values(action, merged, label, files=files, wait=False)

    def ready(self, label, *parts):
        deadline = time.monotonic() + self.wait_seconds
        for part in parts:
            self.require(f"{self.PARTS[self.parts.index(part)]}: {label}", part.workloads_ready(deadline))

    def chorus(self, part, script):
        return part.k("exec", "deployment/chorus", "-c", "chorus", "--", "sh", "-ec", script)

    def volume_group(self, part, kind):
        """Owner, group and rights of the volume folder, read on the node."""
        reply = self.node(self.node_name(part), "stat", "-c", "%u:%g", f"{NODE_FOLDER}/{_volume(part, kind)}")
        return reply.stdout.strip()

    def root_file(self, part, number, label):
        """A file that only root can read. Works only while Chorus runs as root."""
        made = self.chorus(part, f"umask 077; echo written-by-root > {ROOT_FILE}-{number}; "
                                 f"id -u; stat -c '%u %a' {ROOT_FILE}-{number}")
        self.require(label, made.returncode == 0 and made.stdout.split("\n")[:2] == ["0", "0 600"])

    def read_and_change(self, part, number, label):
        changed = self.chorus(part, f"cat {ROOT_FILE}-{number}; echo changed-by-chorus >> {ROOT_FILE}-{number}; "
                                    f"tail -n 1 {ROOT_FILE}-{number}; id -u")
        lines = changed.stdout.split()
        self.require(label, changed.returncode == 0 and lines[:2] == ["written-by-root", "changed-by-chorus"]
                     and lines[2:] not in (["0"], []))

    def check_new_install(self):
        own = self.own
        own.prepare(False)
        own.check_protection("new install", OWN_NUMBERS)
        written = self.chorus(own, "echo kept > /app/data/own-file; cat /app/data/own-file")
        self.require("new install: Chorus can write to /app/data", written.stdout.strip() == "kept")
        self.require("new install: the volumes still belong to root, and Kubernetes handed them to the storage groups",
                     self.volume_group(own, "app-data") == f"0:{OWN_NUMBERS['chorus'][1]}"
                     and self.volume_group(own, "database") == f"0:{OWN_NUMBERS['postgresql'][1]}")

    def run(self):
        own, switch, debian = self.parts
        self.step("1. Volumes that belong to root")
        self.create_volumes()

        self.step("2. Three installs at the same time")
        own.restrict()
        self.apply(own, "install", "new install with own numbers: install into a namespace that enforces restricted",
                   values={"nonRoot": dict(zip(("user", "group"), OWN_NUMBERS["chorus"])),
                           "postgresql": {"nonRoot": dict(zip(("user", "group"), OWN_NUMBERS["postgresql"]))}})
        self.apply(switch, "install", "switch: install with the protection off", PROTECTION_OFF)
        self.apply(debian, "install", "Debian image: install with the protection off", PROTECTION_OFF, DEBIAN)
        self.ready("ready", *self.parts)

        self.step("3. New install with own numbers")
        self.check_new_install()

        self.step("4. Data that root wrote")
        states = {}
        for name, part in (("switch", switch), ("Debian image", debian)):
            states[part] = part.prepare(True)
            # The chart leaves both volumes alone with protection off. The app
            # image may hand its own volume over to node during startup.
            self.require(f"{name}: the database volume belongs to root and the app volume has its image owner",
                         self.volume_group(part, "app-data") in {"0:0", "1000:1000"}
                         and self.volume_group(part, "database") == "0:0")
        self.root_file(switch, 1, "switch: a root exec writes a file that only root can read")

        self.step("5. From root to non-root")
        for part in (switch, debian):
            part.restrict()
        self.apply(switch, "upgrade", "switch: upgrade with the default protection")
        self.apply(debian, "upgrade", "Debian image: upgrade with the default protection", DEBIAN)
        self.ready("ready without root", switch, debian)
        for name, part, users in (("switch", switch, {"chorus": (1000, 1000), "postgresql": (70, 70)}),
                                  ("Debian image", debian, {"chorus": (1000, 1000), "postgresql": (999, 999)})):
            self.require_api(part.verify_state(f"{name}, without root", *states[part]))
            part.check_protection(f"{name}, without root", users)
        self.read_and_change(switch, 1, "switch: Chorus reads and changes the file that only root could read")

        self.step("6. Back to root")
        switch.restrict(False)
        self.apply(switch, "upgrade", "switch: turn the protection off", PROTECTION_OFF)
        self.ready("ready with chart protection off", switch)
        self.require_api(switch.verify_state("switch, with chart protection off again", *states[switch]))
        self.root_file(switch, 2, "switch: a root exec writes a second file that only root can read")

        self.step("7. To non-root once more")
        switch.restrict()
        self.apply(switch, "upgrade", "switch: turn the protection on again")
        self.ready("ready without root again", switch)
        self.require_api(switch.verify_state("switch, without root again", *states[switch]))
        switch.check_protection("switch, without root again", {"chorus": (1000, 1000), "postgresql": (70, 70)})
        self.read_and_change(switch, 2, "switch: Chorus reads and changes the second file")
        self.step("Finished")
