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
   | `declaration` | The settings fields. `validate` checks fields against each other. It must report every value that `commonSettings` cannot read, because core stores what `validate` accepts. `checkWrites` checks a save against the workspace. `prepare` checks new credentials with the service, and throws `ConfigReloadError` when it refuses them. On a save these three get the secrets as plain text. When one of them throws any other error, nothing is saved and the request fails. Chorus logs the type of that error without its message, which could quote a secret. |
   | `commonSettings(values)` | The settings every provider has: enabled, workspace, admin user, default DM entity, ops entity, quiet window, replay start, watchdog. Core reads nothing else. When it throws, or a field's `fromEnv` does, Chorus logs the type of the error without its message, which could quote a secret, and skips this provider: until it is fixed, messages go out as if it were switched off. The other providers keep working. When saved values make it throw, the settings page still loads and saves the provider's form, so that an admin can correct them. It cannot when `commonSettings` also throws on the environment variables and defaults alone. |
   | `connectionKey(values)` | Changes when the connection must be rebuilt, so normally the credentials. |
   | `startProblem(values)` | Optional. Why the provider cannot run with these settings. |
   | `create(values, hooks)` | Returns the running provider. Call `hooks.onOutbound` after each send or read, for the health status, and pass subscriptions to `hooks.subscribe`. |

2. **Add one line to `providers/index.ts`.** The order of the list is the order in which Chorus prefers providers.
3. **Map people.** `identityMapping(<id>, …)` from `config/identity.ts` returns two parts for the setting that links user IDs of
   the service to Chorus users. Spread `field` into that setting's entry in `declaration.fields`, and put `table` in
   `declaration.tables` under the same key. Without `table`, a save succeeds but stores no links. Mentions, approval requests and
   summaries reach only linked people, and only a linked workspace admin can approve something.
4. **Add the texts** to all four files in `messages/`, under `integrations.<id>`: `description`, `connected` (the badge of a
   live connection), `unavailable`, `title` and `help` of each section, and `label` and `help` of each field. A map field also
   needs `keyLabel` and `valueLabel`, and a secret field needs `placeholder`. Each error code from `defineProblems("<id>.", …)`
   needs a text under `integrations.serverErrors.<id>`.
5. **Add an icon** to `src/components/integrations/provider-icon.ts`. Without one, a general icon is shown. Use
   the ID `teams` or `email` for those services, so that the provider replaces their "Not available" card.
6. **Document it**: its variables in `.env.example`, and its ID formats and permissions in `MCP_TOOLS.md`.
7. **Test it** against the contracts below. `__tests__/provider-fallbacks.database.test.ts` shows how a provider without the
   optional features behaves.

With a second provider, add the person's own choice to `deliveryProvider` in `delivery.ts`. Until then a person who is linked
to several enabled providers gets messages from the first one only. An answer to an earlier comment
(`replyToCommentUuid`) always goes to the provider that comment came from.

## Contracts

### Message IDs

- **Within one conversation, IDs sort as text in the order the messages were sent**, in any database collation. Core
  compares them only as text. If the service's IDs do not sort that way, pad them, for example numbers to a fixed length, and
  remove the padding before calling the service.
- An ID never changes, and is unique in its conversation.
- The agent tools accept IDs of up to 200 characters.
- `messageTime(id)` gives the time of a message. `positionAt(date)` gives a position that sorts before every message sent from
  that time on. Core uses these two instead of arithmetic on IDs.
- `thread` is the ID of the message that starts the thread. That first message has no `thread` itself.
- `idProblem(kind, id)` returns the expected format, in words that follow "use", when an ID has another one. The agent tools
  call it before anything is sent, and `text.body` applies the same check to mentions.

### Connection

- `connect(lifecycle)` opens one live connection and rejects when it cannot. Call `lifecycle.connected()` when it is up. Without
  that call, Chorus processes no inbound messages and keeps reconnecting.
- Call `lifecycle.disconnected()` when the connection is lost, but not after `disconnect()`. Pass connection errors to
  `lifecycle.error(error)`.
- Core does all reconnecting, with the delays from the settings. Switch off the reconnecting of the service's SDK.
- `disconnect()` can be called when nothing is connected.
- `configure(values)` brings new credentials. Sends and reads use them at once, the live connection from the next `connect()`.
- `health().lastInboundAt` is the time of the last event from the service. `chorus_external_health` reports its age.

### Direct messages

`isDirectMessage(channel)` guards private conversations: an agent may read only the direct messages of its owner's
linked account, and threads it started. It may ask the service. When it cannot tell, it must reject, and the tool call is refused.
Never return `false` as a guess. Every `ExternalMessage` also carries `directMessage`.

### Sending

- `send` gets text that is already in the service's markup.
- `isDefinitiveSendRejection(error)` returns true only when the service certainly did not accept the message. Everything else,
  such as a timeout or an internal error of the service, counts as "may have arrived". Include your own `ReplayRateLimited`
  and `ExternalThreadUnavailable`, because core can hold another copy of those classes.
- Throw `ReplayRateLimited` with the time to try again when the service limits the rate, and `ExternalThreadUnavailable` when a
  thread is gone.

### Reading

- `read` serves the agent tools and returns every message, in the service's markup.
- `readInbound` serves the replay after a lost connection. It returns only what people wrote, and only messages of the
  requested conversation: without `thread` the top level, with `thread` its replies.
- `onInbound` delivers live messages. Confirm a message to the service only after the receiver has resolved, so that a message
  that could not be stored is delivered again.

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

`body` must not take quadratic time, because a comment has no length limit.

## Declared features and their fallbacks

`capabilities` says what the service supports. Declare a feature only when it works in every case.

| Feature | Meaning | Without it |
|---|---|---|
| `directMessageThreads` | Direct messages have threads. | Every message starts its own conversation: it is sent without a `thread`. A relayed comment names its item and ends with a line that says to reply to this message. The provider reports a quoted reply with `thread` set to the quoted message, and `readInbound` for that `thread` returns the replies that quote it. A plain message goes to the default DM entity and approves nothing. |
| `agentIdentity` | A message can show the agent's name and icon as its author. | The text starts with the agent's name in bold. |
| `sendReceipts` | `findRelayedMessage` can tell whether an earlier send arrived, and `ownThreadRoute` what one of our messages was about. Both find the message by the `sendId` and `route` it was sent with. | Chorus does not repeat a send that may have arrived. It ends the job and logs it, so a message can be missing on the service but is never doubled, and the person still has the notification in Chorus. A certain rejection is still retried. Replies are routed only from the database record. |
| `maxTextLength` | The longest text the service accepts, counted in its own markup. State the hard limit, not a style choice. | Messages from Chorus are shortened and link to the item. An agent's own text over the limit is refused before it is sent. The agent tools allow 4,000 characters or this limit, whichever is lower. |

## Known limits

- **Lost replies.** A reply sent while Chorus is offline is lost when it answers a message that is not linked to a Chorus item,
  because the replay reads only the threads that Chorus knows. In Slack this needs a reply in the thread of such a message.
  Without direct message threads it is more common: there every reply quotes a message.
- **Name and icon are always passed.** Core gives `send` the agent's name and icon for every service. A provider without
  `agentIdentity` must ignore `displayName` and `iconUrl`.
- **Very short text limits.** When `maxTextLength` is below about 110 to 170 characters, depending on the length of
  `NEXTAUTH_URL`, the feedback on a failed reply no longer says that the reply failed. It only points to Chorus.
