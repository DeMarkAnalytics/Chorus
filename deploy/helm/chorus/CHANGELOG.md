# Chorus Helm chart changelog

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
