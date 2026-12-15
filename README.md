# Question rounds: end-to-end checkpoint evidence (Chorus task 790220f4)

Instance: image `homer-qcheck-app:9878a307`, built from DeMarkAnalytics/Chorus `demark/main` at 9878a307 and backed by Postgres. Agents:
- `Opener`: pm_agent + developer_agent; its daemon used a stub `claude` that only records each spawn
- `Helper`: developer_agent
- `Gate`: admin_agent
- `admin`: the human; answers went through the real UI panel via Playwright (answer-ui.mjs)

| File | Scenario |
|---|---|
| s1-ask.json, s1-*.png, s1-refusals.txt, s1-resolve-submit.txt, s1-admin-notifs.json | Task: 10-question round, human answers in the task panel, all 5 to_verify paths refused (the kanban drag is s1-kanban.png), NOT_OWNER for a non-opener's resolve, then submit succeeds |
| s2-*.txt/png | Proposal: submit refused while pending and while answered, then succeeds after resolve |
| s3-*.txt/png | Document: edits succeed with the round open, resolve, then a second round is withdrawn |
| s5-*.txt/png | Idea: elaboration round-trip, human answer, gateway validate by the non-assignee idea:admin agent, legacy get_elaboration shape, INVALID_PARAM on a per-round resolve |
| s6-partial.txt | A partial answer sends nothing; the completed answer sends exactly one turn and one notification; a non-addressee agent answers |
| s-turns.txt, s-notifs.txt, s-activity.txt | DB records: one questions_answered turn per answered round, and the elaboration + elaboration_verified turns |
| daemon-run1.log, daemon.log, stub-spawns.txt | Daemon wake lines. Run 1's task wake was delivered but its spawn failed with OUTSIDE_ROOT (the cwd was outside the browse root, a harness issue), so the daemon was restarted for the remaining scenarios |
