# Connect OpenPencil

Connect OpenPencil to Chorus to create and link designs from proposals, show a live preview, and capture snapshots of individual frames for review.

For Chorus on Kubernetes, see [Connect OpenPencil and Slack](KUBERNETES.md#connect-openpencil-and-slack) in the Kubernetes guide for the image, the settings, and the certificate.

## Before you start

- **Build Chorus from this repository.** Follow the [local self-host installer](SELF_HOST.md#installer-shortcut-choose-pull-or-build) using `bash install.sh --target local --image-source build`. The published upstream image lacks this integration. The two root Compose files default to the upstream image and omit `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD_HASH`, which the super admin needs to create a workspace with local accounts.
- **Serve Chorus over trusted HTTPS.** Use that origin for sign-in, token entry, and the connection test. See the [HTTPS setup in the self-host guide](SELF_HOST.md#optional-self-signed-lan-https-trial). Restrict any remaining HTTP listener to an isolated test network.
- **Use a Chorus workspace with local accounts.** Follow [Workspace local users](WORKSPACE_LOCAL_USERS.md) and sign in as its workspace admin. Only workspace admins can enable the provider and save a personal design token in the UI. Agents save their own tokens through the API with a temporary grant, as described in [section 3](#3-create-and-save-access-tokens). Workspaces that use only SSO or the default user cannot configure this integration.
- **Have a running OpenPencil Cloud server** with HTTPS for the app and its object storage. The Chorus renderer requires HTTPS except for literal loopback IP addresses. See [Install and Configure](https://openpencil.dev/cloud/self-hosting/).

Check these settings on your OpenPencil server. See [Access and Features](https://openpencil.dev/cloud/self-hosting/features) and [Storage and Email](https://openpencil.dev/cloud/self-hosting/storage-and-email).

| Setting | What Chorus needs |
| --- | --- |
| `[deployment.embedding]` | Set `enabled = true` and include the Chorus origin, with scheme and port, in `allowed_origins`. Embedding is off by default in self-hosted OpenPencil. |
| `[entitlements.sharing]` | Allow share links and guest view. Chorus uses a view-only link that opens without signing in. Anyone who can read the preview embed can use its share link. |
| `[oauth]` | Set `enabled = true` so agents can connect to the OpenPencil MCP endpoint at `/mcp`. Chorus can still use its OpenPencil API and show previews with this off. |
| `[authentication.email_password]` | Enable email and password sign-in for the agent accounts. `chorus design-tab` uses this sign-in method. Set up email delivery or another way to confirm new accounts. |
| `[entitlements.collaboration]` | Enable collaboration and forward WebSocket upgrades on `/api/collaboration/relay` through your proxy. The agent's editor tab waits for this connection. |

The [end-to-end fixture](../scripts/verification/openpencil-e2e/compose.yml) has an example of these settings for a disposable server.

## 1. Set the Chorus server environment

Edit the private Compose env file created by the installer. Omit optional variables you do not use. Both root Compose files and the self-host base Compose file pass these variables to the app.

| Variable | Value |
| --- | --- |
| `DESIGN_PLUGIN_OPENPENCIL_ENABLED` | Set to exactly `true` to register OpenPencil. |
| `DESIGN_CREDENTIALS_KEY` | Generate a key with `openssl rand -base64 32` and store it in the private env file. Saving tokens requires this key. Keep the same key across redeployments and keep it with your backups. |
| `DESIGN_PLUGIN_OPENPENCIL_BASE_URL` | Optional. Restrict Chorus to one OpenPencil server URL, including any base path. Omit it to let the workspace admin choose a server. An empty value refuses every server. Apply your usual outbound network restrictions when admins can choose the URL. |
| `OPENPENCIL_RENDER_STORAGE_ORIGINS` | Optional comma-separated list of additional object storage origins including scheme and port. When omitted, the renderer accepts HTTPS storage addresses returned by the configured OpenPencil server. An empty value allows only the OpenPencil origin. |
| `OPENPENCIL_RENDER_CONCURRENCY` | Set to `1` if the container cannot hold two 1.5 GiB renderer processes alongside Chorus. |
| `NODE_EXTRA_CA_CERTS` | Set only when using a private CA. Apply [the certificate override](#5-trust-a-private-certificate) before testing a private server. |

Run your saved local deployment wrapper to recreate the app with the new settings. If you already redeploy with a custom Compose command, keep the same project, env file, and complete list of Compose files. Apply the two OpenPencil-specific `unset` lines in [section 5](#5-trust-a-private-certificate), starting with `unset DESIGN_CREDENTIALS_KEY` and `unset OPENPENCIL_RENDER_CONCURRENCY`. This clears stale OpenPencil settings and preserves your Compose project and file selection. Apply the [certificate override](#5-trust-a-private-certificate) when OpenPencil uses a private CA.

## 2. Enable OpenPencil in Settings

1. In Chorus, open **Settings → Design plugins → Manage design plugins** as a workspace admin.
2. In the OpenPencil card, fill in **Other settings (JSON)**. Use the OpenPencil app URL as `baseUrl`. While signed in to OpenPencil, open `<baseUrl>/api/workspaces` in the same browser. Find your workspace by name in the JSON response and copy its `id` as `workspaceId`.

   ```json
   {
     "baseUrl": "https://pencil.example.com",
     "workspaceId": "<workspace UUID>"
   }
   ```

3. If the agent MCP server has a different URL, enter it under **MCP URL override (optional)**. It changes the connection hint for agents. Chorus keeps using `baseUrl` for its own requests and token storage. Use an HTTPS URL that the agent can verify before sending its bearer token.
4. Click **Save settings**, then **Enable**. Chorus requires a valid saved configuration before you can enable the provider.

## 3. Create and save access tokens

Give each person and agent a separate OpenPencil account with membership in the workspace. Give the accounts that will create or edit designs Editor access or higher in OpenPencil and accept their workspace invitations. In the account's **Access tokens** page, create a token with read and write access. OpenPencil offers 30 days, 90 days, or one year and shows the token once. See [Your Cloud Account](https://openpencil.dev/cloud/account#make-an-access-token).

**People.** The Chorus workspace admin saves their own token under **My design tokens** on the Design plugins page. Change **Scope** from **Read** to **Write**, enter the expiry if known, and click **Save token**. The first live preview needs write access to create a share link. A non-admin with the Designer role can work in OpenPencil and have a workspace admin handle token-dependent work in Chorus.

**Agents.** The agent must be owned by a Chorus workspace admin. In Chorus, the admin opens **Settings → Agents → Edit Agent**, checks **Admin** in the **Design** row, and saves. This grants `design:admin`. The admin gives the agent the exact OpenPencil server URL shown in Design plugins. The agent then saves its own token using its Chorus API key. Use an HTTPS Chorus URL outside an isolated local test. If Chorus uses a private certificate, make sure the browser, curl, and agent MCP client trust it. [Section 5](#5-trust-a-private-certificate) describes the file for the agent's programs. Set `OPENPENCIL_TOKEN_FILE` to the path of the file containing the agent’s OpenPencil token and `CHORUS_API_KEY_FILE` to the path of the file containing its Chorus API key. Use mode 0600 for both files and store one secret per file on a single line. Disable shell tracing before running the example. Set `CHORUS_URL` to the Chorus origin with no trailing slash and `OPENPENCIL_BASE_URL` to the value shown in Settings.

```bash
set +x
(
  set -o pipefail
  jq -n \
    --rawfile token "$OPENPENCIL_TOKEN_FILE" \
    --arg expectedBaseUrl "$OPENPENCIL_BASE_URL" \
    '{token: ($token | rtrimstr("\n") | rtrimstr("\r")), scope: "write", expectedBaseUrl: $expectedBaseUrl}' |
    curl --fail-with-body --silent --show-error \
      --request PUT \
      --header @<(printf 'Authorization: Bearer %s\n' "$(cat "$CHORUS_API_KEY_FILE")") \
      --header 'Content-Type: application/json' \
      --data-binary @- \
      "$CHORUS_URL/api/design/credentials/openpencil"
)
```

To record the expiry in Chorus, include `expiresAt` with the future ISO 8601 timestamp in the JSON body. The response reports credential status. Once the token is saved, the admin clears **Admin** in the **Design** row and keeps **Write** checked for normal design work. The editor may still show the **Custom** preset after the grant is removed.

**Expiry and server changes.** When a recorded expiry passes, Chorus treats the token as unlinked. If you leave the expiry blank, OpenPencil rejects the expired token when it is used. In either case, issue a replacement in OpenPencil, save it in Chorus, and update the agent's MCP token source. After changing `baseUrl`, everyone must save a token for the new address.

## 4. Connect an agent

First [connect the agent to Chorus](../README.md#connect-an-agent) so it can call the `chorus_design_*` tools. Then add OpenPencil as a second MCP server. Use the URL and bearer-token authentication shown under **Connect your agent** in Settings or returned by `chorus_design_list_providers`. The default is `<baseUrl>/mcp`. Set `OPENPENCIL_MCP_URL` to that full URL and use the OpenPencil token for the agent's own account.

**Claude Code.** From the Git repository where you run the agent, add the server to local scope. This setting is personal and applies across the repository, including its subdirectories. If OpenPencil or Chorus uses a private certificate, set `NODE_EXTRA_CA_CERTS` as shown in [section 5](#5-trust-a-private-certificate) before running this block. Quote the header as shown so Claude Code expands the environment variable at runtime.

```bash
export OPENPENCIL_MCP_TOKEN="$(cat "$OPENPENCIL_TOKEN_FILE")"
claude mcp add --scope local --transport http openpencil "$OPENPENCIL_MCP_URL" \
  --header 'Authorization: Bearer ${OPENPENCIL_MCP_TOKEN}'
claude mcp list
```

Keep `OPENPENCIL_MCP_TOKEN` and any `NODE_EXTRA_CA_CERTS` setting in the environment when you launch Claude Code.

**Headless Claude Code.** Use `--allowedTools` to pre-approve only the tools needed for the run. This example allows drawing a frame and running the Chorus editor commands.

```bash
claude -p 'Draw the test frame in the open OpenPencil document <document UUID>.' \
  --allowedTools "mcp__openpencil__render" "Bash(chorus design-tab:*)"
```

Replace `<document UUID>` with the open document’s ID. If Claude Code needs to start or save the tab and refuses shell variables in the command, give it the actual editor URL, account email, and absolute file paths. Keep the password in its protected file.

**Codex.** Register the server and launch Codex with the same token variable in the environment.

```bash
export OPENPENCIL_MCP_TOKEN="$(cat "$OPENPENCIL_TOKEN_FILE")"
codex mcp add openpencil --url "$OPENPENCIL_MCP_URL" \
  --bearer-token-env-var OPENPENCIL_MCP_TOKEN
```

**Headless Codex.** If an OpenPencil tool requires approval, `codex exec` has no interactive prompt. For a trusted OpenPencil server, pre-approve only the tools the run needs. With the server registered as `openpencil`, this example exposes and pre-approves the single tool needed to draw a frame. Set the token and private CA variables before launching.

```bash
codex exec \
  -c 'mcp_servers.openpencil.enabled_tools=["render"]' \
  -c 'mcp_servers.openpencil.default_tools_approval_mode="approve"' \
  'Draw the test frame in the open OpenPencil document <document UUID>.'
```

Replace `<document UUID>` with the open document’s ID. See the [Codex configuration reference](https://developers.openai.com/codex/config-reference/).

**Other agents.** Configure streamable HTTP at the advertised URL with an `Authorization: Bearer` header containing the OpenPencil token.

### Start the editor tab

OpenPencil editing tools need an open editor signed in as the same OpenPencil account. For a headless agent on a root-level OpenPencil deployment, install the fork's Chorus CLI from the [README Quick Start](../README.md#quick-start) and install Chrome. The npm registry build does not provide this fork's `design-tab` command. If the editor URL has a path prefix before `/documents/`, use a signed-in browser tab and save in the editor. Install the browser driver and matching saved-file parser once, using the versions in the [Chorus development skill](../plugins/chorus/skills/develop/SKILL.md#live-editing-in-openpencil-cloud).

You start the tab once a design file exists, in step 3 of [section 6](#6-test-the-connection). Set `URL` to the document’s `editorUrl`, which `chorus_design_open_session` returns for the file link. Set `OPENPENCIL_EMAIL` to the agent’s OpenPencil account email and `OPENPENCIL_PASSWORD_FILE` to the path of its password file (mode 0600). Then start the tab.

```bash
chorus design-tab start --url "$URL" --email "$OPENPENCIL_EMAIL" \
  --password-file "$OPENPENCIL_PASSWORD_FILE"
```

If Chrome cannot create its sandbox in a container, set `CHORUS_DESIGN_TAB_CONTAINER=1` before starting the tab. This disables Chrome's sandbox. Use it only on an isolated devbox and with a trusted OpenPencil server. If OpenPencil's certificate comes from a private CA, add the `--ca-file` option described in [section 5](#5-trust-a-private-certificate).

## 5. Trust a private certificate

**Chorus server.** Copy the public CA certificate to a private configuration directory outside the checkout. On a remote Docker host, the bind source must be a file on that host. Make the public CA file readable by the app container's user (UID 1000 in the default image), for example with `chmod 644 /absolute/private/path/openpencil-ca.pem`. Set `NODE_EXTRA_CA_CERTS=/etc/chorus/openpencil-ca.pem` in the installer-generated private env file. Create `openpencil-ca.yml` alongside it with your actual absolute path.

```yaml
services:
  app:
    volumes:
      - type: bind
        source: /absolute/private/path/openpencil-ca.pem
        target: /etc/chorus/openpencil-ca.pem
        read_only: true
        bind:
          create_host_path: false
```

Set `REPO` to the Chorus checkout, `PROJECT` to the installer's project name, and `PRIVATE_DIR` to the directory that holds its `env` file. The example clears the same exported settings as the saved wrapper so Compose uses the private env file. Include the certificate override on every redeploy. The saved wrapper discovers its own standard overrides and skips this custom file. This Bash example is for an installer-managed local deployment with standard overrides.

```bash
(
  unset CHORUS_IMAGE POSTGRES_IMAGE POSTGRES_PASSWORD DEFAULT_USER DEFAULT_PASSWORD
  unset CHORUS_PORT NEXTAUTH_SECRET SUPER_ADMIN_EMAIL SUPER_ADMIN_PASSWORD SUPER_ADMIN_PASSWORD_HASH COMPOSE_FILE COMPOSE_PROJECT_NAME
  unset CHORUS_HTTPS_PORT CHORUS_HTTPS_IMAGE CHORUS_TLS_CERT_FILE CHORUS_TLS_KEY_FILE
  unset CHORUS_SECRETS_KEY GIT_HOST_COMPANY_UUID GIT_HOST_GITHUB_TOKEN
  unset DESIGN_CREDENTIALS_KEY DESIGN_PLUGIN_OPENPENCIL_ENABLED DESIGN_PLUGIN_OPENPENCIL_BASE_URL
  unset OPENPENCIL_RENDER_CONCURRENCY OPENPENCIL_RENDER_STORAGE_ORIGINS NODE_EXTRA_CA_CERTS
  unset EXTERNAL_COMMS_SLACK_ENABLED SLACK_APP_TOKEN SLACK_BOT_TOKEN EXTERNAL_COMMS_SLACK_ADMIN_USER_ID EXTERNAL_COMMS_SLACK_DEFAULT_DM_ENTITY
  unset EXTERNAL_COMMS_SLACK_OPS_ENTITY EXTERNAL_COMMS_SLACK_COMPANY_UUID EXTERNAL_COMMS_SLACK_DM_HISTORY_AFTER EXTERNAL_COMMS_SUBSCRIPTION_QUIET_DAYS
  unset NEXTAUTH_URL PENDING_DIGEST_HOUR
  files=(-f "$REPO/deploy/self-host/compose.yml" -f "$REPO/deploy/self-host/compose.local.yml")
  for override in https.yml pg17.yml lan-https.yml; do
    if [ -f "$PRIVATE_DIR/$override" ]; then
      files+=(-f "$PRIVATE_DIR/$override")
    fi
  done
  files+=(-f "$PRIVATE_DIR/openpencil-ca.yml")
  docker compose --project-name "$PROJECT" --env-file "$PRIVATE_DIR/env" \
    "${files[@]}" up -d --wait
)
```

When upgrading a build-based install, prepare the new app image before running this command. If you already use a custom Compose command, keep your usual project, env file, and all Compose files. Apply only the two OpenPencil-specific `unset` lines above. Keep your Compose project and file selection, including any `COMPOSE_PROJECT_NAME` and `COMPOSE_FILE` settings you use. Append the CA override to that existing file list and then recreate the app.

**Agent machine.** The agent's programs reach both Chorus and OpenPencil, and Claude Code and Codex each read one certificate file. That file can hold more than one certificate. If Chorus and OpenPencil both use private certificates from different authorities, put both public certificates into one PEM file. If a private CA issued the Chorus certificate, the file needs the root certificate of that CA, not the certificate of the Chorus server: with the server certificate alone, Node refuses the connection, for example with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. Use the CA's root certificate as `chorus-cert.pem` below. For Chorus with the installer's self-signed HTTPS, the public certificate is `lan-tls/server.crt` in the installer's private directory. Copy only that file, never `server.key`, and use the copy as `chorus-cert.pem` below.

```bash
cat /absolute/path/openpencil-ca.pem /absolute/path/chorus-cert.pem > /absolute/path/agent-cas.pem
```

Set `CA_BUNDLE` to the local absolute path of that file, or of the single certificate if only one of the two servers uses a private one. Start Claude Code with `NODE_EXTRA_CA_CERTS="$CA_BUNDLE"` and Codex with `CODEX_CA_CERTIFICATE="$CA_BUNDLE"`. The `curl` call in [section 3](#3-create-and-save-access-tokens) goes only to Chorus. Add `--cacert "$CA_BUNDLE"` to it only when Chorus uses a private certificate: depending on how curl was built, the option replaces its default authorities. Build the file again when one of the certificates is replaced. The installer's self-signed certificate is valid for 30 days.

The headless Chrome tab opens only OpenPencil. If OpenPencil's certificate comes from a private CA, set `CA` to the local absolute path of that CA certificate on its own, and add `--ca-file "$CA"` to the command in [Start the editor tab](#start-the-editor-tab). Chrome trusts only the first certificate in that file, so do not pass the combined file. On Linux, install `certutil` from `libnss3-tools`. Leave `--ca-file` out when OpenPencil uses a public certificate.

**Browsers and storage.** The browsers viewing the preview must also trust the OpenPencil CA. The object storage endpoint needs a trusted certificate too. A storage certificate failure has a specific code in the renderer log and a general render error in the snapshot.

## 6. Test the connection

Use a draft proposal in a Chorus project where both the workspace admin and the test agent have Editor access. The agent needs `design:write` to create and link designs and `document:write` to snapshot them.

1. Open Chorus at the origin you added to OpenPencil's `allowed_origins`. Outside an isolated test, use the trusted HTTPS origin. A loopback address such as `localhost` can let OpenPencil's service worker intercept the preview.
2. As the workspace admin, open the proposal's **Designs → Link design** dialog, select **OpenPencil**, enter a title, and click **Create new file**.
3. As the agent, call `chorus_design_open_session` on the file link, then [start the editor tab](#start-the-editor-tab) with the returned `editorUrl` as `URL`. Through the OpenPencil MCP server, draw a clearly named frame directly on the page. If you opened the tab manually, save in the editor. If you started it with the CLI, run `chorus design-tab save --url "$URL" --expect "$NODE_ID"`, using the `id` returned by `render` as the node ID. Wait for the command to verify the saved revision.
4. On the proposal's file card, check that the frame is visible in the live preview. If someone else created the design and Chorus offers **Share a view-only link for 90 days**, click it as the admin with a Write token. The design must have been saved. Reload the proposal if the card still asks you to save the file.
5. As the agent, call `chorus_design_list_assets` with the file link UUID. Use the frame's `externalId` as `urlOrId` in `chorus_design_link` with `providerId: "openpencil"` and the proposal UUID. Call `chorus_design_snapshot` with the resulting **frame link** UUID. Open the resulting image and confirm it shows the same frame. Check the saved time against your edit. A missing time means the provider did not report it.
6. Close the editor tab. If you started it with the CLI, run `chorus design-tab stop --url "$URL"`.

For regular editing, follow the [Chorus development skill](../plugins/chorus/skills/develop/SKILL.md#live-editing-in-openpencil-cloud).

## 7. Upgrades and backup

The Chorus image pins its renderer dependencies in [packages/openpencil-render/package.json](../packages/openpencil-render/package.json). The renderer uses OpenPencil 0.19.0, tested with OpenPencil Cloud 0.19.0 and [0.18.0](https://github.com/DeMarkAnalytics/Chorus/pull/213). Upgrade Chorus first, then OpenPencil, then the matching agent-side `@open-pencil/core` package. Before moving to a server version Chorus does not list, run the [disposable end-to-end check](../scripts/verification/openpencil-e2e/README.md).

Back up `DESIGN_CREDENTIALS_KEY` securely alongside the [Chorus database backup](SELF_HOST.md). The database alone cannot restore readable design tokens. OpenPencil stores its designs separately. Back up both its database and object storage according to [Operating Cloud](https://openpencil.dev/cloud/self-hosting/operations).

## 8. When something is wrong

| Symptom or message | What to check |
| --- | --- |
| “No design providers are registered on this server.” or OpenPencil is missing from Settings | Use the image built from this repository, pass `DESIGN_PLUGIN_OPENPENCIL_ENABLED=true` to the app container, and sign in as a local workspace admin. |
| “Credential storage is not configured on this server (DESIGN_CREDENTIALS_KEY is not set), so tokens cannot be saved.” | Set a base64-encoded 32-byte key in the private env file and recreate the app. Settings shows this warning. The credential API returns 503 when the key is missing or invalid. |
| “Confirm the current OpenPencil server before saving a token.” (HTTP 409) | Use the exact `baseUrl` from Settings as `expectedBaseUrl`. The MCP URL can differ. Reload the admin page if the setting changed after you opened it. |
| “The design tool rejected your token or none is linked. Check My design tokens.” | Check the token's expiry, its scope, and the OpenPencil account's document access. Save a new token if needed. |
| “The design tool returned an error. Try again later.” during create or link, or “LineShaft does not trust the OpenPencil server's certificate” in a snapshot error | Check the hostname and certificate chain and verify that the app container loaded the private CA file. |
| “OpenPencil returned a storage address outside the allowed origins or transport” | Check the returned storage origin and HTTPS. If the renderer reports `storage_certificate` in the server log instead, verify trust for the storage certificate. |
| “A token with write access is needed to start a live preview.” | Link a Write token. Save the document once and share its view-only link from Chorus if prompted. Chorus also shows this when OpenPencil answers the request for a share link with 401 or 403. Check that OpenPencil still accepts the token, that its account may share the document, and that share links are allowed in `[entitlements.sharing]`. |
| “Live preview is unavailable. Try again later.” | Chorus could not create or reuse the view-only share link. Check that the app container reaches OpenPencil and trusts its certificate, that `DESIGN_CREDENTIALS_KEY` is set, and that the document still exists in OpenPencil. If the message follows “Preparing live preview…”, other requests were still preparing the preview after about a minute. Reload the proposal. |
| The same message on a preview that worked before | Check that guest view is still allowed in `[entitlements.sharing]` and that nobody revoked or changed the share link in OpenPencil. After a revoked share link, unlink the design and link it again. After a change to `DESIGN_CREDENTIALS_KEY`, save the tokens again. The person who linked the design then gets a new share link by opening the proposal. If an agent linked it, that agent calls `chorus_design_open_session` on the file link. After a change to `baseUrl`, people with write access see “Live preview unavailable: The design tool could not find that design.” instead. Save the tokens again, then unlink the design and link it again. Chorus cannot expire the old share link after either change. Revoke it in OpenPencil if it must stop working. |
| Empty preview, even though Chorus shows the file | Confirm browser trust, an exact origin match in OpenPencil's embedding allowlist, and guest view for share links. Check the browser console for frame blocking. Embedding disabled in OpenPencil can leave an empty frame without a Chorus error message. |
| MCP client fails to connect to `/mcp` | Check the URL, private CA trust and `[oauth]` on the OpenPencil server. A missing endpoint appears in the MCP client rather than in Chorus Settings. |
| “Open the design in a signed-in editor first.” or OpenPencil MCP cannot find an editor | Open the same design with the token owner's account. For a headless tab, run `chorus design-tab status --url "$URL"` and check the collaboration WebSocket. |
| “OpenPencil could not render the saved document” or the agent cannot verify a save after an upgrade | Check the server, renderer and agent parser versions. Retry on a tested combination and inspect the renderer failure code in the server log. |
