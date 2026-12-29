# Sets from the proposal to the second pull request: the run on a local server

A local production build of the branch, a throwaway PostgreSQL database and invented data (project "Tasks app", person Dana Reyes,
agents Lisa, Homer and Marge). Not for merge.

- The agents call the MCP endpoint over HTTP with their own API keys. Lisa (PM agent) owns the idea and writes the proposal, Homer
  (developer agent) does the tasks, Marge (admin agent) verifies them. The person works in the browser.
- The two repositories, `acme-labs/csv-kit` and `acme-labs/tasks-app`, are local git repositories. Homer commits and pushes to them.
- The Git host is a stand-in for GitHub that is loaded into the server process (`scripts/fake-github.mjs`). It answers the one
  address that the GitHub provider calls from a JSON file, and lets no request reach GitHub. The server runs its own provider code.
- [`transcript.md`](transcript.md) has every answer of the server in the order of the run. `scripts/flow.mjs` made it and the pictures.

The automated test of the same flow is `src/services/__tests__/task-set-flow.database.test.ts` on the branch.

## 1. A proposal with three sets and two repositories

The proposal's page before the approval, and the dialog the person approves in.

<img src="01-proposal-with-sets.png" width="760">

<img src="01b-approve-dialog.png" width="420">

After the approval set 2 is refused: first for the tasks of set 1, then, when those are done, for the two open pull requests
(transcript, parts 2 and 3).

## 2. A closed pull request

`csv-kit#14` is merged on the host, `tasks-app#31` is closed without merging. Nobody tells Chorus: its timer reads the host, and the
section on the open page changes without a reload. Set 2 keeps waiting, and the idea's owner gets one message and one comment.

<img src="02-closed-pr.png" width="430">

<img src="02b-closed-pr-comment.png" width="480">

## 3. Its replacement

Homer records `tasks-app#32` for the same task. Set 2 now waits for #32 and no longer for #31.

<img src="03-replacement-open.png" width="430">

#32 is merged on the host. Set 2 can start, again without a reload, and the owner gets one message for it.

<img src="03b-replacement-merged.png" width="430">

<img src="03c-branches.png" width="430">

A task of set 2 then starts on `…-set-2`, a new branch from the updated main branch (transcript, part 6, with the git log).

## 4. A set let through by a person

Set 3 waits for the tasks of set 2 and its open pull request. Dana lets it start and gives the reason.

<img src="04-let-set-start-dialog.png" width="480">

<img src="04b-set-let-through.png" width="430">

The set no longer holds its tasks back; a task's own dependency still does until that task is done. An agent gets 403 for the same
request (transcript, part 7).

## 5. A new set approved in the Pending list

Lisa asks for a fourth set with `chorus_pm_request_task_set`. The request is in Dana's Pending list.

<img src="05-pending-request.png" width="900">

<img src="05a-pending-answer.png" width="480">

<img src="05b-pending-after.png" width="900">

The idea's page lists set 4 with its reason, its task, and what it waits for.

<img src="05c-new-set.png" width="430">

## 6. As before

A proposal without sets: no Sets section on the idea's page, the tasks go to the idea's branch, only a dependency holds a task back,
and Chorus sends no message (transcript, part 9). An idea without its own branch: the sets hold nothing back and each task gets a
pull request of its own (transcript, part 10).

<img src="06-no-sets.png" width="430">

## 7. Without a Git host connection

The same server, started without the Git host token. The status of a pull request comes from Homer's report, and the page says who
reported it. One report of two keeps set 2 waiting; the second opens it, and the owner gets one message.

<img src="07-no-connection-waiting.png" width="430">

<img src="07b-no-connection-can-start.png" width="430">

<img src="07c-no-connection-branches.png" width="430">
