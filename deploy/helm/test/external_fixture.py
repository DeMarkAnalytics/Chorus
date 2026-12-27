"""Install disposable TLS-only services outside the Helm release under test."""

import json
from pathlib import Path
import secrets
import subprocess
import tempfile


POSTGRES = "external-postgres"
REDIS = "external-redis"
CA_SECRET = "external-ca"
POSTGRES_WRONG_HOST_SECRET = "external-postgres-wrong-host"
REDIS_WRONG_HOST_SECRET = "external-redis-wrong-host"
REDIS_WRONG_PASSWORD_SECRET = "external-redis-wrong-password"


def _openssl(directory, *args):
    try:
        subprocess.run(
            ["openssl", *args], cwd=directory, check=True, timeout=30,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        raise ValueError("Could not generate test certificates with OpenSSL") from None


def _certificates():
    with tempfile.TemporaryDirectory() as temporary:
        directory = Path(temporary)
        _openssl(directory, "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                 "-keyout", "ca.key", "-out", "ca.crt", "-days", "2",
                 "-subj", "/CN=Chorus Helm test CA",
                 "-addext", "basicConstraints=critical,CA:TRUE",
                 "-addext", "keyUsage=critical,keyCertSign")
        certificates = {}
        for name in (POSTGRES, REDIS):
            key, cert, request = f"{name}.key", f"{name}.crt", f"{name}.csr"
            _openssl(directory, "req", "-new", "-newkey", "rsa:2048", "-nodes",
                     "-keyout", key, "-out", request, "-subj", f"/CN={name}")
            extension_file = directory / "server.ext"
            extension_file.write_text(
                f"subjectAltName=DNS:{name}\nextendedKeyUsage=serverAuth\n",
                encoding="utf8",
            )
            _openssl(directory, "x509", "-req", "-in", request, "-CA", "ca.crt",
                     "-CAkey", "ca.key", "-CAcreateserial", "-days", "2",
                     "-extfile", extension_file.name, "-out", cert)
            certificates[name] = {
                "server.crt": (directory / cert).read_text(encoding="utf8"),
                "server.key": (directory / key).read_text(encoding="utf8"),
            }
        return (directory / "ca.crt").read_text(encoding="utf8"), certificates


def _secret(name, **data):
    return {
        "apiVersion": "v1",
        "kind": "Secret",
        "metadata": {"name": name},
        "stringData": data,
    }


def _service(name, target, port):
    return {
        "apiVersion": "v1",
        "kind": "Service",
        "metadata": {"name": name},
        "spec": {
            "selector": {"chorus-test-fixture": target},
            "ports": [{"port": port, "targetPort": port}],
        },
    }


def _deployment(name, port, container, user, group, volumes=()):
    """The fixtures run in the namespace of the release, which enforces the "restricted" level."""
    labels = {"chorus-test-fixture": name}
    container["name"] = name
    container["readinessProbe"] = {"tcpSocket": {"port": port}}
    container["securityContext"] = {"allowPrivilegeEscalation": False, "capabilities": {"drop": ["ALL"]}}
    container.setdefault("volumeMounts", []).append(
        {"name": "settings", "mountPath": "/fixture", "readOnly": True},
    )
    return {
        "apiVersion": "apps/v1",
        "kind": "Deployment",
        "metadata": {"name": name},
        "spec": {
            "replicas": 1,
            "selector": {"matchLabels": labels},
            "template": {
                "metadata": {"labels": labels},
                "spec": {
                    "automountServiceAccountToken": False,
                    "securityContext": {
                        "runAsNonRoot": True, "runAsUser": user, "runAsGroup": group, "fsGroup": group,
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "containers": [container],
                    "volumes": [
                        # PostgreSQL refuses a private key that everybody can read. Kubernetes
                        # hands the files to the group of the pod: root, group, mode 0440.
                        {"name": "settings", "secret": {"secretName": f"{name}-settings", "defaultMode": 0o440}},
                        *volumes,
                    ],
                },
            },
        },
    }


def create(test):
    """Provision the fixtures and return values for the normal external test."""
    ca, certificates = _certificates()
    postgres_password, redis_password, wrong_password = (secrets.token_hex(16) for _ in range(3))
    database_url = f"postgresql://chorus:{postgres_password}@{POSTGRES}:5432/chorus?sslmode=require&sslaccept=strict"
    redis_url = f"rediss://:{redis_password}@{REDIS}:6379"
    wrong_password_url = f"rediss://:{wrong_password}@{REDIS}:6379"
    wrong_host_url = f"rediss://:{redis_password}@{REDIS_WRONG_HOST_SECRET}:6379"
    wrong_database_url = database_url.replace(f"@{POSTGRES}:", f"@{POSTGRES_WRONG_HOST_SECRET}:")
    for value in (postgres_password, redis_password, wrong_password, database_url, wrong_database_url,
                  redis_url, wrong_password_url, wrong_host_url):
        test.remember(value, mask_on_runner=False)
    for certificate in certificates.values():
        test.remember(certificate["server.key"], mask_on_runner=False)

    postgres_hba = """local all all trust
hostssl all all all scram-sha-256
"""
    redis_config = f"""port 0
tls-port 6379
tls-cert-file /fixture/server.crt
tls-key-file /fixture/server.key
tls-ca-cert-file /fixture/ca.crt
tls-auth-clients no
requirepass {redis_password}
save ""
appendonly no
"""
    postgres = {
        "image": "postgres:17-alpine",
        "args": ["postgres", "-c", "ssl=on", "-c", "ssl_cert_file=/fixture/server.crt",
                 "-c", "ssl_key_file=/fixture/server.key", "-c", "hba_file=/fixture/pg_hba.conf"],
        "env": [
            {"name": "POSTGRES_USER", "value": "chorus"},
            {"name": "POSTGRES_DB", "value": "chorus"},
            {"name": "PGDATA", "value": "/var/lib/postgresql/data/pgdata"},
            {"name": "POSTGRES_PASSWORD", "valueFrom": {"secretKeyRef": {
                "name": f"{POSTGRES}-settings", "key": "password",
            }}},
        ],
        "volumeMounts": [{"name": "data", "mountPath": "/var/lib/postgresql/data"}],
    }
    redis = {
        "image": "redis:7-alpine",
        "command": ["redis-server", "/fixture/redis.conf"],
    }
    objects = [
        _secret(CA_SECRET, **{"ca.crt": ca}),
        _secret(POSTGRES, **{"database-url": database_url}),
        _secret(POSTGRES_WRONG_HOST_SECRET, **{"database-url": wrong_database_url}),
        _secret(REDIS, **{"redis-url": redis_url}),
        _secret(REDIS_WRONG_HOST_SECRET, **{"redis-url": wrong_host_url}),
        _secret(REDIS_WRONG_PASSWORD_SECRET, **{"redis-url": wrong_password_url}),
        _secret(f"{POSTGRES}-settings", **certificates[POSTGRES],
                **{"password": postgres_password, "pg_hba.conf": postgres_hba}),
        _secret(f"{REDIS}-settings", **certificates[REDIS],
                **{"ca.crt": ca, "redis.conf": redis_config}),
        _service(POSTGRES, POSTGRES, 5432),
        _service(REDIS, REDIS, 6379),
        # These names resolve to the same pods, but are absent from their SANs.
        _service(POSTGRES_WRONG_HOST_SECRET, POSTGRES, 5432),
        _service(REDIS_WRONG_HOST_SECRET, REDIS, 6379),
        # The users of the two images.
        _deployment(POSTGRES, 5432, postgres, 70, 70, [{"name": "data", "emptyDir": {}}]),
        _deployment(REDIS, 6379, redis, 999, 1000),
    ]
    created = test.k("create", "-f", "-", payload=json.dumps({
        "apiVersion": "v1", "kind": "List", "items": objects,
    }))
    if created.returncode:
        raise ValueError("Could not create the external TLS test fixtures")
    ready = test.k("wait", "--for=condition=Available", f"deployment/{POSTGRES}",
                   f"deployment/{REDIS}", "--timeout=480s", timeout=482)
    if ready.returncode:
        raise ValueError("The external TLS test fixtures did not become ready")
    return {
        "replicaCount": 2,
        "postgresql": {"enabled": False},
        "externalDatabase": {"existingSecret": POSTGRES},
        "externalRedis": {"existingSecret": REDIS},
        "caCertificates": {"existingSecret": CA_SECRET},
    }
