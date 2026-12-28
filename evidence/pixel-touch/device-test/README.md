# Device test: build and open the branch on your own computer

> **Not used in the end.** The pull request was merged on 2026-12-28 (`da488db7f`) before the device test, and the test took place in the deployed app instead. Its result: it works. These steps stay here as a tried way to run a branch for such a test.

For the test of the Pixel View on a real phone and tablet (acceptance criterion 7). You need Docker (Docker Desktop on macOS or Windows) and `curl`. No pnpm, no Node, no clone.

Everything here has a name of its own, `chorus-touch-test`, and port 8790. No command stops, removes or prunes anything else, and none uses Docker Compose. If a name or the port is already taken, Docker refuses with an error and changes nothing.

Commit under test: `2d6376d8f1153a76d7d926166c28eb4224d35de6`.

## 1. Build the image

```
docker build --target production -t chorus-touch-test:2d6376d https://github.com/DeMarkAnalytics/Chorus.git#2d6376d8f1153a76d7d926166c28eb4224d35de6
```

- Took 4 minutes in the trial; allow up to 15 on a laptop. The image is about 920 MB.
- You should see: the build ends without an error, and `docker image ls chorus-touch-test` shows one line.
- If Docker says it cannot find `git`: clone into a new folder and build there.
  `git clone https://github.com/DeMarkAnalytics/Chorus.git chorus-touch-test`, `cd chorus-touch-test`, `git checkout 2d6376d8f1153a76d7d926166c28eb4224d35de6`, then the command above with `.` in place of the address.

## 2. Start it

Replace `CHANGE-THIS` with a password of your own: letters and digits only, and one you use nowhere else. Other devices in the same network can open the sign-in page while the test runs.

```
docker network create chorus-touch-test
docker run -d --name chorus-touch-test-db --network chorus-touch-test -e POSTGRES_PASSWORD=touch postgres:17-alpine
docker run -d --name chorus-touch-test --network chorus-touch-test -p 8790:8637 -e DATABASE_URL=postgresql://postgres:touch@chorus-touch-test-db:5432/postgres -e COOKIE_SECURE=false -e DEFAULT_USER=tester@example.com -e DEFAULT_PASSWORD=CHANGE-THIS chorus-touch-test:2d6376d
```

- The database has no port of its own to the outside. Only the app container can reach it, so its fixed password does not matter.
- You should see, after about 20 seconds: `docker logs chorus-touch-test` ends with `✓ Ready`. One line `Migration failed (attempt 1/30). Retrying in 10s...` before it is normal: the app started before the database was up.
- If the last command says port 8790 is taken: `docker rm chorus-touch-test`, then run it again with another number in front of `:8637`.

## 3. Sign in once on the computer

Open `http://localhost:8790`. Sign in as `tester@example.com` with your password. A set-up guide appears: nothing to do there. This first sign-in creates the user that step 4 needs.

## 4. Put 20 invented agents into the view

```
curl -fsSL https://raw.githubusercontent.com/DeMarkAnalytics/Chorus/ae7ac85a6256fdc28439c8ff7a69812f5b3c2f0d/evidence/pixel-touch/device-test/seed.sh | docker exec -i chorus-touch-test-db sh
```

- You should see a small table with `20`, then `Done.`
- The agents keep their places for 3 hours. Run the command again for a new start.
- On Windows use the Command Prompt for this line, not PowerShell (PowerShell changes the text on its way through the pipe).
- It says `No user yet` if step 3 was skipped.

## 5. Open it on the phone or tablet

1. The device and the computer must be in the same network (same Wi-Fi, not a guest network, no mobile data).
2. Find the computer's address in that network. macOS: `ipconfig getifaddr en0`. Windows: `ipconfig`, the line "IPv4 Address". Linux: `hostname -I`, the first address. It looks like `192.168.x.x` or `10.x.x.x`.
3. On the device open `http://<that address>:8790`. It is `http`, not `https`.
4. Sign in as in step 3. The Projects page opens ([picture](2-projects-page.png)).
5. Tap the button "0 agents online" (at the bottom right on a phone). The 0 is expected: the invented agents have no running program behind them.
6. Tap "Open pixel workspace" ([picture](3-online-agents.png)). The scene shows 20 agents and three buttons at the bottom left ([picture](4-pixel-view.png)).

If the page does not open on the device:

- Open `http://<that address>:8790` in the computer's own browser first. If that fails too, the address is wrong.
- Turn off a VPN on the device and on the computer.
- Allow incoming connections for Docker in the computer's firewall (macOS: System Settings → Network → Firewall; Windows: allow "Docker Desktop Backend" on private networks).

## 6. Remove everything afterwards

```
docker rm -f -v chorus-touch-test chorus-touch-test-db
docker network rm chorus-touch-test
docker image rm chorus-touch-test:2d6376d
```

These three lines name only the things made above. The images `postgres:17-alpine` and `node:22-alpine` and Docker's build cache stay: other work on the computer may use them.

## What was tried, and what was not

Tried on a Linux computer with Docker Engine, from zero, with the commands above:

- The build from the GitHub address (4 minutes without cache) and the build from a cloned folder.
- Start (ready after 16 seconds), first sign-in, the agents command from its GitHub address, second sign-in and the Pixel View, in WebKit with an iPhone profile over plain `http` to an address that is not `localhost`. The session cookie is accepted without `https`.
- The agents were made an hour old on purpose: they left the view, and the renewing loop brought them back within 5 minutes.
- The remove commands: containers, network and the database volume are gone afterwards.
- A second use of the names is refused by Docker.

Not tried:

- A real phone or tablet.
- The published port (`-p 8790:8637`): the trial ran without one and reached the container by its own address.
- macOS, Windows, Docker Desktop, an Apple Silicon computer, the Command Prompt, the firewall advice.
- The touch checks of the pull request ran on a `next start` build of the same commit, not on this image.

One thing found on the way: with the embedded database (as in `docker-compose.local.yml`, no `DATABASE_URL`) the app lost its database connections about two minutes after the start, and from then on every request failed. That is why the steps use a Postgres container. Not looked into further, and not compared with the base branch.
