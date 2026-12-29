#!/usr/bin/env bash
# server.sh start <port> <db> | stop <port>
W=/tmp/riker-c3a2d267; R=<checkout>; P=$W/server-$2.pid
if [ "$1" = stop ]; then [ -f "$P" ] && [ "$(readlink /proc/$(cat $P)/cwd)" = "$R/.next/standalone" ] && kill "$(cat $P)" && rm "$P"; exit; fi
[ -d $R/.next/standalone/.next/static ] || { cp -r $R/.next/static $R/.next/standalone/.next/static; cp -r $R/public $R/.next/standalone/public; }
[ -f $W/secret ] || (umask 077; openssl rand -base64 32 > $W/secret)
cd $R/.next/standalone && env -u CHORUS_URL -u CHORUS_API_KEY -u CHORUS_AGENT_PROFILE -u CHORUS_DAEMON_HEADLESS PORT=$2 HOSTNAME=127.0.0.1 DATABASE_URL="postgresql://chorus@127.0.0.1:5493/$3" REDIS_URL= NEXTAUTH_URL="http://localhost:$2" NEXTAUTH_SECRET="$(cat $W/secret)" COOKIE_SECURE=false DEFAULT_USER=demo@example.com DEFAULT_PASSWORD=demo-pass-1 setsid node server.js > $W/logs/server-$2.log 2>&1 &
echo $! > $P
for i in $(seq 1 40); do curl -fsS -o /dev/null -m 2 "http://127.0.0.1:$2/api/health" 2>/dev/null && { echo "up on $2"; exit 0; }; sleep 0.5; done; tail -5 $W/logs/server-$2.log; exit 1
