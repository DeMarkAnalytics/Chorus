# Sets from the proposal to the second pull request: transcript of the local run

## 1. The proposal

**chorus_pm_set_task_sets answers**

```
Set 1 "CSV library": 3 tasks
Set 2 "Export in the app": 2 tasks. Reason: Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it.
Set 3 "Scheduled exports": 2 tasks. Reason: Needs the export endpoint in production. Merging the second PR deploys it.
```

**chorus_pm_validate_proposal answers**

```
{
  "valid": true,
  "errorsAndWarnings": []
}
```

Picture: `01-proposal-with-sets.png` — the proposal's page groups the tasks by set and shows each reason, before a person approves

Picture: `01b-approve-dialog.png` — the dialog a person approves in says what the approval creates

The dialog: Approve Proposal | Optionally add a note for the proposal creator (e.g., instructions for the agent). | 1 document draft | Tech design: bulk export | Tech Design | 7 task drafts | Quote fields that contain commas | Medium | 1 criterion | Raise csv-kit to version 2.0 | Medium | 1 criterion | Add the export permission | Medium | 1 criterion | Export endpoint | Medium | 1 criterion | Export dialog | Medium | 1 criterion | Schedule an export | Medium | 1 criterion | Send the export by email | Medium | 1 criterion | Last updated just now | Cancel | Approve | Close

**After the approval, chorus_get_proposal lists the sets**

```
Set 1 "CSV library": active, 3 tasks
Set 2 "Export in the app": active, 2 tasks
Set 3 "Scheduled exports": active, 2 tasks
```

**The idea's repositories, copied from the proposal**

```
acme-labs/csv-kit (github)
acme-labs/tasks-app (github)
```

The idea's branch: `idea/bf1a33bc-bulk-export-of-tasks-to-csv`

## 2. Set 2 is refused

**chorus_get_unblocked_tasks, for Homer**

```
Quote fields that contain commas
Add the export permission
```

**Homer tries to start "Export endpoint" (set 2)**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"Export in the app\"",
  "tasks": [
    "Quote fields that contain commas (assigned)",
    "Raise csv-kit to version 2.0 (assigned)",
    "Add the export permission (assigned)"
  ],
  "pullRequests": []
}
```

**Where "Export endpoint" will go, from chorus_get_task**

```
{
  "mode": "idea_branch",
  "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-2",
  "taskBranch": "chorus-task/5c233d32-9865-4a19-bbea-1a0442812463",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 2,
    "title": "Export in the app",
    "waiting": true
  }
}
```

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": can_start, 0 of 3 tasks done
Set 2 "Export in the app": waiting, 0 of 2 tasks done; waits for task "Quote fields that contain commas" (assigned), task "Raise csv-kit to version 2.0" (assigned), task "Add the export permission" (assigned)
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Quote fields that contain commas" (assigned), task "Raise csv-kit to version 2.0" (assigned), task "Add the export permission" (assigned), task "Export endpoint" (assigned), task "Export dialog" (assigned)
```


## 3. Set 1 is built: one pull request in each repository

**Where "Quote fields that contain commas" goes**

```
{
  "mode": "idea_branch",
  "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv",
  "taskBranch": "chorus-task/dabf77a4-83da-4a81-9881-668f748193eb",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 1,
    "title": "CSV library",
    "waiting": false
  }
}
```

**The host has**

```
{
  "acme-labs/csv-kit#14": {
    "state": "OPEN",
    "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv",
    "sha": "652aed0564f44b39f3e5a02e418c5ec50ba324f1"
  },
  "acme-labs/tasks-app#31": {
    "state": "OPEN",
    "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv",
    "sha": "ccadaf9a98c97ed2967bc5e6fe6e7f5dc12d825d"
  }
}
```

**Every task of set 1 is done, both pull requests are open**

```
Set 1 "CSV library": in_progress, 3 of 3 tasks done
Set 2 "Export in the app": waiting, 0 of 2 tasks done; waits for acme-labs/csv-kit#14 open (from host), acme-labs/tasks-app#31 open (from host)
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Export endpoint" (assigned), task "Export dialog" (assigned), acme-labs/csv-kit#14 open (from host), acme-labs/tasks-app#31 open (from host)
```

