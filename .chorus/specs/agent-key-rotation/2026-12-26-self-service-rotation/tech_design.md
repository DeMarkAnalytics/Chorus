---
proposalUuid: 23d8fae3-77da-445d-909b-d4cb39bacf8d
documentUuid: af1c9d99-9f82-4556-a1f0-3fd8c2adbf65
---

# Technical Design: Agent API key rotation

## Overview
Add a rotate operation to the existing agent API-key service, expose it as an MCP tool, and wrap it in a CLI helper. Work lands in the DeMarkAnalytics/Chorus fork (base `demark/main`).

## Data Model
Add `graceUntil` (nullable timestamp) to the API-key record. Rotation creates a new key row for the same agent and sets `graceUntil = now + grace` on the old row. Auth treats a key with `graceUntil` in the past as invalid.

## API / MCP
- Service `rotateAgentKey(agentUuid, presentedKeyId)`: one transaction; creates the new key, sets the old key's `graceUntil`, revokes any older key still in grace, writes the audit entry.
- MCP tool `chorus_rotate_api_key` (no args): resolves the caller from the presented key, calls the service, returns `{ apiKey, expiresOldKeyAt }` once.

A credential that already has a grace deadline cannot rotate, even while it can still authenticate. Rotations serialize on the agent row, then lock and recheck the presented key. Two concurrent requests presenting the same key yield exactly one rotation and audit record.

The replacement retains the presented key's name and original expiration. The response reports the earlier of the original expiration and the five-minute grace deadline.

## Verification
- Exercise overlapping rotations against PostgreSQL and assert one replacement and one audit record.
- Confirm a key in grace can authenticate but cannot rotate, and the next rotation revokes that key.

## CLI
`chorus agents rotate-key`: calls the tool with the current `CHORUS_API_KEY`, then updates the file that sets it (the daemon/agent env file located by the existing config lookup) with a 0600 write, and prints only the file path and the old-key cut-off time. It never prints the key.

## Module Contracts
- The tool returns the key in the response body only. Logs, audit entries and CLI output never contain it.
- Grace default is a server constant (5 minutes).

## Risks
- Env vars of running processes do not change: documented, covered by the grace window.
- The CLI cannot know every place an agent stores the key: it updates the one resolved file and reports it. The implementer must verify the real location on agent boxes.
