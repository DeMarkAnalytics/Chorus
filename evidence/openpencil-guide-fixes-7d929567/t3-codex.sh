#!/usr/bin/env bash
# Codex with a throwaway CODEX_HOME: three HTTPS MCP servers with different certificates.
# The model provider points at a test server too, so no real account or model is used.
set -u
W=/tmp/opguide-7d92/work; cd "$W"
p() { python3 -I -c "import json,sys;print(json.load(open('$W/ports.json'))[sys.argv[1]])" "$1"; }
export CODEX_HOME=$W/codex-home; rm -rf "$CODEX_HOME" "$W/codex-cwd"; mkdir -p "$CODEX_HOME" "$W/codex-cwd"
cat > "$CODEX_HOME/config.toml" <<TOML
model_provider = "local"
model = "none"
[model_providers.local]
name = "local"
base_url = "https://127.0.0.1:$(p s2)/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
[mcp_servers.chorus_ca3]
url = "https://127.0.0.1:$(p s3)/mcp"
[mcp_servers.chorus_selfsigned]
url = "https://127.0.0.1:$(p s1)/mcp"
[mcp_servers.openpencil_ca2]
url = "https://127.0.0.1:$(p s2)/mcp"
TOML
run() { # $1 label, $2 CA file
  local label="$1" ca="$2" pair id name
  : > "$W/hits.log"
  echo "== Codex $(codex --version 2>/dev/null), CODEX_CA_CERTIFICATE = $label"
  (cd "$W/codex-cwd" && CODEX_CA_CERTIFICATE="$ca" timeout 90 codex exec --skip-git-repo-check 'say hi' < /dev/null > "$W/codex-$label.out" 2>&1)
  for pair in "s3 chorus_ca3" "s1 chorus_selfsigned" "s2 openpencil_ca2"; do
    id=${pair%% *}; name=${pair#* }
    if grep -q "^$id POST /mcp initialize" "$W/hits.log"; then echo "  $name: reached (initialize arrived at the server)"; else echo "  $name: NOT reached"; fi
  done
  if grep -q "^s2 POST /v1/responses" "$W/hits.log"; then echo "  model request to the ca2 server: reached"; else echo "  model request to the ca2 server: NOT reached"; fi
  grep -i -E "mcp.*(fail|error)|certificate|UnknownIssuer|invalid peer" "$W/codex-$label.out" | sed -E 's/:[0-9]{4,5}/:PORT/g' | cut -c1-200 | sort -u | head -6 | sed 's/^/    log: /'
}
run ca2-only "$W/ca2.pem"
run both-cas "$W/both-cas.pem"
run selfsigned-and-ca "$W/selfsigned-and-ca.pem"
