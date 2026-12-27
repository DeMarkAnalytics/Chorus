# Event bus start gap: measurement scripts and results

Two Chorus instances from a production build, one Redis, one PostgreSQL, all on one host.

- `up.sh` starts the throwaway PostgreSQL and Redis containers and writes `env.sh`. `down.sh` removes them.
- `measure.mjs <worktree> <label> <runs> [redisUrlForB]` starts instance A, then instance B once per run, and creates 92 ideas on B from its first `/api/health` "ok". It records which of them arrive on A's `/api/events` stream.
- `delay-proxy.mjs <port> <host:port> <ms>` holds each new connection for the given time. Pass its address as `redisUrlForB` to stand in for a slow Redis connection.
- `outage.mjs <worktree> <label>` starts instance B while its Redis address has no listener, creates 30 old and 560 new changes, then starts a forwarding proxy on that address.

Times in the result files are milliseconds after instance B's first "ok".

| File | Commit | Redis connection of instance B |
|---|---|---|
| `results/plain.json` | base `6a6f948f1` | Normal, 4 starts |
| `results/delay5s.json` | base `6a6f948f1` | Held for 5 s, 3 starts |
| `results/fix-plain.json` | `85629809a` | Normal, 2 starts |
| `results/fix-delay5s.json` | `85629809a` | Held for 5 s, 3 starts |
| `results/fix-outage.json` | `85629809a` | No listener at the start, reachable 27 s after the first "ok" |

The two base runs were made with the first version of `measure.mjs`, before it was split into `lib.mjs`; the measured steps are the same.
