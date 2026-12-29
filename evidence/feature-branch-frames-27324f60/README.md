# Design frames: feature branch switch and idea card

Pictures for Chorus task 27324f60. Not for merge.

The frames were drawn from a local build of `demark/main` at `9ad65d8a9`. When the pictures were posted the branch
head was `56de27967`, two commits later: #333 changes only documentation, and #341 changes other parts (the task board,
the task panel, the criterion evidence and MCP tool texts). Neither changes `messages/`, the project settings dialog, the idea panel, the Feature
branch card, the shared UI components or `globals.css`, so the two screens are the same.

## New frames (`frames/`)

Exported from the OpenPencil documents after the save. Nothing else in the two documents changed.

| Picture | Document | Frame | Layer ID |
|---|---|---|---|
| `projects-branches-light.png` | Projects | Project settings — Branches section (One feature branch per idea) — Light | `109859348:9` |
| `projects-branches-dark.png` | Projects | Project settings — Branches section (One feature branch per idea) — Dark | `109859348:365` |
| `ideas-feature-branch-light.png` | Ideas | Idea panel — Feature branch (Default / On / Off, theme, work started, view only) — Light | `623432062:7` |
| `ideas-feature-branch-dark.png` | Ideas | Idea panel — Feature branch (Default / On / Off, theme, work started, view only) — Dark | `623432062:496` |

## The built screens (`built/`)

Browser captures of the local build with made-up data, to compare with the frames.

| Picture | What it shows |
|---|---|
| `settings-dialogs-light.png`, `settings-dialogs-dark.png` | Project settings, General tab: desktop with the switch off, phone with the switch on, and a private project opened by a reader who is not a project admin |
| `card-states-desktop-light.png`, `card-states-desktop-dark.png` | The seven states of the Feature branch card at the desktop panel width |
| `card-states-phone-light.png`, `card-states-phone-dark.png` | The same seven states at phone width |
| `idea-panels-light.png`, `idea-panels-dark.png` | The idea panel, Overview tab, on desktop and on a phone |

## Known differences between the frames and the captures

- The frames use IBM Plex Sans and IBM Plex Mono, as the other frames of these documents do. The app uses the system
  font, so some lines break at a different word.
- Agents have a letter avatar in the frames and a pixel avatar in the app.
- The idea panel in the frames ends after Lineage. The app goes on with References and Branches and PRs.
- In the Dark settings frame the Delete button of the Danger zone is `#C4574C`, as in the Design section frame beside
  it. The app's dark button is `#8A2C28`. Found by the task review; not changed.
