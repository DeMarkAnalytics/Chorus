DELETE FROM "AgentSession" WHERE "companyUuid"=:'co';
DELETE FROM "Agent" WHERE "companyUuid"=:'co';
WITH n(i,name,act,won,reason) AS (VALUES
 (1,'Atlas','working',NULL,'Wiring the flat fallback'),(2,'Bob','working',NULL,'Reviewing a PR'),(3,'Marvin','working',NULL,'Waiting agents'),
 (4,'Homer','working',NULL,'Schedule grid'),
 (5,'Nova','waiting','human','Needs a decision'),(6,'Juno','waiting','machine','CI checks are still running.'),(7,'Kepler','waiting','human','Waiting for review'),
 (8,'Vega','waiting','machine','Bake in progress'),(9,'Mario','waiting','human','Waiting for sign-off'),(10,'Bender','waiting','machine','Build in progress'),
 (11,'Rhea','waiting','human','Waiting for an answer'),(12,'Ceres','waiting','machine','Deploy in progress'),(13,'Tycho','waiting','human','Waiting for review'),
 (14,'Orion','researching',NULL,'Reading the Meshy docs'),(15,'Lyra','researching',NULL,'Comparing atlases'),
 (16,'Pixel','researching',NULL,'Profiling the canvas'),(17,'Echo','researching',NULL,'Reading the PRD'),
 (18,'Sol','planning',NULL,'Elaborating an idea'),(19,'Iris','planning',NULL,'Splitting tasks'),(20,'Zed','idle',NULL,NULL))
, a AS (INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid","lastActiveAt")
  SELECT gen_random_uuid(), :'co', name, ARRAY['developer'], :'me', now() FROM n ORDER BY i RETURNING uuid,name)
INSERT INTO "AgentSession"(uuid,"companyUuid","agentUuid",name,status,"lastActiveAt","reportedActivity","reportedWaitingOn","reportedActivityReason","reportedActivityAt","updatedAt")
SELECT gen_random_uuid(), :'co', a.uuid, 'main', 'active', now(), n.act, n.won, n.reason, now(), now() FROM a JOIN n USING(name);
SELECT "reportedActivity", count(*) FROM "AgentSession" GROUP BY 1 ORDER BY 1;
