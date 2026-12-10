# Seat plan-limit collector

`chorus plan-limits collect` reports the plan usage of the box's stored Claude Code `/login`
seat to Chorus, so the agents dashboard can show it beside the daemon token's limits.
Hand-started sessions use that seat, and it never passes through the daemon.

## What one run does

1. Skips the run if an earlier `429` asked it to wait (`~/.chorus/plan-limits-state.json`,
   mode 600, holds only `{"notBefore": "<ISO>"}`; capped at 24 h ahead). When `CLAUDE_CONFIG_DIR`
   is set the file is `plan-limits-state-<8 hex of sha256(dir)>.json`, so each seat has its own.
2. Reads `claudeAiOauth.accessToken` from `$CLAUDE_CONFIG_DIR/.credentials.json`
   (default `~/.claude/.credentials.json`) into memory. No file or no `claudeAiOauth` means
   no stored login: it logs one line and exits 0. It never reads `CLAUDE_CODE_OAUTH_TOKEN`
   or any other environment token.
3. Resolves the Chorus URL and `cho_` key the same way `chorus mcp` does: `--agent`, then
   `CHORUS_URL`/`CHORUS_API_KEY`, then the single agent in `~/.chorus/daemon.json`. With
   several agents configured, pass `--agent <name|uuid>`.
4. Calls `GET https://api.anthropic.com/api/oauth/usage` (`anthropic-beta: oauth-2025-04-20`)
   and keeps only `five_hour` and `seven_day`.
5. Posts one `{credentialKind: "seat", source: "claude_code", observedAt, windows}` snapshot
   to `POST /api/agent-report/plan-limits`.

It posts nothing and exits 0 on a `401` (expired login; it never refreshes), a `429`
(it waits for `retry-after` up to 24 h, or one hour without a usable one), a network error, any other non-2xx,
or a body it cannot parse. Each run logs exactly one line, never containing a token or key.
Exit 2 means bad command-line arguments. It spends no model tokens.

`--loop` repeats the run every 15 minutes plus 0–60 s of jitter, for supervisord.

The unit files ship in the package under `deploy/plan-limits/`. The snippets below set
`PKG` to the installed package directory:

```bash
PKG="$(dirname "$(readlink -f "$(command -v chorus)")")"
```

## Devboxes (supervisord, no systemd)

Devboxes run supervisord as PID 1. The boot entrypoint truncates
`/etc/supervisor/conf.d/devbox-dynamic.conf` and then runs `devbox_services` from the
workspace's `devbox.config.sh`, so a program survives a reboot only when that function
registers it.

### Install

1. Install a Chorus CLI that has the `plan-limits` subcommand, on `PATH` as
   `/home/dev/.local/bin/chorus`.
2. The registration lives in symbolik-dev's `devbox.config.sh` (opt-in: it registers only when
   the installed CLI has `cli/plan-limit-collector.mjs`). To do it by hand, in `devbox_services()`
   next to `chorus-daemon` and under the same `daemon.json` guard, add:

   ```bash
   register_service chorus-plan-limits \
       --cmd "exec chorus plan-limits collect --loop" \
       --env "$DEV_PATH"
   ```

   Do not source `~/.bashrc.chorus` here: the collector does not need the daemon's token.
3. To start it now without a reboot, append the same block
   (`$PKG/deploy/plan-limits/supervisord-chorus-plan-limits.conf`) and load it:

   ```bash
   PKG="$(dirname "$(readlink -f "$(command -v chorus)")")"
   sudo tee -a /etc/supervisor/conf.d/devbox-dynamic.conf \
     < "$PKG/deploy/plan-limits/supervisord-chorus-plan-limits.conf"
   sudo supervisorctl reread && sudo supervisorctl update chorus-plan-limits
   sudo supervisorctl status chorus-plan-limits
   tail -n 5 /var/log/supervisor/chorus-plan-limits.stdout.log
   ```

### Uninstall

```bash
sudo supervisorctl stop chorus-plan-limits
# Remove the [program:chorus-plan-limits] block from devbox-dynamic.conf, then:
sudo supervisorctl reread && sudo supervisorctl update
rm -f ~/.chorus/plan-limits-state*.json
```

Remove the `register_service chorus-plan-limits` call from `devbox.config.sh` too, or the
next boot registers it again.

## Hosts with systemd (user units, untested)

### Install

```bash
PKG="$(dirname "$(readlink -f "$(command -v chorus)")")"
# Escape \ & | so the paths are copied literally by sed.
NODE_BIN="$(command -v node | sed 's/[\\&|]/\\&/g')"
CHORUS_MJS="$(readlink -f "$(command -v chorus)" | sed 's/[\\&|]/\\&/g')"
mkdir -p ~/.config/systemd/user
sed -e "s|@NODE@|$NODE_BIN|" \
    -e "s|@CHORUS_MJS@|$CHORUS_MJS|" \
    "$PKG/deploy/plan-limits/plan-limits-collect.service" \
    > ~/.config/systemd/user/plan-limits-collect.service
cp "$PKG/deploy/plan-limits/plan-limits-collect.timer" ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now plan-limits-collect.timer
systemctl --user list-timers plan-limits-collect.timer
journalctl --user -u plan-limits-collect.service -n 5
```

The `sed` pins the absolute `node` and `chorus.mjs` paths into `ExecStart`; re-run it after
upgrading node or moving the install.
The timer fires on every quarter hour with up to 60 s of random delay, and `Persistent=true`
runs a missed collection after the host wakes. Run `loginctl enable-linger "$USER"` if the
timer must run while you are logged out.

### Uninstall

```bash
systemctl --user disable --now plan-limits-collect.timer
rm ~/.config/systemd/user/plan-limits-collect.{service,timer}
systemctl --user daemon-reload
rm -f ~/.chorus/plan-limits-state*.json
```

## Run once by hand

```bash
chorus plan-limits collect            # one run, one log line
chorus plan-limits collect --agent Homer
```
