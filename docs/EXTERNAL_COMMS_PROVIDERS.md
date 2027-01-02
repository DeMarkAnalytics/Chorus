# External Communications Providers

A provider connects Chorus to one messaging service. Slack is the first one. This guide says what a new provider must
supply, what each declared feature means, and what Chorus does when a service lacks it. The agent tools are described in
[MCP_TOOLS.md](./MCP_TOOLS.md#external-communications).

Paths are under `src/services/external-comms/` unless they start with another folder. The types and their exact contracts
are in `provider.ts`; `providers/slack/` is a complete example.

## What Chorus does, and what the provider does

| Chorus core | The provider |
|---|---|
| Decides who gets a message, and in which conversation | Sends it, and opens direct messages |
| Queues, retries and records messages | Says whether a failed send was certainly rejected |
| Writes the text from the `text` helpers | Turns Markdown into the service's markup |
| Routes replies to tasks and agents, and decides what may approve something | Delivers messages, and marks which are direct messages |
| Runs one connection per provider, across all servers | Opens and closes the connection |
| Stores, checks and shows the settings | Declares its settings, and checks credentials before a save |

Core never names a service, never reads `ExternalMessage.raw` and never works out anything from an ID. Import the service's
SDK only in the provider's own folder.

## Add a provider

1. **Create `providers/<id>/`** and export an `ExternalProviderModule`:

   | Member | Purpose |
   |---|---|
   | `id`, `displayName` | The ID in the database, the API and the tools' `provider` input. The name in errors, notices and the settings page. |
   | `connectionName` | What health notices call the live connection. |
   | `declaration` | The settings fields. `validate` checks fields against each other. It must report every value that `commonSettings` cannot read, because core stores what `validate` accepts. `checkWrites` checks a save against the workspace. `prepare` checks new credentials with the service, and throws `ConfigReloadError` when it refuses them. On a save these three get the secrets as plain text. When one of them throws any other error on the new values, nothing is saved and the request fails. Chorus logs the type of that error without its message, which could quote a secret. An error that `validate` throws on the values already saved is dropped and the save goes on, so that an admin can correct them. |
   | `commonSettings(values)` | The settings every provider has: enabled, workspace, admin user, default DM entity, ops entity, quiet window, replay start, watchdog. Core reads nothing else. When it throws, or a field's `fromEnv` does, Chorus logs the type of the error without its message, which could quote a secret, and skips this provider: until it is fixed, messages go out as if it were switched off. The other providers keep working. When saved values make it throw, the settings page still loads and saves the provider's form, so that an admin can correct them. It cannot when `commonSettings` also throws on the environment variables and defaults alone. |
   | `connectionKey(values)` | Changes when the connection must be rebuilt, so normally the credentials. |
   | `startProblem(values)` | Optional. Why the provider cannot run with these settings. |
   | `create(values, hooks)` | Returns the running provider. Call `hooks.onOutbound` after each send or read, for the health status, and pass subscriptions to `hooks.subscribe`. |

2. **Add one line to `providers/index.ts`.** The order of the list is the order in which Chorus prefers providers.
3. **Map people.** `identityMapping(<id>, …)` from `config/identity.ts` returns two parts for the setting that links user IDs of
   the service to Chorus users. Spread `field` into that setting's entry in `declaration.fields`, and put `table` in
   `declaration.tables` under the same key. Without `table`, a save succeeds but stores no links. Mentions, approval requests,
   pull requests that can be merged, and summaries reach only linked people, and only a linked workspace admin can approve something.
4. **Add the texts** to all four files in `messages/`, under `integrations.<id>`: `description`, `connected` (the badge of a
   live connection), `unavailable`, `title` and `help` of each section, and `label` and `help` of each field. A map field also
   needs `keyLabel` and `valueLabel`, and a secret field needs `placeholder`. Each error code from `defineProblems("<id>.", …)`
   needs a text under `integrations.serverErrors.<id>`.
5. **Add an icon** to `src/components/integrations/provider-icon.ts`. Without one, a general icon is shown. Use
   the ID `teams` or `email` for those services, so that the provider replaces their "Not available" card.
6. **Document and pass through its settings.** List its environment variables in `.env.example` and `deploy/self-host/.env.example`, and its ID formats and permissions in `MCP_TOOLS.md`.
   Pass the variables through in `docker-compose.yml`, `docker-compose.local.yml` and `deploy/self-host/compose.yml`. Clear shell values for those variables before running Compose in both `deploy/self-host/install-local.sh` and `deploy/self-host/deploy-local.sh`.
   The Compose settings test scans for `EXTERNAL_COMMS_` and `SLACK_` prefixes. For names with those prefixes, also update the `unset` commands in `docs/CONNECT_SLACK.md` and `docs/CONNECT_OPENPENCIL.md` that the test checks.
   If the provider uses another prefix, extend the test to cover those variables.
7. **Test it** against the contracts below. `__tests__/provider-fallbacks.database.test.ts` shows how a provider without the
   optional features behaves.

With a second provider, add the person's own choice to `deliveryProvider` in `delivery.ts`. Until then a person who is linked
to several enabled providers gets messages from the first one only. An answer to an earlier comment
(`replyToCommentUuid`) always goes to the provider that comment came from.

## Contracts

### Message IDs

- **Within one channel, its threads included, IDs sort as text in the order the messages were sent**, in any database collation. Core
  compares them only as text. If the service's IDs do not sort that way, pad them, for example numbers to a fixed length, and
  remove the padding before calling the service.
- An ID never changes, and is unique in its channel, threads included.
- The agent tools accept IDs of up to 200 characters.
- `messageTime(id)` gives the time of a message. `positionAt(date)` gives a position that sorts before every message sent from
  that time on. Core uses these two instead of arithmetic on IDs.
- `thread` is the ID of the message that starts the thread. That first message has no `thread` itself.
- **Report a thread under the channel it was started in**, also when the service makes each thread a channel of its own. `channel`
  is then the parent channel, and the adapter finds the service's thread channel from `channel` and `thread`. Core ignores a live
  message that is neither a direct message nor in a thread, so a reply reported under the thread's own channel is lost.
  - Return the parent channel everywhere else too: from `send`, `findRelayedMessage`, `read` and `readInbound`, and in
    `ExternalThreadUnavailable`. Core compares or stores them under the `channel` it passed. `permalink` gets only the
    parent channel and the message ID.
  - **Check that the thread belongs to `channel`** before each read and send, and throw `ExternalThreadUnavailable` when it does
    not. An agent chooses both IDs, and core checks access only for `channel`. Without this check, an agent could pass the ID of
    someone else's direct message channel as `thread` and read it. When the check itself fails, pass that error on instead:
    `ExternalThreadUnavailable` is final for core.
- `idProblem(kind, id)` returns the expected format, in words that follow "use", when an ID has another one. The agent tools
  call it before anything is sent, and `text.body` applies the same check to mentions.

### Connection

- `connect(lifecycle)` opens one live connection and rejects when it cannot. Call `lifecycle.connected()` when it is up. Without
  that call, Chorus processes no inbound messages and keeps reconnecting.
- Call `lifecycle.disconnected()` when the connection is lost, but not after `disconnect()`. Pass connection errors to
  `lifecycle.error(error)`.
- Core does all reconnecting, with the delays from the settings. Switch off the reconnecting of the service's SDK.
- **The one exception is a session that the service resumes without a gap.** Some services ask clients to reconnect as a matter of
  routine, and then deliver what was missed. The adapter can resume such a session itself and not report it. When the service
  refuses, or it takes more than a few seconds, call `disconnected()`: only then does core reconnect and replay what was missed.
  `disconnect()` must also end an attempt to resume.
- **An outage of five minutes notifies people.** It starts with the first `disconnected()` or failed `connect()`, and ends once
  a new connection has lasted as long as the watchdog's short-session setting. Shorter connections in between don't end it. When
  there is still no connection after five minutes, every workspace admin gets "inbound is unhealthy" once, and "inbound
  recovered" when the outage ends. "Failed to rebuild three times" never comes before "unhealthy". A shorter outage is only
  logged, with its length, but `chorus_external_health` shows it at once. A restart of Chorus neither starts the five minutes
  again nor loses the "recovered", but turning the provider off ends an outage that was not reported yet. Nobody is notified
  while neither an ops entity nor a default DM entity is set.
- `disconnect()` can be called when nothing is connected.
- `configure(values)` brings new credentials. Sends and reads use them at once, the live connection from the next `connect()`.
- `health().lastInboundAt` is the time of the last event from the service. `chorus_external_health` reports its age.

### Direct messages

`isDirectMessage(channel)` guards private conversations: an agent may read only the direct messages of its owner's
linked account, and threads it started. It may ask the service. When it cannot tell, it must reject, and the tool call is refused.
Never return `false` as a guess. Every `ExternalMessage` also carries `directMessage`.

### Sending

- `send` gets text that is already in the service's markup, apart from [Chorus's own words](#text).
- `isDefinitiveSendRejection(error)` returns true only when the service certainly did not accept the message. Everything else,
  such as a timeout or an internal error of the service, counts as "may have arrived".
- **When the service splits a long text into several messages**, return the ID of the first one as `ts` from `send` and
  `findRelayedMessage`, so that the next answer goes there, and the others as `laterParts` when each of them can start a thread.
  Core records them for good and treats all parts as one conversation, also for notices and approvals. A service that never splits
  a text needs none of this.
- `ownThreadRoute` is only asked about a message without such a record, for example when a reply comes before the send is confirmed.
  Answer for each part with the route or `sendId` of the whole message. When it is not certain which message a part belongs to,
  return nothing, or a `sendId` that no notice has when it may be a notice: replies there then never count as approvals.
  `providers/slack/split.ts` shows how Slack's parts are recognized.
- Throw `ReplayRateLimited` with the time to try again when the service limits the rate, and `ExternalThreadUnavailable` when a
  thread is gone. Core counts both as certain rejections, and names the provider when it passes them to an agent.

### Reading

- `read` serves the agent tools and returns every message, in the service's markup. With a `thread`, the first page must have the
  message that starts the thread, also when `limit` is 1. Without it, `chorus_external_subscribe_thread` fails.
- `readInbound` serves the replay after a lost connection. It returns only what people wrote, and only messages of the
  requested conversation: without `thread` the top level, with `thread` its replies.
- Both take a `ReadRequest`:

  | Field | Meaning |
  |---|---|
  | `after` | Return only messages whose ID sorts after this one. It is a message ID or a position, such as the replay start from `commonSettings`, so a message with this ID need not exist. Without it, return the whole conversation. `read` never gets it. `findRelayedMessage` has its own `after` with the same meaning, always from `positionAt`. |
  | `cursor` | The `cursor` that the page before returned, in the provider's own format. The last page returns none. A replay asks for page after page with the same other fields, and starts again when a cursor comes back twice. In `read` it comes from an agent, so it can be any text. Never request it as an address, and never take the conversation from it. If the service returns the address of the next page, keep only its page token. |
  | `limit` | How many messages the caller wants on a page. `read` gets 1 to 50. `readInbound` gets none, so choose the page size there. |

- `onInbound` delivers live messages. Confirm a message to the service only after the receiver has resolved, so that a message
  that could not be stored is delivered again.
- **When the service has no confirmations**, the adapter must act on a rejection itself. Give the receiver the same message again after a
  short pause. That is safe, because core stores each message once. Expect rejections for a few seconds after `connected()`, until
  core has recorded the connection. If it still rejects after that, close the connection and call `lifecycle.disconnected()`: the
  replay after the reconnect reads the message from the service. The replay covers the admin user's direct messages and the
  threads that Chorus follows. A new direct message from someone else is lost if it was never stored. End these tries when the
  connection ends, also through `disconnect()`, so that a late one cannot report the next connection as lost.

### How often core calls the provider

Core calls these methods again each time, so an adapter that always asks the service can reach its rate limit.

| Method | Called |
|---|---|
| `openDirectMessage` | For each `chorus_external_dm`, approval request, pull request that can be merged, and summary, also for a retry. For a relayed comment only until its channel is known. For most tool calls that name a direct message channel, to check that it belongs to the agent's owner. Core compares the two IDs, so return the same one each time. Once more when a server takes over the connection. Cache the channel of each user until `configure` brings new credentials, and don't cache a failure. |
| `isDirectMessage` | For each agent tool call that names a channel. Without `directMessageThreads`, a second time for a post in a thread. |
| `readInbound` | After each connect, for the admin user's direct messages and for every thread that was followed or active within the subscription window: one call per page, one after the other. Between connects only for single threads, and for a conversation whose read failed. After `ReplayRateLimited`, core continues at the same page at the time you gave. After any other error, it starts that conversation again from the first page every 15 seconds until it succeeds. `ExternalThreadUnavailable` ends the replay of that thread. |
| `permalink` | For every message on a page that an agent reads, all at once, and one failure fails that read. Also once for each post, each subscription and each incoming message. Build the address without a request if the service allows it. |

### Text

`text` builds the service's markup. A wrong escape can ping a whole channel, so test these with hostile input.

| Helper | Input |
|---|---|
| `body(markdown)` | A Chorus comment. A mention of a Chorus user or agent becomes `@` and the name, and pings nobody. |
| `body(markdown, { mentions: true })` | The text of an agent tool. `@[Name](external:<user ID>)` outside fenced code and backticks pings that user. An ID in another format throws. |
| `literal(text)`, `literalWithoutLinks(text)` | Titles, names and questions, shown as they were typed. |
| `bold`, `italic`, `quote` | Text that is markup already. |
| `link(url, label)` | A plain address, which the helper escapes, and a label that is markup already. |
| `errorMark` | No input. The sign in front of an error. |

`body` must not take quadratic time, because a comment has no length limit. It also decides what to do with Markdown that the
service can't show. For Slack it turns a table into a list with one line per row, and leaves out the `Claude-Session`, `Codex-Session`
and `Session-Origin` lines at the end of a comment. With `mentions`, a table that mentions a user in a column name stays as it was typed,
because the list doesn't show every column name in full.

**Chorus's own words are not escaped.** Core puts plain text and line breaks between the parts that the helpers build, such as
`" on task "`, `"(3 hours ago)"` or `"Reply to this message to answer "`, also inside `bold`, `italic` and the label of `link`.
Slack accepts them as they are. A service that needs `.` or `(` escaped would refuse the message, and one that takes HTML would
lose the line breaks. For such a service:

1. Let every helper, and `errorMark`, put a private character such as `\uE001` before the markup it makes, and `\uE002` after it.
   Mark only the helper's own markup, never the `markup` or `label` it was given:
   `bold: markup => mark("<b>") + markup + mark("</b>")`, and `literal: text => mark(escape(text))`. Marks must not nest, so mark the
   result of `body` once and use no marked helper inside it.
2. Remove both characters from the input of `body`, `literal`, `literalWithoutLinks` and the address of `link`, so that nobody can
   pass off typed text as markup. Don't use the NUL character, which PostgreSQL can't store.
3. In `send`, escape the text outside the marks, convert its line breaks, and remove the marks.
4. Set `maxTextLength` a little below the service's limit, because core measures the text before `send` changes it.

## Declared features and their fallbacks

`capabilities` says what the service supports. Declare a feature only when it works in every case.

| Feature | Meaning | Without it |
|---|---|---|
| `directMessageThreads` | Direct messages have threads. | Every message starts its own conversation: it is sent without a `thread`. A relayed comment names its item and ends with a line that says to reply to this message. The provider reports a quoted reply with `thread` set to the quoted message, and `readInbound` for that `thread` returns the replies that quote it. A plain message goes to the default DM entity and approves nothing. |
| `agentIdentity` | A message can show the agent's name and icon as its author. | The text starts with the agent's name in bold. |
| `sendReceipts` | `findRelayedMessage` can tell whether an earlier send arrived, and `ownThreadRoute` what one of our messages was about. Both find the message by the `sendId` and `route` it was sent with. | Chorus does not repeat a send that may have arrived. It ends the job and logs it, so a message can be missing on the service but is never doubled, and the person still has the notification in Chorus. A certain rejection is still retried. Replies are routed only from the database record. |
| `maxTextLength` | The longest text the service accepts, counted in its own markup. State the hard limit, not a style choice, apart from the margin in step 4 under [Text](#text). | Messages from Chorus are shortened and link to the item. An agent's own text over the limit is refused before it is sent. The agent tools allow 4,000 characters or this limit, whichever is lower. |

## Known limits

- **Lost replies.** A reply sent while Chorus is offline is lost when it answers a message that is not linked to a Chorus item,
  because the replay reads only the threads that Chorus knows. In Slack this needs a reply in the thread of such a message.
  Without direct message threads it is more common: there every reply quotes a message.
- **Replies under a later part of a split Slack message, before the send is confirmed.** If Slack does not copy the metadata to every
  part, and the same agent sent another split message within ten seconds, such a reply is handled like one to an unknown message.
- **Later parts of Slack messages from before parts were recorded.** They are recognized only when Slack copied the metadata to them.
  Otherwise a reply under such a part is handled like one to an unknown message, and never as an approval if it may be a notice.
- **Name and icon are always passed.** Core gives `send` the agent's name and icon for every service. A provider without
  `agentIdentity` must ignore `displayName` and `iconUrl`.
- **Very short text limits.** When `maxTextLength` is below about 110 to 170 characters, depending on the length of
  `NEXTAUTH_URL`, the feedback on a failed reply no longer says that the reply failed. It only points to Chorus.
