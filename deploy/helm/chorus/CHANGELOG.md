# Chorus Helm chart changelog

## 0.2.0

- Added external PostgreSQL and Redis connections from Kubernetes Secrets, with optional private CA certificates.
- Added optional in-memory Redis and a startup check that waits for Redis authentication and connectivity.
- Added a replica count setting and validation for incompatible database, Redis, and storage settings.

## 0.1.0

- Initial chart for a single Chorus instance with PostgreSQL. Installs Chorus v0.25.0 by default.
- Supports persistent storage, an optional Ingress, and an existing Kubernetes Secret for credentials.
- First-time installs have no chart migration steps.
