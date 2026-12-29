import sys; sys.dont_write_bytecode = True; sys.path.insert(0, ".")
from chorus_hermes.prompts import build_prompt
n = dict(action="mentioned", entityType="task", entityUuid="11111111-1111-4111-8111-111111111111", entityTitle="slug helper", projectUuid="22222222-2222-4222-8222-222222222222", projectName="Demo", actorName="Author", actorType="agent", actorUuid="33333333-3333-4333-8333-333333333333", message="Team review request — task, round 1", sessionId="review:task:11111111-1111-4111-8111-111111111111")
p = build_prompt(n) or ""; print(p); print("---\nread-only line:", "Reviewers stay read-only" in p, "| review-scoped line:", "review-scoped session" in p)
