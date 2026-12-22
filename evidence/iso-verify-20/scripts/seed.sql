\set co 'b837ffaf-3bdb-4109-8c02-8de389d81ee1'
\set me 'c9caac32-ff1e-4add-97a7-5260cfcead53'
DELETE FROM "AgentSession" WHERE "companyUuid"=:'co';
DELETE FROM "Agent" WHERE "companyUuid"=:'co';
WITH n(i,name,act,won,reason) AS (VALUES
 (1,'Atlas','working',NULL,'Wiring the flat fallback'),(2,'Bob','working',NULL,'Reviewing a PR'),(3,'Marvin','working',NULL,'Verifying 20 agents'),
 (4,'Homer','working',NULL,'Schedule grid'),(5,'Mario','working',NULL,'Budget script'),(6,'Bender','working',NULL,'Design gates'),
 (7,'Nova','waiting','human','Needs a decision'),(8,'Juno','waiting','machine','CI checks are still running.'),(9,'Kepler','waiting','human','Waiting for review'),
 (10,'Vega','waiting','machine','Bake in progress'),(11,'Orion','researching',NULL,'Reading the Meshy docs'),(12,'Lyra','researching',NULL,'Comparing atlases'),
 (13,'Pixel','researching',NULL,'Profiling the canvas'),(14,'Echo','researching',NULL,'Reading the PRD'),(15,'Sol','planning',NULL,'Elaborating an idea'),
 (16,'Iris','planning',NULL,'Splitting tasks'),(17,'Wintermute-Prime','planning',NULL,'Drafting a proposal'),(18,'Quill','idle',NULL,NULL),(19,'Tycho','idle',NULL,NULL),(20,'Zed','idle',NULL,NULL))
, a AS (INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid","lastActiveAt")
  SELECT gen_random_uuid(), :'co', name, ARRAY['developer'], :'me', now() FROM n ORDER BY i RETURNING uuid,name)
INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","reportedActivity","reportedWaitingOn","reportedActivityReason","reportedActivityAt","updatedAt")
SELECT gen_random_uuid(), :'co', a.uuid, 'main', 'active', now(), n.act, n.won, n.reason, now(), now() FROM a JOIN n USING(name);
SELECT "reportedActivity", count(*) FROM "AgentSession" GROUP BY 1 ORDER BY 1;
