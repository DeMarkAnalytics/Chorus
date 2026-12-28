# Live check: the blocked flag on the Queue tab

Not for merge. Captured from a production build of this branch at `5bfc4eea0` (`next build`, `next start`) with a
throwaway PostgreSQL. The commits after it change tests and docs and merge the base; the service code is the same.
All names are invented.

## What was done

1. `scripts/seed.mjs` creates the agent "Scout" (owner: Bob) with one task under Now, one under In progress and six
   under Next up. Two of them wait for the task "Agree the summary layout". "Move invoices to the new ledger" is in a
   private project that Bob is no member of.
2. `scripts/check.mjs`, signed in as Alice:
   - reads `GET /api/agents/<Scout>/queue` and captures the tab (`1-before-light.png`);
   - sets the flag with `PUT /api/tasks/<uuid>/block` on five tasks: "Import the sample files" (with a name and an end
     time), "Publish the weekly summary", the blocking task, and the tasks under Now and In progress;
   - reads the queue again (`queue-api-flagged.json`) and captures the tab in light and dark, desktop and phone;
   - clears the flag of "Import the sample files" with `DELETE /api/tasks/<uuid>/block`, reads and captures again
     (`3-cleared-light.png`).

`result.json` has the three API answers in short form and the text of the tab's rows.

## What it shows

| Step | "Import the sample files" (place 2) | Heading |
|---|---|---|
| Before | `ready: true`, no blockers | 6 waiting · 3 blocked |
| Flag set | `ready: false`, one `manual_block` with reason, name, end time; mark "Blocked" | 6 waiting · 4 blocked |
| Flag cleared | `ready: true`, no blockers | 6 waiting · 3 blocked |

- The task keeps place 2 in all three steps.
- "Publish the weekly summary" has both blockers: the dependency first, then the flag. The blocking task has
  `blocked: true` and still the state `ready`.
- The tasks under Now and In progress carry a `manual_block` in the API answer. The tab does not mark them yet; that
  is the tab's next task.
- "Move invoices to the new ledger" has `ready: false` and no blockers in all three steps: its agent may not edit that
  project.
