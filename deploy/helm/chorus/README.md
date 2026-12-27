# Chorus on Kubernetes

By default this chart runs one Chorus instance with its own PostgreSQL 17. It supports Helm 3 and 4 and Kubernetes 1.35–1.37. Bundled PostgreSQL and optional persistent app data require a volume provisioner and a StorageClass.

For a full installation, backup, and customization guide, see
`docs/KUBERNETES.md` or `docs/KUBERNETES.zh.md` in the source repository.

## What the chart installs

<!-- Update this diagram when the chart installs something else. -->
```mermaid
flowchart BT
  subgraph outside["Outside the cluster, not installed by the chart"]
    browser["People<br/>in a browser"]
    agents["Agent machines"]
  end
  subgraph cluster["Kubernetes cluster"]
    subgraph release["Installed by the chart"]
      ingress["Web address<br/>(Ingress)"]
      service["Service<br/>port 8637"]
      chorus["Chorus<br/>one copy"]
      files[("Volume for<br/>/app/data")]
      secret["Secret<br/>with the passwords"]
      postgres["PostgreSQL<br/>one copy"]
      redis["Redis"]
      data[("Database<br/>volume")]
    end
  end
  outside -.->|"HTTP or HTTPS"| ingress
  outside -->|"port forward"| service
  ingress -.-> service
  service --> chorus
  secret --> postgres
  chorus -->|"port 5432"| postgres
  chorus -.->|"port 6379"| redis
  secret -.-> redis
  chorus -.-> files
  secret --> chorus
  postgres --> data
  classDef optional stroke-dasharray: 5 5
  class ingress,files,redis optional
```

Read the diagram from the bottom up. By default, the chart installs Chorus and its own PostgreSQL, one copy of each. The database keeps its data on a volume, and both read their passwords from one Secret. People in a browser and agent machines connect from outside the cluster. The chart installs neither.

Solid lines show the default installation. Dashed lines show the optional web address (`ingress.enabled`), persistent volume for `/app/data` (`persistence.enabled`), and bundled Redis (`redis.enabled`). Without that volume, Chorus loses the files in `/app/data` when its pod is replaced. By default, you reach Chorus through a port forward. With `auth.existingSecret`, the chart uses your own Secret and creates none.

The second diagram shows a larger installation: two copies of Chorus, bundled Redis, your own PostgreSQL, and a web address with HTTPS.

<!-- Update this diagram when the chart installs something else. -->
```mermaid
flowchart BT
  subgraph outside["Outside the cluster, not installed by the chart"]
    browser["People<br/>in a browser"]
    agents["Agent machines"]
  end
  subgraph cluster["Kubernetes cluster"]
    own["Your own Secret<br/>with the database address"]
    subgraph release["Installed by the chart"]
      ingress["Web address<br/>(Ingress)"]
      service["Service<br/>port 8637"]
      secret["Secret<br/>with the passwords"]
      subgraph copies["Several copies of Chorus"]
        chorus1["Chorus<br/>copy 1"]
        chorus2["Chorus<br/>copy 2"]
      end
      redis["Redis<br/>live updates"]
    end
  end
  database[("Your own PostgreSQL<br/>inside or outside the cluster")]
  outside -->|"HTTPS"| ingress
  ingress --> service
  service --> copies
  own --> copies
  secret --> copies
  secret --> redis
  copies -->|"port 6379"| redis
  copies --> database
```

Read this diagram from the bottom up too. It uses `replicaCount: 2`, `redis.enabled: true`, `postgresql.enabled: false` with `externalDatabase.existingSecret`, and `ingress.enabled: true` with `ingress.host` and `ingress.tlsSecretName`. People in a browser and agent machines connect from outside the cluster over HTTPS. The chart installs neither, and it does not install the database. All copies share one Service, one Secret with the passwords, one Redis, and one database. They read the database address from your own Secret. Redis carries live updates between the copies and keeps the sign-in rate limits for all of them. The TLS Secret for the web address is also yours. The diagram leaves it out.

