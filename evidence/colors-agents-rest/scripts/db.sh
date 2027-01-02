#!/bin/bash
# usage: db.sh — throwaway PostgreSQL for the screen check, and the worktree's .env that points to it.
# Written at the cleanup of task e4469f3e from the commands used by hand; NOT yet run as a whole script.
# Remove again at submit: docker rm -f -v marvin-car-pg; rm "$WT/.env".
WT=/home/dev/worktrees/colors-agents-rest
NAME=marvin-car-pg
PW=$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')
docker run -d --name "$NAME" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=chorus postgres:17-alpine >/dev/null || exit 1
sleep 6
IP=$(docker inspect "$NAME" --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
umask 077
cat > "$WT/.env" <<ENV
DATABASE_URL="postgresql://postgres:$PW@$IP:5432/chorus"
NEXTAUTH_URL="http://localhost:8786"
NEXTAUTH_SECRET="$(head -c 24 /dev/urandom | base64)"
DEFAULT_USER="dev@chorus.local"
DEFAULT_PASSWORD="$(head -c 12 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
ENV
cd "$WT" && npx prisma migrate deploy | tail -2
echo "next: next build, start.sh, node login.mjs, node seed.mjs, node shots.mjs all, node rad.mjs"