**Homer tries to start "Export endpoint" again**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"Export in the app\"",
  "tasks": [],
  "pullRequests": [
    "acme-labs/csv-kit#14 open",
    "acme-labs/tasks-app#31 open"
  ]
}
```

**chorus_get_unblocked_tasks, for Homer**

```
(none)
```

**What Chorus told the idea's owner so far**

```
(nothing)
```


## 4. One pull request merges, the other is closed without merging

**The host now has**

```
{
  "acme-labs/csv-kit#14": {
    "state": "MERGED",
    "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv",
    "sha": "652aed0564f44b39f3e5a02e418c5ec50ba324f1",
    "mergedAt": "2026-12-29T17:24:45.437Z"
  },
  "acme-labs/tasks-app#31": {
    "state": "CLOSED",
    "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv",
    "sha": "ccadaf9a98c97ed2967bc5e6fe6e7f5dc12d825d"
  }
}
```

The Sets section, without a reload: Sets | Set 1 | CSV library | In progress | 3 of 3 tasks done | Set 2 | Export in the app | Waiting | Reason: Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it. | 0 of 2 tasks done | Waits for 1 PR: | acme-labs/tasks-app | Closed | PR #31 | GitHub · just now | Closed without merging. Set 2 keeps waiting until a PR that replaces it is merged. | Let this set start | Set 3 | Scheduled exports | Waiting | Reason: Needs the export endpoint in production. Merging the second PR deploys it. | 0 of 2 tasks done | Waits for 2 tasks and 1 PR: | Export endpoint | Set 2 | Assigned | Export dialog | Set 2 | Assigned | acme-labs/tasks-app | Set 1 | Closed | PR #31 | GitHub · just now | Closed without merging. Set 3 keeps waiting until a PR that replaces it is merged. | Let this set start

Picture: `02-closed-pr.png` — set 2 keeps waiting for the pull request that was closed without merging; the merged one is no longer listed

Picture: `02b-closed-pr-comment.png` — the same text as a comment from Chorus on the idea

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": in_progress, 3 of 3 tasks done
Set 2 "Export in the app": waiting, 0 of 2 tasks done; waits for acme-labs/tasks-app#31 closed (from host, closed without merging)
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Export endpoint" (assigned), task "Export dialog" (assigned), acme-labs/tasks-app#31 closed (from host, closed without merging)
```

**Homer tries to start "Export endpoint"**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"Export in the app\"",
  "tasks": [],
  "pullRequests": [
    "acme-labs/tasks-app#31 closed"
  ]
}
```

**What Chorus told the idea's owner so far**

```
[mentioned] https://github.com/acme-labs/tasks-app/pull/31 was closed without merging, so set 2 "Export in the app" keeps waiting.
Record the PR that replaces it, or change the plan.
```


## 5. A pull request replaces the closed one

The Sets section: Sets | Set 1 | CSV library | In progress | 3 of 3 tasks done | Set 2 | Export in the app | Waiting | Reason: Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it. | 0 of 2 tasks done | Waits for 1 PR: | acme-labs/tasks-app | Open | PR #32 | GitHub · just now | Let this set start | Set 3 | Scheduled exports | Waiting | Reason: Needs the export endpoint in production. Merging the second PR deploys it. | 0 of 2 tasks done | Waits for 2 tasks and 1 PR: | Export endpoint | Set 2 | Assigned | Export dialog | Set 2 | Assigned | acme-labs/tasks-app | Set 1 | Open | PR #32 | GitHub · just now | Let this set start

Picture: `03-replacement-open.png` — set 2 now waits for the replacement, #32, and no longer for the closed #31

**With the replacement open**

```
Set 1 "CSV library": in_progress, 3 of 3 tasks done
Set 2 "Export in the app": waiting, 0 of 2 tasks done; waits for acme-labs/tasks-app#32 open (from host)
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Export endpoint" (assigned), task "Export dialog" (assigned), acme-labs/tasks-app#32 open (from host)
```

**Homer tries to start "Export endpoint"**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"Export in the app\"",
  "tasks": [],
  "pullRequests": [
    "acme-labs/tasks-app#32 open"
  ]
}
```

