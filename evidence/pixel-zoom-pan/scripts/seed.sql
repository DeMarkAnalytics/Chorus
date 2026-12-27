DELETE FROM "AgentSession" WHERE "companyUuid"=:'co';
DELETE FROM "Agent" WHERE "companyUuid"=:'co';
WITH n(i,name,act,won,reason) AS (VALUES
 (1,'Tamsin','working',NULL,'Wiring the export button'),(2,'Basil','working',NULL,'Reviewing a pull request'),(3,'Juniper','working',NULL,'Fixing a flaky test'),
 (4,'Marlow','working',NULL,'Refactoring the order list'),(5,'Lumen','working',NULL,'Writing migration notes'),(6,'Atlas','working',NULL,'Checking 20 agents'),
 (7,'Quill','working',NULL,'Adding CSV export'),(8,'Sable','working',NULL,'Tidying the sidebar'),
 (9,'Orion','waiting','human','Needs a decision'),(10,'Nova','waiting','machine','CI checks are still running.'),(11,'Hazel','waiting','human','Waiting for review'),
 (12,'Indigo','waiting','machine','Build in progress'),(13,'Wren','researching',NULL,'Reading the API docs'),(14,'Fig','researching',NULL,'Comparing two libraries'),
 (15,'Clover','researching',NULL,'Reading the PRD'),(16,'Vesper','planning',NULL,'Elaborating an idea'),
 (17,'Rook','planning',NULL,'Splitting tasks'),(18,'Piper','planning',NULL,'Drafting a proposal'),(19,'Ember','idle',NULL,NULL),(20,'Onyx','idle',NULL,NULL))
, a AS (INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid","lastActiveAt")
  SELECT gen_random_uuid(), :'co', name, ARRAY['developer'], :'me', now() FROM n ORDER BY i RETURNING uuid,name)
INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","reportedActivity","reportedWaitingOn","reportedActivityReason","reportedActivityAt","updatedAt")
SELECT gen_random_uuid(), :'co', a.uuid, 'main', 'active', now(), n.act, n.won, n.reason, now(), now() FROM a JOIN n USING(name);
SELECT "reportedActivity", count(*) FROM "AgentSession" GROUP BY 1 ORDER BY 1;
