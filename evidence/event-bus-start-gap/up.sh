#!/usr/bin/env bash
# Starts the throwaway Postgres and Redis for the event bus start-gap measurement
# and writes env.sh with their addresses. Remove both with down.sh.
set -euo pipefail
cd "$(dirname "$0")"
docker run -d --rm --name marvin-ebgap-pg -e POSTGRES_PASSWORD=postgres \
  --tmpfs /var/lib/postgresql/data postgres:17-alpine >/dev/null
docker run -d --rm --name marvin-ebgap-redis redis:7-alpine >/dev/null
ip() { docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$1"; }
PG=$(ip marvin-ebgap-pg); RD=$(ip marvin-ebgap-redis)
SECRET=$(head -c 32 /dev/urandom | base64 | tr -d '=+/')
PW=$(head -c 12 /dev/urandom | base64 | tr -d '=+/')
umask 077
cat > env.sh <<ENV
export DATABASE_URL="postgresql://postgres:postgres@$PG:5432/postgres?sslmode=disable"
export REDIS_URL="redis://$RD:6379"
export REDIS_HOSTPORT="$RD:6379"
export NEXTAUTH_SECRET="$SECRET"
export DEFAULT_USER="admin@example.com"
export DEFAULT_PASSWORD="$PW"
export SWC_NATIVE_BINDING_CACHE=/home/dev/.swc-native-cache
ENV
for i in $(seq 1 60); do
  docker exec marvin-ebgap-pg pg_isready -U postgres >/dev/null 2>&1 && break; sleep 0.5
done
echo "postgres $PG, redis $RD"
