# The whole flow of a watched pull request

Pictures of a production build of `0d9d346fe` on a test server with demo data. **GitHub was simulated at the network level**: the unchanged server asked `api.github.com` through a proxy, and a local program answered like the real one. Times are in UTC.

## The flow, with the real 3-minute timer

| Step | Picture |
|---|---|
| GitHub is connected | [n-01-github-connected](n-01-github-connected.png) |
| Ada has recorded PR #12: the task says that Chorus watches it | [n-02-task-watched](n-02-task-watched.png) |
| Ben's task waits for #12 | [n-03-task-waits-for-pr](n-03-task-waits-for-pr.png) |
| Ada was told about the requested changes | [n-04-ada-told-changes-requested](n-04-ada-told-changes-requested.png) |
| The idea shows them | [n-05-idea-changes-requested](n-05-idea-changes-requested.png) |
| Ada was told about two failed checks | [n-06-ada-told-checks-failed](n-06-ada-told-checks-failed.png) |
| The idea shows them | [n-07-idea-checks-failed](n-07-idea-checks-failed.png) |
| PR #13 has a conflict | [n-08-conflict](n-08-conflict.png) |
| PR #12 after the fix: checks passed, out of draft, the review is still open | [n-09-idea-fixed](n-09-idea-fixed.png) |
| The shared PR #14 of an idea | [n-10-shared-pr-idea](n-10-shared-pr-idea.png) |
| Mia, the idea's agent, was told about #14 | [n-11-mia-told-on-the-idea](n-11-mia-told-on-the-idea.png) |
| Olive's notification: #12 can be merged | [n-12-bell-ready](n-12-bell-ready.png) |
| #12 is in Pending | [n-13-pending-has-the-pr](n-13-pending-has-the-pr.png) |
| Ready to merge | [n-14-idea-ready](n-14-idea-ready.png) |
| After the merge: #12 has left Pending | [n-15-pending-after-the-merge](n-15-pending-after-the-merge.png) |
| Ben's task is unblocked | [n-16-waiting-task-unblocked](n-16-waiting-task-unblocked.png) |
| The idea after the merge | [n-17-idea-merged](n-17-idea-merged.png) |

## Server killed, part 1

| Step | Picture |
|---|---|
| Killed between saving the news and sending it: told once after the restart | [r1-01-after-restart-1](r1-01-after-restart-1.png) |
| Killed after the message was saved, and a review while the server was down: each told once | [r1-02-after-restart-2](r1-02-after-restart-2.png) |
| Pending lists #12 once | [r1-03-pending-after-restarts](r1-03-pending-after-restarts.png) |

## Server killed, part 2: the merge

| Step | Picture |
|---|---|
| Before the merge | [r2-01-pending-before-the-merge](r2-01-pending-before-the-merge.png) |
| After three stops | [r2-02-pending-after-restarts](r2-02-pending-after-restarts.png) |
| Ada was told about the merge once | [r2-03-author-told-once](r2-03-author-told-once.png) |
| Ben's task is unblocked | [r2-04-waiting-task-unblocked](r2-04-waiting-task-unblocked.png) |

## Server killed, part 3: before the second question about a conflict

| Step | Picture |
|---|---|
| The conflict was told once after the restart | [r3-01-conflict-after-the-kill](r3-01-conflict-after-the-kill.png) |
| Ready to merge, known only after the second question | [r3-02-pending-after-the-second-question](r3-02-pending-after-the-second-question.png) |

## Without a token

| Step | Picture |
|---|---|
| GitHub refuses the token | [k-01-token-refused-settings](k-01-token-refused-settings.png) |
| The task says so | [k-02-token-refused-task](k-02-token-refused-task.png) |
| The token is removed | [k-03-token-removed-settings](k-03-token-removed-settings.png) |
| The task: Chorus doesn't watch this PR | [k-04-not-watched-task](k-04-not-watched-task.png) |
| The idea: GitHub is not connected | [k-05-not-watched-idea](k-05-not-watched-idea.png) |
| The waiting task says what clears it | [k-06-not-watched-waiting-task](k-06-not-watched-waiting-task.png) |
| Ada flags the task with an end time | [k-07-flagged-until](k-07-flagged-until.png) |
| Ada asks for the merge and submits | [k-08-pending-has-the-request](k-08-pending-has-the-request.png) |
| Olive has answered | [k-09-request-answered](k-09-request-answered.png) |
| Ada has reported the merge | [k-10-reported-merge-idea](k-10-reported-merge-idea.png) |
