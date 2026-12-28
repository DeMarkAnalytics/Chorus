# Sets on the idea's page, the task panel and the Kanban: screenshots

Taken from a local production build of the branch with invented data (project "Tasks app"). Not for merge.
`scripts/` holds what made them: `seed.mjs` and `seed2.mjs` (data), `shots.mjs` (browser steps), `compare.py` (side-by-side sheets), `index.py` (this page).

## Side by side with the approved pictures

Left: approved picture. Right: built screen.

### dialog-dark

<img src="compare/dialog-dark.png" width="900">

### dialog-light

<img src="compare/dialog-light.png" width="900">

### dialog-mobile

<img src="compare/dialog-mobile.png" width="900">

### dialog-reason-missing

<img src="compare/dialog-reason-missing.png" width="900">

### idea-allowed

<img src="compare/idea-allowed.png" width="900">

### idea-can-start

<img src="compare/idea-can-start.png" width="900">

### idea-closed-pr

<img src="compare/idea-closed-pr.png" width="900">

### idea-dark

<img src="compare/idea-dark.png" width="900">

### idea-finished

<img src="compare/idea-finished.png" width="900">

### idea-light

<img src="compare/idea-light.png" width="900">

### idea-mobile

<img src="compare/idea-mobile.png" width="900">

### idea-view-only

<img src="compare/idea-view-only.png" width="900">

### kanban-both

<img src="compare/kanban-both.png" width="900">

### kanban-dark

<img src="compare/kanban-dark.png" width="900">

### kanban-light

<img src="compare/kanban-light.png" width="900">

### kanban-mobile

<img src="compare/kanban-mobile.png" width="900">

### task-dark

<img src="compare/task-dark.png" width="900">

### task-light

<img src="compare/task-light.png" width="900">

### task-menu

<img src="compare/task-menu.png" width="900">

### task-mobile

<img src="compare/task-mobile.png" width="900">

### task-refused

<img src="compare/task-refused.png" width="900">

### task-started

<img src="compare/task-started.png" width="900">

### task-view-only

<img src="compare/task-view-only.png" width="900">

## Idea's page

**Waiting sets, whole panel**

<img src="screens/idea-waiting-panel-light.png" width="380"> <img src="screens/idea-waiting-panel-dark.png" width="380">

**Waiting sets**

<img src="screens/idea-waiting-light.png" width="380"> <img src="screens/idea-waiting-dark.png" width="380">

**A set that can start**

<img src="screens/idea-can-start-light.png" width="380"> <img src="screens/idea-can-start-dark.png" width="380">

**A set that a person let start**

<img src="screens/idea-allowed-light.png" width="380"> <img src="screens/idea-allowed-dark.png" width="380">

**Finished sets, the third in progress**

<img src="screens/idea-finished-light.png" width="380"> <img src="screens/idea-finished-dark.png" width="380">

**Closed PR, branch without a PR, status read from GitHub**

<img src="screens/idea-closed-pr-light.png" width="380"> <img src="screens/idea-closed-pr-dark.png" width="380">

**Branch without a PR**

<img src="screens/idea-branch-without-pr-light.png" width="380"> <img src="screens/idea-branch-without-pr-dark.png" width="380">

**A person who can only view: no button**

<img src="screens/idea-view-only-light.png" width="380"> <img src="screens/idea-view-only-dark.png" width="380">

**Phone**

<img src="screens/idea-waiting-mobile-light.png" width="380"> <img src="screens/idea-waiting-mobile-dark.png" width="380">

**Idea without sets: no section, card text unchanged**

<img src="screens/idea-no-sets-light.png" width="380">

**Keyboard focus on the button**

<img src="screens/idea-button-focus-light.png" width="380">

## Dialog "Let this set start"

**Open**

<img src="screens/dialog-light.png" width="380"> <img src="screens/dialog-dark.png" width="380">

**Reason missing**

