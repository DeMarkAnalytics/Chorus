# Chorus Helm chart changelog

## 0.3.0

- Chorus, bundled PostgreSQL and bundled Redis now run as a normal user with no extra rights, and with a read-only file system. The default install works in a namespace that enforces the "restricted" level of Kubernetes. The Chorus image is the same.
- A normal upgrade switches an existing install and keeps the database, the passwords and the sign-ins. Volumes that belong to root keep working, because Kubernetes hands them to the group of each part.
- **Check before you upgrade:** an image of your own that needs root, the Alpine `postgres` image under a name without `alpine`, and a kept `/app/data` volume on storage that ignores the group. The README section "Before you upgrade from a version that ran as root" says what to set.
- New settings `nonRoot`, `postgresql.nonRoot` and `redis.nonRoot` change the user and group numbers, make the file system writable, or turn the protection off for one part.
- `helm upgrade --reuse-values` from an older version stops with a message, because it ignores the new default settings. Upgrade with your settings file (`-f`), or with `--reset-then-reuse-values`.
- `/tmp` and the other folders that Chorus and PostgreSQL must write to are now temporary volumes. Bundled Redis gets an empty folder over `/data`, read-only by default.
- After a switch to an external database, the Helm notes say that the volume of the bundled database is still there.
- The hint about your own Redis in the `extraEnv` error now appears only for `REDIS_URL`, `REDIS_HOST` and `REDIS_PASSWORD`.

## 0.2.1

- Documentation only. The installed objects and the settings are the same as in 0.2.0.
- The README has a second diagram: several Chorus copies with Redis and your own PostgreSQL.
- In the first diagram, GitHub now draws the optional line from Chorus to Redis dashed. It was drawn solid.

## 0.2.0

- Added external PostgreSQL and Redis connections from Kubernetes Secrets, with optional private CA certificates.
- Added optional in-memory Redis and a startup check that waits for Redis authentication and connectivity.
- With several copies, an upgrade replaces them one after another while Chorus stays reachable. Kubernetes spreads the copies over different machines when it can. One copy keeps the previous behavior.
- `extraEnv` can no longer set `REDIS_HOST` or `REDIS_PASSWORD`. If you used them to reach your own Redis, move the full address to a Secret and set `externalRedis.existingSecret`.
- Upgrade with your settings file (`-f`). `--reuse-values` from 0.1.0 fails, because the old values lack the new settings.
- Added a replica count setting and validation for incompatible database, Redis, and storage settings.

## 0.1.0

- Initial chart for a single Chorus instance with PostgreSQL. Installs Chorus v0.25.0 by default.
- Supports persistent storage, an optional Ingress, and an existing Kubernetes Secret for credentials.
- First-time installs have no chart migration steps.
