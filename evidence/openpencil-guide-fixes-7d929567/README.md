# Checks for the OpenPencil guide corrections (not for merge)

Everything here ran on throwaway servers and files on loopback. No real server, certificate or token was used.

## Two private certificates

`certs.sh` makes three certificates, and `server.mjs` starts three HTTPS servers with them:

| Server | Certificate |
| --- | --- |
| `chorus-self-signed` | Self-signed, made with the same settings as the local installer |
| `openpencil-ca2` | Signed by private authority 2 |
| `chorus-ca3` | Signed by private authority 3 |

Each client then ran with one certificate file and with a combined file.

| Client | Script and log | Result |
| --- | --- | --- |
| Node 22 and curl 8.5 | `t1-node-curl.sh`, `t1.log` | With the OpenPencil CA alone, both Chorus servers are refused. With the combined file, both servers are reached. Public sites still work. |
| Claude Code 2.1.358 | `t2-claude.sh`, `t2.log` | `claude mcp list` connects to both servers only with the combined file in `NODE_EXTRA_CA_CERTS`. |
| Codex 0.174.0 | `t3-codex.sh`, `t3.log` | With the combined file in `CODEX_CA_CERTIFICATE`, the `initialize` request reaches both MCP servers. With one certificate, it reaches only that server. |
| Chrome 156 with the `certutil` calls of `chorus design-tab` | `t4-chrome.sh`, `t4.log` | Chrome trusts only the first certificate of the file. A combined file that starts with the Chorus certificate leaves OpenPencil untrusted. With the OpenPencil CA first, as in the guide's example, OpenPencil is reached. |
| Public servers with the combined file | `t5-public-roots.sh`, `t5.log` | Claude Code and Codex still reach a public HTTPS server (an HTTP status comes back). curl's `--cacert` replaces its default CA file: with the default CA directory switched off, the public server is refused. |

## Preview messages

`preview-causes.test.ts.txt` is a throwaway test that ran in `src/services/design-plugins/__tests__/` and was removed again. It calls the real preview code with the OpenPencil provider and a replaced `fetch`. `preview-causes.log` lists the message for each cause, and the steps after a new `DESIGN_CREDENTIALS_KEY`.

The answer of OpenPencil when share links are switched off (HTTP 403) was read in the server code of the `ghcr.io/open-pencil/cloud:0.19.0` image. It was not run against a live server.

## Password command and links

- `password-command.log`: both commands as written, the old commands, and the new command outside a checkout.
- `links.py`, `links.log`: every link of `docs/CONNECT_OPENPENCIL.md` (22 relative, 7 external, none broken).