<img src="screens/dialog-reason-missing-light.png" width="380"> <img src="screens/dialog-reason-missing-dark.png" width="380">

**Filled**

<img src="screens/dialog-filled-light.png" width="380">

**Phone**

<img src="screens/dialog-mobile-light.png" width="380"> <img src="screens/dialog-mobile-dark.png" width="380">

**Afterwards: who allowed it and why**

<img src="screens/idea-after-allowing-light.png" width="380"> <img src="screens/idea-after-allowing-dark.png" width="380">

## Task panel

**Whole panel**

<img src="screens/task-waiting-panel-light.png" width="380"> <img src="screens/task-waiting-panel-dark.png" width="380">

**Set section, waiting**

<img src="screens/task-waiting-light.png" width="380"> <img src="screens/task-waiting-dark.png" width="380">

**Menu, opened with the keyboard**

<img src="screens/task-menu-light.png" width="380"> <img src="screens/task-menu-dark.png" width="380">

**Move refused**

<img src="screens/task-refused-light.png" width="380"> <img src="screens/task-refused-dark.png" width="380">

**Moved**

<img src="screens/task-moved-light.png" width="380"> <img src="screens/task-moved-dark.png" width="380">

**Toast after the move**

<img src="screens/task-moved-toast-light.png" width="380">

**Started task: no move**

<img src="screens/task-started-light.png" width="380"> <img src="screens/task-started-dark.png" width="380">

**A person who can only view**

<img src="screens/task-view-only-light.png" width="380"> <img src="screens/task-view-only-dark.png" width="380">

**Phone**

<img src="screens/task-waiting-mobile-light.png" width="380"> <img src="screens/task-waiting-mobile-dark.png" width="380">

**Start button refused**

<img src="screens/task-start-refused-light.png" width="380"> <img src="screens/task-start-refused-dark.png" width="380">

## Kanban

**Move refused**

<img src="screens/kanban-refused-light.png" width="380"> <img src="screens/kanban-refused-dark.png" width="380">

**The board behind the dialog**

<img src="screens/kanban-refused-page-light.png" width="380">

**Set and other open dependencies**

<img src="screens/kanban-both-light.png" width="380"> <img src="screens/kanban-both-dark.png" width="380">

**Phone**

<img src="screens/kanban-refused-mobile-light.png" width="380"> <img src="screens/kanban-refused-mobile-dark.png" width="380">

## The page updates by itself (one page load, changes through the REST routes)

**0. Start**

<img src="screens/live-0-start-light.png" width="380">

**1. The last task of set 1 is finished**

<img src="screens/live-1-task-done-light.png" width="380">

**2. Its PR is closed without merging**

<img src="screens/live-2-pr-closed-light.png" width="380"> <img src="screens/live-2-pr-closed-dark.png" width="380">

**3. The PR is merged: set 2 can start**

<img src="screens/live-3-can-start-light.png" width="380"> <img src="screens/live-3-can-start-dark.png" width="380">

## From the notification to the idea

**Closed PR: the row in the popup**

<img src="screens/path-pr-closed-popup-light.png" width="380">

**Closed PR: where the click lands**

<img src="screens/path-pr-closed-landing-light.png" width="380"> <img src="screens/path-pr-closed-landing-dark.png" width="380">

**Can start: the row in the popup**

<img src="screens/path-can-start-popup-light.png" width="380">

**Can start: where the click lands**

<img src="screens/path-can-start-landing-light.png" width="380"> <img src="screens/path-can-start-landing-dark.png" width="380">

## From the toast, while the idea is already open

**The toast**

<img src="screens/open-1-toast-light.png" width="380">

**After "View": Overview with the sets in view**

<img src="screens/open-1-after-view-light.png" width="380"> <img src="screens/open-1-after-view-dark.png" width="380">

**A second toast, with Overview open at its top**

<img src="screens/open-2-toast-light.png" width="380">

**After "View": the sets in view**

<img src="screens/open-2-after-view-light.png" width="380">

