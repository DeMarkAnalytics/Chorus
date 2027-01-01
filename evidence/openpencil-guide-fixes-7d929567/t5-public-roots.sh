#!/usr/bin/env bash
# Do the clients still trust public authorities when they get the combined file? example.com stands for any public server.
set -u
W=/tmp/opguide-7d92/work; cd "$W"
p() { python3 -I -c "import json,sys;print(json.load(open('$W/ports.json'))[sys.argv[1]])" "$1"; }
echo "== curl $(curl --version | head -1 | cut -d' ' -f2): --cacert replaces the default CA file"
echo "  default trust, public server: $(curl -sS -o /dev/null -w '%{http_code}' https://example.com/ 2>&1 | tail -1)"
echo "  --cacert both-cas.pem, public server, default CA directory switched off (--capath of an empty folder): $(mkdir -p empty-capath; curl -sS -o /dev/null -w '%{http_code}' --cacert both-cas.pem --capath "$W/empty-capath" https://example.com/ 2>&1 | tail -1 | cut -c1-90)"
echo "  --cacert both-cas.pem, public server, this build's default CA directory: $(curl -sS -o /dev/null -w '%{http_code}' --cacert both-cas.pem https://example.com/ 2>&1 | tail -1 | cut -c1-90)"
echo "== Claude Code $(claude --version): NODE_EXTRA_CA_CERTS = both-cas.pem, a public HTTPS server as MCP server"
export CLAUDE_CONFIG_DIR=$W/claude-cfg2; rm -rf "$CLAUDE_CONFIG_DIR" "$W/claude-cwd2"; mkdir -p "$CLAUDE_CONFIG_DIR" "$W/claude-cwd2"
(cd "$W/claude-cwd2" && claude mcp add --scope user --transport http public-server "https://example.com/mcp" >/dev/null && NODE_EXTRA_CA_CERTS=$W/both-cas.pem claude mcp list 2>&1 | grep "public-server" | sed 's/^/  /')
echo "== Codex $(codex --version 2>/dev/null): CODEX_CA_CERTIFICATE = both-cas.pem, model provider on a public HTTPS server"
export CODEX_HOME=$W/codex-home2; rm -rf "$CODEX_HOME" "$W/codex-cwd2"; mkdir -p "$CODEX_HOME" "$W/codex-cwd2"
cat > "$CODEX_HOME/config.toml" <<TOML
model_provider = "local"
model = "none"
[model_providers.local]
name = "local"
base_url = "https://example.com/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
TOML
(cd "$W/codex-cwd2" && CODEX_CA_CERTIFICATE="$W/both-cas.pem" timeout 90 codex exec --skip-git-repo-check 'say hi' < /dev/null 2>&1 | grep -i -E "^ERROR|certificate|UnknownIssuer" | sort -u | head -3 | cut -c1-160 | sed 's/^/  /')
echo "  (an HTTP status from the public server means the TLS connection was accepted)"
