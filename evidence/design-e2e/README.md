# Design plugin end-to-end check (fake provider) — Chorus task 36ca700d

Build: `demark/main` at 401f8c12 (+ PR #91 test only). `next dev --turbopack`, fresh PostgreSQL DB, migrations deployed,
`DESIGN_PLUGIN_FAKE=1`, `DESIGN_CREDENTIALS_KEY` set, company in local-auth mode (workspace admin needs it). No tokens appear below.
Users: `admin` (workspace admin), `projadmin` (project admin, not workspace admin), `designer` (designer flag, project editor),
`viewer` (project viewer). Agents: PM agent (`pm_agent` + `design:write`), builder agent (`developer_agent` + `design:read`).

| # | Check | Result |
|---|---|---|
| 1 | `PUT /api/design/config/fake` as project admin / designer | 403 "Workspace admin access required"; as workspace admin 200, `DesignPluginConfig fake enabled=t` |
| 2 | Human token PUT `/api/design/credentials/fake` (admin, write) and agent token PUT with its API key (PM write, builder read) | 200 each; `DesignCredential` rows agent/read, agent/write, user/write, secret stored encrypted. Settings page shows "Connect your agent" with `fake-design` MCP hint (shot 1) |
| 3 | PM agent over MCP: `chorus_design_list_providers` (agentConnection hint present), `chorus_design_create` (fake-file-1), `chorus_design_link` (existing-1) on a draft proposal | both `ok: true`; builder agent's tool list has only `list_providers` and `list_links` |
| 4 | Proposal page as workspace admin and as designer | both see two embeds, Open in editor/Refresh/Unlink/Link design (shots 2); `POST /api/design/links/<id>/session` returns editor and embed URLs for both |
| 5 | Agent `chorus_design_snapshot` on both links, then `chorus_pm_submit_proposal`, then admin approve | rows below: manual, proposal_submit, proposal_approve for each asset; proposal `approved` (shot 4) |
| 6 | Builder `chorus_design_list_links` then GET each `pinnedSnapshot.imageUrl` with its API key | pinned = proposal_approve for both; HTTP 200 `image/png` 70 B |
| 6b | Read-only human (project viewer): image URLs and panel | image 200 `image/png`; panel shows "Pinned · on approval" and no write buttons; create/unlink/snapshot/session all 403 "Missing permission: design:write" (shot 5) |
| 7 | Provider unusable (see note) at submit and approve | both succeed (`approved`); error rows `unsupported: This design provider is not enabled for the workspace`; activities `design_snapshot_failed` for each trigger (shot 6) |

Step 7 note: the fake's failure switch (`setFailureMode`) is in-process only, so a running server cannot flip it. The live run
used a real failure path instead (workspace admin disables the provider after linking). The `setFailureMode("auth")` variant is
covered by the new automated case in PR #91. Revoking the link creator's token does not fail a pin with the fake, which ignores credentials.

## DB rows
Proposal 1 (`DesignSnapshot` joined to `DesignLink`):
```
fake-file-1 | manual           | f | image/png
existing-1  | manual           | f | image/png
existing-1  | proposal_submit  | t | image/png
fake-file-1 | proposal_submit  | t | image/png
existing-1  | proposal_approve | t | image/png
fake-file-1 | proposal_approve | t | image/png
```
Proposal with provider disabled:
```
disabled-case | proposal_submit  | t | (no image) | unsupported: This design provider is not enabled for the workspace
disabled-case | proposal_approve | t | (no image) | unsupported: This design provider is not enabled for the workspace
activities: submitted(agent), design_snapshot_failed(agent), approved(user), design_snapshot_failed(user)
```

## Observations
- A `designer` human cannot link a design token: `setOwnCredential` requires a workspace admin for every human (403), and the
  designer's Settings page has no "My design tokens" section (shot 3), yet the proposal panel tells them "Add your token under My design tokens".
- Embed previews are iframes to the fake host (`fake-design.example`), which does not resolve here, so the frames render blank/broken in shots 2 and 4.
