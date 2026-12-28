#!/bin/sh
# 20 invented agents for the device test of the Pixel View (task 840c4a4e). For the throwaway database of that test only:
# it removes every agent and agent session first. Sign in once before running it: the first sign-in creates the user it uses.
#   curl -fsSL <address of this file> | docker exec -i chorus-touch-test-db sh
# A reported activity counts for 15 minutes and a session without news for an hour counts as inactive, so the script
# also leaves a small loop in the container that renews the times every 5 minutes, for 3 hours. Run it again for a new start.
set -e
if [ -f /tmp/keep-agents.pid ]; then kill "$(cat /tmp/keep-agents.pid)" 2>/dev/null || true; fi
psql -U postgres -q -v ON_ERROR_STOP=1 <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "User") THEN
    RAISE EXCEPTION 'No user yet: sign in once in the browser, then run this again.';
  END IF;
END $$;
DELETE FROM "AgentSession";
DELETE FROM "Agent";
WITH me AS (SELECT uuid, "companyUuid" AS co FROM "User" ORDER BY id LIMIT 1),
n(i, name, act, won, reason) AS (VALUES
 (1,'Tamsin','working',NULL,'Wiring the export button'),(2,'Basil','working',NULL,'Reviewing a pull request'),(3,'Juniper','working',NULL,'Fixing a flaky test'),
 (4,'Marlow','working',NULL,'Refactoring the order list'),(5,'Lumen','working',NULL,'Writing migration notes'),(6,'Atlas','working',NULL,'Checking 20 agents'),
 (7,'Quill','working',NULL,'Adding CSV export'),(8,'Sable','working',NULL,'Tidying the sidebar'),
 (9,'Orion','waiting','human','Needs a decision'),(10,'Nova','waiting','machine','CI checks are still running.'),(11,'Hazel','waiting','human','Waiting for review'),
 (12,'Indigo','waiting','machine','Build in progress'),(13,'Wren','researching',NULL,'Reading the API docs'),(14,'Fig','researching',NULL,'Comparing two libraries'),
 (15,'Clover','researching',NULL,'Reading the PRD'),(16,'Vesper','planning',NULL,'Elaborating an idea'),
 (17,'Rook','planning',NULL,'Splitting tasks'),(18,'Piper','planning',NULL,'Drafting a proposal'),(19,'Ember','idle',NULL,NULL),(20,'Onyx','idle',NULL,NULL)),
a AS (INSERT INTO "Agent"(uuid, "companyUuid", name, roles, "ownerUuid", "lastActiveAt")
  SELECT gen_random_uuid(), me.co, n.name, ARRAY['developer'], me.uuid, now() FROM n, me ORDER BY n.i RETURNING uuid, name, "companyUuid")
INSERT INTO "AgentSession"(uuid, "companyUuid", "agentUuid", name, status, "lastActiveAt", "reportedActivity", "reportedWaitingOn", "reportedActivityReason", "reportedActivityAt", "updatedAt")
SELECT gen_random_uuid(), a."companyUuid", a.uuid, 'main', 'active', now(), n.act, n.won, n.reason, now(), now() FROM a JOIN n USING (name);
SELECT count(*) AS agents_in_the_view FROM "AgentSession" WHERE status = 'active';
SQL
(
  i=0
  while [ "$i" -lt 36 ]; do
    sleep 300
    psql -U postgres -q -c 'UPDATE "AgentSession" SET "lastActiveAt" = now(), "reportedActivityAt" = now(), "updatedAt" = now() WHERE status = $$active$$' || true
    i=$((i + 1))
  done
) </dev/null >/dev/null 2>&1 &
echo $! > /tmp/keep-agents.pid
echo "Done. The agents keep their places for 3 hours; run this again for a new start."
