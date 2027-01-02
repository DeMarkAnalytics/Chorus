# 在 Kubernetes 上运行 Chorus

[English](KUBERNETES.md) · [Docker Compose 自托管指南](SELF_HOST.zh.md)

如果本指南与英文版有出入，以英文版为准。

## 开始之前

使用 Helm 3 或 4，以及 Kubernetes 1.35–1.37。让 `kubectl` 指向目标集群。
默认安装运行一个 Chorus 实例和 PostgreSQL 17。使用内置数据库或持久化应用数据时，
集群还需要存储卷供应器和 StorageClass。从 Chart 0.3.0 起，所有组成部分都以普通用户身份运行，
不带额外权限，因此 Chart 也能安装到安全规则严格的集群。参见[不以 root 权限运行](#不以-root-权限运行)。

<!-- Chart 安装的对象发生变化时，请更新此图。 -->
```mermaid
flowchart BT
  subgraph outside["集群外部，由用户自行准备"]
    browser["浏览器<br/>用户"]
    agents["Agent 机器"]
  end
  subgraph cluster["Kubernetes 集群"]
    subgraph release["由 Chart 安装"]
      ingress["访问地址<br/>（Ingress）"]
      service["Service<br/>端口 8637"]
      chorus["Chorus<br/>一个实例"]
      files[("/app/data<br/>存储卷")]
      secret["保存密码的<br/>Secret"]
      postgres["PostgreSQL<br/>一个实例"]
      redis["Redis"]
      data[("数据库<br/>存储卷")]
    end
  end
  outside -.->|"HTTP 或 HTTPS"| ingress
  outside -->|"端口转发"| service
  ingress -.-> service
  service --> chorus
  secret --> postgres
  chorus -->|"端口 5432"| postgres
  chorus -.->|"端口 6379"| redis
  secret -.-> redis
  chorus -.-> files
  secret --> chorus
  postgres --> data
  classDef optional stroke-dasharray: 5 5
  class ingress,files,redis optional
```

从下往上看这张图。Chart 默认安装一个 Chorus 实例和一个内置 PostgreSQL 实例。
数据库将数据保存在存储卷中。Chorus 和数据库都从同一个 Secret 读取密码。
浏览器用户和 agent 机器从集群外连接。这两者都需要自行准备。

实线表示默认安装的连接。打开对应设置后，才会用到虚线标出的部分：
访问地址（`ingress.enabled`）、`/app/data` 的持久卷（`persistence.enabled`）和内置 Redis（`redis.enabled`）。
没有这个卷时，替换 Chorus Pod 会丢失 `/app/data` 中的文件。默认通过端口转发访问 Chorus。
设置 `auth.existingSecret` 后，Chart 使用你提供的 Secret，并跳过 Secret 的创建。

第二张图展示规模更大的部署：两个 Chorus 实例、内置 Redis、你自己的 PostgreSQL，以及使用 HTTPS 的访问地址。

<!-- Chart 安装的对象发生变化时，请更新此图。 -->
```mermaid
flowchart BT
  subgraph outside["集群外部，由用户自行准备"]
    browser["浏览器<br/>用户"]
    agents["Agent 机器"]
  end
  subgraph cluster["Kubernetes 集群"]
    own["你提供的 Secret<br/>保存数据库地址"]
    subgraph release["由 Chart 安装"]
      ingress["访问地址<br/>（Ingress）"]
      service["Service<br/>端口 8637"]
      secret["保存密码的<br/>Secret"]
      subgraph copies["多个 Chorus 实例"]
        chorus1["Chorus<br/>实例 1"]
        chorus2["Chorus<br/>实例 2"]
      end
      redis["Redis<br/>实时更新"]
    end
  end
  database[("你自己的 PostgreSQL<br/>集群内外均可")]
  outside -->|"HTTPS"| ingress
  ingress --> service
  service --> copies
  own --> copies
  secret --> copies
  secret --> redis
  copies -->|"端口 6379"| redis
  copies --> database
```

这张图同样从下往上看。它使用 `replicaCount: 2`、`redis.enabled: true`、`postgresql.enabled: false` 和 `externalDatabase.existingSecret`，
以及 `ingress.enabled: true`、`ingress.host` 和 `ingress.tlsSecretName`。
浏览器用户和 agent 机器通过 HTTPS 从集群外连接。这两者都需要自行准备，数据库也不由 Chart 安装。
所有实例共用同一个 Service、同一个保存密码的 Secret、同一个 Redis 和同一个数据库，并从你提供的 Secret 读取数据库地址。
Redis 在各实例之间传递实时更新，并保存所有实例共用的登录限流状态。访问地址使用的 TLS Secret 也由你提供，图中没有画出。

本例没有为 `/app/data` 配置持久卷，因此每个实例各自在其中保存临时文件。
需要让所有实例共享文件时，参见[运行多个 Chorus 实例](#运行多个-chorus-实例)。

也可以使用自己的 Redis：保持 `redis.enabled` 关闭，并设置 `externalRedis.existingSecret`。
这样 Chart 不安装 Redis，Chorus 从你提供的 Secret 读取 Redis 地址。

## 安装

在只有自己能访问的工作目录中，用 Bash 运行示例。如果命令执行失败，请先解决错误再继续。
将配置保存在 `chorus-values.yaml` 中，每次安装或升级时都通过 `-f` 指定该文件。
示例使用同名的 Helm release `chorus` 和专用命名空间。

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

保持 `persistence.enabled` 开启，以保留 Chorus 写入 `/app/data` 的文件。
即使关闭应用数据存储，内置 PostgreSQL 仍需要数据库卷。

## 首次登录

在私有终端中读取密码，避免将其写入日志或聊天消息。如果设置了 `auth.existingSecret`，
请用该名称替换 `chorus-auth`。

```sh
kubectl -n "$NAMESPACE" get secret chorus-auth -o jsonpath='{.data.default-password}' | base64 -d
kubectl -n "$NAMESPACE" port-forward svc/chorus 8637:http
```

保持端口转发运行，然后打开 <http://localhost:8637>。
用 `auth.defaultUser` 中的邮箱和刚读取的密码登录。
如果你打算演练恢复，现在就创建一个项目，并记下项目名。
用完后按 Ctrl+C 停止端口转发。

## 常用设置

把需要的设置加入 `chorus-values.yaml`。每个顶层键只写一次，把已有的设置合并到同一键下。
完整设置表见 [Chart README](../deploy/helm/chorus/README.md)。
也可以用 Helm 查看当前 Chart 版本的默认值。

```sh
helm show values "$CHART" --version "$CHART_VERSION"
```

### 使用 HTTPS 访问地址

将 DNS 名称指向 Ingress 控制器。在 release 的命名空间中创建名为 `chorus-tls` 的 TLS Secret，
并为该域名提供证书。请替换为实际的控制器类、域名和 Secret 名称。

```yaml
ingress:
  enabled: true
  className: nginx
  host: chorus.example.com
  tlsSecretName: chorus-tls
```

Chorus 使用生成的 HTTPS 地址处理登录。如果 HTTPS 在其他位置终止，或者用户使用不同的地址，
请将 `publicUrl` 设为用户实际打开的地址，包括 `https://`。
默认根据该地址设置 cookie 的 Secure 标记，也可以用 `cookieSecure` 覆盖。

### 存储类

安装前选好 StorageClass。用集群中已有的类替换 `standard`。
数据库 PVC 的大小和存储类在安装时确定。应用数据 PVC 也会保留原有存储类，
只有该类支持卷扩容时才能增大容量。

```yaml
postgresql:
  persistence:
    storageClass: standard
persistence:
  enabled: true
  storageClass: standard
```

### 使用自己的 Secret

先创建命名空间，再创建 Secret。下例中的 `private/` 包含三个文件，文件末尾不要加换行。
PostgreSQL 密码只用英文字母和数字，这样可以原样插入数据库 URL。会话密钥应使用足够长的随机值。
对于已有安装，沿用原有数据库密码和会话密钥。单独修改 Kubernetes Secret 不会更改数据库密码。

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

### 外部 PostgreSQL

从本节到[运行多个 Chorus 实例](#运行多个-chorus-实例)一节的配置都需要 0.2.0 或更高版本的 Chart，旧版 Chart 会忽略这些配置且不报错。
安装或升级前，先在 release 命名空间中创建 Secret。
将完整地址写入 `private/database-url`，文件末尾不要加换行。加密连接请使用
`postgresql://user:password@postgres.example.com:5432/chorus?sslmode=require&sslaccept=strict`。
两个参数都要保留：使用 `sslmode=verify-full` 时，启动阶段的数据库迁移不会校验证书，还可能退回到未加密的连接。
运行中的 Chorus 在两种写法下都会校验证书。它的日志可能显示安全警告并建议使用其他设置。请保持此处的地址写法，因为那些设置都会削弱其中一处校验。
对凭据中的保留字符做百分号编码。使用直连或会话模式的连接池。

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

按照[升级](#升级)一节应用配置。切换已有安装前，请先备份并准备好外部数据库。
切换连接会保留内置数据库的 PVC 和凭据。Chart 不会在数据库之间复制数据，需由管理员在切换前自行将数据恢复到外部数据库。
要恢复使用内置数据库，将 `postgresql.enabled` 设为 `true`，移除 `externalDatabase` 配置，
然后在原命名空间中升级原 release。内置数据库保留的是切换前的数据。
如果需要保留外部数据库中的变更，请在切回前迁移这些数据。
请通过修改配置来切换，不要使用 `helm rollback`，它可能会从 Secret 中移除所保留数据库的密码。

不论切换方向，都要检查 `/api/health`。即使数据库迁移成功，运行中的 Chorus 仍可能连接失败。
使用[首次登录](#首次登录)一节的端口转发时，下列请求应返回 HTTP 200，且响应包含
`"database":"connected"`。

```sh
curl --fail --silent --show-error http://localhost:8637/api/health
```

### Redis

选择一种 Redis 来源。下列配置会启用内置 Redis。

```yaml
redis:
  enabled: true
```

内置 Redis 将实时更新和登录限流状态放在内存中，无需持久卷。Helm 会向现有的
`chorus-auth` Secret 添加自动生成的 `redis-password`。如果设置了 `auth.existingSecret`，
请在升级前自行添加此键，密码使用随机字母和数字。

使用外部 Redis 时，保持 `redis.enabled: false`，将完整地址写入 `private/redis-url`，
文件末尾不要加换行。加密连接可用 `rediss://:password@redis.example.com:6379`。
如果 Redis 服务要求用户名，请在地址中填写。对凭据中的保留字符做百分号编码。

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

### 私有证书颁发机构

如果数据库、Redis 或 OpenPencil 服务器使用私有 CA，请准备包含受信任 CA 证书的 PEM 文件。
连接地址必须与服务器证书匹配。Secret 中只放 CA 证书，私钥由颁发机构保管。

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-ca \
  --from-file=ca.crt=private/ca.crt
```

```yaml
caCertificates:
  existingSecret: chorus-ca
  key: ca.crt
```

运行中的 Chorus 和 Redis 启动检查除公共 CA 外还信任此证书包，而数据库迁移只信任此证书包。
因此，如果 Redis 或 OpenPencil 使用私有 CA，请把外部数据库的 CA 证书也加入同一文件，即使它是公共 CA。按上例在连接地址中启用 TLS。
修改所引用的 Secret 后，重启 Chorus，使其读取更新后的环境变量或证书包。
如果修改了内置 Redis 的 `redis-password`，请先重启 `deployment/chorus-redis`。

```sh
kubectl -n "$NAMESPACE" rollout restart deployment/chorus
kubectl -n "$NAMESPACE" rollout status deployment/chorus --timeout=10m
```

### 运行多个 Chorus 实例

将 `replicaCount` 设为大于 1 的值，并启用内置或外部 Redis。如果无需保留
`/app/data` 的文件，保持 `persistence.enabled: false`。
需要共享应用数据时，选择支持 `ReadWriteMany` 的 StorageClass，
并设置 `persistence.accessMode: ReadWriteMany`。

```yaml
replicaCount: 2
redis:
  enabled: true
persistence:
  enabled: false
```

运行多个实例时，升级会先启动新实例，再停止旧实例，因此 Chorus 始终可以访问。
条件允许时，Kubernetes 会把各实例分布到不同的机器上。升级期间，旧实例会在已更新的数据库上短暂运行，
少数操作可能失败。请为每个实例预留约 10 个数据库连接，升级期间再多预留一个实例的连接数。
只有一个实例时，升级会先停止 Chorus，再启动新版本。

实例数量固定，只有修改配置才会改变，Chart 不提供自动扩缩容。内置 PostgreSQL 和 Redis
始终各运行一个实例。如果它们需要在机器故障时保持可用，请使用外部服务。

如需恢复为单个实例，将 `replicaCount` 设为 `1` 并升级。密码和数据保持不变，Chorus 会短暂不可用。

已有的 `ReadWriteOnce` PVC 无法就地更改访问模式。切换到共享存储时，先暂停写入并备份应用文件，
再用 `replicaCount: 0` 升级，等待 Chorus Pod 全部停止。验证备份后，只删除应用数据 PVC
（本例为 `chorus-app-data`），保留数据库 PVC。配置共享的 StorageClass 和访问模式后再次升级，
继续保持 `replicaCount: 0`，并去掉 `--wait`，因为有些存储要等第一个 Pod 出现才会就绪。然后参照[备份与恢复](#备份与恢复)使用临时 Pod 恢复应用文件。
最后将 `replicaCount` 设为所需值，再次升级。

### 部分实例收不到实时更新

启动时 Redis 不可用的话，新的 Chorus Pod 会停在 `wait-for-redis` 初始化容器。
用 `kubectl get pods` 找到 Pod 名称，将 `POD` 设为要检查的实例，然后查看该容器的日志。
若日志显示错误，请检查连接地址、凭据和证书包。

```sh
kubectl -n "$NAMESPACE" get pods -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus
kubectl -n "$NAMESPACE" logs "$POD" -c wait-for-redis
kubectl -n "$NAMESPACE" logs "$POD" -c chorus
```

如果 Chorus 日志中出现 `Redis connect failed`，
或持续出现 `Redis error`，请先恢复 Redis 连接，再替换受影响的 Pod。
如果在 Redis 中断期间只有容器重启，也会出现这种情况，因为此时 Kubernetes 不会重新执行启动检查。
`Redis error` 日志行可能包含 Redis 密码，分享日志前请将其删除。

```sh
kubectl -n "$NAMESPACE" delete pod "$POD"
```

健康检查端点检查的是数据库，不会反映此问题。要验证实时更新，将 `POD_A` 和 `POD_B`
设为两个实例的 Pod 名称，并在两个终端中分别打开端口转发。

```sh
kubectl -n "$NAMESPACE" port-forward "pod/$POD_A" 8637:http
kubectl -n "$NAMESPACE" port-forward "pod/$POD_B" 8638:http
```

在 <http://localhost:8637> 和 <http://localhost:8638> 登录并打开同一个项目。
在一个窗口中创建一个想法，它应当无需刷新就出现在另一个窗口中。再从另一个方向重复一次。
实例启动后的几秒内，其他实例可能收不到它发出的实时更新，因此请先重试，再排查故障。

### 不以 root 权限运行

从 Chart 0.3.0 起，Chorus、内置 PostgreSQL 和内置 Redis 都以普通用户身份运行，不带任何额外权限。
每个容器的文件系统都是只读的，只有数据目录和几个临时目录可写。无需为此做任何配置。

默认安装符合 Kubernetes 的
["restricted" 级别](https://kubernetes.io/docs/concepts/security/pod-security-standards/#restricted)。
如果要使用强制执行此级别的命名空间，请在安装前创建命名空间并打上标签：

```sh
kubectl create namespace "$NAMESPACE"
kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce=restricted
```

每个组成部分都有自己的配置。下例是默认值。

| 组成部分 | 配置 | 默认用户和用户组 |
| --- | --- | --- |
| Chorus 及其 Redis 启动检查 | `nonRoot` | 1000 和 1000 |
| PostgreSQL | `postgresql.nonRoot` | `auto` |
| Redis | `redis.nonRoot` | 999 和 1000 |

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

- **`enabled: false`** 关闭该部分的保护。此时 Chart 不为它设置任何安全配置，由镜像决定运行用户。
  对 Chorus 和 PostgreSQL 而言，这与 0.3.0 之前的 Chart 相同。对内置 Redis 和 Redis 启动检查而言，
  保护比以前更弱：0.3.0 之前的 Chart 始终以用户 999 和 1000 运行它们，不带额外权限。
  现在设置 `redis.nonRoot.enabled: false` 后，Redis 以 root 身份运行；设置 `nonRoot.enabled: false` 后，
  启动检查以 root 身份运行。自己的镜像需要 root 时使用此项。之后可以再次开启或关闭保护，数据不会丢失。
  如果 PostgreSQL 使用了自定义的用户编号，请先阅读[数据库用户与数据绑定](#数据库用户与数据绑定)：
  保护关闭期间，镜像会把数据交给它自己的用户。
  强制执行 "restricted" 的命名空间会拒绝未受保护的部分。
- **`user` 和 `group`** 是数字。Kubernetes 还会把该部分的存储卷交给这个用户组。
  因此属于 root 的存储卷仍然可用，例如新的云盘或旧版安装留下的存储卷。
  只有在集群自行分配编号时才留空，例如 OpenShift。此情形未经测试。
  在其他集群上，没有用户编号的 Pod 无法启动；没有用户组编号时，存储卷不会交给任何用户组。
- **`auto`** 仅适用于 PostgreSQL。镜像名称包含 `alpine` 时为 70，否则为 999。
  这是官方 `postgres` 镜像两种版本各自的用户。
- **`readOnlyFilesystem: false`** 允许该部分写入整个文件系统。

文件系统只读时，Chorus 可以写入 `/app/data`、`/tmp` 和 `/app/.next/cache`，
PostgreSQL 可以写入数据目录、`/tmp` 和 `/var/run/postgresql`。Redis 不保存任何内容，也无处可写：
Chart 在其镜像的工作目录 `/data` 上挂载了一个只读的空目录。
与所有容器一样，各部分还可以写入保存在内存中的 `/dev/shm` 和 `/dev/mqueue`，
以及文件 `/dev/termination-log`，Kubernetes 从中读取容器的最后一条消息。
替换 Pod 后，只保留数据库，以及启用 `persistence.enabled` 时的 `/app/data`。

#### 数据库用户与数据绑定

PostgreSQL 只有在其运行用户拥有现有数据时才会启动。在新的空存储卷上，几乎任何编号都可以。
首次启动后，编号必须保持不变。因此请在首次安装前确定 `postgresql.nonRoot.user`。

名称中不含 `alpine` 的 Alpine 版 `postgres` 镜像需要设置 `user: 70` 和 `group: 70`，
因为 `auto` 会为它选择 999。这包括复制到自己镜像仓库的镜像，以及只用摘要、不带标签引用的官方镜像
（`postgres@sha256:…`）。

之后更改编号，或修复错误的编号：

1. 设置 `postgresql.nonRoot.enabled: false` 并升级。镜像的启动脚本会以 root 身份运行，
   并把全部数据交给镜像自带的用户：Alpine 为 70，Debian 为 999。
   强制执行 "restricted" 的命名空间会拒绝此 Pod，请暂时移除该规则：
   `kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce-`
2. 等待数据库就绪。
3. 重新设置 `enabled: true`，使用 `auto` 或镜像自带的用户，然后升级。之后恢复标签。

如果数据已经属于用户 70 或 999，只需设置该编号。如果要改用自己的编号，需要在存储侧移交数据。

编号错误后，Kubernetes 不一定会自动替换出错的数据库 Pod（参见
[强制回滚](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#forced-rollback)）。
更正配置并升级。如果旧 Pod 仍在，请删除它。数据保留在存储卷上。

```sh
kubectl -n "$NAMESPACE" delete pod chorus-postgresql-0
```

#### 某个部分无法启动

| 现象 | 处理方法 |
| --- | --- |
| 没有任何 Pod，但 Helm 显示 "deployed" | 命名空间拒绝了 Pod。事件中有原因：`kubectl -n "$NAMESPACE" get events --field-selector reason=FailedCreate`。在强制执行 "restricted" 的命名空间中关闭保护时会出现这种情况。 |
| 更改编号、镜像或镜像名称后，数据库日志中出现 `wrong ownership` 或 `Permission denied` | 运行用户不拥有现有数据。按[数据库用户与数据绑定](#数据库用户与数据绑定)处理。 |
| 全新安装时出现 `Permission denied` | 存储忽略了 Kubernetes 设置的用户组，部分网络存储会这样。请在存储侧把目录交给该用户，或关闭该部分的保护。 |

#### 从以 root 运行的版本升级之前

0.3.0 之前的 Chart 由 Chorus 和 PostgreSQL 的镜像决定运行用户，因此 Chorus 以 root 身份运行。普通的 `helm upgrade`
即可完成切换，并保留数据库、密码和登录会话。升级前请检查：

- **自己的镜像需要 root：** 关闭该部分的保护。
- **名称中不含 `alpine` 的 Alpine 版 `postgres` 镜像**（复制到自己镜像仓库的镜像，或只用摘要、不带标签引用的镜像）：
  将 `postgresql.nonRoot.user` 和 `postgresql.nonRoot.group` 设为 70。
- **保留的 `/app/data` 存储卷位于忽略用户组的存储上**（部分网络存储会这样）：新用户无法修改 root 写入的文件。
  请先在存储侧把这些文件交给用户 1000，或关闭 Chorus 的保护。
- **数据库很大：** 首次启动耗时更长，因为 Kubernetes 要更改一次每个文件的用户组。
- **不要使用 `--reuse-values`。** 它会忽略新的默认配置，Chart 会在更改任何内容之前停止并给出提示。
  请用 `-f` 传入配置文件，或使用 `--reset-then-reuse-values`。

### 镜像和资源

需要使用其他镜像时，请明确指定镜像标签。下例使用 Chart 自带的 Chorus 版本。
如果使用私有镜像仓库，还需设置 `imagePullSecrets`，列出 release 命名空间中的拉取凭据 Secret 名称。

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

可以通过 `postgresql.resources` 单独设置 PostgreSQL 的资源。
请根据实际负载选择资源请求和限制。

### 连接 OpenPencil 和 Slack

[OpenPencil](CONNECT_OPENPENCIL.md) 用于把设计链接到提案。
[Slack](CONNECT_SLACK.md) 让 agent 发送消息并接收回复。这两份指南（英文）说明如何准备对方的服务以及如何使用。
本节只说明在 Kubernetes 上的不同之处：镜像、Secret、证书、内存和多个实例。可以只连接其中一个，也可以两个都连接。
如果尚未安装 Chorus，请先[安装](#安装)。本节会修改这个安装。

两者都需要以下两项：

- **用本仓库构建的镜像。** Chart 默认安装上游镜像。上游镜像不包含这两项集成，并且会忽略相关设置，没有任何提示。
- **使用本地账号的工作空间。** 只有这种工作空间的管理员才能打开 OpenPencil，以及把人员关联到 Slack。
  `auth.defaultUser` 的账号不属于这种账号，它的工作空间也无法转换。

#### 构建并使用镜像

我们不发布本仓库的镜像，因此请自行构建，并保存在自己的镜像仓库中。需要 `git`、`docker`、`jq` 和 `openssl`。
请继续使用安装时的 shell，并获取本仓库的文件：

```sh
(umask 022 && git clone --depth 1 https://github.com/DeMarkAnalytics/Chorus.git ../Chorus)
```

安装时设置了 `umask 077`，因此这里需要 `umask 022`，否则 Chorus 无法读取镜像中自己的文件。
如果以前是在那种设置下克隆的，请重新克隆。

将 `CHECKOUT` 设为本仓库的检出目录，
并使用自己的镜像仓库和账号。将账号密码写入 `private/registry-password`。
如果集群使用其他处理器，请替换 `linux/amd64`，例如改为 `linux/arm64`。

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

在 release 所在的命名空间中创建拉取镜像用的 Secret。请使用只读账号，并将它的密码写入 `private/registry-pull-password`。

```sh
PULL_USER=chorus-pull
jq -n --arg registry "$REGISTRY" --arg user "$PULL_USER" --rawfile password private/registry-pull-password \
  '{auths: {($registry): {username: $user, password: ($password | rtrimstr("\n"))}}}' |
  kubectl -n "$NAMESPACE" create secret generic chorus-registry \
    --type=kubernetes.io/dockerconfigjson --from-file=.dockerconfigjson=/dev/stdin
```

使用本地账号的工作空间由超级管理员创建。将密码写入 `private/super-admin-password`，最多 72 字节。
Chorus 只保存它的哈希：

```sh
umask 077
docker run --rm -i --network none httpd:2.4-alpine htpasswd -niBC 12 '' \
  < private/super-admin-password | tr -d ':\n' > private/super-admin-password-hash
kubectl -n "$NAMESPACE" create secret generic chorus-super-admin \
  --from-file=super-admin-password-hash=private/super-admin-password-hash
```

请现在[备份](#备份)，然后再修改 `chorus-values.yaml`。新镜像启动时会修改数据库，
上游镜像无法撤销这些修改。要回到上游镜像，需要恢复这份备份。

将以下内容加入 `chorus-values.yaml`，镜像仓库和标签使用构建命令最后输出的值：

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

然后[升级](#升级)。以后要更新 Chorus 时，请先备份，再用 `(umask 022 && git -C ../Chorus pull)` 更新检出目录，重新运行构建命令，并用新的 `tag` 升级。
只更换 Chart 版本不会更换你的镜像。

#### 创建使用本地账号的工作空间

1. 打开 `/login/admin`，以超级管理员身份登录。
2. 创建公司，选择**本地用户名和密码**，并填写第一位管理员。
3. 复制邀请链接，打开它并设置密码。
4. 在普通登录页面用新账号登录。

新的工作空间是空的。默认工作空间中的项目、agent 和密钥留在原处，不会移动。
详细说明见[本地工作空间账号](WORKSPACE_LOCAL_USERS.md)（英文）。

#### 创建 Secret

将所有密钥和令牌放在同一个 Secret 中。`private/integrations` 中的每个文件对应其中的一个键。
以下命令创建加密密钥，不会替换已有的文件：

```sh
umask 077
mkdir -p private/integrations
for key in design-credentials-key chorus-secrets-key; do
  [ -s "private/integrations/$key" ] || openssl rand -base64 32 | tr -d '\n' > "private/integrations/$key"
done
```

连接 Slack 时，还要加入 Slack 应用的两个令牌。命令会提示输入，并且不显示输入的内容：

```sh
for name in slack-bot-token slack-app-token; do
  read -rsp "$name: " value && printf '%s' "$value" > "private/integrations/$name" && echo
done; unset value
```

然后创建 Secret。修改文件后，再次运行同一条命令。Secret 的内容始终与此文件夹中的文件完全一致，因此请保留此文件夹。
如果文件夹已丢失，请先从备份或 Secret 中写回所有文件。换用新的加密密钥后，已保存的令牌将无法读取。

```sh
kubectl -n "$NAMESPACE" create secret generic chorus-integrations \
  --from-file=private/integrations --dry-run=client -o yaml | kubectl apply -f -
```

| 键 | 用途 |
| --- | --- |
| `design-credentials-key` | 加密人员和 agent 保存的 OpenPencil 令牌 |
| `chorus-secrets-key` | 加密管理员在 **Settings → Integrations** 中保存的令牌。Slack 令牌来自此 Secret 时，Slack 不需要它，但在那里保存的 GitHub 令牌需要它 |
| `slack-bot-token`、`slack-app-token` | Slack 应用的令牌 |

将两个加密密钥与备份一起保存。换用其他密钥后，Chorus 无法读取已保存的令牌。
如果只修改了 Secret，请用[私有证书颁发机构](#私有证书颁发机构)中的命令重启 Chorus。

#### OpenPencil

请先查看 [OpenPencil 的前提条件](CONNECT_OPENPENCIL.md#before-you-start)（英文）。请通过 HTTPS 地址打开 Chorus（用 `publicUrl` 或 Ingress 设置），
并在 OpenPencil 服务器上允许此地址。使用 `localhost` 时，预览可能无法工作。

将以下内容加入 `chorus-values.yaml`，填写自己的 OpenPencil 服务器地址，然后[升级](#升级)：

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

然后以本地账号工作空间管理员的身份登录，并按照
[在 Settings 中启用 OpenPencil](CONNECT_OPENPENCIL.md#2-enable-openpencil-in-settings)（英文）继续操作。
请在那里填写相同的地址。`DESIGN_PLUGIN_OPENPENCIL_BASE_URL` 只确保 Chorus 不使用其他服务器。
管理员和每个 agent 还要各自保存自己的 OpenPencil 令牌。

- **私有证书。** 如果 OpenPencil 服务器或它的存储使用私有 CA，请按照[私有证书颁发机构](#私有证书颁发机构)设置 `caCertificates`。
  不要把 `NODE_EXTRA_CA_CERTS` 写入 `extraEnv`。如果数据库在集群外部并使用 TLS，同一文件中还必须包含数据库的 CA 证书，
  即使它是公共 CA。否则，下次启动时的数据库迁移将不再信任数据库。
- **存储地址。** 如果只允许从某些地址读取设计文件，请添加 `OPENPENCIL_RENDER_STORAGE_ORIGINS`。
- **内存。** Chorus 用单独的进程绘制设计，并会停止超过 1.5 GiB 的进程。每个实例最多同时运行两个。
  在我们的测试中，不绘制设计时，Chorus 空闲时使用 0.3 GiB，在持续负载下使用 0.9 GiB。
  因此 4.5 GiB 的限制可以容纳 Chorus、两个大型绘制进程和一些余量。限制更低时，Kubernetes 可能会在绘制大型设计时停止整个实例。
  如需减少内存，请添加 `OPENPENCIL_RENDER_CONCURRENCY`，值为 `"1"`，并将限制设为 `3Gi`。此限制分别适用于每个实例。

#### Slack

现在有两个工作空间，因此 Chorus 必须知道 Slack 属于哪一个。可以在 `/admin` 下该工作空间页面的地址中找到它的 ID，也可以查询数据库：

```sh
kubectl -n "$NAMESPACE" exec statefulset/chorus-postgresql -- \
  psql -U chorus -d chorus -c 'SELECT uuid, name FROM "Company"'
```

在该工作空间中创建[默认任务](CONNECT_SLACK.md#create-the-default-task)（英文）。
然后将以下内容加入 `chorus-values.yaml`，填写自己的 ID，并[升级](#升级)：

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

Chart 已根据 Chorus 的地址设置 `NEXTAUTH_URL`，因此只要 `publicUrl` 或 Ingress 正确，Slack 消息中的链接就能使用。
Chorus 需要通过 HTTPS 和 WebSocket 访问 Slack。Slack 不会连接到你的集群。
然后在 Settings 中[关联人员](CONNECT_SLACK.md#4-link-people)（英文）。

也可以改为在 Settings 中输入令牌。去掉两个令牌条目和 `EXTERNAL_COMMS_SLACK_ENABLED`，
并添加 `CHORUS_SECRETS_KEY`，从键 `chorus-secrets-key` 读取。保留工作空间 ID。
然后按照[在 Settings 中](CONNECT_SLACK.md#in-settings)（英文）继续操作。

> 我们用虚构的令牌测试了本节，并且没有连接 Slack。因此，设置、Secret 以及从一个实例切换到另一个实例都已试过，
> 但没有试过真实的消息。在 Kubernetes 上，也没有试过在 Settings 中输入令牌，因为 Chorus 会先向 Slack 验证令牌。

#### 同时使用两者

`extraEnv` 是一个列表。如果第二个配置文件也包含 `extraEnv`，它会替换整个列表，因此请将所有条目放在一起：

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

#### 检查是否正常工作

```sh
kubectl -n "$NAMESPACE" logs -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus \
  -c chorus --prefix --tail=-1 | grep -E 'Slack external|Provider configuration|External socket|Connection failed|receive health notifications|OpenPencil'
```

- **Slack：** 一个实例会输出 `External socket ownership acquired`，然后输出 `External socket connected`。
  `Connection failed and will retry` 表示此实例无法访问 Slack，或者 Slack 拒绝了令牌。
  `Slack external communications cannot start` 和 `Provider configuration is invalid` 会指出缺少或错误的设置。
  缺少 `EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY` 时，Slack 仍会启动，启动日志不会提示缺少这项设置，新的私信也没有默认投递目标。
  如果也没有配置有效的运维实体，Chorus 之后尝试发送健康通知时可能会记录
  `Set a valid ops entity or default DM entity to receive health notifications`。
- **OpenPencil：** 按照[测试连接](CONNECT_OPENPENCIL.md#6-test-the-connection)（英文），将设计链接到提案并截取一个画框。
  如果失败，日志中会有类似 `OpenPencil render failed` 的一行，并说明原因。

#### 多个实例与 Slack

只有一个实例连接 Slack。它在数据库中持有一个锁，其他实例每 2 秒尝试获取一次。
下表是我们用两个实例测试时，没有实例持有锁的时间：

| 情况 | 没有实例持有锁的时间 |
| --- | --- |
| 停止已连接的实例 | 约 1 秒（三次测试为 0.6 至 1.2 秒） |
| 升级替换两个实例 | 约 1 秒（两次测试为 0.6 至 1.0 秒） |

在 Linux 上使用 PostgreSQL 17 的三次测试中，已连接实例所在的机器断网后，另一个实例约在 27 秒后自动获得锁。
如果 Chorus 与 PostgreSQL 之间有代理，代理自己的超时设置可能会影响恢复时间。还需留出新实例连接 Slack 的时间。

- **错过的消息。** 重新连接后，Chorus 只会补读 Slack 管理员的私信和它所关注的消息串，之后不会再读取其他私信。
  无论运行多少个实例，都无法完全避免这种情况。只运行一个实例时，中断时间更长：在我们的测试中，停止或只更改设置时为 4 至 5 秒。更换镜像需要更长时间。请在空闲时段升级。
- **每个安装使用一个 Slack 应用。** 锁只在一个数据库内有效。两个安装使用相同的令牌时，会互相抢走消息。

在当前版本中，只运行一个实例时，替换它的新 Pod 也需等待 PostgreSQL 释放旧锁，断网后通常只需等待几十秒。
在使用 Linux 默认 TCP 设置时，旧版 Chorus 可能会让 PostgreSQL 为丢失的实例保留锁约两小时。
如果恢复停滞，请检查哪个实例持有锁，以及它在哪台机器上运行。Kubernetes 可能会在几分钟内仍将丢失的实例显示为 `Running`。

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

如果 `client_addr` 是丢失的机器上那个实例的地址，请结束它的连接。随后另一个实例会接替，在我们的测试中用了 2 秒：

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

使用自己的 PostgreSQL 时，请以 Chorus 的用户身份在那里运行相同的查询。它看到的可能是机器或代理的地址，而不是实例的地址。
如果误结束了正常实例的连接，会有实例自动重新获取锁。

## 升级

先读 [Chart 变更日志](../deploy/helm/chorus/CHANGELOG.md)，再[备份安装](#备份与恢复)。
如果新版本调整了配置项，先完成备份，再更新手头的配置文件。
保留原有的 release 名称、命名空间和邮箱域名。将下例的版本号替换为要安装的已发布版本。

```sh
NEW_VERSION=0.3.0
helm upgrade chorus "$CHART" --version "$NEW_VERSION" -n "$NAMESPACE" -f chorus-values.yaml --wait --timeout 10m
helm history chorus -n "$NAMESPACE"
```

保留备份对应的 `CHART_VERSION` 和全部备份文件，以便恢复。
升级后打开 Chorus，确认可以登录并看到原有项目。

Chart 0.3.0 不再以 root 身份运行 Chorus。从旧版本升级到它之前，请先阅读
[从以 root 运行的版本升级之前](#从以-root-运行的版本升级之前)。

## 回滚

用 `helm history` 查找旧修订号。本示例首次升级前的安装修订号为 1。

0.3.0 之前的 Chart 版本不符合 "restricted" 级别。在强制执行此级别的命名空间中，
回滚到这样的版本后不会启动任何 Pod，因为命名空间会拒绝它们。回滚到这样的版本之前，请先移除标签：

```sh
kubectl label namespace "$NAMESPACE" pod-security.kubernetes.io/enforce-
```

然后回滚：

```sh
helm rollback chorus 1 -n "$NAMESPACE" --wait --timeout 10m
```

Helm 回滚会还原旧版 Kubernetes 配置。数据库和应用文件仍是当前状态。
Chorus 启动时可能执行数据库迁移，Helm 无法撤销这些迁移。
如果数据库已变更，或者旧版应用无法使用当前数据库，请在新命名空间中从备份恢复。

## 备份与恢复

### 备份

本节命令使用内置 PostgreSQL。若使用外部数据库，请按服务提供商的流程备份和恢复，
并在恢复 Chorus 前准备独立的数据库。

备份期间暂停对 Chorus 的写入，使数据库和应用文件对应同一状态。
暂停用户、agent 和自动化任务的写入。将备份目录保存在私有位置。
Secret 包含密码。更改 `nextauth-secret` 会使所有现有会话失效。

示例假设 Chart 生成了 `chorus-auth`。如果使用自己的 Secret，请将 `AUTH_SECRET` 设为实际名称。
另行保存配置需要的其他 Secret，例如镜像拉取凭据、外部服务地址和私有 CA 证书。
这也包括[连接 OpenPencil 和 Slack](#连接-openpencil-和-slack)中的 `chorus-integrations`：没有其中的加密密钥，Chorus 无法读取已保存的令牌。
备份时一并保存配置和已安装的 Chart 版本。如果已经升级，请先把 `CHART_VERSION`
设为 `helm history` 显示的当前安装版本。

```sh
AUTH_SECRET=chorus-auth
BACKUP_DIR=$(mktemp -d ./chorus-backup.XXXXXX)
cp chorus-values.yaml "$BACKUP_DIR/chorus-values.yaml"
helm show chart "$CHART" --version "$CHART_VERSION" > "$BACKUP_DIR/chart.yaml"
kubectl -n "$NAMESPACE" get secret "$AUTH_SECRET" -o json > "$BACKUP_DIR/auth.json"
kubectl -n "$NAMESPACE" exec statefulset/chorus-postgresql -- pg_dump -U chorus -d chorus -Fc > "$BACKUP_DIR/chorus.dump"
```

如果设置了 `persistence.enabled: true`，还要备份应用文件。
将数据库转储、Secret、配置、Chart 元数据和应用文件归档一并保存。

```sh
kubectl -n "$NAMESPACE" exec deployment/chorus -- tar -C /app/data -cf - . > "$BACKUP_DIR/app-data.tar"
```

### 恢复到另一个命名空间

使用新命名空间。恢复期间原安装可以继续运行。停用原安装或为恢复后的 release 设置独立地址之前，请关闭 Ingress，并使用集群内的 ClusterIP Service。
下面通过本地端口转发登录恢复的实例。如果备份的安装启用了生产集成或定时任务，请先使用隔离集群
或网络策略，阻止恢复后的 Pod 访问外部系统。共享集群中的其他工作负载仍可能访问 ClusterIP；
使用网络策略限制它们的访问。切换流量和集成之前，保持演练环境隔离。
如果在新的 Bash 终端中恢复，请将 `CHART` 设为[安装](#安装)一节中的 Chart 地址，
将 `BACKUP_DIR` 设为存放备份的目录，并将 `CHART_VERSION` 设为备份目录中 `chart.yaml` 的版本。
开始恢复前执行 `set -o pipefail`。命令用 `jq` 复制 Secret 的类型和数据，去掉原有命名空间和 Helm 管理元数据。

```sh
RESTORE_NAMESPACE=chorus-restore
kubectl create namespace "$RESTORE_NAMESPACE"
```

如果备份的配置引用了其他 Secret，请先在恢复命名空间中用原名称重建。
例如，重建已配置的镜像拉取凭据和超级管理员 Secret。

原安装运行期间，恢复的实例不能连接 Slack，否则两者会互相抢走消息。请在备份目录中的 `chorus-values.yaml` 里，
将 `extraEnv` 下的 `EXTERNAL_COMMS_SLACK_ENABLED` 设为 `"false"`。如果没有此条目，请添加：它也会关闭在 Settings 中设置的连接。

如果原安装使用自己的 Redis（`externalRedis.existingSecret`），请为恢复的实例准备单独的 Redis：
在恢复命名空间的同名 Secret 中填写另一个 Redis 的地址。如果共用同一个 Redis，两个安装会互相收到实时更新。
如果恢复的实例访问不到该 Redis（例如被网络策略阻止），它会一直等待 Redis，无法启动。

```sh
jq '{apiVersion:"v1", kind:"Secret", metadata:{name:"chorus-restored-auth"}, type, data}' "$BACKUP_DIR/auth.json" | kubectl -n "$RESTORE_NAMESPACE" create -f -
helm install chorus "$CHART" --version "$CHART_VERSION" -n "$RESTORE_NAMESPACE" -f "$BACKUP_DIR/chorus-values.yaml" \
  --set auth.existingSecret=chorus-restored-auth --set ingress.enabled=false --set service.type=ClusterIP \
  --set-string publicUrl=http://localhost:8637 --set cookieSecure=false --wait --timeout 10m
```

Chorus 首次启动时会建表。替换数据库之前，先停止 Chorus。
这些命令只作用于恢复后的 release。

```sh
kubectl -n "$RESTORE_NAMESPACE" scale deployment/chorus --replicas=0
kubectl -n "$RESTORE_NAMESPACE" wait --for=delete pod \
  -l app.kubernetes.io/instance=chorus,app.kubernetes.io/component=chorus --timeout=5m
kubectl -n "$RESTORE_NAMESPACE" exec statefulset/chorus-postgresql -- dropdb -U chorus --force chorus
kubectl -n "$RESTORE_NAMESPACE" exec statefulset/chorus-postgresql -- createdb -U chorus chorus
kubectl -n "$RESTORE_NAMESPACE" exec -i statefulset/chorus-postgresql -- pg_restore -U chorus -d chorus --exit-on-error < "$BACKUP_DIR/chorus.dump"
```

如果备份了应用数据，请在 Chorus 停止时用临时 Pod 将文件写入恢复后的 PVC。
新建的 PVC 中可能有首次启动留下的文件。命令会先清空此 PVC，再解包备份。
此 Pod 使用 Chorus 的用户和用户组运行，默认均为 1000。如果更改过 `nonRoot.user` 或
`nonRoot.group`，这里也要使用相同的编号。

如果命令报告 `Permission denied`，说明 PVC 中有 root 写入的文件，而存储忽略了用户组。
0.3.0 之前的 Chart 版本可能出现这种情况。此时请以 root 运行此 Pod：删除
`runAsNonRoot: true`，并把 `runAsUser`、`runAsGroup` 和 `fsGroup` 设为 0。
强制执行 "restricted" 的命名空间会拒绝这样的 Pod。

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

重新启动 Chorus。如果原来的端口转发仍占用 8637 端口，先将它停掉，
再为恢复后的 release 启动端口转发。

```sh
kubectl -n "$RESTORE_NAMESPACE" scale deployment/chorus --replicas=1
kubectl -n "$RESTORE_NAMESPACE" rollout status deployment/chorus --timeout=10m
kubectl -n "$RESTORE_NAMESPACE" port-forward svc/chorus 8637:http
```

在浏览器的隐私窗口中打开 <http://localhost:8637>。
使用旧密码登录，查找备份前创建的项目。如果恢复了应用数据，也检查预期的文件是否存在。
将恢复时覆盖的设置保存到 values 文件，再升级这个 release。这样可继续使用恢复后的 Secret、集群内 Service 和独立地址。

## 在 Chart 基础上定制

### 将其作为依赖

这种方式可以保留自己定义的对象，并通过更新依赖来使用新版 Chorus Chart。
创建一个名为 `my-chorus` 的小 Chart。依赖的配置放在 `chorus:` 下。
示例更改登录邮箱，并添加一个由自己的 Chart 管理的 ConfigMap。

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

依赖 Chart 的安装提示可能不会显示，因此用上面的命令读取密码。
要升级到新版本，先阅读变更日志并备份当前 release，再修改 `my-chorus/Chart.yaml` 中的依赖版本。
运行以下命令，并把 `Chart.lock` 与自己的 Chart 一起保存。

```sh
helm dependency update my-chorus
helm upgrade chorus my-chorus -n chorus-wrapper -f my-chorus/values.yaml --wait --timeout 10m
```

### 复制 Chart

需要修改模板本身时，可以复制 Chart。在没有 `chorus` 和 `chorus-custom` 子目录的目录中运行。
重命名 Chart 目录和 `Chart.yaml` 中的 `name`。将[代码库许可证](../LICENSE.txt)
与 Chart 一起保存。发布自定义修改时使用自己的 Chart 版本号。
之后需要手动将新版 Chart 的变更合入副本。

```sh
helm pull "$CHART" --version "$CHART_VERSION" --untar
mv chorus chorus-custom
sed 's/^name: chorus$/name: chorus-custom/' chorus-custom/Chart.yaml > chorus-custom/Chart.yaml.new
mv chorus-custom/Chart.yaml.new chorus-custom/Chart.yaml
helm install chorus chorus-custom -n chorus-copy --create-namespace -f chorus-values.yaml --wait --timeout 10m
```

## 常见问题

| 问题 | 排查方法 |
| --- | --- |
| Helm 无法下载 Chart | 软件包可能仍是私有的。如果有访问权限，请先登录镜像仓库。如果拉取公开软件包也被拒绝，用下面的命令清除 Helm 中保存的旧登录信息，再试一次。 |
| PostgreSQL 一直等待存储 | 检查 PVC 状态和命名空间事件。确认存储卷供应器正常，且有默认 StorageClass，或在配置中指定可用的存储类。 |
| Chorus 要几分钟才能启动 | 等待首次初始化数据库并完成迁移。如果几分钟后仍在启动，请查看 Chorus 日志和 Pod 状态。 |
| 浏览器没有记住登录状态 | 打开 `publicUrl` 中配置的地址，或从 Ingress 推导出的地址。使用 HTTPS 和 Secure cookie。用端口转发访问本机 HTTP 时，保持 Ingress 关闭，并使用本机地址及非 Secure cookie。 |
| 升级后丢失配置 | 每次升级都用 `-f` 传入同一个配置文件。检查新版是否更改了配置项名称。 |
| 安装时提示找不到密码 Secret | 检查 Secret 名称、命名空间和必需键。如果数据库 PVC 已存在，先恢复其原有数据库密码，再启动 Chorus。 |
| Argo CD 反复生成新凭据 | 创建包含当前配置所需键的 Opaque Secret，并设置 `auth.existingSecret`。Argo CD 渲染模板时无法读取已生成的 Secret。 |
| 集群拒绝容器，或更改用户配置后某个部分无法启动 | 参见[某个部分无法启动](#某个部分无法启动)。使用默认配置时，Chart 符合 Kubernetes 的 "restricted" 级别。 |
| Settings 中没有 OpenPencil 或 Slack，日志中也没有相关内容 | Chorus 运行的是上游镜像，或者当前登录的不是本地账号工作空间的管理员。参见[连接 OpenPencil 和 Slack](#连接-openpencil-和-slack)。 |
| `Chorus does not trust the OpenPencil server's certificate` | 将 OpenPencil 服务器的 CA 证书加入 `caCertificates`。参见[私有证书颁发机构](#私有证书颁发机构)。 |
| 绘制设计时，某个实例以 `OOMKilled` 重启 | 提高内存限制，或每次只绘制一个设计。参见 [OpenPencil](#openpencil)。 |
| 机器丢失后，没有实例连接 Slack | 检查 PostgreSQL 是否仍为丢失的实例保留锁。参见[多个实例与 Slack](#多个实例与-slack)。 |

```sh
helm registry logout ghcr.io
kubectl -n "$NAMESPACE" get pvc,pods
kubectl -n "$NAMESPACE" get events --sort-by=.lastTimestamp
kubectl -n "$NAMESPACE" logs deployment/chorus
```

## 版本号

| 变更 | 1.0.0 之前 | 从 1.0.0 开始 |
| --- | --- | --- |
| 用户需要采取操作，或配置项被改名或移除 | 0.**x**.0 | **x**.0.0 |
| 新配置、新功能或新的默认 Chorus 版本 | 0.**x**.0 | 1.**x**.0 |
| 只有修正 | 0.1.**x** | 1.0.**x** |

`version` 是 `--version` 使用的 Chart 版本。`appVersion` 是 Chart 默认安装的 Chorus 版本。
每次提高 Chart 版本号，都要在 [Chart 变更日志](../deploy/helm/chorus/CHANGELOG.md) 中添加一条记录。
