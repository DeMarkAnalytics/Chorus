\set ON_ERROR_STOP on
BEGIN;
-- readable ids: aaaaaaaa-0000-4000-8000-0000000000NN
CREATE FUNCTION pg_temp.u(k text, n int) RETURNS text LANGUAGE sql AS $$ SELECT k||'0000000-0000-4000-8000-'||lpad(n::text,12,'0') $$;
INSERT INTO "Company"(uuid,name,"emailDomains","updatedAt") VALUES (pg_temp.u('c',1),'Demo','{}',now());
INSERT INTO "User"(uuid,"companyUuid","oidcSub",email,name) VALUES (pg_temp.u('e',1),pg_temp.u('c',1),'default_demo@example.com','demo@example.com','Demo Person');
INSERT INTO "Agent"(uuid,"companyUuid",name,roles,"ownerUuid") VALUES
 (pg_temp.u('a',1),pg_temp.u('c',1),'Author','{developer_agent}',pg_temp.u('e',1)),
 (pg_temp.u('a',2),pg_temp.u('c',1),'Coordinator','{admin_agent}',pg_temp.u('e',1)),
 (pg_temp.u('a',3),pg_temp.u('c',1),'Quinn','{developer_agent}',pg_temp.u('e',1));
INSERT INTO "Project"(uuid,"companyUuid",name,"updatedAt") VALUES (pg_temp.u('b',1),pg_temp.u('c',1),'Older verdicts',now());
INSERT INTO "AgentInstance"(uuid,"companyUuid","agentUuid",host,cwd,"updatedAt")
  SELECT pg_temp.u('f',1),pg_temp.u('c',1),pg_temp.u('a',1),'demo-host','/demo',now();
INSERT INTO "Idea"(uuid,"companyUuid","projectUuid",title,status,"createdByUuid","assigneeType","assigneeUuid","updatedAt") VALUES
 (pg_temp.u('d',1),pg_temp.u('c',1),pg_temp.u('b',1),'I1 idea with tasks by Author','elaborated',pg_temp.u('e',1),'agent',pg_temp.u('a',2),now()),
 (pg_temp.u('d',2),pg_temp.u('c',1),pg_temp.u('b',1),'I2 idea without tasks','elaborated',pg_temp.u('e',1),NULL,NULL,now());
INSERT INTO "Proposal"(uuid,"companyUuid","projectUuid",title,"inputType","inputUuids",status,"createdByUuid","createdByType","updatedAt") VALUES
 (pg_temp.u('9',1),pg_temp.u('c',1),pg_temp.u('b',1),'P1 proposal by Author','idea',jsonb_build_array(pg_temp.u('d',1)),'approved',pg_temp.u('a',1),'agent',now()),
 (pg_temp.u('9',2),pg_temp.u('c',1),pg_temp.u('b',1),'P2 proposal by a person','idea',jsonb_build_array(pg_temp.u('d',2)),'pending',pg_temp.u('e',1),'user',now());
INSERT INTO "Task"(uuid,"companyUuid","projectUuid",title,status,"assigneeType","assigneeUuid","assignedAt","proposalUuid","createdByUuid","createdAt","updatedAt")
SELECT pg_temp.u('7',n),pg_temp.u('c',1),pg_temp.u('b',1),t,s,at,au,CASE WHEN au IS NOT NULL THEN timestamp '2026-12-01 10:00' END,p,pg_temp.u('a',2),timestamp '2026-12-01 09:00',now()
FROM (VALUES
 (1,'T1 done by Author','to_verify','agent',pg_temp.u('a',1),pg_temp.u('9',1)),
 (2,'T2 handed from Author to Quinn','to_verify','agent',pg_temp.u('a',3),NULL),
 (3,'T3 pinned to an instance of Author','to_verify','agent_instance',pg_temp.u('f',1),NULL),
 (4,'T4 without an assignee','open',NULL,NULL,NULL),
 (5,'T5 reviewed on request','to_verify','agent',pg_temp.u('a',1),NULL),
 (6,'T6 done by a person','to_verify','user',pg_temp.u('e',1),NULL)) v(n,t,s,at,au,p);
