# The whole flow of shared pull requests: pictures

Taken from a production build with made-up data, light and dark side by side. The commits, merges and pushes were real, in Git repositories on disk. GitHub was a stand-in that answered Chorus's own queries from those repositories.

"Connected": Chorus reads GitHub (the stand-in). "Not connected": Chorus knows only what the agents report.

This branch holds only pictures. It is not meant to be merged.

| Step | Connected | Not connected |
|---|---|---|
| First commit: draft | [open](pictures/github-01-first-draft.webp) | [open](pictures/report-01-first-draft.webp) |
| One PR left draft too early | [open](pictures/github-02-left-draft-too-early.webp) | [open](pictures/report-02-left-draft-too-early.webp) |
| One task failed its review: only that one is open again, both PRs are drafts | [open](pictures/github-03-one-task-failed.webp) | [open](pictures/report-03-one-task-failed.webp) |
| All tasks done, final review missing | [open](pictures/github-04-all-tasks-done.webp) | [open](pictures/report-04-all-tasks-done.webp) |
| Final review passed: nothing is missing | [open](pictures/github-05-may-leave-draft.webp) | [open](pictures/report-05-may-leave-draft.webp) |
| Out of draft together. One repository needs an approval | [open](pictures/github-06-one-ready-one-in-review.webp) | [open](pictures/report-06-one-ready-one-in-review.webp) |
| Approved: both ready to merge | [open](pictures/github-07-both-ready.webp) | [open](pictures/report-07-both-ready.webp) |
| A fix: new commits not reviewed yet | [open](pictures/github-08-a-fix-is-not-reviewed.webp) | [open](pictures/report-08-a-fix-is-not-reviewed.webp) |
| The fix is reviewed | [open](pictures/github-09-fix-reviewed.webp) | [open](pictures/report-09-fix-reviewed.webp) |
| A clean update from main | [open](pictures/github-10-clean-update-from-main.webp) | [open](pictures/report-10-clean-update-from-main.webp) |
| The update is recorded, without a review | [open](pictures/github-11-update-recorded.webp) | [open](pictures/report-11-update-recorded.webp) |
| A conflict with main: GitHub allows no merge | [open](pictures/github-12-conflict-with-main.webp) | [open](pictures/report-12-conflict-with-main.webp) |
| The conflict is resolved: needs a review | [open](pictures/github-13-resolved-conflict-needs-review.webp) | [open](pictures/report-13-resolved-conflict-needs-review.webp) |
| Reviewed | [open](pictures/github-14-resolved-conflict-reviewed.webp) | [open](pictures/report-14-resolved-conflict-reviewed.webp) |
| One PR merged | [open](pictures/github-15-one-merged.webp) | [open](pictures/report-15-one-merged.webp) |
| Both merged: "PR not merged yet" is gone | [open](pictures/github-16-both-merged.webp) | [open](pictures/report-16-both-merged.webp) |
| More than 10,000 changed lines | [open](pictures/github-17-too-large.webp) | [open](pictures/report-17-too-large.webp) |
| Too large, and ready to merge | [open](pictures/github-18-too-large-and-ready.webp) | [open](pictures/report-18-too-large-and-ready.webp) |
| Too large, merged | [open](pictures/github-19-too-large-merged.webp) | [open](pictures/report-19-too-large-merged.webp) |
| GitHub does not answer: not checked yet | [open](pictures/github-20-not-checked-yet.webp) | - |
| Checked later | [open](pictures/github-21-checked-later.webp) | [open](pictures/report-20-checked-later.webp) |
| Closed without a merge | [open](pictures/github-22-closed.webp) | [open](pictures/report-21-closed.webp) |
| A new PR in its place | [open](pictures/github-23-replaced-by-a-new-one.webp) | [open](pictures/report-22-replaced-by-a-new-one.webp) |
| The new one is ready | [open](pictures/github-24-the-new-one-is-ready.webp) | [open](pictures/report-23-the-new-one-is-ready.webp) |
| The new one is merged | [open](pictures/github-25-the-new-one-is-merged.webp) | [open](pictures/report-24-the-new-one-is-merged.webp) |
| Three sets: set 1 is ready, the others wait | [open](pictures/github-26-set-1-ready.webp) | [open](pictures/report-25-set-1-ready.webp) |
| Set 1 has new commits after a review | [open](pictures/github-27-set-1-new-commits.webp) | [open](pictures/report-26-set-1-new-commits.webp) |
| Set 1 merged: the deploy can start, set 3 waits | [open](pictures/github-28-set-1-merged.webp) | [open](pictures/report-27-set-1-merged.webp) |
| Set 3 has its own branch and PR | [open](pictures/github-29-set-3-draft.webp) | [open](pictures/report-28-set-3-draft.webp) |
| Set 3 is ready | [open](pictures/github-30-set-3-ready.webp) | [open](pictures/report-29-set-3-ready.webp) |
| All sets merged | [open](pictures/github-31-all-sets-merged.webp) | [open](pictures/report-30-all-sets-merged.webp) |
| Notifications of the idea's person | [open](pictures/github-99-notifications.webp) | [open](pictures/report-99-notifications.webp) |