The example has no persistent volume for `/app/data`, so each copy keeps its own temporary files there. For files that all copies share, see [Several Chorus copies](#several-chorus-copies).

You can also use your own Redis: leave `redis.enabled` off and set `externalRedis.existingSecret`. Then the chart installs no Redis, and Chorus reads the Redis address from your Secret.

## Install and sign in

From the repository root:

```sh
helm install chorus ./deploy/helm/chorus -n chorus --create-namespace --wait --timeout 10m
kubectl -n chorus port-forward svc/chorus 8637:8637
```

Open http://localhost:8637 and sign in as `admin@example.com`. The Helm notes show this command for reading the generated password in a private terminal:

```sh
kubectl -n chorus get secret chorus-auth -o jsonpath='{.data.default-password}' | base64 -d
```

For a web address, enable Ingress and specify its host. The cluster needs an Ingress controller. For HTTPS, supply an existing TLS Secret in the release namespace. The chart uses the Ingress address for sign-in and sets the cookie's `Secure` flag for HTTPS. Set `publicUrl` if TLS terminates elsewhere or users reach Chorus at a different address. Keep plain HTTP limited to local or otherwise trusted access.

## Upgrade

Keep any custom settings in one file and pass it to every install and upgrade with `-f chorus-values.yaml`. For a default install, you can omit the file.

```sh
helm upgrade chorus ./deploy/helm/chorus -n chorus -f chorus-values.yaml --wait --timeout 10m
```

Back up the database and the auth Secret, including its Helm labels and annotations. Keep the release name, namespace, and email domain of `auth.defaultUser`. Release names must start with a lowercase letter and use only lowercase letters, digits, and hyphens. The generated Chorus name is limited to 41 characters so the PostgreSQL StatefulSet and its controller revision hash fit within the Kubernetes label limit. If the name changed for a long-name installation, the chart refuses to reuse the old release while it finds retained resources under the old name. Back up the database, any app data, and the auth Secret, then restore them into a new release. Use a separate namespace for each installation to avoid collisions between names such as `demo` and `demo-chorus`. Chorus uses the email domain to find its company. A different domain opens a new company.

Keep PostgreSQL on major version 17. The database size and StorageClass in the StatefulSet are fixed at installation. Editing the Secret does not rotate the password in an initialized database. Keep the original database password and session secret when switching to your own Secret. After restoring or editing credentials, replace the pods that read them so their environment reflects the Secret.
The optional app data volume also keeps its original StorageClass. It can grow only if its StorageClass supports volume expansion.

## Bring your own Secret

Create an Opaque Secret in the release namespace with the keys your settings require.

| Key | Value |
| --- | --- |
| `postgres-password` | Required for bundled PostgreSQL. Use only letters and digits so the password can appear literally in the database URL. Keep the original password for an existing database. |
| `default-password` | The sign-in password for `auth.defaultUser`. |
| `nextauth-secret` | A long random value used to sign sessions. Keep it stable across upgrades and reinstalls. |
| `redis-password` | Required for bundled Redis. Use a random password made of letters and digits. |

One way to create it is to put each value in a private file without a trailing newline, then run:

```sh
kubectl -n chorus create secret generic chorus-credentials \
  --from-file=postgres-password=/path/to/private/postgres-password \
  --from-file=default-password=/path/to/private/default-password \
  --from-file=nextauth-secret=/path/to/private/nextauth-secret
```

Create the namespace before creating the Secret. Set the Secret name in your settings file:

```yaml
auth:
  existingSecret: chorus-credentials
```

The pods read the Secret by name and its lifecycle remains yours. When Helm generates credentials, it also stores them in the release records. Restrict access to those records. Use `--hide-secret` for Helm dry runs, and keep rendered manifests and debug output private.

Argo CD and other tools that use `helm template` must set `auth.existingSecret`. Offline rendering cannot look up the live Secret and would otherwise generate new credentials on each render. For an existing database, supply its original password. Offline rendering cannot detect claims created under an older, longer resource name. If the chart would shorten the generated name, use a shorter release name for a new installation or set `allowShortenedName: true` after checking that no data still uses the old names. For an existing long-name release with old claims, back up and restore its data and credentials before syncing the new manifests.

To enable the super admin, set `superAdmin.email` and `superAdmin.existingSecret`. Create that Secret in the same namespace with the key `super-admin-password-hash` containing the bcrypt hash of the administrator's password. Sign in at `/login/admin`.

## External PostgreSQL

Create a Secret in the release namespace that contains the complete connection
address under `database-url`. For TLS use `sslmode=require&sslaccept=strict` in
its query string and add the private CA if needed. With `sslmode=verify-full`,
the migration step at startup does not check the certificate and can fall back
to an unencrypted connection. Keep the address in this form even if a security
warning in the Chorus log suggests other settings. Percent-encode reserved
characters in credentials.

```yaml
postgresql:
  enabled: false
externalDatabase:
  existingSecret: chorus-database
  key: database-url
```

The chart does not copy data between databases. When switching from bundled
PostgreSQL, first back up your installation and restore the data into the
external database yourself. The existing database claim and credentials stay
available. To return to the bundled database, transfer any newer changes you
need, restore `postgresql.enabled: true`, remove `externalDatabase`, and
upgrade the same release. Verify `/api/health`
returns HTTP 200 and reports the database connected after each switch.
Startup migrations and the running app can handle the same address differently.

## Redis

For bundled Redis, set `redis.enabled: true`. It uses a single in-memory pod
and adds `redis-password` to the generated auth Secret. Supply that key before
upgrading if you set `auth.existingSecret`.

For an existing Redis, create a Secret in the release namespace with the full
address under `redis-url`. An encrypted address can use the form
`rediss://:password@redis.example.com:6379`. Percent-encode reserved characters
in credentials.

```yaml
redis:
  enabled: false
externalRedis:
  existingSecret: chorus-redis
  key: redis-url
```

## Private CA certificates

Put the trusted CA certificate bundle in PEM format in a Secret in the
release namespace. Use connection addresses that enable TLS and match the
server names in the certificates.

```yaml
caCertificates:
  existingSecret: chorus-ca
  key: ca.crt
```

The running app and the Redis startup check trust the bundle in addition to the
public authorities. The migration step trusts only the bundle, so it must cover
the database too. Restart the Chorus Deployment after changing the contents of a
referenced Secret or CA bundle. If you changed `redis-password` for the bundled
Redis, restart its Deployment first.

```sh
kubectl -n chorus rollout restart deployment/chorus
kubectl -n chorus rollout status deployment/chorus --timeout=10m
```

## Several Chorus copies

Set `replicaCount` above 1 with bundled or external Redis. Leave persistent
`/app/data` disabled if you do not need to keep files there. For files shared
by several copies, set `persistence.enabled: true` and
`persistence.accessMode: ReadWriteMany` with a StorageClass that supports
it. Existing claims cannot change access mode in place. Back up app files,
stop Chorus with `replicaCount: 0`, and replace only the app data claim with a
shared one. Leave out `--wait` in the upgrade that creates the shared claim,
because some storage waits for the first Pod. Restore the files before restarting Chorus. See the Kubernetes
guide for the full procedure.

```yaml
replicaCount: 2
redis:
  enabled: true
persistence:
  enabled: false
```

With several copies, an upgrade starts each new copy before it stops an old
one, so Chorus stays reachable. Kubernetes puts the copies on different
machines when it can. During the upgrade, old copies run for a short time on
the already updated database, so a few actions can fail. Plan about 10 database
connections per copy, plus one more copy during an upgrade. With one copy, an
upgrade stops Chorus before it starts the new version.

The number of copies stays fixed until you change it. The chart does not scale
automatically. Bundled PostgreSQL and Redis always run as one copy each. If they
must survive the loss of a machine, use external services.

To go back, set `replicaCount: 1` and upgrade. Passwords and data stay the same,
and Chorus is briefly unavailable.

### Live updates do not arrive on every copy

If a copy is waiting to start, inspect its `wait-for-redis` init container
log for connection, authentication or certificate errors. If a running copy
logs `Redis connect failed` or persistent `Redis error` messages, restore
connectivity and replace that Pod. This can also happen when only the container
restarts during a Redis outage, because Kubernetes does not repeat the startup
check then. `Redis error` lines can contain the Redis password. Remove it before
you share a log. To confirm recovery, open Chorus through
two different Pods and check that a project change made on one appears live
on the other. For a few seconds after a copy starts, the other copies can miss
live updates from it, so try again before you look for a fault. The health
endpoint checks the database and does not show this problem.

## Uninstall or delete the data

```sh
helm uninstall chorus -n chorus --wait --timeout 10m
```

Uninstalling leaves the PostgreSQL volume, the generated auth Secret, and the optional `/app/data` volume. To reuse them, install again with the same release name and namespace, using the same settings file if you used one. If the chart asks for `allowShortenedName`, check that there are no claims or generated credentials under the old name before enabling it. If Helm reports retained resources under the old name, the flag does not clear that guard. Use a new, shorter release in a new namespace and follow the backup and restore steps under Upgrade to preserve the old data and credentials. If the database volume exists and the generated database password is missing, restore the backed-up Secret with its Helm labels and annotations, or supply the original password in your own Secret through `auth.existingSecret`.

To start with an empty database after that error, delete only the database PVC and any remaining auth Secret named in the error. This is the database-only reset.

To permanently delete the retained database, app data, and generated credentials, run the following **after uninstalling**. Check your volume reclaim policy if you also need the storage provider to delete the underlying disks.

```sh
kubectl -n chorus delete pvc data-chorus-postgresql-0 chorus-app-data --ignore-not-found
kubectl -n chorus delete secret chorus-auth --ignore-not-found
```

With another release name, replace `chorus` in those object names with the name used by the Chorus Service. If you supplied your own auth, super admin, or TLS Secret, delete it separately if it belongs exclusively to this release and you want to remove it.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `image.repository` | `chorusaidlc/chorus-app` | Chorus image repository. |
| `image.tag` | Chart app version | Override the Chorus version. |
| `image.pullPolicy` | `IfNotPresent` | Chorus image pull policy. |
| `imagePullSecrets` | `[]` | Registry Secret references for Chorus, for example `[{name: registry-credentials}]`. |
| `publicUrl` | Ingress address or `http://localhost:8637` | Public URL used by Chorus. |
| `allowShortenedName` | `false` | With an existing auth Secret, allow the chart to shorten generated resource names after you confirm that the old names hold no data. |
| `cookieSecure` | Follow the URL | Explicit `true` or `false` overrides the URL. |
| `auth.defaultUser` | `admin@example.com` | Email for the first sign-in. |
| `auth.existingSecret` | Generated Secret | Existing auth Secret name. |
| `superAdmin.email` | Empty | Super admin email. Empty disables super admin. |
| `superAdmin.existingSecret` | Empty | Required when a super admin email is set. |
| `replicaCount` | `1` | Number of Chorus copies. Set to `0` to stop Chorus. |
| `persistence.enabled` | `false` | Keep `/app/data` on a persistent volume. |
| `persistence.size` | `1Gi` | Size of the app data volume. |
| `persistence.storageClass` | Cluster default | StorageClass of the app data volume. |
| `persistence.accessMode` | `ReadWriteOnce` | Use `ReadWriteMany` for shared app data with several Chorus copies. |
| `postgresql.enabled` | `true` | Install bundled PostgreSQL. Disable to select an external database. |
| `postgresql.image` | `postgres:17-alpine` | PostgreSQL 17 image. |
| `postgresql.persistence.size` | `8Gi` | Initial size of the database volume. |
| `postgresql.persistence.storageClass` | Cluster default | StorageClass of the database volume. |
| `postgresql.resources` | `{}` | PostgreSQL requests and limits. |
| `externalDatabase.existingSecret` | Empty | Secret holding the external PostgreSQL connection address. |
| `externalDatabase.key` | `database-url` | Secret key for the PostgreSQL connection address. |
| `redis.enabled` | `false` | Install bundled Redis. |
| `redis.image` | `redis:7-alpine` | Image for bundled Redis. |
| `redis.resources` | `{}` | Redis requests and limits. |
| `externalRedis.existingSecret` | Empty | Secret holding the external Redis connection address. |
| `externalRedis.key` | `redis-url` | Secret key for the Redis connection address. |
| `caCertificates.existingSecret` | Empty | Secret containing a private CA certificate bundle. |
| `caCertificates.key` | `ca.crt` | Secret key for the PEM bundle. |
| `service.type` | `ClusterIP` | Kubernetes Service type. |
| `service.port` | `8637` | Service port. |
| `ingress.enabled` | `false` | Create an Ingress. |
| `ingress.className` | Cluster default | IngressClass name. |
| `ingress.annotations` | `{}` | Ingress annotations. |
| `ingress.host` | Empty | Required when Ingress is enabled. |
| `ingress.tlsSecretName` | Empty | Existing TLS Secret name. Its presence sets HTTPS for the inferred URL. |
| `resources` | `{}` | Chorus requests and limits. |
| `nodeSelector` | `{}` | Chorus pod node selector. |
| `tolerations` | `[]` | Chorus pod tolerations. |
| `affinity` | `{}` | Chorus pod affinity rules. |
| `extraEnv` | `[]` | Additional Chorus environment entries. Use distinct names outside the chart's reserved variables. |

The chart requires a cluster policy that permits running as root. The default `/app/data` volume is cleared when the Chorus pod is replaced.

## Chart tests

On GitHub, the **Helm chart** workflow runs for pull requests that touch
`deploy/helm/**` or the workflow file. Once it is on the default branch, it can
also be run from the Actions tab. Other workflows can call it.

- **static** lints and renders the chart with Helm 3 and 4, checks invalid
  settings and the Redis startup check, and validates the rendered objects
  against Kubernetes 1.35 and 1.37 schemas.
- **install** checks the default image, health endpoint, and sign-in on kind.
- **upgrade** installs the default branch's chart first. It checks that
  credentials, a session, and a saved project survive the upgrade and pod
  replacement. It also turns on Redis for that installation, switches it to an
  external database and back, and checks that the original data is still there.
- **external** checks PostgreSQL and Redis over TLS with a private CA, health,
  sign-in, and live updates across two Chorus Pods.
- **scale** goes from one copy to two and back. It checks shared sign-in and
  live updates, also after a Redis outage, health calls during an upgrade from
  the previous Chorus version, and that the daily digest arrives once. It stops
  itself after 30 minutes.

One more test runs only by hand, because it needs a Chorus image with recurring
tasks. **recurring** starts two copies and two schedules that run every minute.
It checks that every run happens exactly once, also after each copy was deleted,
and that no log shows a failed run. It takes about 15 minutes. Load the image
into the kind cluster first. The test never downloads it.

```bash
kind load docker-image chorus-local:test
HELM=helm4 deploy/helm/test/cluster.sh recurring --image chorus-local:test
```

From a fresh clone checked out on the branch you want to test, install Bash,
Helm 3.22.2 and 4.3.3, kubeconform 0.7.0, jq, Python 3.9 or later with PyYAML 6.0.3, Node.js 22, OpenSSL, and kubectl.
Make both Helm binaries available to the commands below and start a disposable
kind cluster (GitHub uses kind 0.33.0 with Kubernetes 1.37.0). Point
`KUBECONFIG` at that cluster. Each live test creates and removes its own
namespace and uses the chart's default public image.

```bash
HELM=helm3 deploy/helm/test/static.sh
HELM=helm4 deploy/helm/test/static.sh
HELM=helm4 deploy/helm/test/cluster.sh install
HELM=helm4 deploy/helm/test/cluster.sh external
HELM=helm4 deploy/helm/test/cluster.sh scale

baseline=$(mktemp -d)
git fetch origin HEAD
git worktree add --detach "$baseline" FETCH_HEAD
HELM=helm4 deploy/helm/test/cluster.sh upgrade --from "$baseline/deploy/helm/chorus"
HELM=helm4 deploy/helm/test/cluster.sh service-switch --from "$baseline/deploy/helm/chorus"
git worktree remove "$baseline"
```

Here `helm3` and `helm4` are the two Helm executables on your PATH. Delete the
disposable cluster when you finish.