UPDATE "Task" SET "assignedAt"=timestamp '2026-12-02 10:00' WHERE uuid=pg_temp.u('7',2);
INSERT INTO "Activity"(uuid,"companyUuid","projectUuid","targetType","targetUuid","actorType","actorUuid",action,value,"createdAt")
SELECT pg_temp.u('8',n),pg_temp.u('c',1),pg_temp.u('b',1),'task',pg_temp.u('7',t),'agent',pg_temp.u('a',a),act,val,ts::timestamp FROM (VALUES
 (1,1,1,'execution_started','{"from":"in_progress","to":"to_verify"}'::jsonb,'2026-12-03 10:00'),
 (2,1,1,'execution_started','{"from":"in_progress","to":"to_verify"}'::jsonb,'2026-12-05 10:00'),
 (3,2,2,'handed_off',jsonb_build_object('previousAssigneeType','agent','previousAssigneeUuid',pg_temp.u('a',1),'assigneeType','agent','assigneeUuid',pg_temp.u('a',3)),'2026-12-02 10:00'),
 (4,5,1,'execution_started','{"from":"in_progress","to":"to_verify"}'::jsonb,'2026-12-03 10:00'),
 (5,5,2,'review_requested',jsonb_build_object('kind','task','round',1,'reviewerUuid',pg_temp.u('a',3)),'2026-12-03 11:00')) v(n,t,a,act,val,ts);
INSERT INTO "Comment"(uuid,"companyUuid","targetType","targetUuid",content,"authorType","authorUuid","createdAt","updatedAt")
SELECT pg_temp.u('5',n),pg_temp.u('c',1),tt,tu,c,CASE WHEN au LIKE 'e%' THEN 'user' ELSE 'agent' END,au,ts::timestamp,ts::timestamp FROM (VALUES
 ( 1,'proposal',pg_temp.u('9',1),E'Plan review.\nVERDICT: PASS',pg_temp.u('a',1),'2026-12-01 08:00'),
 ( 2,'proposal',pg_temp.u('9',1),E'Second look.\n\nVERDICT: PASS WITH NOTES',pg_temp.u('a',3),'2026-12-01 08:10'),
 ( 3,'proposal',pg_temp.u('9',2),E'VERDICT: FAIL\nMissing tests.',pg_temp.u('e',1),'2026-12-01 08:20'),
 ( 4,'task',pg_temp.u('7',1),E'Round 1.\nVERDICT: FAIL',pg_temp.u('a',1),'2026-12-03 12:00'),
 ( 5,'task',pg_temp.u('7',1),E'Round 1 said VERDICT: FAIL.\nVERDICT: FAIL\nFixed since.\nVERDICT: PASS',pg_temp.u('a',2),'2026-12-05 12:00'),
 ( 6,'task',pg_temp.u('7',2),'VERDICT: PASS',pg_temp.u('a',1),'2026-12-04 12:00'),
 ( 7,'task',pg_temp.u('7',2),'VERDICT: PASS',pg_temp.u('a',2),'2026-12-04 12:10'),
 ( 8,'task',pg_temp.u('7',3),'VERDICT: PASS',pg_temp.u('a',1),'2026-12-04 12:20'),
 ( 9,'task',pg_temp.u('7',4),'VERDICT: PASS',pg_temp.u('a',1),'2026-12-04 12:30'),
 (10,'task',pg_temp.u('7',5),E'Checked.\nVERDICT: PASS',pg_temp.u('a',3),'2026-12-03 12:40'),
 (11,'task',pg_temp.u('7',6),'VERDICT: PASS',pg_temp.u('a',1),'2026-12-04 12:50'),
 (12,'idea',pg_temp.u('d',1),E'Final code review.\nVERDICT: PASS',pg_temp.u('a',1),'2026-12-06 08:00'),
 (13,'idea',pg_temp.u('d',1),E'Final code review.\nVERDICT: FAIL',pg_temp.u('a',2),'2026-12-06 08:10'),
 (14,'idea',pg_temp.u('d',2),'VERDICT: PASS',pg_temp.u('a',1),'2026-12-06 08:20'),
 (15,'task',pg_temp.u('7',1),E'Quoting the review:\n> VERDICT: FAIL',pg_temp.u('a',1),'2026-12-05 13:00'),
 (16,'task',pg_temp.u('7',1),'An ordinary comment about the verdict.',pg_temp.u('a',1),'2026-12-05 13:10')) v(n,tt,tu,c,au,ts);
COMMIT;
