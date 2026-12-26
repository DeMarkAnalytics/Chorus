---
status: active
---

# Agent API key rotation

An agent can replace its current API key through MCP. A replacement keeps the original expiration and is returned once. The old credential authenticates for up to five minutes, but cannot rotate while in grace. A subsequent rotation immediately revokes any earlier key still in grace.

Each rotation commits the replacement, grace deadline, revocations and audit record together. Concurrent requests using the same key can commit only one rotation. Audit records contain the agent and key UUIDs and the rotation time.

- [Current change](2026-12-26-self-service-rotation/tech_design.md)
