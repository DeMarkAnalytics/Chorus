#!/usr/bin/env bash
# Claude Code with a throwaway configuration: two HTTPS MCP servers with different private CAs.
set -u
W=/tmp/opguide-7d92/work; cd "$W"
p() { python3 -I -c "import json,sys;print(json.load(open('$W/ports.json'))[sys.argv[1]])" "$1"; }
export CLAUDE_CONFIG_DIR=$W/claude-cfg; rm -rf "$CLAUDE_CONFIG_DIR" "$W/claude-cwd"; mkdir -p "$CLAUDE_CONFIG_DIR" "$W/claude-cwd"; cd "$W/claude-cwd"
claude mcp add --scope user --transport http chorus-ca3 "https://127.0.0.1:$(p s3)/mcp" >/dev/null
claude mcp add --scope user --transport http chorus-selfsigned "https://127.0.0.1:$(p s1)/mcp" >/dev/null
claude mcp add --scope user --transport http openpencil-ca2 "https://127.0.0.1:$(p s2)/mcp" >/dev/null
show() { sed -E 's/:[0-9]{4,5}/:PORT/' | grep -E "chorus-|openpencil-" | sed 's/^/  /'; }
echo "== Claude Code $(claude --version), NODE_EXTRA_CA_CERTS = OpenPencil CA only"
NODE_EXTRA_CA_CERTS=$W/ca2.pem claude mcp list 2>&1 | show
echo "== Claude Code, NODE_EXTRA_CA_CERTS = both-cas.pem"
NODE_EXTRA_CA_CERTS=$W/both-cas.pem claude mcp list 2>&1 | show
echo "== Claude Code, NODE_EXTRA_CA_CERTS = selfsigned-and-ca.pem"
NODE_EXTRA_CA_CERTS=$W/selfsigned-and-ca.pem claude mcp list 2>&1 | show
