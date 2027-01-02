# Colors in Ideas and Projects: pictures from the running app

Not for merge. These pictures belong to the task "New colors in Ideas and Projects" (e4469f3e).

They are from a production build (`next build`, `next start`) of the commit `c84d63e25`, with made-up data
(`scripts/seed.mjs`, `seed2.mjs`, `seed3.mjs`), taken with headless Chrome at 2x and reduced to half. Each screen is
in light and dark. The theme is changed on the open page, through the class on `<html>`, without a reload. The page
text is in Geist, as the app loads it (`document.fonts`: Geist and Geist Mono loaded).

| Screen | Light | Dark |
|---|---|---|
| Overview, Ideas view: the four groups with their dots, the marks of the ideas, "Questions pending", the folder dots of two agents | `tracker-light.png` | `tracker-dark.png` |
| The same next to the approved frame (left: approved, right: built) | `compare-tracker-light.png` | `compare-tracker-dark.png` |
| Overview, Lineage view | `lineage-light.png` | `lineage-dark.png` |
| Overview, Stats view: tiles, task bar with its legend, activity dots by kind | `stats-light.png` | `stats-dark.png` |
| Overview on a phone (390 px) | `tracker-phone-light.png` | `tracker-phone-dark.png` |
| Idea panel, Overview tab: timeline and task bar | `panel-overview-light.png` | `panel-overview-dark.png` |
| Idea panel, Overview tab of an open idea | `panel-overview-open-light.png` | `panel-overview-open-dark.png` |
| Idea panel, Overview tab of a theme with three derived ideas (before the fix round, see below) | `panel-overview-theme-before-light.png` | `panel-overview-theme-before-dark.png` |
| Idea panel, Proposal tab: square type tags with icon (one unknown type: "Other"), task pills with "Closed" | `panel-proposal-light.png` | `panel-proposal-dark.png` |
| Idea panel, Proposal tab of a draft: six document types | `panel-proposal-draft-light.png` | `panel-proposal-draft-dark.png` |
| Idea panel, Tasks tab | `panel-tasks-light.png` | `panel-tasks-dark.png` |
| Idea panel, Activity tab | `panel-activity-light.png` | `panel-activity-dark.png` |
| Idea panel, Elaboration tab: rounds that are answered and pending, "Follow-up" | `panel-questions-states-light.png` | `panel-questions-states-dark.png` |
| Idea panel, Elaboration tab with an open first round | `panel-questions-open-light.png` | `panel-questions-open-dark.png` |
| Idea panel on a phone | `panel-phone-light.png` | `panel-phone-dark.png` |
| Idea "Actions" menu | `actions-menu-light.png` | `actions-menu-dark.png` |
| Idea "Actions" menu, pointer on "Delete Idea" | `actions-menu-delete-hover-light.png` | `actions-menu-delete-hover-dark.png` |
| Idea "Actions" on a phone | `actions-sheet-phone-light.png` | `actions-sheet-phone-dark.png` |
| Proposal menu (pending), pointer on "Reject" | `menu-proposal-pending-light.png` | `menu-proposal-pending-dark.png` |
| Proposal menu (draft), pointer on "Delete Proposal" | `menu-proposal-draft-light.png` | `menu-proposal-draft-dark.png` |
| Team menu, pointer on "Delete team" | `menu-teams-light.png` | `menu-teams-dark.png` |
| Proposal editor: document rows with the icon of their type | `editor-documents-light.png` | `editor-documents-dark.png` |
| Project list: complete, running and empty projects | `projects-list-light.png` | `projects-list-dark.png` |
| Project grid | `projects-grid-light.png` | `projects-grid-dark.png` |
| Page of a project group | `group-shop-light.png` | `group-shop-dark.png` |
| Page of a project group without projects | `group-later-light.png` | `group-later-dark.png` |
| Sidebar inside a project: "Tasks" selected, "Projects" without fill | `sidebar-in-project-light.png` | `sidebar-in-project-dark.png` |
| Sidebar on Projects | `sidebar-projects-light.png` | `sidebar-projects-dark.png` |
| Sidebar on Settings | `sidebar-settings-light.png` | `sidebar-settings-dark.png` |
| Window "New Idea" | `dialog-new-idea-light.png` | `dialog-new-idea-dark.png` |
| Window "Project settings", scrolled to the danger zone | `dialog-project-settings-light.png` | `dialog-project-settings-dark.png` |
| Window "Move idea" | `dialog-move-idea-light.png` | `dialog-move-idea-dark.png` |
| Window "Set parent idea" | `dialog-set-parent-light.png` | `dialog-set-parent-dark.png` |
| Window "New Project Group" | `dialog-new-group-light.png` | `dialog-new-group-dark.png` |
| Window "New Project" | `dialog-new-project-light.png` | `dialog-new-project-dark.png` |

## Fix round after the first review

These pictures are from a production build of the commit `8187ef179`, taken the same way, with `scripts/seed4.mjs`
on top of the other data. `facts-fix.log` is what `scripts/shots2.mjs fix` read from the page.

