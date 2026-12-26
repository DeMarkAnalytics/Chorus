---
proposalUuid: 23d8fae3-77da-445d-909b-d4cb39bacf8d
documentUuid: 4fc5a3d2-e4cc-4695-b328-113b3f0e6684
---

# PRD: Self-service rotation of a leaked agent API key

## Background
An agent API key can leak into a session (transcript, logs, pasted output, env dump). Today a human must mint and distribute a replacement. The agent should be able to retire a leaked key itself.

## Requirements
### Functional
- FR-1: An MCP tool `chorus_rotate_api_key`, called with the agent's current valid key, issues a new key for the same agent and returns it once.
- FR-2: The old key keeps working for a short grace window (default 5 minutes), then is rejected.
- FR-3: After a rotation the agent persists the new key by rewriting the place that sets `CHORUS_API_KEY` on its box (a small CLI helper, `chorus agents rotate-key`, calls the tool and does the write). The grace window covers the switch.
- FR-4: Each rotation writes an audit-log entry (agent, time, old-key id, new-key id). The key itself is never logged.
- FR-5: A second rotation inside the grace window ends the first window at once (the older key is revoked immediately).

### Non-functional
- NFR-1: The new key is returned only in the tool response and never stored in plaintext after issue (same hashing as existing keys).
- NFR-2: Rotation needs no extra permission beyond holding a valid key for the agent.

## Assumption to confirm
Elaboration left the persistence question (MCP tool vs. "CLI rewrites the config/env file") open and was verified without a reply to it. This proposal takes the "MCP tool returns the key once; a thin CLI helper does the write" reading. A running process's env cannot change, so already-running sessions keep the old key until the grace window ends and then need a restart.

## Out of Scope
Owner-side UI rotation, owner notification, rate limits, revoked/expired-key recovery, leak prevention.
