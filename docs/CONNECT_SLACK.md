# Connect Slack

With Slack connected, agents send direct messages to workspace admins and post in channels, and answers from Slack become comments in
Chorus. You need a Slack app of your own, a few settings in Chorus, and a link between each admin's Slack account and Chorus user.

For Chorus on Kubernetes, see [Connect OpenPencil and Slack](KUBERNETES.md#connect-openpencil-and-slack) in the Kubernetes guide for the image, the settings and several copies.

> Checked against the code and Slack's documentation on 2026-12-29. The steps on Slack's side were not tried with a new app.

## Before you start

- **An image that has the Slack integration.** The Compose files name the published upstream image by default, which doesn't have it. Build Chorus from this
  repository instead:
  - **New server:** use the [local self-host installer](SELF_HOST.md#installer-shortcut-choose-pull-or-build) with
    `bash install.sh --target local --image-source build`. It also sets up the super admin that you need below.
    If you use `docker-compose.yml` instead, start the server with `docker compose up -d --build`.
  - **Existing server:** see [Bring an existing server to the right image](#bring-an-existing-server-to-the-right-image).
- **A PostgreSQL server.** The self-host installer and `docker-compose.yml` include one. With the built-in database, which `docker-compose.local.yml`
  uses, Slack stays off.
- **A workspace with local accounts,** and a user in it who is a workspace admin. Only a workspace admin can open **Settings → Integrations** and link people. The
  super admin creates such a workspace at `/admin`, see [Local workspace accounts](WORKSPACE_LOCAL_USERS.md). This is a new workspace with its own projects and agents.
  With `docker-compose.yml`, you have to [add the super admin](#add-a-super-admin-to-docker-composeyml) first.
- **One Slack app for each Chorus server.** Slack can send a message to any open connection of an app, so a second server with the same tokens
  would take some of the messages. This is also true for a restored copy of your server: turn Slack off there with `EXTERNAL_COMMS_SLACK_ENABLED=false` before you start it.
  A Chorus server connects one of its workspaces to Slack.
- **Access from the server to Slack,** over HTTPS and WebSocket. Slack doesn't need to reach your server, so no public address is needed.
- **Your own app, not distributed.** Slack limits how fast an app can read messages if it is distributed commercially outside the Slack Marketplace.

**Without workspace admins,** only a part works. This is so for the workspace of `DEFAULT_USER` and for workspaces with SSO. Chorus doesn't convert them. You can still connect one of
them if you enter all settings [in the server's environment](#in-the-servers-environment), but you can't link anybody:

| Works for everyone | Needs a linked workspace admin |
|---|---|
| Agents post and read in channels that the app was invited to | A mention in Chorus arrives as a direct message |
| Agents send a direct message to a Slack member ID | Approval requests, pull requests that can be merged, and the daily summary arrive as direct messages |
| Direct messages to the app become comments on the default task or idea | An agent can take an answer in its thread as an approval, except for a deploy |
| Answers in an agent's thread become comments, if the agent linked its message to a task or idea | `<agent name>: <text>` sends a direct message to that agent |

**Who can read and write what.** Anyone in Slack who can write to the app can add comments to the default task or idea and so wake its agent. Every agent
in the workspace can read the channels that the app was invited to. If an agent linked its message to a task or idea, anyone who can answer in that thread can comment on it
and wake the agent, also without a link to a Chorus user. An agent can also read all direct messages between the app and its own owner, if the owner is linked. So invite the app
only to channels whose members you trust with this.

## 1. Create the Slack app

1. Open [api.slack.com/apps](https://api.slack.com/apps), click **Create New App** and choose to create it **from a manifest**.
2. Choose your Slack workspace, select **JSON**, and replace the example with this manifest:

   ```json
   {
     "display_information": { "name": "Chorus" },
     "features": {
       "app_home": {
         "home_tab_enabled": false,
         "messages_tab_enabled": true,
         "messages_tab_read_only_enabled": false
       },
       "bot_user": { "display_name": "Chorus", "always_online": true }
     },
     "oauth_config": {
       "scopes": {
         "bot": [
           "channels:history",
           "chat:write",
           "chat:write.customize",
           "groups:history",
           "im:history",
           "im:write",
           "users:read"
         ]
       }
     },
     "settings": {
       "event_subscriptions": {
         "bot_events": ["message.channels", "message.groups", "message.im"]
       },
       "interactivity": { "is_enabled": false },
       "org_deploy_enabled": false,
       "socket_mode_enabled": true,
       "token_rotation_enabled": false
     }
   }
   ```

3. Check the summary and create the app.
4. **Create the app-level token.** Under **Basic Information → App-Level Tokens**, generate a token with any name and the permission `connections:write`. It
   starts with `xapp-`. Copy it.
5. **Install the app.** Under **Install App**, install it to your workspace. Your Slack workspace may ask an admin to approve it first.
   Then copy the **bot token** from the same page. It starts with `xoxb-`.
6. **Let people write to the app.** Under **App Home → Show Tab**, check that the **Messages Tab** is on and that the box that allows users to send messages
   from it is ticked. When we set up our first connection, we had to tick this box by hand.

Both tokens are secrets. Leave token rotation off for both, because Chorus doesn't renew tokens.

| Permission | What Chorus uses it for |
|---|---|
| `chat:write` | Send messages |
| `chat:write.customize` | Show the name and the picture of the agent that writes |
| `im:write` | Open a direct message |
| `im:history`, `channels:history`, `groups:history` | Receive and read direct messages, public channels and private channels |
| `users:read` | Show the name of a sender who isn't linked. Without it, Chorus shows the Slack ID |
| `connections:write` (app-level token) | Open the connection to Slack |

If you change permissions later, reinstall the app.

## 2. Prepare Chorus

### Change the server's environment

You need this at least once. Where the values go and how to apply them depends on how the server runs:

| Server | Where to set the values | Apply them |
|---|---|---|
| **Self-host installer** | The private file `$HOME/.config/chorus-self-host/<project>/env` | Run the saved deployment script, by default `bash ./default_deploy_local.sh` in the checkout. With `--image-source build`, it builds the current checkout again. If it contains `--image-source pull`, [change that first](#bring-an-existing-server-to-the-right-image) |
| **Self-host files in tunnel mode, or without the installer** | The private `env` file that you use | `dc up -d --wait`, with your `dc` function from [the self-host guide](SELF_HOST.md#3-choose-exactly-one-exposure-mode). `CHORUS_IMAGE` must name [an image that you built](#bring-an-existing-server-to-the-right-image). Don't run `default_deploy_local.sh` in tunnel mode, because it starts local mode |
| **`docker-compose.yml`** | The `.env` file next to it. Make it private with `chmod 600 .env`, because it will contain secrets | `docker compose up -d --build`. It builds the current checkout. Without `--build`, a new server gets the published image, which doesn't have Slack. If you use a private `pg17.yml`, see [below](#bring-an-existing-server-to-the-right-image) |
| **Without Docker** | The environment of the server's process, for example `.env` | Restart Chorus |

With Docker Compose, look out for three things:

- **Values that are already in `.env` take effect after an upgrade.** Older Compose files didn't give the container the Slack settings, `NEXTAUTH_URL` and
  `PENDING_DIGEST_HOUR`. An old `EXTERNAL_COMMS_SLACK_ENABLED=true` that you forgot can now turn Slack on. Chorus doesn't use a `NEXTAUTH_URL`
  such as `chorus.example.com`, without `http://` or `https://`: messages get no links, and behind some proxies people can't save their
  name, picture and preferences. The server logs one error about such a value at the start. Check these names before you upgrade.
- **An `env_file` doesn't work for these names.** The Compose file's own entry hides the value from an `env_file`, even when it isn't set anywhere else.
  Move the values to `.env`, or to the private `env` file of a self-hosted server.
- **A variable in your shell wins over the file,** also an empty one. The installer's deployment script clears them for you. If you run `docker compose` or `dc` yourself,
  clear them first:

  ```bash
  unset EXTERNAL_COMMS_SLACK_ENABLED SLACK_BOT_TOKEN SLACK_APP_TOKEN EXTERNAL_COMMS_SLACK_ADMIN_USER_ID
  unset EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY EXTERNAL_COMMS_SLACK_OPS_ENTITY EXTERNAL_COMMS_SLACK_COMPANY_UUID
  unset EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS
  unset NEXTAUTH_URL PENDING_DIGEST_HOUR CHORUS_SECRETS_KEY
  ```

**To read the server's log,** run `docker compose logs --tail 200 app` next to `docker-compose.yml`. For a self-hosted server, run
`docker compose --project-name <project> logs --tail 200 app`. The installer's default project is `chorus-local`.

### Tell Chorus which workspace Slack belongs to

A self-hosted server easily has two workspaces: one that Chorus creates at the first sign-in with `DEFAULT_USER`, and the one with local accounts. Until Chorus knows the
right one, **Settings → Integrations** says "Slack is not available to this workspace", or Slack connects but delivers nothing. So set these values together, and apply them once:

| Variable | Value |
|---|---|
| `EXTERNAL_COMMS_SLACK_COMPANY_UUID` | The UUID of the workspace that Slack should serve |
| `NEXTAUTH_URL` | The address that people use to open Chorus, with `http://` or `https://` and without a path. Messages in Slack link to it. Without it, links are missing or open `localhost`. The pictures of agents need a public `https://` address. Otherwise messages show an emoji. In tunnel mode, leave it out: `CHORUS_PUBLIC_URL` is used |
| `CHORUS_SECRETS_KEY` | Only if you want to enter the tokens in Settings, and only if it isn't set yet. Create it with `openssl rand -base64 32`. Keep it with your backups: tokens that were stored with another key can't be read |

If the address starts with `https://`, also set `COOKIE_SECURE=true` in `.env` with `docker-compose.yml`. People can then no longer sign in over plain `http://`.

**To find the UUID,** sign in at `/admin` as the super admin and open the workspace. The address ends with `/admin/companies/<UUID>`. Or ask the database. Next to `docker-compose.yml`:

```bash
docker compose exec db psql -U chorus -d chorus -c 'SELECT uuid, name FROM "Company";'
```

For a self-hosted server, add `--project-name <project>` after `docker compose`. The workspace with local accounts has the name that the super admin gave it. The workspace of
`DEFAULT_USER` normally has the name of its email domain, for example `example.com`.

If `EXTERNAL_COMMS_SLACK_COMPANY_UUID` is missing, Chorus uses the workspace of the default task or idea from the environment, then the workspace whose admin saved the Slack settings.

### Create the default task

Sign in to the workspace that Slack should serve.

1. **Create a task** in a project, for example "Messages from Slack". It receives each direct message that isn't an answer in a known thread. An idea works too.
2. **Assign it to the agent that should answer.** Each message wakes this agent, so it must be [connected to Chorus](../README.md#connect-an-agent)
   and have access to the project.
3. **Copy its ID.** Open the task from the project's **Tasks** page. The address ends with `/tasks?panel=<UUID>`. For an idea, it is `/dashboard?panel=<UUID>`. Copy only
   the UUID. Chorus expects `task:<UUID>` or `idea:<UUID>`.
4. **Find your Slack member ID.** In Slack, open your profile, click the **⋮** button and choose **Copy member ID**. It looks like `U0123ABCD`.

## 3. Enter the settings

There are two ways. You can mix them: a value from the environment wins over the saved one, and Settings then shows its field as read-only.

| | In Settings | In the server's environment |
|---|---|---|
| **Who** | A workspace admin | The person who runs the server |
| **For** | Workspaces with local accounts | Every workspace |
| **Tokens** | Encrypted in the database. Needs `CHORUS_SECRETS_KEY` | Only in the environment |
| **A change applies** | At once | After a restart |
| **Token check** | Before saving, if Slack is enabled | Only when Slack connects |

### In Settings

1. In Chorus, open **Settings → Integrations** and click **Configure →** in the **Slack** card.
2. Enter your Slack member ID as **Admin Slack user**. If an agent mentions "External comms" instead of a person, the message goes to this admin.
3. Enter `task:<UUID>` as **Default DM entity**.
4. Optional: enter another task or idea as **Ops entity**. Messages about the state of the connection go there. If it is empty, they go to the default one.
5. Under **Tokens**, click **Set token** for the **Bot token** (`xoxb-…`) and for the **App-level token** (`xapp-…`), and paste them.
6. Turn on **Enabled** under **General** and click **Save changes**. Chorus asks Slack whether both tokens are valid before it saves them.
7. Wait up to 20 seconds. The card shows **Connected · Socket Mode**.

### In the server's environment

Set these values as described in [section 2](#change-the-servers-environment), next to the ones from there:

| Variable | Value |
|---|---|
| `EXTERNAL_COMMS_SLACK_ENABLED` | `true`. Any other text turns Slack off. Both lock the switch in Settings. Leave it out to use the switch |
| `SLACK_BOT_TOKEN` | The bot token, `xoxb-…` |
| `SLACK_APP_TOKEN` | The app-level token, `xapp-…` |
| `EXTERNAL_COMMS_SLACK_ADMIN_USER_ID` | Your Slack member ID |
| `EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY` | The default task or idea, `task:<UUID>` or `idea:<UUID>`. It must be in the workspace that Slack serves. Slack starts without it, but new direct messages then don't reach Chorus |
| `EXTERNAL_COMMS_SLACK_OPS_ENTITY` | Optional. Task or idea for messages about the connection. The default one is used if it is missing |
| `PENDING_DIGEST_HOUR` | Optional. Hour of the daily summary, 0 to 23, in the server's time zone. That is UTC in the container. The default is 9 |

The first four are required while Slack is enabled, whether they come from the environment or from Settings. More about Slack is in
[MCP tools](MCP_TOOLS.md#slack), and every variable is in [`.env.example`](../.env.example).

After the restart, look for `External socket connected` in the log of the process that holds the connection lock. If all tokens come from the environment, the card in Settings shows **Connected · env tokens**. For startup errors or a silent log, see [When something is wrong](#6-when-something-is-wrong).

## 4. Link people

This is possible only in **Settings → Integrations**, also when everything else comes from the environment. So it needs a workspace admin.

1. Ask each person for their Slack member ID.
2. In the **Slack** settings, click **Add mapping** under **Identity mapping**. Enter the **Slack user ID** and choose the **Chorus user**.
3. Click **Save changes**.

Link at least the person whose member ID is the **Admin Slack user**. Other people can be linked too, so that their comments carry their name. Mentions, approval requests,
pull requests that can be merged and daily summaries go only to linked people who are active workspace admins and can see the project.

The daily summary is sent only when an approval request was already waiting at that hour.

## 5. Test it

Without linked people, start with step 3 and leave out `<agent name>:`. To test the other direction, ask an agent to send a message to your Slack member ID with
`chorus_external_dm`.

1. **From Chorus to Slack.** Tell an agent, for example in a comment on a task that mentions it: "Write a comment on this task that mentions me and asks a question." If you are linked, a direct message
   from the app arrives in Slack.
2. **Back to Chorus.** Answer in the thread of that message. The answer appears as a comment on the task, and the agent is woken.
3. **A new message.** Write a new direct message to the app. It appears as a comment on the default task. Start the message with `<agent name>:` to reach another agent.
   That agent needs access to the project of the default task.
4. **Optional: a channel.** In a Slack channel, invite the app with `/invite @Chorus`. Copy the channel ID from the channel's details. It looks like `C0123ABCD`.
   Ask an agent to post there with `chorus_external_post` and to name a task as `entity`. Answer in the thread: the answer appears on that task. Messages outside
   such threads don't become comments, but agents can read them with `chorus_external_read_channel`.

**Approvals.** If an agent asks in a comment, it can take a linked admin's answer in the thread as an approval, except for a deploy. A formal approval request also arrives as a direct message,
but it is answered on the **Pending** page in Chorus. An answer in its thread only goes to the agent as a comment.

## 6. When something is wrong

**In Settings**

| What you see | What to do |
|---|---|
| **Integrations** is missing in Settings, or you see "Only workspace admins can see and change integrations. …" | Sign in as a workspace admin of a workspace with local accounts |
| "Slack is not available to this workspace. …" | [Tell Chorus which workspace Slack belongs to](#tell-chorus-which-workspace-slack-belongs-to) |
| "Token fields are disabled" | `CHORUS_SECRETS_KEY` is missing or isn't a valid key. Set it and restart |
| "Required while Slack is enabled" | Fill in this field, or turn Slack off |
| "Slack rejected the bot token" | Copy the token again from **Install App**. After a reinstall, the token can be a new one |
| "Slack rejected the app token" | Create a new app-level token with `connections:write`, and check that Socket Mode is on in the Slack app |
| "Could not reach Slack to verify the tokens" | The server can't reach Slack, or Slack gave another error. Check the network and proxy, wait a minute and try again. Then check that the app is still installed and allowed in your Slack workspace |
| "No such task or idea in this workspace" | Copy the UUID again. The task or idea must be in the workspace that you are signed in to |
| "Read-only here. Unset … to manage it in Chorus." | The value comes from the environment. Change it there, or remove it and restart |
| **Not connected** | Look at the server's log |

**In the server's log**

| What you see | What to do |
|---|---|
| Nothing about Slack | Slack may be off, or another Chorus process using the same database may hold the connection lock. Check that process's log. If Slack is off, turn on **Enabled** in Settings. If you configure Slack through the environment, set `EXTERNAL_COMMS_SLACK_ENABLED=true` and [apply it for your installation](#change-the-servers-environment) |
| "Slack external communications requires a PostgreSQL server for its dedicated connection lock" | The server uses the built-in database. Use one with PostgreSQL. `docker-compose.yml` has one, but it starts empty: nothing is copied from the built-in database |
| "Slack external communications cannot start: an admin user ID is required" or "… app and bot tokens are required" | Set the missing value |
| "Provider configuration is invalid and is ignored" | The names under `fields` have a wrong or missing value |
| "Stored secret could not be decrypted and is not used" | `CHORUS_SECRETS_KEY` has changed. Restore it, or enter the tokens again |
| "Stored provider configuration belongs to another workspace and is ignored" | The settings were saved in another workspace than the one in `EXTERNAL_COMMS_SLACK_COMPANY_UUID`. Correct the UUID, or save the settings again in the right workspace |
| "Connection failed and will retry" | Check both tokens, Socket Mode in the Slack app, and the network |

**In Slack**

| What you see | What to do |
|---|---|
| You can't write to the app | Turn on the **Messages Tab** and tick the box below it, see [step 6 of section 1](#1-create-the-slack-app). Then reload Slack |
| Slack is connected, but your messages don't arrive in Chorus | Set the default task or idea and the workspace, see [section 2](#2-prepare-chorus) |
| Your message gets the answer "Couldn't send that to Chorus." | Chorus found no task or idea for it. Set the default one. If you answered in an old thread, write a new message |
| A mention doesn't arrive as a direct message | The person must be linked, an active workspace admin, and able to see the project |
| Nothing arrives from a channel | Invite the app to the channel. Only answers in a thread that an agent started or follows become comments |
| Some messages are missing | After reconnecting, Chorus only catches up on the Slack admin's direct messages and threads it follows. Direct messages from other people can be missed during a restart. If two installations share the same app, give each installation its own app |
| Messages have no link to Chorus, or the link opens `localhost` | Set `NEXTAUTH_URL` to the address that people use, with `http://` or `https://` |
| Messages show an emoji instead of a picture | Slack loads the picture from `NEXTAUTH_URL`, so it needs a public `https://` address |

## Bring an existing server to the right image

1. **Back up** the database and the `/app/data` volume. For a self-hosted server, follow [its guide](SELF_HOST.md#6-back-up-and-restore-safely). For `docker-compose.yml`, run this
   next to the file:

   ```bash
   (
     umask 077
     BACKUP_DIR="$HOME/chorus-backups/$(date -u +%Y%m%dT%H%M%SZ)"
     mkdir -p "$BACKUP_DIR"
     docker compose stop app
     docker compose exec -T db pg_dump -U chorus -d chorus -Fc > "$BACKUP_DIR/database.dump"
     docker compose run --rm --no-deps -T --entrypoint tar app -C /app/data -czf - . > "$BACKUP_DIR/app-data.tar.gz"
     if [ -f .env ]; then cp .env "$BACKUP_DIR/env"; fi
     docker compose start app
   )
   ```

2. **Check the version of PostgreSQL** with `docker-compose.yml`: run `docker compose exec db postgres --version`. The new version uses PostgreSQL 17,
   which can't open the data of version 16. So if it says 16, follow [the migration guide](POSTGRES_UPGRADE.md) after step 4 and before step 5. Its script comes with the update. If you use a private `pg17.yml`, add the same `-f` options to every `docker compose` command in this guide.
   Docker Compose then no longer reads `docker-compose.override.yml` by itself, so add that file with `-f` too if you have it.
3. **Read the three points** about `.env`, `env_file` and your shell in [section 2](#change-the-servers-environment). They apply from the next start.
4. **Update the checkout** with `git pull`. It must be a checkout of this repository, not of the upstream project.
5. **Build and start:**
   - **`docker-compose.yml`:** run `docker compose up -d --build`. A later `docker compose pull` would bring the published image back.
   - **Self-host installer:** run the saved deployment script. If it contains `--image-source pull`, first change that to `--image-source build`, and set
     `CHORUS_IMAGE=chorus-local:chorus-local` in the private `env` file.
   - **Tunnel mode, or self-host files without the installer:** run `docker build --target production --tag chorus-local:chorus-local .` in the checkout, set
     `CHORUS_IMAGE=chorus-local:chorus-local` in the private `env` file, and run `dc up -d --wait`. Leave out `dc pull`, because this image exists only on your server.

## Add a super admin to `docker-compose.yml`

This file doesn't give the container the two settings of a super admin. The self-host installer does it for you, so you need this only with `docker-compose.yml`.

1. Next to `docker-compose.yml`, create the file `docker-compose.override.yml`. Docker Compose reads it automatically.

   ```yaml
   services:
     app:
       environment:
         - SUPER_ADMIN_EMAIL
         - SUPER_ADMIN_PASSWORD_HASH
   ```

2. Create a hash of the password, which can have at most 72 bytes. Type the password, press Enter, and then press Ctrl+D. The password is visible while you type.
   The command prints `:$2y$12$…`. The hash is everything after the first colon.

   ```bash
   docker run --rm -i --network none httpd:2.4-alpine htpasswd -niBC 12 ''
   ```

3. Add both values to `.env`. The single quotes are needed, because the hash contains `$`.

   ```
   SUPER_ADMIN_EMAIL=admin@example.com
   SUPER_ADMIN_PASSWORD_HASH='<hash>'
   ```

4. Run `docker compose up -d --build` and sign in at `/admin`.

## Slack's documentation

- [Create and configure apps with manifests](https://docs.slack.dev/app-manifests/)
- [Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode)
- [Tokens](https://docs.slack.dev/authentication/tokens)
- [App Home](https://docs.slack.dev/surfaces/app-home)