The Sets section after the merge, without a reload: Sets | Set 1 | CSV library | Done | 3 of 3 tasks done | Set 2 | Export in the app | Can start | Reason: Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it. | 0 of 2 tasks done | Every task in the earlier sets is finished and the recorded PRs are merged. | Set 3 | Scheduled exports | Waiting | Reason: Needs the export endpoint in production. Merging the second PR deploys it. | 0 of 2 tasks done | Waits for 2 tasks: | Export endpoint | Assigned | Export dialog | Assigned | Let this set start

Picture: `03b-replacement-merged.png` — the replacement is merged and set 2 can start

Picture: `03c-branches.png` — Branches and PRs lists all three pull requests with what the host says

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": done, 3 of 3 tasks done
Set 2 "Export in the app": can_start, 0 of 2 tasks done
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Export endpoint" (assigned), task "Export dialog" (assigned)
```

**What Chorus told the idea's owner so far**

```
[mentioned] https://github.com/acme-labs/tasks-app/pull/31 was closed without merging, so set 2 "Export in the app" keeps waiting.
Record the PR that replaces it, or change the plan.

[mentioned] Set 2 "Export in the app" can start: every task in the earlier sets is finished and the recorded PRs are merged.
Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.
```

**What the fake host was asked**

```
2026-12-29T17:24:41.118Z read acme-labs/csv-kit#14=OPEN
2026-12-29T17:24:41.765Z read acme-labs/csv-kit#14=OPEN
2026-12-29T17:24:42.226Z read acme-labs/tasks-app#31=OPEN
2026-12-29T17:26:36.873Z read acme-labs/csv-kit#14=MERGED acme-labs/tasks-app#31=CLOSED
2026-12-29T17:26:47.070Z read acme-labs/tasks-app#32=OPEN
2026-12-29T17:29:36.886Z read acme-labs/tasks-app#32=MERGED
```


## 6. A task of set 2 starts on the new branch

**chorus_get_unblocked_tasks, for Homer**

```
Export endpoint
```

**Where "Export endpoint" goes**

```
{
  "mode": "idea_branch",
  "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-2",
  "taskBranch": "chorus-task/5c233d32-9865-4a19-bbea-1a0442812463",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 2,
    "title": "Export in the app",
    "waiting": false
  }
}
```

**chorus_update_task answers**

```
{
  "uuid": "5c233d32-9865-4a19-bbea-1a0442812463",
  "status": "in_progress"
}
```

**git log --oneline --graph idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-2, in acme-labs/tasks-app**

```
* a7b6c5f (HEAD -> idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-2, origin/idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-2) Export endpoint
* 91ef012 (origin/main) Bulk export of tasks to CSV (#32)
* 7eeaae0 (main) Initial commit
```

**The new branch starts from the updated main branch**

```
{
  "mainOnTheHost": "91ef012",
  "whereTheBranchLeftMain": "91ef012",
  "commitsOfTheOldIdeaBranchInIt": "1 (its own commit only)"
}
```

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": done, 3 of 3 tasks done
Set 2 "Export in the app": in_progress, 0 of 2 tasks done
Set 3 "Scheduled exports": waiting, 0 of 2 tasks done; waits for task "Export endpoint" (in_progress), task "Export dialog" (assigned), acme-labs/tasks-app#33 open (from host)
```

**What Chorus told the idea's owner so far**

```
[mentioned] https://github.com/acme-labs/tasks-app/pull/31 was closed without merging, so set 2 "Export in the app" keeps waiting.
Record the PR that replaces it, or change the plan.

[mentioned] Set 2 "Export in the app" can start: every task in the earlier sets is finished and the recorded PRs are merged.
Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.
```


## 7. A person lets a waiting set start

**Homer tries to start "Schedule an export" (set 3)**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 3 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "3 \"Scheduled exports\"",
  "tasks": [
    "Export endpoint (in_progress)",
    "Export dialog (assigned)"
  ],
  "pullRequests": [
    "acme-labs/tasks-app#33 open"
  ]
}
```

Picture: `04-let-set-start-dialog.png` — the dialog says what the set waits for and asks for a reason

Set 3 on the page: Set 3 | Scheduled exports | Can start | Reason: Needs the export endpoint in production. Merging the second PR deploys it. | 0 of 2 tasks done | Dana Reyes let this set start · Dec 29, 2026, 5:30 PM | Reason: The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now.

Picture: `04b-set-let-through.png` — set 3 can start and shows who allowed it, when and why

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": done, 3 of 3 tasks done
Set 2 "Export in the app": in_progress, 0 of 2 tasks done
Set 3 "Scheduled exports": can_start, 0 of 2 tasks done; let through by Dana Reyes: "The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now."
```