| Screen | Light | Dark |
|---|---|---|
| Idea panel, Overview tab of a theme: the state pills of the three derived ideas have their outline | `panel-overview-theme-light.png` | `panel-overview-theme-dark.png` |
| Idea panel, Overview tab: the reports list with the square type tag and its icon | `panel-overview-reports-light.png` | `panel-overview-reports-dark.png` |
| Document panel of a report, opened from the reports list | `document-panel-report-light.png` | `document-panel-report-dark.png` |
| Document panel of a tech design, opened from the Proposal tab | `document-panel-proposal-light.png` | `document-panel-proposal-dark.png` |
| Overview, Ideas view: the headings of the groups in the usual text color | `tracker-headings-light.png` | `tracker-headings-dark.png` |
| Project list: the handle that moves a project group | `projects-group-handles-light.png` | `projects-group-handles-dark.png` |
| Window "Move idea" with the warning about a person without access | `dialog-move-idea-blocked-light.png` | `dialog-move-idea-blocked-dark.png` |

Read from the page (light / dark):

- **State pill of a derived idea:** "Human Conduct Required" `#705D04` on `#EEE3BA`, outline `#AC9118` / `#CBB352`
  on `#43390F`, outline `#806B04`. "To Do" `#55625F` on `#E7EEEA`, outline `#DCE5E2` / `#A3B5B0` on `#223330`,
  outline `#2E403D`. Before the fix the outline had no width.
- **Type tag** in the reports list and on the document panel: `#55625F` on `#E7EEEA` / `#A3B5B0` on `#223330`,
  corner radius 4 px, no outline, one icon.
- **Heading of an idea group:** `#14211F` / `#E8F0EC`, the usual text color. The number beside it `#55625F` /
  `#A3B5B0`.
- **Handle of a project group:** `#55625F` / `#A3B5B0`. Before: 60 % of that gray, 2.5 to 1 in light.
- **Counts in the warning of the move window:** `#705D04` on `#EEE3BA` / `#CBB352` on `#43390F`, 5.0 and 5.5 to 1.
  Before: 80 % of that text color, 3.4 and 4.1 to 1.
- **Contrast:** 14 readings of all text on these screens. The lowest is 5.0. No text is under 4.5.
- **Text cut with "…":** none.

Not in the pictures: the heading of an empty group of ideas. The idea list leaves a group without ideas out
(`idea-tracker-list.tsx`: "only show groups with ideas"), so no screen shows that heading. Its class is changed
and a test renders the group by itself.

## Read from the page

`scripts/shots2.mjs` prints what it reads from the computed styles while it takes the pictures. `facts.log` is that
output.

- **Contrast:** 68 readings of all text on the screens above, in light and dark. The lowest is 4.84
  (the red entry of a menu in dark). No text is under 4.5.
- **Marks of an idea** (light / dark, text on fill, outline): a person acts `#705D04` on `#EEE3BA`, `#AC9118` /
  `#CBB352` on `#43390F`, `#806B04`. An agent works `#025FAC` on `#D0E5FE`, `#5397E0` / `#79B8FE` on `#213B57`,
  `#386FAA`. Open `#55625F` on `#E7EEEA` / `#A3B5B0` on `#223330`. Done `#AC1B77` on `#FED6E9` / `#FD8AC8` on
  `#562640`. These are the values of the approved frame.
- **Selected sidebar entry:** fill `#DDE9E3` / `#1A4D48`, word `#0E3B38` / `#F1F6F2`, icon in the main color.
  Inside a project "Projects" has the usual text color, the icon in the main color and no fill.
- **Red menu entry:** at rest `#C62828` / `#E5665C` without fill. Under the pointer `#A73630` on `#E7EEEA` /
  `#F8968B` on `#2A3D3A`.
- **Type tags of the proposal tab:** corner radius 4 px, `#55625F` on `#E7EEEA` / `#A3B5B0` on `#223330`.
- **Progress:** bar in the main color and a gray number. At 100 % bar and number are `#066F16` / `#81C680`.

- **Text cut with "…":** none on the desktop screens of this task (22 screens read). On a phone the long titles
  of ideas end in "…", from the class they had before. In the proposal editor two titles in the list of references
  end in "…"; that list belongs to another color task.

## Where the built page differs from the approved frame

- **Dots of the idea groups.** The frame draws them in the outline color of the family (`#AC9118`, `#5397E0`,
  `#E369AC`). The built page uses the text color of the family (`#705D04`, `#025FAC`, `#AC1B77`), as the color
  table says for a status as a dot. The outline color has a contrast of 2.8 on the page in light.
- The sidebar of the frame is older than the app. It is not part of this task.

## Not in the pictures

- The menus of the users page and of a schedule. In this made-up workspace the users page is closed (it needs a
  local sign-in) and the schedules are view only. Both use the same shared entry, and a test reads every menu of
  the app for a red of its own.
- On a phone, in the Lineage view, a derived idea with two marks has no room for its title, and the second mark
  runs 61 px past the row into the date (`scripts/over.mjs`). The title already has no width there, so the row was
  too narrow before the marks got their outline. The layout of the row is not changed by this task.
