# Run Chorus on Kubernetes

[简体中文](KUBERNETES.zh.md) · [Docker Compose guide](SELF_HOST.md)

## Before you start

Use Helm 3 or 4 and Kubernetes 1.35–1.37. You need `kubectl` pointed at your
cluster. The default installation runs one Chorus instance with PostgreSQL 17.
If you use the bundled database or persistent app data, you also need a volume
provisioner and a StorageClass. From chart version 0.3.0, every part runs as a
normal user with no extra rights, so the chart also installs on clusters with
strict security rules. See [Run without root rights](#run-without-root-rights).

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

## Install

Run the examples in Bash from a private working directory. If a command fails,
stop and fix the error before continuing. Keep your settings
in `chorus-values.yaml` and pass it with `-f` on every install and upgrade.
The examples use release name `chorus` and a dedicated namespace.

```sh
CHART=oci://ghcr.io/demarkanalytics/charts/chorus
CHART_VERSION=0.3.0
NAMESPACE=chorus
set -o pipefail
umask 077
cat > chorus-values.yaml <<'YAML'
auth:
  defaultUser: admin@example.com
persistence:
  enabled: true
YAML
helm install chorus "$CHART" --version "$CHART_VERSION" -n "$NAMESPACE" --create-namespace -f chorus-values.yaml --wait --timeout 10m
```

Leave `persistence.enabled` on to keep the files Chorus writes to `/app/data`.
Bundled PostgreSQL needs its own database volume even when app data storage is off.

## First sign-in

Read the password in a private terminal and keep it out of logs and chat. If
you set `auth.existingSecret`, use that name in place of `chorus-auth`.

```sh
kubectl -n "$NAMESPACE" get secret chorus-auth -o jsonpath='{.data.default-password}' | base64 -d
kubectl -n "$NAMESPACE" port-forward svc/chorus 8637:http
```

Leave the port forward running and open <http://localhost:8637>. Sign in with
the email in `auth.defaultUser` and the password you read. To exercise the
restore later, create a project now and remember its name. Stop the port
forward with Ctrl+C when you are done.

## Settings people usually change

Add the settings you need to `chorus-values.yaml`. Keep each top-level key
once and merge any settings already under it. See the
[chart README](../deploy/helm/chorus/README.md) for the full settings table, or
ask Helm for the defaults for your version.

```sh
helm show values "$CHART" --version "$CHART_VERSION"
```

### Web address with HTTPS

Point your DNS name at an Ingress controller. Create a TLS Secret named
`chorus-tls` in the release namespace with a certificate for the host. Use
your actual controller class, host, and Secret name.

```yaml
ingress:
  enabled: true
  className: nginx
  host: chorus.example.com
  tlsSecretName: chorus-tls
```

Chorus uses the resulting HTTPS address for sign-in. If HTTPS terminates
elsewhere or users reach a different address, set `publicUrl` to the address
they actually open, including `https://`. The Secure cookie flag follows that
URL unless you override it with `cookieSecure`.

### Storage class

Choose a StorageClass before installing. Use a class that exists in your
cluster in place of `standard`. The database claim's size and class are fixed
at installation. The app data claim also keeps its class and can grow only
if that class supports volume expansion.

```yaml
postgresql:
  persistence:
    storageClass: standard
persistence:
  enabled: true
  storageClass: standard
```

### Use your own Secret

Create the namespace before creating the Secret. In the example below,
`private/` contains three files without trailing newlines. Use only letters
and digits for the PostgreSQL password so it can appear literally in the
database URL. Use a long random session secret. On an existing installation,
keep the original database password and session secret. Changing the
Kubernetes Secret alone does not change the database's password.

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-credentials \
  --from-file=postgres-password=private/postgres-password \
  --from-file=default-password=private/default-password \
  --from-file=nextauth-secret=private/nextauth-secret
```

```yaml
auth:
  existingSecret: chorus-credentials
```

### External PostgreSQL

The settings in this section and the following ones, up to and including
[Several Chorus copies](#several-chorus-copies), need chart version 0.2.0 or
later. An older chart ignores them without an error.
Create the Secret in the release namespace before upgrading or installing. Put
the complete address in `private/database-url` without a trailing newline. For an
encrypted connection use the form
`postgresql://user:password@postgres.example.com:5432/chorus?sslmode=require&sslaccept=strict`.
Keep both parameters: with `sslmode=verify-full`, the migration step at startup
does not check the certificate and can fall back to an unencrypted connection.
The running app checks it with both forms. Its log can show a security warning
that suggests other settings. Keep the address as shown here, because each of
them weakens one of the two checks.
Percent-encode any reserved characters in the credentials. Use a direct
connection or a session-mode pooler.

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-database \
  --from-file=database-url=private/database-url
```

```yaml
postgresql:
  enabled: false
externalDatabase:
  existingSecret: chorus-database
  key: database-url
```

Apply these settings with [Upgrade](#upgrade). The chart does not copy data
between databases. When changing an existing installation, first back it up and
restore the data into the external database yourself. Switching connections
preserves the bundled database claim and credentials. To use the bundled
database again, set `postgresql.enabled: true`, remove the
`externalDatabase` settings, and upgrade the same release in the same
namespace. The bundled database contains the data from before the switch.
Transfer any changes you need from the external database before switching back.
Switch by changing the settings, not with `helm rollback`, which can remove the
password of a retained database from the Secret.

Check `/api/health` after switching in either direction. A successful migration
can be followed by a connection failure in the running app. With the port
forward from [First sign-in](#first-sign-in) open, this request should return HTTP 200
and report `"database":"connected"`.

```sh
curl --fail --silent --show-error http://localhost:8637/api/health
```

### Redis

Choose one Redis source. Enable bundled Redis with the following setting.

```yaml
redis:
  enabled: true
```

The bundled Redis stores live updates and sign-in rate limits in memory. It has
no persistent volume. Helm adds a generated `redis-password` to the existing
`chorus-auth` Secret. If you use `auth.existingSecret`, add that key yourself
with a password made of random letters and digits before upgrading.

For external Redis, leave `redis.enabled: false` and place the complete address
in `private/redis-url` without a trailing newline. For encrypted connections
use `rediss://:password@redis.example.com:6379`, or supply a username if your
Redis service requires one. Percent-encode reserved characters in credentials.

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-redis \
  --from-file=redis-url=private/redis-url
```

```yaml
redis:
  enabled: false
externalRedis:
  existingSecret: chorus-redis
  key: redis-url
```

### Private certificate authority

Use a PEM bundle of trusted CA certificates if your database, Redis or
OpenPencil server uses a private authority. The server address must match its certificate.
Provide CA certificates only. Keep the private key with the issuing authority.

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-ca \
  --from-file=ca.crt=private/ca.crt
```

```yaml
caCertificates:
  existingSecret: chorus-ca
  key: ca.crt
```

The running app and the Redis startup check trust this bundle in addition to the
public authorities. The migration step trusts only the bundle. So if Redis or
OpenPencil uses a private authority, also add the CA certificates of your
external database to the same file, even if its authority is a public one. Enable TLS in the connection addresses as shown above. After
changing a referenced Secret, restart Chorus so it reads the updated environment
or certificate bundle. If you changed `redis-password` for the bundled Redis,
restart `deployment/chorus-redis` first.

```sh
kubectl -n "$NAMESPACE" rollout restart deployment/chorus
kubectl -n "$NAMESPACE" rollout status deployment/chorus --timeout=10m
```

### Several Chorus copies

Set `replicaCount` greater than 1 with bundled or external Redis enabled. Keep
`persistence.enabled: false` if you have no files to retain in `/app/data`.
For shared app data, choose a StorageClass that supports `ReadWriteMany`
and set `persistence.accessMode: ReadWriteMany`.

```yaml
replicaCount: 2
redis:
  enabled: true
persistence:
  enabled: false
```

With several copies, an upgrade starts each new copy before it stops an old one,
so Chorus stays reachable. Kubernetes puts the copies on different machines when
it can. During the upgrade, old copies run for a short time on the already
updated database, so a few actions can fail. Plan about 10 database connections
per copy, plus one more copy during an upgrade. With one copy, an upgrade stops
Chorus before it starts the new version.

The number of copies stays fixed until you change it. The chart does not scale
automatically. Bundled PostgreSQL and Redis always run as one copy each. If they
must survive the loss of a machine, use external services.

To go back, set `replicaCount: 1` and upgrade. Passwords and data stay the same,
and Chorus is briefly unavailable.

An existing `ReadWriteOnce` claim cannot change access modes in place. For a
shared volume, pause writes and back up the app files, then upgrade with
`replicaCount: 0` and wait for the Chorus Pods to stop. Delete only the app
data claim (`chorus-app-data` in these examples) after verifying the backup.
Keep the database claim. Upgrade with the shared StorageClass and access mode,
keeping `replicaCount: 0` and leaving out `--wait`, because some storage waits
for the first Pod. Then restore the app files with a temporary Pod as in
[Backup and restore](#backup-and-restore). Set the desired `replicaCount` and
upgrade again.

### Live updates do not arrive on every copy

When Redis is unavailable at startup, a new Chorus Pod waits in the
`wait-for-redis` init container. Use the Pod name from `kubectl get pods` to
inspect that container. Set `POD` to the copy you want to check. If the log
reports an error, check the address, credentials, and certificate bundle.

```sh
kubectl -n "$NAMESPACE" get pods -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus
kubectl -n "$NAMESPACE" logs "$POD" -c wait-for-redis
kubectl -n "$NAMESPACE" logs "$POD" -c chorus
```

If Chorus logs
`Redis connect failed` or persistent `Redis error` messages, restore Redis
connectivity and then replace the affected Pod. This can also happen when only
the container restarts during a Redis outage, because Kubernetes does not repeat
the startup check then. `Redis error` lines can contain the Redis password.
Remove it before you share a log.

```sh
kubectl -n "$NAMESPACE" delete pod "$POD"
```

The health endpoint checks the database and does not show this problem. To check
live updates, set `POD_A` and `POD_B` to two copies and open a port forward to
each, in two terminals.

```sh
kubectl -n "$NAMESPACE" port-forward "pod/$POD_A" 8637:http
kubectl -n "$NAMESPACE" port-forward "pod/$POD_B" 8638:http
```

Open the same project at <http://localhost:8637> and <http://localhost:8638>
and sign in. Create an idea in one window. It must appear in the other without
a refresh. Repeat this in the other direction. For a few seconds after a copy
starts, the other copies can miss live updates from it, so try again before you
look for a fault.

### Run without root rights

From chart version 0.3.0, Chorus, the bundled PostgreSQL and the bundled Redis
run as a normal user with no extra rights. The file system of each container
is read-only, except for the data and a few temporary folders. You do not have
to set anything for this.

The default install meets the
["restricted" level](https://kubernetes.io/docs/concepts/security/pod-security-standards/#restricted)
of Kubernetes. To use a namespace that enforces this level, create and label
the namespace before you install:

```sh
kubectl create namespace "$NAMESPACE"
kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce=restricted
```

Each part has its own settings. The example shows the defaults.

| Part | Settings | User and group by default |
| --- | --- | --- |
| Chorus and its Redis startup check | `nonRoot` | 1000 and 1000 |
| PostgreSQL | `postgresql.nonRoot` | `auto` |
| Redis | `redis.nonRoot` | 999 and 1000 |

```yaml
nonRoot:
  enabled: true
  user: 1000
  group: 1000
  readOnlyFilesystem: true
postgresql:
  nonRoot:
    enabled: true
    user: auto
    group: auto
    readOnlyFilesystem: true
```

- **`enabled: false`** turns the protection off for that part. The chart then
  sets no security settings for it, and the image decides the user. For Chorus
  and PostgreSQL, chart versions before 0.3.0 did the same. For bundled Redis
  and the Redis startup check, this is weaker than before: those versions
  always ran them as users 999 and 1000 with no extra rights. Now Redis runs as
  root with `redis.nonRoot.enabled: false`, and the startup check runs as root
  with `nonRoot.enabled: false`. Use it for an image of your own that needs
  root.
  You can turn the protection off and on again later, and the data stays. For
  PostgreSQL with a user number of your own, read
  [The database user belongs to the data](#the-database-user-belongs-to-the-data)
  first: while the protection is off, the image gives the data to its own user.
  A namespace that enforces "restricted" refuses a part without protection.
- **`user` and `group`** are numbers. Kubernetes also hands the volumes of the
  part to the group. That is why volumes that belong to root keep working, such
  as a new cloud disk or the volume of an older install. Leave a number empty
  only when the cluster assigns it, as OpenShift does. This is not tested. On
  other clusters, a Pod without a user number does not start, and without a
  group number no group gets the volumes.
- **`auto`** exists only for PostgreSQL. It means 70 when the image name
  contains `alpine`, and 999 otherwise. These are the users of the two kinds
  of the official `postgres` image.
- **`readOnlyFilesystem: false`** lets the part write to its whole file system.

With the read-only file system, Chorus can write to `/app/data`, `/tmp` and
`/app/.next/cache`. PostgreSQL can write to its data, `/tmp` and
`/var/run/postgresql`. Redis keeps nothing and can write nowhere: the chart
puts an empty, read-only folder over `/data`, the working folder of its image.
Like every container, each part can also write to `/dev/shm` and
`/dev/mqueue`, which are kept in memory, and to the file
`/dev/termination-log`, where Kubernetes reads the last message of a
container. Only the database and, with
`persistence.enabled`, `/app/data` are kept when a Pod is replaced.

#### The database user belongs to the data

PostgreSQL starts only when its user owns the existing data. On a new, empty
volume, almost any number works. After the first start, the number must stay
the same. So choose `postgresql.nonRoot.user` before the first install.

The Alpine `postgres` image under a name without `alpine` needs `user: 70` and
`group: 70`, because `auto` picks 999 for it. This is a copy in a registry of
your own, or the official image pinned by digest without a tag
(`postgres@sha256:…`).

To change the number later, or to repair a wrong one:

1. Set `postgresql.nonRoot.enabled: false` and upgrade. The start script of the
   image then runs as root and gives all data to the user of the image: 70 for
   Alpine, 999 for Debian. A namespace that enforces "restricted" refuses this
   Pod, so remove the rule for this time:
   `kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce-`
2. Wait until the database is ready.
3. Set `enabled: true` again, with `auto` or with the user of the image, and
   upgrade. Then put the label back.

If the data already belongs to user 70 or 999, setting that number is enough.
To move to a number of your own, hand the data over on the storage side.

After a wrong number, Kubernetes does not always replace the broken database
Pod by itself (see
[forced rollback](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#forced-rollback)).
Correct the setting and upgrade. If the old Pod is still there, delete it. The
data stays on the volume.

```sh
kubectl -n "$NAMESPACE" delete pod chorus-postgresql-0
```

#### A part does not start

| What you see | What to do |
| --- | --- |
| No Pod at all, but Helm says "deployed" | The namespace refuses the Pod. The events show the reason: `kubectl -n "$NAMESPACE" get events --field-selector reason=FailedCreate`. This happens when the protection is off in a namespace that enforces "restricted". |
| `wrong ownership` or `Permission denied` in the database log, after a change of the number, the image or the image name | The user does not own the existing data. Follow [The database user belongs to the data](#the-database-user-belongs-to-the-data). |
| `Permission denied` on a new install | The storage ignores the group that Kubernetes sets, as some network storage does. Hand the folder to the user on the storage side, or turn the protection off for that part. |

#### Before you upgrade from a version that ran as root

Chart versions before 0.3.0 let the images of Chorus and PostgreSQL decide the
user, so Chorus ran as root. A normal `helm upgrade` switches the install and
keeps the database, the passwords and the sign-ins. Check these points first:

- **An image of your own that needs root:** turn the protection off for that
  part.
- **The Alpine `postgres` image under a name without `alpine`** (a copy in a
  registry of your own, or pinned by digest without a tag): set
  `postgresql.nonRoot.user` and `postgresql.nonRoot.group` to 70.
- **A kept `/app/data` volume on storage that ignores the group**, as some
  network storage does: the new user cannot change files that root wrote. Hand
  them to user 1000 on the storage side first, or turn the protection off for
  Chorus.
- **A large database:** the first start takes longer, because Kubernetes
  changes the group of every file once.
- **Do not use `--reuse-values`.** It ignores the new default settings, and
  the chart stops with a message before anything changes. Pass your settings
  file with `-f`, or use `--reset-then-reuse-values`.

### Image and resources

Set an explicit tag when you need a different image. The example shows the
bundled Chorus version. For a private registry, also set `imagePullSecrets`
to the names of pull Secrets in the release namespace.

```yaml
image:
  repository: chorusaidlc/chorus-app
  tag: v0.25.0
resources:
  requests:
    cpu: 100m
    memory: 256Mi
  limits:
    memory: 1Gi
```

Set `postgresql.resources` to size PostgreSQL separately. Choose requests and
limits for your workload.

### Connect OpenPencil and Slack

[OpenPencil](CONNECT_OPENPENCIL.md) lets you link designs to proposals.
[Slack](CONNECT_SLACK.md) lets agents send messages and receive answers. Those
two guides explain how to set up the other side and how to use it. This section
covers what is different on Kubernetes: the image, the Secret, the
certificate, memory, and several copies. You can connect one of them or both.
[Install](#install) Chorus first if you have not done so. This section changes
that installation.

You need two things for either of them:

- **An image built from this repository.** The chart installs the upstream
  image by default. It has neither integration and ignores their settings
  without a message.
- **A workspace with local accounts.** Only an admin of such a workspace can
  turn on OpenPencil and link people to Slack. The account from
  `auth.defaultUser` is not one, and its workspace cannot be converted.

#### Build the image and use it

We do not publish an image of this repository, so build one and keep it in a
registry of your own. You need `git`, `docker`, `jq` and `openssl`. Stay in the
shell of the installation, and get the files of this repository:

```sh
(umask 022 && git clone --depth 1 https://github.com/DeMarkAnalytics/Chorus.git ../Chorus)
```

`umask 022` is needed because the installation set `umask 077`. With that,
Chorus could not read its own files in the image. If you cloned the repository
that way before, clone it again.

Set `CHECKOUT` to this checkout, and use your own registry and account. Put the
password of the account into `private/registry-password`. Replace `linux/amd64`
if your cluster uses other processors, for example with `linux/arm64`.

```sh
CHECKOUT=../Chorus
REGISTRY=registry.example.com
REGISTRY_USER=chorus
IMAGE="$REGISTRY/chorus"
COMMIT=$(git -C "$CHECKOUT" rev-parse HEAD)
TAG=${COMMIT:0:12}
docker build --target production --platform linux/amd64 \
  --build-arg NEXT_PUBLIC_GIT_SHA="$COMMIT" -t "$IMAGE:$TAG" "$CHECKOUT"
docker login --username "$REGISTRY_USER" --password-stdin "$REGISTRY" < private/registry-password
docker push "$IMAGE:$TAG"
echo "$IMAGE:$TAG"
```

Create a pull Secret in the release namespace. Use an account that can only read,
and put its password into `private/registry-pull-password`.

```sh
PULL_USER=chorus-pull
jq -n --arg registry "$REGISTRY" --arg user "$PULL_USER" --rawfile password private/registry-pull-password \
  '{auths: {($registry): {username: $user, password: ($password | rtrimstr("\n"))}}}' |
  kubectl -n "$NAMESPACE" create secret generic chorus-registry \
    --type=kubernetes.io/dockerconfigjson --from-file=.dockerconfigjson=/dev/stdin
```

The super admin creates the workspace with local accounts. Put a password of at
most 72 bytes into `private/super-admin-password`. Chorus stores only its
hash:

```sh
umask 077
docker run --rm -i --network none httpd:2.4-alpine htpasswd -niBC 12 '' \
  < private/super-admin-password | tr -d ':\n' > private/super-admin-password-hash
kubectl -n "$NAMESPACE" create secret generic chorus-super-admin \
  --from-file=super-admin-password-hash=private/super-admin-password-hash
```

[Back up your installation](#back-up) now, before you change
`chorus-values.yaml`. The new image changes the database when it starts, and the
upstream image cannot undo that. To go back to the upstream image, restore this
backup.

Add this to `chorus-values.yaml`, with the repository and the tag that the
build printed:

```yaml
image:
  repository: registry.example.com/chorus
  tag: "0123456789ab"
imagePullSecrets:
  - name: chorus-registry
superAdmin:
  email: root@example.com
  existingSecret: chorus-super-admin
```

Then [upgrade](#upgrade). To update Chorus later, back it up, update the
checkout with `(umask 022 && git -C ../Chorus pull)`, run the build commands
again, and upgrade with the new `tag`. A new chart version alone does not change
your image.

#### Create a workspace with local accounts

1. Open `/login/admin` and sign in as the super admin.
2. Create a company with **Local username and password**, and name its first
   administrator.
3. Copy the invitation link, open it, and set a password.
4. Sign in on the normal login page with the new account.

The new workspace is empty. Projects, agents and keys of the default workspace
stay where they are and do not move.
[Local workspace accounts](WORKSPACE_LOCAL_USERS.md) has the details.

#### Create the Secret

Keep all keys and tokens in one Secret. Each file in `private/integrations`
becomes one key of it. These commands create the encryption keys and never
replace an existing file:

```sh
umask 077
mkdir -p private/integrations
for key in design-credentials-key chorus-secrets-key; do
  [ -s "private/integrations/$key" ] || openssl rand -base64 32 | tr -d '\n' > "private/integrations/$key"
done
```

For Slack, also add the two tokens of your Slack app. The command asks for them
and does not show what you enter:

```sh
for name in slack-bot-token slack-app-token; do
  read -rsp "$name: " value && printf '%s' "$value" > "private/integrations/$name" && echo
done; unset value
```

Then create the Secret. Run the same command again after you change a file. The
Secret then has exactly the files of this folder, so keep the folder. If it is
gone, write all files back from your backup or from the Secret first. New
encryption keys make the saved tokens unreadable.

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-integrations \
  --from-file=private/integrations --dry-run=client -o yaml | kubectl apply -f -
```

| Key | What it is for |
| --- | --- |
| `design-credentials-key` | Encrypts the OpenPencil tokens that people and agents save |
| `chorus-secrets-key` | Encrypts tokens that an admin saves in **Settings → Integrations**. Slack does not need it when its tokens come from this Secret. A GitHub token saved there does |
| `slack-bot-token`, `slack-app-token` | The tokens of your Slack app |

Keep the two encryption keys with your backups. Chorus cannot read the saved
tokens with another key. After a change to the Secret alone, restart Chorus with
the commands in [Private certificate authority](#private-certificate-authority).

#### OpenPencil

First check [what OpenPencil needs](CONNECT_OPENPENCIL.md#before-you-start). Open
Chorus at an HTTPS address, set with `publicUrl` or the Ingress, and allow this
address on your OpenPencil server. The preview may not work at `localhost`.

Add this to `chorus-values.yaml`, with the address of your OpenPencil server,
and [upgrade](#upgrade):

```yaml
extraEnv:
  - name: DESIGN_PLUGIN_OPENPENCIL_ENABLED
    value: "true"
  - name: DESIGN_PLUGIN_OPENPENCIL_BASE_URL
    value: https://pencil.example.com
  - name: DESIGN_CREDENTIALS_KEY
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: design-credentials-key
resources:
  requests:
    cpu: 100m
    memory: 512Mi
  limits:
    memory: 4608Mi
```

Then sign in as the admin of the workspace with local accounts and continue with
[Enable OpenPencil in Settings](CONNECT_OPENPENCIL.md#2-enable-openpencil-in-settings).
Enter the same address there. `DESIGN_PLUGIN_OPENPENCIL_BASE_URL` only makes sure
that Chorus uses no other server.
The admin and each agent also save an OpenPencil token of their own.

- **Private certificate.** If your OpenPencil server or its storage uses a
  private authority, set `caCertificates` as in
  [Private certificate authority](#private-certificate-authority). Do not put
  `NODE_EXTRA_CA_CERTS` into `extraEnv`. If your database is outside the
  cluster and uses TLS, its authority must be in the same file, even when it
  is a public one. Otherwise the migration at the next start no longer trusts
  the database.
- **Storage address.** To allow only certain addresses for the design files, add
  `OPENPENCIL_RENDER_STORAGE_ORIGINS`.
- **Memory.** Chorus draws designs in processes of their own and stops each one
  above 1.5 GiB. Two can run at a time in each copy. Without drawing, Chorus
  used 0.3 GiB at rest and 0.9 GiB under steady load in our test. So the limit
  of 4.5 GiB covers Chorus, two large drawings and a reserve. With a lower limit,
  Kubernetes can stop the whole copy while it draws a large design. To need
  less, add `OPENPENCIL_RENDER_CONCURRENCY` with the value `"1"` and set the
  limit to `3Gi`. The limit applies to each copy.

#### Slack

Chorus must know which workspace Slack belongs to, because there are now two.
Find its ID in the address of its page under `/admin`, or ask the database:

```sh
kubectl -n "$NAMESPACE" exec statefulset/chorus-postgresql -- \
  psql -U chorus -d chorus -c 'SELECT uuid, name FROM "Company"'
```

Create the [default task](CONNECT_SLACK.md#create-the-default-task) in that
workspace. Then add this to `chorus-values.yaml` with your own IDs, and
[upgrade](#upgrade):

```yaml
extraEnv:
  - name: EXTERNAL_COMMS_SLACK_ENABLED
    value: "true"
  - name: EXTERNAL_COMMS_SLACK_COMPANY_UUID
    value: 00000000-0000-4000-8000-000000000001
  - name: EXTERNAL_COMMS_SLACK_ADMIN_USER_ID
    value: U0123ABCD
  - name: EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY
    value: task:00000000-0000-4000-8000-000000000002
  - name: SLACK_BOT_TOKEN
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: slack-bot-token
  - name: SLACK_APP_TOKEN
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: slack-app-token
```

The chart already sets `NEXTAUTH_URL` from the address of Chorus, so links in
Slack messages work when `publicUrl` or the Ingress is right. Chorus needs a way
out to Slack over HTTPS and WebSocket. Slack does not connect to your cluster.
Then [link people](CONNECT_SLACK.md#4-link-people) in Settings.

You can also enter the tokens in Settings instead. Leave out both token entries
and `EXTERNAL_COMMS_SLACK_ENABLED`, and add `CHORUS_SECRETS_KEY` from the key
`chorus-secrets-key`. Keep the workspace ID. Continue with
[In Settings](CONNECT_SLACK.md#in-settings).

> We tested this section with made-up tokens and without a connection to Slack.
> So the settings, the Secret and the change from one copy to another were
> tried, but not real messages. Entering the tokens in Settings was not tried on
> Kubernetes, because Chorus checks them with Slack first.

#### Both together

`extraEnv` is one list. A second settings file with its own `extraEnv` replaces
the whole list, so keep all entries together:

```yaml
extraEnv:
  - name: DESIGN_PLUGIN_OPENPENCIL_ENABLED
    value: "true"
  - name: DESIGN_PLUGIN_OPENPENCIL_BASE_URL
    value: https://pencil.example.com
  - name: DESIGN_CREDENTIALS_KEY
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: design-credentials-key
  - name: EXTERNAL_COMMS_SLACK_ENABLED
    value: "true"
  - name: EXTERNAL_COMMS_SLACK_COMPANY_UUID
    value: 00000000-0000-4000-8000-000000000001
  - name: EXTERNAL_COMMS_SLACK_ADMIN_USER_ID
    value: U0123ABCD
  - name: EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY
    value: task:00000000-0000-4000-8000-000000000002
  - name: SLACK_BOT_TOKEN
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: slack-bot-token
  - name: SLACK_APP_TOKEN
    valueFrom:
      secretKeyRef:
        name: chorus-integrations
        key: slack-app-token
resources:
  requests:
    cpu: 100m
    memory: 512Mi
  limits:
    memory: 4608Mi
```

#### Check that it works

```sh
kubectl -n "$NAMESPACE" logs -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus \
  -c chorus --prefix --tail=-1 | grep -E 'Slack external|Provider configuration|External socket|Connection failed|receive health notifications|OpenPencil'
```

- **Slack:** one copy writes `External socket ownership acquired` and then
  `External socket connected`. `Connection failed and will retry` means
  that this copy cannot reach Slack or that Slack refused a token.
  `Slack external communications cannot start` and
  `Provider configuration is invalid` name a missing or wrong setting.
  Without `EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY`, Slack starts without a
  warning about the missing setting, and new direct messages have no default
  destination. If no valid ops entity is configured either, Chorus can later
  log `Set a valid ops entity or default DM entity to receive health notifications` when it tries
  to send a health notification.
- **OpenPencil:** link a design to a proposal and capture a frame, as in
  [Test the connection](CONNECT_OPENPENCIL.md#6-test-the-connection). If that
  fails, the log has a line such as `OpenPencil render failed` with the reason.

#### Slack with several copies

Only one copy connects to Slack. It holds a lock in the database, and the others
try to get the lock every 2 seconds. This is how long no copy held it in our
test with two copies:

| What happens | Time without a copy that holds the lock |
| --- | --- |
| The connected copy is stopped | About 1 second (0.6 to 1.2 seconds in three tries) |
| An upgrade replaces both copies | About 1 second (0.6 to 1.0 seconds in two tries) |

When the machine of the connected copy lost the network, another copy obtained
the lock automatically about 27 seconds after the cut in three tests with
PostgreSQL 17 on Linux. A proxy between Chorus and PostgreSQL has its own
timeouts, which can change the recovery time. Allow additional time for the new
copy to connect to Slack.

- **Missed messages.** After a new connection, Chorus reads what it missed only in
  the direct messages of the Slack admin and in threads that it follows. It does
  not read other direct messages later. No number of copies rules this out. With a
  single copy the pause is longer: in our test, 4 to 5 seconds when it was stopped
  or a setting changed. A new image takes longer. Plan upgrades for a quiet time.
- **One Slack app for each installation.** The lock works only inside one
  database. Two installations with the same tokens take messages from each other.

With the current version, a replacement Pod in a single-copy installation
also waits for PostgreSQL to release the old lock, normally for only tens of
seconds after a network loss. Older Chorus versions can leave PostgreSQL
holding the lost copy's lock for about two hours with the default Linux TCP
settings. If recovery stalls,
check which copy holds the lock and which machine it runs on. Kubernetes can
show a lost copy as `Running` for several minutes.

```sh
kubectl -n "$NAMESPACE" get pods -o wide -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus
kubectl -n "$NAMESPACE" exec -i statefulset/chorus-postgresql -- psql -U chorus -d chorus <<'SQL'
SELECT a.pid, a.client_addr, a.state_change
FROM pg_locks l JOIN pg_stat_activity a USING (pid)
WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND l.classid = (hashtext('chorus-external-comms')::bigint & 4294967295)::oid
  AND l.objid = (hashtext('slack')::bigint & 4294967295)::oid;
SQL
```

If `client_addr` is the address of the copy on the lost machine, end its
connection. Another copy then takes over, after 2 seconds in our test:

```sh
kubectl -n "$NAMESPACE" exec -i statefulset/chorus-postgresql -- psql -U chorus -d chorus <<'SQL'
SELECT pg_terminate_backend(l.pid)
FROM pg_locks l
WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 2
  AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
  AND l.classid = (hashtext('chorus-external-comms')::bigint & 4294967295)::oid
  AND l.objid = (hashtext('slack')::bigint & 4294967295)::oid;
SQL
```

With your own PostgreSQL, run the same queries there, as the user of Chorus. It
may see the address of a machine or a proxy instead of the address of the copy.
If you end the connection of a working copy by mistake, a copy takes the lock
again by itself.

## Upgrade

Read the [chart changelog](../deploy/helm/chorus/CHANGELOG.md) and
[back up your installation](#backup-and-restore) first. If the new version
changes a setting, update your copy of the settings file after saving the
backup. Use the same release name, namespace, and email domain. Replace the
example version below with the published version you want.

```sh
NEW_VERSION=0.3.0
helm upgrade chorus "$CHART" --version "$NEW_VERSION" -n "$NAMESPACE" -f chorus-values.yaml --wait --timeout 10m
helm history chorus -n "$NAMESPACE"
```

Keep `CHART_VERSION` and the backup files together for the restore. After the
upgrade, open Chorus and check that you can sign in and see your projects.

Chart version 0.3.0 no longer runs Chorus as root. Before you upgrade to it
from an older version, read
[Before you upgrade from a version that ran as root](#before-you-upgrade-from-a-version-that-ran-as-root).

## Go back

Use `helm history` to identify the earlier revision. For the first upgrade in
this example, the original install is revision 1.

Chart versions before 0.3.0 do not meet the "restricted" level. In a namespace
that enforces it, a rollback to such a version starts no Pod, because the
namespace refuses them. Before such a rollback, take the label off:

```sh
kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce-
```

Then roll back:

```sh
helm rollback chorus 1 -n "$NAMESPACE" --wait --timeout 10m
```

A Helm rollback restores the earlier Kubernetes configuration. It leaves
the current database and app files in place. Chorus can migrate the database
at startup, and Helm cannot undo those migrations. If the database changed
or the older app cannot use it, recover with the backup in a new namespace.

## Backup and restore

### Back up

These commands use bundled PostgreSQL. For an external database, use your
provider’s backup and restore procedures and prepare a separate database
before restoring Chorus.

Pause changes to Chorus while taking the backup so the database and the app
files describe the same state. This includes writes from people, agents, and
automated jobs. Keep the backup directory private. The Secret contains
passwords, and changing `nextauth-secret` ends all existing sessions.

The examples assume the chart generated `chorus-auth`. If you use your own
Secret, set `AUTH_SECRET` to that name. Keep any additional Secrets you need
for your settings, such as image pull credentials, external service addresses,
and private CA certificates, separately. This includes `chorus-integrations`
from [Connect OpenPencil and Slack](#connect-openpencil-and-slack): without its
encryption keys, Chorus cannot read the saved tokens. Save the
settings and installed chart version with the backup. If you have already
upgraded, set `CHART_VERSION` to the installed version shown in `helm history`
before running these commands.

```sh
AUTH_SECRET=chorus-auth
BACKUP_DIR=$(mktemp -d ./chorus-backup.XXXXXX)
cp chorus-values.yaml "$BACKUP_DIR/chorus-values.yaml"
helm show chart "$CHART" --version "$CHART_VERSION" > "$BACKUP_DIR/chart.yaml"
kubectl -n "$NAMESPACE" get secret "$AUTH_SECRET" -o json > "$BACKUP_DIR/auth.json"
kubectl -n "$NAMESPACE" exec statefulset/chorus-postgresql -- pg_dump -U chorus -d chorus -Fc > "$BACKUP_DIR/chorus.dump"
```

With `persistence.enabled: true`, also back up the app files. Keep the
database dump, Secret, settings, chart metadata, and app archive together.

```sh
kubectl -n "$NAMESPACE" exec deployment/chorus -- tar -C /app/data -cf - . > "$BACKUP_DIR/app-data.tar"
```

### Restore into another namespace

Use a new namespace. The original installation can keep running. Leave Ingress off and use an internal ClusterIP Service until you retire
the original or give the restored release its own address. The restore uses
a local port forward for sign-in. Before restoring an installation with
production integrations or scheduled jobs, use a cluster or network policy
that prevents the restored Pods from reaching external systems. In a shared
cluster, use a network policy to keep other workloads from reaching the restore.
Keep the test isolated until you are ready to move traffic and integrations.
In a fresh Bash shell, set `CHART` to the chart address from
[Install](#install), `BACKUP_DIR` to the directory holding the backup, and
`CHART_VERSION` to the version in the backup's `chart.yaml`. Enable
`set -o pipefail` before running the restore. The commands use `jq` to copy the Secret's type
and data without the original namespace or Helm ownership metadata.

```sh
RESTORE_NAMESPACE=chorus-restore
kubectl create namespace "$RESTORE_NAMESPACE"
```

If the saved settings refer to other Secrets, create them with the same
names in the restore namespace now. This includes image pull and super admin
Secrets if you set them.

The restored copy must not connect to Slack while the original runs, because
both would take messages from each other. In the `chorus-values.yaml` of the
backup, set `EXTERNAL_COMMS_SLACK_ENABLED` to `"false"` under `extraEnv`. Add
the entry if it is missing: it also turns off a connection that was set up in
Settings.

If the original uses your own Redis (`externalRedis.existingSecret`), give the
restored copy a Redis of its own. Put the address of another Redis into the
Secret of that name in the restore namespace. With the same Redis, both
installations exchange live updates. And if the restored copy cannot reach
that Redis, for example because of a network policy, it waits for Redis and
never starts.

```sh
jq '{apiVersion:"v1", kind:"Secret", metadata:{name:"chorus-restored-auth"}, type, data}' "$BACKUP_DIR/auth.json" | kubectl -n "$RESTORE_NAMESPACE" create -f -
helm install chorus "$CHART" --version "$CHART_VERSION" -n "$RESTORE_NAMESPACE" -f "$BACKUP_DIR/chorus-values.yaml" \
  --set auth.existingSecret=chorus-restored-auth --set ingress.enabled=false --set service.type=ClusterIP \
  --set-string publicUrl=http://localhost:8637 --set cookieSecure=false --wait --timeout 10m
```

Chorus creates tables on its first start. Stop it before replacing the
database. These commands address only the restored release.

```sh
kubectl -n "$RESTORE_NAMESPACE" scale deployment/chorus --replicas=0
kubectl -n "$RESTORE_NAMESPACE" wait --for=delete pod \
  -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus --timeout=5m
kubectl -n "$RESTORE_NAMESPACE" exec statefulset/chorus-postgresql -- dropdb -U chorus --force chorus
kubectl -n "$RESTORE_NAMESPACE" exec statefulset/chorus-postgresql -- createdb -U chorus chorus
kubectl -n "$RESTORE_NAMESPACE" exec -i statefulset/chorus-postgresql -- pg_restore -U chorus -d chorus --exit-on-error < "$BACKUP_DIR/chorus.dump"
```

If you took an app data backup, use a temporary Pod to write the files to
the restored claim while Chorus is stopped. A fresh claim may contain files
from the first start. The command clears that claim before unpacking the
backup. The Pod runs with the user and group of Chorus, 1000 by default. If you
changed `nonRoot.user` or `nonRoot.group`, use your numbers here too.

If the command reports `Permission denied`, the claim holds files that root
wrote, and the storage ignores the group. This can happen with a chart version
before 0.3.0. Then run this Pod as root: remove `runAsNonRoot: true`, and set
`runAsUser`, `runAsGroup` and `fsGroup` to 0. A namespace that enforces
"restricted" refuses such a Pod.

```sh
kubectl -n "$RESTORE_NAMESPACE" create -f - <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: chorus-restore-files
spec:
  restartPolicy: Never
  securityContext:
    runAsNonRoot: true
    runAsUser: 1000
    runAsGroup: 1000
    fsGroup: 1000
    seccompProfile:
      type: RuntimeDefault
  containers:
    - name: restore
      image: postgres:17-alpine
      securityContext:
        allowPrivilegeEscalation: false
        capabilities:
          drop: [ALL]
      command: [sleep, "3600"]
      volumeMounts:
        - name: app-data
          mountPath: /restore
  volumes:
    - name: app-data
      persistentVolumeClaim:
        claimName: chorus-app-data
YAML
kubectl -n "$RESTORE_NAMESPACE" wait --for=condition=Ready pod/chorus-restore-files --timeout=5m
kubectl -n "$RESTORE_NAMESPACE" exec -i chorus-restore-files -- sh -ec 'find /restore -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +; tar -xf - -C /restore' < "$BACKUP_DIR/app-data.tar"
kubectl -n "$RESTORE_NAMESPACE" delete pod chorus-restore-files
```

Start Chorus again. Stop the original port forward if it is still using port
8637, then open a port forward to the restored release.

```sh
kubectl -n "$RESTORE_NAMESPACE" scale deployment/chorus --replicas=1
kubectl -n "$RESTORE_NAMESPACE" rollout status deployment/chorus --timeout=10m
kubectl -n "$RESTORE_NAMESPACE" port-forward svc/chorus 8637:http
```

Open <http://localhost:8637> in a private browser window. Sign in with the old
password and look for the project you created before the backup. If you
restored app data, check that the expected files are present. Save the
restore overrides in a values file before upgrading this release so it
keeps using the restored Secret, internal Service, and its own address.

## Build on the chart

### Use it as a dependency

Use this approach to keep your own objects and take new Chorus chart
versions by updating a dependency. Make a small chart named `my-chorus`.
Dependency settings go under `chorus:`. This example changes the sign-in
email and adds a ConfigMap owned by your chart.

```sh
mkdir -p my-chorus/templates
cat > my-chorus/Chart.yaml <<YAML
apiVersion: v2
name: my-chorus
version: 0.1.0
dependencies:
  - name: chorus
    version: "$CHART_VERSION"
    repository: "${CHART%/*}"
YAML
cat > my-chorus/values.yaml <<'YAML'
chorus:
  auth:
    defaultUser: owner@example.com
YAML
cat > my-chorus/templates/local-config.yaml <<'YAML'
apiVersion: v1
kind: ConfigMap
metadata:
  name: chorus-local-config
data:
  owner: platform-team
YAML
helm dependency update my-chorus
helm install chorus my-chorus -n chorus-wrapper --create-namespace -f my-chorus/values.yaml --wait --timeout 10m
kubectl -n chorus-wrapper get configmap chorus-local-config
kubectl -n chorus-wrapper get secret chorus-auth -o jsonpath='{.data.default-password}' | base64 -d
```

The dependency's install notes may be hidden, so read its password with the
command above. For a new version, read its changelog, back up your release,
edit the dependency version in `my-chorus/Chart.yaml`, then run these
commands. Keep `Chart.lock` with your chart.

```sh
helm dependency update my-chorus
helm upgrade chorus my-chorus -n chorus-wrapper -f my-chorus/values.yaml --wait --timeout 10m
```

### Copy the chart

Use a copy when you need to edit the templates themselves. Run this from a
directory without a `chorus` or `chorus-custom` subdirectory. Rename the
chart directory and the `name` in `Chart.yaml`. Keep a copy of the
[repository license](../LICENSE.txt) with the chart. Pick your own chart
version when you release modifications. Bring changes from
later chart versions into your copy by hand.

```sh
helm pull "$CHART" --version "$CHART_VERSION" --untar
mv chorus chorus-custom
sed 's/^name: chorus$/name: chorus-custom/' chorus-custom/Chart.yaml > chorus-custom/Chart.yaml.new
mv chorus-custom/Chart.yaml.new chorus-custom/Chart.yaml
helm install chorus chorus-custom -n chorus-copy --create-namespace -f chorus-values.yaml --wait --timeout 10m
```

## Common problems

| Problem | What to check |
| --- | --- |
| Helm cannot download the chart | The package may still be private. If you have access, sign in to the registry. If a public package is refused, remove any stale Helm login with the command below and retry. |
| PostgreSQL waits for storage | Check the claim status and namespace events. Check for a working provisioner and a default StorageClass, or use an available class in your settings. |
| Chorus takes minutes to start | Wait for the first database setup and migrations. Check the Chorus logs and Pod status if it is still starting after several minutes. |
| The browser forgets your sign-in | Open the URL configured in `publicUrl` or inferred from Ingress. Use HTTPS with Secure cookies. For the local HTTP port forward, leave Ingress off and use the local URL and non-Secure cookies. |
| Settings disappear after an upgrade | Pass the same values file with `-f` at every upgrade. Check whether the new version changed any setting names. |
| Install says the password Secret is missing | Check the Secret's name, namespace and required keys. If the database claim already exists, restore its original database password before starting Chorus. |
| Argo CD keeps regenerating credentials | Create an Opaque Secret with the keys required by your settings and set `auth.existingSecret`. Argo CD renders templates without reading the live generated Secret. |
| The cluster refuses the containers, or a part does not start after a change of the user settings | See [A part does not start](#a-part-does-not-start). With the default settings, the chart meets the "restricted" level of Kubernetes. |
| OpenPencil or Slack is missing in Settings, and the log says nothing about it | Chorus runs the upstream image, or you are not signed in as an admin of a workspace with local accounts. See [Connect OpenPencil and Slack](#connect-openpencil-and-slack). |
| `Chorus does not trust the OpenPencil server's certificate` | Add the authority of the OpenPencil server to `caCertificates`. See [Private certificate authority](#private-certificate-authority). |
| A copy restarts with `OOMKilled` while it draws a design | Raise the memory limit, or draw one design at a time. See [OpenPencil](#openpencil). |
| No copy connects to Slack after a machine was lost | Check whether PostgreSQL still holds the lost copy's lock. See [Slack with several copies](#slack-with-several-copies). |

```sh
helm registry logout ghcr.io
kubectl -n "$NAMESPACE" get pvc,pods
kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp
kubectl -n "$NAMESPACE" logs deployment/chorus
```

## Version numbers

| Change | Before 1.0.0 | From 1.0.0 |
| --- | --- | --- |
| A user must take action, or a setting is renamed or removed | 0.**x**.0 | **x**.0.0 |
| New setting or feature, or a new default Chorus version | 0.**x**.0 | 1.**x**.0 |
| Correction only | 0.1.**x** | 1.0.**x** |

`version` is the chart version used with `--version`. `appVersion` is the
Chorus version that the chart installs by default. Each chart version bump
has an entry in the [chart changelog](../deploy/helm/chorus/CHANGELOG.md).
