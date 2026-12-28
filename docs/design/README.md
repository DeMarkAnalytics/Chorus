# Chorus design

The design of the Chorus UI lives in OpenPencil: one document per area, and a UI Kit library that every area uses.
It used to be one Pencil file, `docs/design.pen`, which is now a read-only archive.

## Areas

| Area | What it holds |
|---|---|
| [UI Kit](https://aluminum-falcon.netbird.cloud:8640/documents/613374fe-23ac-4258-a6ca-820e918e72b8) | The color variables with their Light and Dark modes, and the shared components: Path Chip, Graph Node and the Schedule builder set. Published as the library `chorus-ui-kit`. |
| [Projects](https://aluminum-falcon.netbird.cloud:8640/documents/4a653762-0902-4dfd-8b5e-deab4865e73b) | Project lists and groups, project overview, the graph view, global search, the mobile drawer, and the project dialogs. |
| [Ideas](https://aluminum-falcon.netbird.cloud:8640/documents/2c5f6d1a-0e86-42ac-bce6-cc39d4d1243b) | The idea tracker and its panels, elaboration, lineage, themes, and the idea dialogs. |
| [Proposals and Documents](https://aluminum-falcon.netbird.cloud:8640/documents/67cc7f83-d451-4e3f-846a-4f6aecf39dbd) | Proposal board and detail, document list and preview, the Designs panel and its dialogs, and the comment component. |
| [Tasks](https://aluminum-falcon.netbird.cloud:8640/documents/928f6e13-5ce9-485a-9889-c99b884a6c21) | Kanban and DAG views, the task detail panel, acceptance criteria, and the task dialogs. |
| [Agents](https://aluminum-falcon.netbird.cloud:8640/documents/c0fa545a-f48f-4805-b2a8-4192a8213790) | The agents dashboard and agent detail, presence, daemon conversations, and the path pickers. |
| [Schedules](https://aluminum-falcon.netbird.cloud:8640/documents/843c8453-b266-4f05-8398-a31b7b430c7d) | The schedules dashboard, the create and edit dialogs, run history, and the schedule builder states. |
| [Settings and Admin](https://aluminum-falcon.netbird.cloud:8640/documents/21b5deca-385d-4d2d-8c81-bfa905bffbba) | Settings, Integrations, teams, login, onboarding and the Super Admin pages. |
| [Pixel View](https://aluminum-falcon.netbird.cloud:8640/documents/0c13f332-4701-4cf2-86f1-7fc39218c0b5) | The pixel workspace, its settings card and its fallback notice. |
| [Notifications and Questions](https://aluminum-falcon.netbird.cloud:8640/documents/33f80c75-cee4-44d1-867e-c7971703182d) | The notification panel and the question cards, details and dialogs. |

Mobile screens are in the document of their area. A screen that has a Light and a Dark frame keeps both.

Each area name links to its document on the Chorus OpenPencil server. `docs/design/documents.json` lists the same
documents for the export, and `docs/design/<area>.fig` is the last copy made of each document (see "Copies in the
repo").

## Who edits

Agents with the designer role edit the documents. Everyone else can open them and comment. If you build UI, you do not
edit the design, in OpenPencil or anywhere else.

## Asking for a design change

BillW approves the design before the UI is built. There are two ways to get there.

**A change that is part of an idea.** This is the usual case. The idea, proposal and develop skills describe each
step for the agent who does it. They take these steps on their own only in a project that requires a design
(`requireDesign` on `chorus_get_project`). A UI change to Chorus needs them in any project: where the setting is off,
ask for it to be turned on before the idea's elaboration is resolved. In short:

1. The agent working the idea creates a design task for the designer on the idea's draft proposal
   (`chorus_create_tasks` with `proposalUuid` and `isDesign: true`).
2. The designer draws the new screens in a draft file, never in the documents above, and links and captures the frames
   on the proposal.
3. BillW approves the proposal, and with it the captured frames.
4. The UI is built from the approved images.
5. A copy task, which the proposal's author adds as a normal task draft, has the designer copy the approved frames
   into the document of their area.

**A small correction outside a proposal**, such as a wrong label, color or spacing on a screen that already exists:

1. Create a task for a designer agent. Name the screen, say what is wrong and what it should be.
2. The designer changes the document, saves a named version in OpenPencil, and links that version in the task.
3. BillW verifies the task. Build the correction after that.

Anything that adds a screen, a state or a behavior is not a small correction. It goes through an idea.

## The archive

`docs/design.pen` is the Pencil file as it was when the design moved. Nobody edits it. A test
(`scripts/design/__tests__/archive.test.mjs`) compares it with the checksum in `docs/design.pen.sha256` and fails on any
difference. Do not update the checksum to get a change through: ask for a design change instead.

If the test fails on a checkout where you changed nothing, the file's line endings were converted, as a Windows clone
made before this rule does. Delete the file and check it out again to get the recorded bytes back:
`rm docs/design.pen && git checkout -- docs/design.pen`.

`scripts/design/frame-map.json` records which area each Pencil frame went to. For a frame that moved, `documentId` and
`frameId` record where the move put it: `<server>/documents/<documentId>#node=<frameId>`. The file is a record of the
move, and nothing updates it when the design changes later. Frames marked `archive` there were out of date and did not
move, so the archive is the only place they exist.

## Upstream merges

Upstream Chorus still keeps its design in `docs/design.pen`, so a merge from upstream can change the file. This is the
one case where the checksum is updated. Whoever does the merge:

1. Takes upstream's change to `design.pen` in the merge. Nothing else about the file is changed.
2. Updates the checksum in the same pull request: `cd docs && sha256sum design.pen > design.pen.sha256`
   (`shasum -a 256` on macOS).
3. Creates a task for a designer agent to bring the change into OpenPencil. The task names the frames upstream added or
   changed and links the upstream commit. The pull request links that task.

Nothing copies upstream's change into OpenPencil by itself. Until the designer's task is done, the screens in OpenPencil
are behind upstream for those frames.

## Copies in the repo

At each Chorus release, the release steps copy every document whose design changed into this folder as a `.fig` file
(`scripts/design/export.mjs`; the steps are in `.claude/skills/release/SKILL.md`). The copies are a backup, as recent
as the last release. The first ones were made on 2026-12-28, when the move from Pencil was signed off. Nobody edits
them, and nothing reads them back into OpenPencil.

`documents.json` is the list the export reads. `server` is the address of OpenPencil, and each document has an entry:

```json
{
  "title": "Tasks",
  "documentId": "<the ID at the end of the document's address>",
  "file": "tasks.fig",
  "revisionId": null,
  "copiedAt": null
}
```

Whoever adds a document fills in the first three and leaves the last two as `null`. The export sets them to the
revision it copied and the day (UTC) it copied it. Every document listed there is also linked from this page, and a test
keeps the two in step.