**Homer tries to start "Schedule an export": the set no longer refuses it, its own dependency on "Export endpoint" still does**

```
Cannot move to in_progress: 1 dependencies not resolved.

Blockers:
1. "Export endpoint" (status: in_progress, assignee: Homer [agent], no active session)

Tip: Use chorus_get_unblocked_tasks to find tasks you can start now.
```

**"Export endpoint" is done and verified. Homer starts "Schedule an export"**

```
{
  "uuid": "27aa08e7-70f5-4edb-8b72-e589c4725f31",
  "status": "in_progress"
}
```

**Where "Schedule an export" goes**

```
{
  "mode": "idea_branch",
  "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-3",
  "taskBranch": "chorus-task/27aa08e7-70f5-4edb-8b72-e589c4725f31",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 3,
    "title": "Scheduled exports",
    "waiting": false
  }
}
```

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": done, 3 of 3 tasks done
Set 2 "Export in the app": in_progress, 1 of 2 tasks done
Set 3 "Scheduled exports": in_progress, 0 of 2 tasks done; let through by Dana Reyes: "The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now."
```

**What Chorus told the idea's owner so far**

```
[mentioned] https://github.com/acme-labs/tasks-app/pull/31 was closed without merging, so set 2 "Export in the app" keeps waiting.
Record the PR that replaces it, or change the plan.

[mentioned] Set 2 "Export in the app" can start: every task in the earlier sets is finished and the recorded PRs are merged.
Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.

