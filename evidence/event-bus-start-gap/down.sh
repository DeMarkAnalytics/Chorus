#!/usr/bin/env bash
# Stops the two copies (by their ports) and removes the throwaway containers.
for port in 8771 8772; do
  for pid in $(pgrep -f "next-server|next start --port $port" || true); do
    if tr '\0' ' ' < /proc/$pid/environ 2>/dev/null | grep -q "EBGAP_PORT=$port"; then kill "$pid" 2>/dev/null || true; fi
  done
done
pkill -f "delay-proxy.mjs 8773" 2>/dev/null || true
docker rm -f marvin-ebgap-pg marvin-ebgap-redis 2>/dev/null || true