## Chinese

**Idea, waiting**

<img src="screens/zh-idea-waiting-light.png" width="380"> <img src="screens/zh-idea-waiting-dark.png" width="380">

**Idea, can start**

<img src="screens/zh-idea-can-start-light.png" width="380">

**Idea, allowed**

<img src="screens/zh-idea-allowed-light.png" width="380">

**Idea, closed PR**

<img src="screens/zh-idea-closed-pr-light.png" width="380">

**Idea, finished**

<img src="screens/zh-idea-finished-light.png" width="380">

**Dialog, reason missing**

<img src="screens/zh-dialog-reason-missing-light.png" width="380"> <img src="screens/zh-dialog-reason-missing-dark.png" width="380">

**Task panel**

<img src="screens/zh-task-waiting-light.png" width="380"> <img src="screens/zh-task-waiting-dark.png" width="380">

**Task menu**

<img src="screens/zh-task-menu-light.png" width="380"> <img src="screens/zh-task-menu-dark.png" width="380">

**Task, move refused**

<img src="screens/zh-task-refused-light.png" width="380"> <img src="screens/zh-task-refused-dark.png" width="380">

**Kanban, move refused**

<img src="screens/zh-kanban-refused-light.png" width="380"> <img src="screens/zh-kanban-refused-dark.png" width="380">

## Japanese

**Idea, waiting**

<img src="screens/ja-idea-waiting-light.png" width="380"> <img src="screens/ja-idea-waiting-dark.png" width="380">

**Idea, can start**

<img src="screens/ja-idea-can-start-light.png" width="380">

**Idea, allowed**

<img src="screens/ja-idea-allowed-light.png" width="380">

**Idea, closed PR**

<img src="screens/ja-idea-closed-pr-light.png" width="380">

**Idea, finished**

<img src="screens/ja-idea-finished-light.png" width="380">

**Dialog, reason missing**

<img src="screens/ja-dialog-reason-missing-light.png" width="380"> <img src="screens/ja-dialog-reason-missing-dark.png" width="380">

**Task panel**

<img src="screens/ja-task-waiting-light.png" width="380"> <img src="screens/ja-task-waiting-dark.png" width="380">

**Task menu**

<img src="screens/ja-task-menu-light.png" width="380"> <img src="screens/ja-task-menu-dark.png" width="380">

**Task, move refused**

<img src="screens/ja-task-refused-light.png" width="380"> <img src="screens/ja-task-refused-dark.png" width="380">

**Kanban, move refused**

<img src="screens/ja-kanban-refused-light.png" width="380"> <img src="screens/ja-kanban-refused-dark.png" width="380">

## Korean

**Idea, waiting**

<img src="screens/ko-idea-waiting-light.png" width="380"> <img src="screens/ko-idea-waiting-dark.png" width="380">

**Idea, can start**

<img src="screens/ko-idea-can-start-light.png" width="380">

**Idea, allowed**

<img src="screens/ko-idea-allowed-light.png" width="380">

**Idea, closed PR**

<img src="screens/ko-idea-closed-pr-light.png" width="380">

**Idea, finished**

<img src="screens/ko-idea-finished-light.png" width="380">

**Dialog, reason missing**

<img src="screens/ko-dialog-reason-missing-light.png" width="380"> <img src="screens/ko-dialog-reason-missing-dark.png" width="380">

**Task panel**

<img src="screens/ko-task-waiting-light.png" width="380"> <img src="screens/ko-task-waiting-dark.png" width="380">

**Task menu**

<img src="screens/ko-task-menu-light.png" width="380"> <img src="screens/ko-task-menu-dark.png" width="380">

**Task, move refused**

<img src="screens/ko-task-refused-light.png" width="380"> <img src="screens/ko-task-refused-dark.png" width="380">

**Kanban, move refused**

<img src="screens/ko-kanban-refused-light.png" width="380"> <img src="screens/ko-kanban-refused-dark.png" width="380">