[mentioned] Set 3 "Scheduled exports" can start: Dana Reyes let it start. Reason: The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now.
```

**An agent can't do the same, whatever its permissions (Marge is an admin agent)**

```
HTTP 403 {"code":"FORBIDDEN","message":"Only a person can let a set start"}
```


## 8. A new set, approved in the Pending list

**chorus_pm_request_task_set answers**

```
{
  "taskSet": {
    "title": "Email delivery",
    "reason": "Needs the scheduler in production. Merging the third PR deploys it.",
    "status": "proposed"
  },
  "request": {
    "question": "Add the set \"Email delivery\" to the proposal \"Plan: bulk export of tasks to csv\"?",
    "answers": [
      "approve",
      "decline"
    ],
    "status": "open",
    "askedBy": "Lisa"
  },
  "existing": false
}
```

**chorus_get_proposal before the answer**

```
Set 1 "CSV library": active, 3 tasks
Set 2 "Export in the app": active, 2 tasks
Set 3 "Scheduled exports": active, 2 tasks
Requested "Email delivery": proposed, 1 tasks
```

Picture: `05-pending-request.png` — the request for the new set in the Pending list

The Pending list: Pending | Everything currently waiting on you, across projects. Items disappear as soon as they are handled. | All | 1 | Approvals | 1 | Questions | 0 | Execution | 0 | All projects | Approval request | Tasks app | Waiting < 1 min | Add the set "Email delivery" to the proposal "Plan: bulk export of tasks to csv"? | From Lisa | Idea: Bulk export of tasks to CSV | Why it can't share the earlier pull request: Needs the scheduler in production. Merging the third PR deploys it. | It becomes the last set, with its own branch and pull request. Its tasks wait until the tasks before it are finished and their pull requests are merged. | Tasks that move into it (1): | Send the export by email | Show more | Approve | Chorus adds the set and moves into it the tasks that haven't started. | Decline | Every task stays where it is. | Open

The request, opened: Pending | Everything currently waiting on you, across projects. Items disappear as soon as they are handled. | All | 1 | Approvals | 1 | Questions | 0 | Execution | 0 | All projects | Approval request | Tasks app | Waiting < 1 min | Add the set "Email delivery" to the proposal "Plan: bulk export of tasks to csv"? | From Lisa | Idea: Bulk export of tasks to CSV | Why it can't share the earlier pull request: Needs the scheduler in production. Merging the third PR deploys it. | It becomes the last set, with its own branch and pull request. Its tasks wait until the tasks before it are finished and their pull requests are merged. | Tasks that move into it (1): | Send the export by email | Show less | Approve | Chorus adds the set and moves into it the tasks that haven't started. | Decline | Every task stays where it is. | Open

Picture: `05a-pending-answer.png` — the answer is confirmed in a dialog

Picture: `05b-pending-after.png` — the Pending list after the answer

The Sets section: Sets | Set 1 | CSV library | Done | 3 of 3 tasks done | Set 2 | Export in the app | In progress | Reason: Needs csv-kit 2.0 from the package registry. Merging the first PR publishes it. | 1 of 2 tasks done | Set 3 | Scheduled exports | In progress | Reason: Needs the export endpoint in production. Merging the second PR deploys it. | 0 of 1 task done | Dana Reyes let this set start · Dec 29, 2026, 5:30 PM | Reason: The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now. | Set 4 | Email delivery | Waiting | Reason: Needs the scheduler in production. Merging the third PR deploys it. | 0 of 1 task done | Waits for 2 tasks and 1 PR: | Export dialog | Set 2 | Assigned | Schedule an export | Set 3 | In Progress | acme-labs/tasks-app | Set 2 | Open | PR #33 | GitHub · just now | Let this set start

Picture: `05c-new-set.png` — the idea's page lists the new set 4 with its reason and its task

**chorus_get_proposal after the answer**

```
Set 1 "CSV library": active, 3 tasks
Set 2 "Export in the app": active, 2 tasks
Set 3 "Scheduled exports": active, 1 tasks
Set 4 "Email delivery": active, 1 tasks
```

**The sets, as the idea's page gets them**

```
Set 1 "CSV library": done, 3 of 3 tasks done
Set 2 "Export in the app": in_progress, 1 of 2 tasks done
Set 3 "Scheduled exports": in_progress, 0 of 1 tasks done; let through by Dana Reyes: "The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now."
Set 4 "Email delivery": waiting, 0 of 1 tasks done; waits for task "Export dialog" (assigned), task "Schedule an export" (in_progress), acme-labs/tasks-app#33 open (from host)
```

**Where "Send the export by email" goes now**

```
{
  "mode": "idea_branch",
  "branch": "idea/bf1a33bc-bulk-export-of-tasks-to-csv-set-4",
  "taskBranch": "chorus-task/cf764282-be73-4ce8-9fc2-9603222be9ab",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 4,
    "title": "Email delivery",
    "waiting": true
  }
}
```

**What Chorus told the idea's owner so far**

```
[mentioned] https://github.com/acme-labs/tasks-app/pull/31 was closed without merging, so set 2 "Export in the app" keeps waiting.
Record the PR that replaces it, or change the plan.

[mentioned] Set 2 "Export in the app" can start: every task in the earlier sets is finished and the recorded PRs are merged.
Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.

[mentioned] Set 3 "Scheduled exports" can start: Dana Reyes let it start. Reason: The export endpoint is already deployed from a hotfix. Scheduled exports can be built against it now.
```


## 9. As before: a proposal without sets

**chorus_get_proposal: taskSets**

```
[]
```

**GET /api/ideas/<idea>/task-sets**

```
{
  "proposalUuid": null,
  "sets": []
}
```

**Where "Dark mode for the task list: app part" goes: the idea's branch, and no set in the answer**

```
{
  "mode": "idea_branch",
  "branch": "idea/a1e273b1-dark-mode-for-the-task-list",
  "taskBranch": "chorus-task/9906b379-efdc-45aa-9e38-78adaa825842",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ]
}
```

**Homer tries to start "Dark mode for the task list: app part" before "Dark mode for the task list: library part" is done: only the dependency refuses**

```
Cannot move to in_progress: 1 dependencies not resolved.

Blockers:
1. "Dark mode for the task list: library part" (status: assigned, assignee: Homer [agent], no active session)

