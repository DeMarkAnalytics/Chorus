begin;
create temp table c as select uuid co from "Company" limit 1;
create temp table u as select uuid uu from "User" limit 1;
insert into "Idea"(uuid,"companyUuid","projectUuid",title,status,"createdByUuid","updatedAt") select 'aaaaaaaa-0000-4000-8000-000000000001',co,'67d7b736-3a8c-4780-85ad-0a73d9ab51dc','T3 idea','elaborated',uu,now() from c,u;
insert into "Proposal"(uuid,"companyUuid","projectUuid",title,"inputType","inputUuids",status,"createdByUuid","updatedAt")
 select ('bbbbbbbb-0000-4000-8000-00000000000'||n)::text,co,'67d7b736-3a8c-4780-85ad-0a73d9ab51dc','T3 proposal '||n,'idea','["aaaaaaaa-0000-4000-8000-000000000001"]','approved',uu,now() from c,u,generate_series(1,3) n;
-- 1250 active: n 1..1250, 400 finished: n 2001..2400
insert into "Task"(uuid,"companyUuid","projectUuid",title,description,status,priority,"storyPoints","assigneeType","assigneeUuid","assignedAt","proposalUuid","ideaUuid","createdByUuid","createdAt","updatedAt","completedAt")
select md5('t3-'||n)::uuid::text, co, '67d7b736-3a8c-4780-85ad-0a73d9ab51dc', 'T3-'||lpad(n::text,4,'0')||' '||st, 'zz'||lpad(n::text,4,'0')||'zz', st,
 (array['low','medium','high'])[1+n%3], 1+n%4,
 case when st in ('assigned','in_progress','to_verify') then 'agent' end, case when st in ('assigned','in_progress','to_verify') then '51875ecc-9298-4f01-b828-a501d24bf6e4' end, case when st in ('assigned','in_progress','to_verify') then now() end,
 case when n<=300 or n between 2001 and 2100 then 'bbbbbbbb-0000-4000-8000-000000000001' when n between 301 and 500 or n between 2101 and 2200 then 'bbbbbbbb-0000-4000-8000-000000000002' when n in (601,602,603) or n in (2300,2301,2302,2399,2241,2242) then 'bbbbbbbb-0000-4000-8000-000000000003' end,
 case when n between 1101 and 1160 or n between 2381 and 2390 then 'aaaaaaaa-0000-4000-8000-000000000001' end,
 uu, now()-interval '200 days'+n*interval '1 hour', coalesce(ca, now()-interval '1 day'), ca
from c,u,(select n, case when n<=420 then 'open' when n<=650 then 'assigned' when n<=1000 then 'in_progress' when n<=1250 then 'to_verify' when n%4=0 then 'closed' else 'done' end st,
  case when n<=1250 then null
   when n in (2399,2400) then null                                             -- legacy null: must stay visible
   when n<=2100 then now()-interval '1 hour'-(n-2001)*((interval '7 days'-interval '4 hours')/99) -- 100 inside 7d
   when n<=2240 then now()-interval '7 days 3 hours'-(n-2101)*((interval '23 days'-interval '6 hours')/139) -- 140 in 7..30d
   else now()-interval '30 days 3 hours'-(n-2241)*interval '1 day' end ca          -- 158 older
  from (select generate_series(1,1250) n union all select generate_series(2001,2400)) g) s;
-- old hidden task edited today: a recent edit must not bring it back
update "Task" set "updatedAt"=now() where title like 'T3-2390%';
-- 40 active tasks depend on hidden finished tasks: must not read as blocked
insert into "TaskDependency"("taskUuid","dependsOnUuid") select md5('t3-'||n)::uuid::text, md5('t3-'||(n+2300-420))::uuid::text from generate_series(421,460) n;
commit;
analyze;
select status,count(*) from "Task" group by 1 order by 1;
select count(*) filter (where "completedAt">=now()-interval '7 days' or "completedAt" is null) vis7, count(*) filter (where "completedAt"<now()-interval '7 days') hid7,
 count(*) filter (where "completedAt">=now()-interval '30 days' or "completedAt" is null) vis30, count(*) filter (where "completedAt"<now()-interval '30 days') hid30, count(*) allfin from "Task" where status in ('done','closed');