Tip: Use chorus_get_unblocked_tasks to find tasks you can start now.
```

**"Dark mode for the task list: library part" is done, its pull request is still open. Homer starts "Dark mode for the task list: app part"**

```
{
  "uuid": "9906b379-efdc-45aa-9e38-78adaa825842",
  "status": "in_progress"
}
```

Sets sections on the idea's page: 0

Picture: `06-no-sets.png` — the page of an idea whose proposal has no sets: no Sets section, Branches and PRs as before

**What Chorus told the idea's owner**

```
(nothing)
```


## 10. As before: an idea without its own branch

**chorus_pm_validate_proposal said, before the proposal was submitted**

```
W-SET-OFF (warning): The idea doesn't use its own feature branch, so the sets have no effect
```

**The sets, as the idea's page gets them**

```
Set 1 "Library": can_start, 0 of 1 tasks done
Set 2 "App": can_start, 0 of 1 tasks done
```

**Where "Keyboard shortcuts for the task list: app part" (set 2) goes**

```
{
  "mode": "own_pr"
}
```

**Homer tries to start "Keyboard shortcuts for the task list: app part" before "Keyboard shortcuts for the task list: library part" is done: only the dependency refuses**

```
Cannot move to in_progress: 1 dependencies not resolved.

Blockers:
1. "Keyboard shortcuts for the task list: library part" (status: assigned, assignee: Homer [agent], no active session)

Tip: Use chorus_get_unblocked_tasks to find tasks you can start now.
```

**"Keyboard shortcuts for the task list: library part" is done, its pull request is still open. Homer starts "Keyboard shortcuts for the task list: app part"**

```
{
  "uuid": "569169bd-e3c0-425c-ae0f-1ea669b72acb",
  "status": "in_progress"
}
```

**What Chorus told the idea's owner**

```
(nothing)
```


## 11. Without a Git host connection

The server was started again without the Git host token for this part.

**Homer tries to start "Import tasks from CSV: app part" (set 2)**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"App\"",
  "tasks": [],
  "pullRequests": [
    "acme-labs/csv-kit#61 open",
    "acme-labs/tasks-app#62 open"
  ]
}
```

One of two reported as merged. The Sets section: Sets | Set 1 | Library | In progress | 1 of 1 task done | Set 2 | App | Waiting | Reason: Needs the published library. | 0 of 1 task done | Waits for 1 PR: | acme-labs/tasks-app | Open | PR #62 | Reported by Homer · just now | Let this set start

Picture: `07-no-connection-waiting.png` — without a connection the status comes from an agent's report, and the page says who reported it

**Homer tries to start "Import tasks from CSV: app part" after the first report**

```
{
  "code": "TASK_SET_WAITING",
  "message": "Set 2 has to wait until the tasks of the earlier sets are finished and their pull requests are merged",
  "set": "2 \"App\"",
  "tasks": [],
  "pullRequests": [
    "acme-labs/tasks-app#62 open"
  ]
}
```

**What Chorus told the idea's owner**

```
(nothing)
```

Both reported as merged. The Sets section, without a reload: Sets | Set 1 | Library | Done | 1 of 1 task done | Set 2 | App | Can start | Reason: Needs the published library. | 0 of 1 task done | Every task in the earlier sets is finished and the recorded PRs are merged.

Picture: `07b-no-connection-can-start.png` — set 2 can start after the second report

Picture: `07c-no-connection-branches.png` — Branches and PRs shows who reported each status

**The sets, as the idea's page gets them**

```
Set 1 "Library": done, 1 of 1 tasks done
Set 2 "App": can_start, 0 of 1 tasks done
```

**What Chorus told the idea's owner**

```
[mentioned] Set 2 "App" can start: every task in the earlier sets is finished and the recorded PRs are merged.
Its branch starts from the updated main branch. Find its tasks with chorus_get_unblocked_tasks.
```

**Where "Import tasks from CSV: app part" goes**

```
{
  "mode": "idea_branch",
  "branch": "idea/53b9bee1-import-tasks-from-csv-set-2",
  "taskBranch": "chorus-task/bd17bb8c-d0a6-41c3-8431-034ec3174864",
  "repositories": [
    {
      "repository": "acme-labs/csv-kit",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    },
    {
      "repository": "acme-labs/tasks-app",
      "target": "idea_branch",
      "pullRequestUrl": null,
      "status": null
    }
  ],
  "taskSet": {
    "position": 2,
    "title": "App",
    "waiting": false
  }
}
```

**Homer starts "Import tasks from CSV: app part"**

```
{
  "uuid": "bd17bb8c-d0a6-41c3-8431-034ec3174864",
  "status": "in_progress"
}
```

**Reads of the fake host during this part**

```
(none: this server start never called the host, so its log file was not created)
```

