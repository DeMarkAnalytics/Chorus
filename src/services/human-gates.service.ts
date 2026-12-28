import { prisma } from "@/lib/prisma";
import { AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";
import {
  isQuestionTargetType, isSelfOnlyQuestionAddressees, QUESTION_TARGET_TYPES, type Addressee, type QuestionTargetType,
} from "@/types/question-round";
import { approvalTargetKey, loadApprovalTargets } from "./approval-request-target";
import {
  ideaRequesterUuids, latestPendingIdeaRounds, proposalRequesterUuids, stringArray,
  submissionTimes, taskVerificationRequesters,
} from "./human-gate-rules";
import { loadHumanMentions, unresolvedHumanMentions } from "./human-gate-mentions";
import { directIdeaUuidOfProposal } from "./lineage.service";
import { editableProjectsByAgent, privateProjectMembers } from "./project-access.service";

export type HumanGateKind = "questions" | "approval_request" | "proposal_approval" | "verification" | "mention";

export interface HumanGate {
  uuid: string;
  kind: HumanGateKind;
  item: { type: QuestionTargetType; uuid: string; projectUuid: string; title: string };
  waitingFor: { type: "user" | "agent"; uuid: string; name: string }[];
  since: string;
  holdsStart: boolean;
}

const NOT_STARTED = ["open", "assigned"];
const itemSelect = { uuid: true, projectUuid: true, title: true } as const;
const assigneeSelect = { assigneeType: true, assigneeUuid: true } as const;
const requesterSelect = { createdByUuid: true, assignedByType: true, assignedByUuid: true } as const;
const proposalSelect = {
  ...itemSelect, status: true, inputType: true, inputUuids: true, updatedAt: true,
} as const;
const questionSelect = {
  uuid: true, targetType: true, targetUuid: true, status: true, roundNumber: true,
  addressees: true, createdByType: true, createdByUuid: true, createdAt: true,
} as const;
const approvalSelect = {
  uuid: true, targetType: true, targetUuid: true, addressees: true, createdByUuid: true, createdAt: true,
} as const;

type Item = HumanGate["item"];
type Recipient = HumanGate["waitingFor"][number];
type Assignment = { assigneeType: string | null; assigneeUuid: string | null };
type GateDraft = Omit<HumanGate, "waitingFor"> & { recipients: Addressee[] };

function assigneeAgent(row: Assignment, instances: ReadonlyMap<string, string>): string | undefined {
  if (!row.assigneeUuid) return undefined;
  if (row.assigneeType === "agent_instance") return instances.get(row.assigneeUuid);
  if (row.assigneeType === "agent") return row.assigneeUuid;
  return undefined;
}

async function loadAssigneeInstances(companyUuid: string, rows: Assignment[]) {
  const uuids = rows.flatMap((r) => r.assigneeType === "agent_instance" && r.assigneeUuid ? [r.assigneeUuid] : []);
  if (uuids.length === 0) return new Map<string, string>();
  const instances = await prisma.agentInstance.findMany({
    where: { companyUuid, uuid: { in: [...new Set(uuids)] } },
    select: { uuid: true, agentUuid: true },
  });
  return new Map(instances.map((i) => [i.uuid, i.agentUuid]));
}

function readAddressees(value: unknown): Addressee[] {
  if (!Array.isArray(value)) return [];
  return value.filter((a): a is Addressee =>
    !!a && (a.type === "user" || a.type === "agent") && typeof a.uuid === "string" && a.uuid !== "");
}

function questionRecipients(
  value: unknown,
  openerAgent: string | undefined,
  taskAgent: string | undefined,
): Addressee[] | null {
  if (isSelfOnlyQuestionAddressees(value)) return null;
  const addressees = readAddressees(value);
  const remaining = addressees.filter((a) => a.type !== "agent" || (a.uuid !== openerAgent && a.uuid !== taskAgent));
  return addressees.length > 0 && remaining.length === 0 ? null : remaining;
}

function holdsTaskStart(status: string | undefined, kind: HumanGateKind): boolean {
  return status !== undefined && NOT_STARTED.includes(status) && (kind === "questions" || kind === "approval_request");
}

const asUsers = (uuids: Iterable<string>): Addressee[] => Array.from(uuids, (uuid) => ({ type: "user", uuid }));

function groupTargetUuids(refs: { targetType: string; targetUuid: string }[]) {
  const groups = new Map<QuestionTargetType, Set<string>>(QUESTION_TARGET_TYPES.map((type) => [type, new Set()]));
  for (const ref of refs) {
    if (isQuestionTargetType(ref.targetType)) groups.get(ref.targetType)!.add(ref.targetUuid);
  }
  return (type: QuestionTargetType) => [...groups.get(type)!];
}

/** Gates on the given tasks and other waits initiated by this agent. */
export async function getHumanGates(
  companyUuid: string,
  agentUuid: string,
  tasks: { uuid: string; status: string }[],
  options: {
    visibleProjects: ReadonlySet<string>;
    visibleItemTypes?: ReadonlySet<QuestionTargetType>;
    projectUuids?: string[];
  },
): Promise<{ byTask: Map<string, HumanGate[]>; waiting: HumanGate[]; waitingLeftOut: number }> {
  const byTask = new Map<string, HumanGate[]>();
  if (options.visibleProjects.size === 0 || options.visibleItemTypes?.size === 0) return { byTask, waiting: [], waitingLeftOut: 0 };

  const taskUuids = [...new Set(tasks.map((task) => task.uuid))];
  const inVisibleProjects = { in: [...options.visibleProjects] };
  const onGivenTasks = { targetType: "task", targetUuid: { in: taskUuids } };
  const [ownedInstances, rounds, approvals, proposals, mentions, agent] = await Promise.all([
    prisma.agentInstance.findMany({ where: { companyUuid, agentUuid }, select: { uuid: true } }),
    prisma.questionRound.findMany({
      where: {
        companyUuid, status: "pending_answers",
        OR: [onGivenTasks, { createdByType: "agent", createdByUuid: agentUuid }],
      },
      select: questionSelect,
    }),
    prisma.approvalRequest.findMany({
      where: { companyUuid, status: "open", OR: [onGivenTasks, { createdByUuid: agentUuid }] },
      select: approvalSelect,
    }),
    prisma.proposal.findMany({
      where: { companyUuid, projectUuid: inVisibleProjects, status: "pending", createdByType: "agent", createdByUuid: agentUuid },
      select: proposalSelect,
    }),
    loadHumanMentions(companyUuid, agentUuid),
    prisma.agent.findFirst({ where: { companyUuid, uuid: agentUuid }, select: { ownerUuid: true } }),
  ]);

  const targetUuids = groupTargetUuids([...rounds, ...mentions]);
  const ideaRoundUuids = groupTargetUuids(rounds)("idea");
  const verificationAssignees = [
    { assigneeType: "agent", assigneeUuid: agentUuid },
    { assigneeType: "agent_instance", assigneeUuid: { in: ownedInstances.map((i) => i.uuid) } },
  ];
  const [taskRows, approvalTargets, allIdeaRounds] = await Promise.all([
    prisma.task.findMany({
      where: {
        companyUuid, projectUuid: inVisibleProjects,
        OR: [
          { uuid: { in: [...new Set([...targetUuids("task"), ...groupTargetUuids(approvals)("task")])] } },
          { status: "to_verify", OR: verificationAssignees },
        ],
      },
      select: {
        ...itemSelect, ...assigneeSelect, ...requesterSelect,
        status: true, updatedAt: true, proposalUuid: true, ideaUuid: true, isDesign: true,
      },
    }),
    loadApprovalTargets(companyUuid, approvals),
    prisma.questionRound.findMany({
      where: { companyUuid, targetType: "idea", targetUuid: { in: ideaRoundUuids } },
      select: { uuid: true, targetUuid: true, status: true, roundNumber: true },
    }),
  ]);
  const ownedInstanceUuids = new Set(ownedInstances.map((i) => i.uuid));
  const toVerify = taskRows.filter((t) => t.status === "to_verify" &&
    ((t.assigneeType === "agent" && t.assigneeUuid === agentUuid) ||
      (t.assigneeType === "agent_instance" && !!t.assigneeUuid && ownedInstanceUuids.has(t.assigneeUuid))));

  const proposalUuids = [
    ...targetUuids("proposal"),
    ...toVerify.flatMap((t) => t.proposalUuid ? [t.proposalUuid] : []),
  ];
  const proposalRows = await prisma.proposal.findMany({
    where: { companyUuid, uuid: { in: [...new Set(proposalUuids)] } },
    select: proposalSelect,
  });
  const proposalByUuid = new Map([...proposalRows, ...proposals].map((p) =>
    [p.uuid, options.visibleProjects.has(p.projectUuid) ? p : { ...p, inputUuids: [] }],
  ));
  const proposalInputs = (type: string) => [...proposalByUuid.values()]
    .filter((p) => p.inputType === type).flatMap((p) => stringArray(p.inputUuids));
  const [ideas, documents, activities] = await Promise.all([
    prisma.idea.findMany({
      where: {
        companyUuid, projectUuid: inVisibleProjects,
        uuid: { in: [...new Set([
          ...targetUuids("idea"), ...proposalInputs("idea"), ...toVerify.flatMap((t) => t.ideaUuid ? [t.ideaUuid] : []),
        ])] },
      },
      select: { ...itemSelect, ...assigneeSelect, ...requesterSelect, status: true, elaborationStatus: true },
    }),
    prisma.document.findMany({
      where: {
        companyUuid, projectUuid: inVisibleProjects,
        uuid: { in: [...new Set([...targetUuids("document"), ...proposalInputs("document")])] },
      },
      select: { ...itemSelect, createdByUuid: true },
    }),
    prisma.activity.findMany({
      where: {
        companyUuid,
        OR: [
          { targetType: "proposal", targetUuid: { in: proposals.map((p) => p.uuid) }, action: "submitted" },
          { targetType: "task", targetUuid: { in: toVerify.map((t) => t.uuid) }, action: { in: ["submitted", "status_changed"] } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { targetType: true, targetUuid: true, action: true, value: true, createdAt: true },
    }),
  ]);
  const ideaByUuid = new Map(ideas.map((i) => [i.uuid, i]));
  const instances = await loadAssigneeInstances(companyUuid, [...ideas, ...taskRows]);
  const taskByUuid = new Map(taskRows.map((t) => [t.uuid, t]));
  const targets = new Map<string, Item & { status?: string }>();
  function addTargets(type: QuestionTargetType, rows: (Omit<Item, "type"> & { status?: string })[]) {
    for (const { uuid, projectUuid, title, status } of rows) {
      if (options.visibleProjects.has(projectUuid)) {
        targets.set(`${type}:${uuid}`, { type, uuid, projectUuid, title, status });
      }
    }
  }
  addTargets("idea", ideas);
  addTargets("proposal", [...proposalByUuid.values()]);
  addTargets("task", taskRows);
  addTargets("document", documents);

  const latestIdeaRoundUuids = new Set(latestPendingIdeaRounds(
    allIdeaRounds.map(({ targetUuid, ...r }) => ({ ...r, ideaUuid: targetUuid })),
  ).map(({ latest }) => latest.uuid));
  const drafts: GateDraft[] = [];
  const taskStatus = new Map(tasks.map((t) => [t.uuid, t.status]));
  function add(
    kind: HumanGateKind, uuid: string, { type, projectUuid, title, uuid: itemUuid }: Item, since: Date, recipients: Addressee[],
  ) {
    drafts.push({
      kind, uuid, item: { type, uuid: itemUuid, projectUuid, title },
      since: since.toISOString(), recipients,
      holdsStart: type === "task" && holdsTaskStart(taskByUuid.get(itemUuid)?.status ?? taskStatus.get(itemUuid), kind),
    });
  }

  for (const round of rounds) {
    const item = targets.get(approvalTargetKey(round));
    if (!item || item.status === "closed") continue;
    if (item.type === "idea") continue;
    const task = item.type === "task" ? taskByUuid.get(item.uuid) : undefined;
    const recipients = questionRecipients(
      round.addressees, round.createdByType === "agent" ? round.createdByUuid : undefined,
      task && assigneeAgent(task, instances),
    );
    if (recipients) add("questions", round.uuid, item, round.createdAt, recipients);
  }
  for (const request of approvals) {
    const target = approvalTargets.get(approvalTargetKey(request));
    if (!target || target.unavailable || !options.visibleProjects.has(target.projectUuid) || !isQuestionTargetType(request.targetType)) continue;
    add("approval_request", request.uuid, {
      ...target, type: request.targetType, uuid: request.targetUuid,
    }, request.createdAt, readAddressees(request.addressees).filter((a) => a.type === "user"));
  }

  const reviewerForTask = new Map<string, string>();
  for (const task of toVerify) {
    const proposal = task.proposalUuid ? proposalByUuid.get(task.proposalUuid) : undefined;
    const proposalIdea = proposal ? directIdeaUuidOfProposal(proposal) : null;
    const ideaUuid = task.ideaUuid ?? proposalIdea;
    const idea = ideaUuid ? ideaByUuid.get(ideaUuid) : undefined;
    const reviewer = idea && assigneeAgent(idea, instances);
    if (reviewer && reviewer !== agentUuid) reviewerForTask.set(task.uuid, reviewer);
  }
  const openMentions = await unresolvedHumanMentions(companyUuid, mentions, targets, ideaByUuid);

  const userUuids = new Set(drafts.flatMap((draft) => draft.recipients.filter((a) => a.type === "user").map((a) => a.uuid)));
  const agentUuids = new Set(drafts.flatMap((draft) => draft.recipients.filter((a) => a.type === "agent").map((a) => a.uuid)));
  for (const row of [...ideas, ...toVerify]) {
    userUuids.add(row.createdByUuid);
    if (row.assignedByType === "user" && row.assignedByUuid) userUuids.add(row.assignedByUuid);
  }
  for (const doc of documents) userUuids.add(doc.createdByUuid);
  for (const mention of openMentions) userUuids.add(mention.mentionedUuid);
  if (agent?.ownerUuid) userUuids.add(agent.ownerUuid);
  for (const reviewer of reviewerForTask.values()) agentUuids.add(reviewer);
  const hasApproval = drafts.some((draft) => draft.kind === "approval_request");
  const [users, agents] = await Promise.all([
    prisma.user.findMany({
      where: {
        companyUuid, deletedAt: null,
        OR: [
          { uuid: { in: [...userUuids] } },
          ...(hasApproval ? [{ authType: "local", workspaceAdmin: true, status: "active" }] : []),
        ],
      },
      select: { uuid: true, name: true, email: true, status: true, authType: true, workspaceAdmin: true },
      orderBy: { uuid: "asc" },
    }),
    prisma.agent.findMany({
      where: { companyUuid, uuid: { in: [...agentUuids] } },
      select: { uuid: true, name: true, roles: true, permissions: true, owner: AGENT_OWNER_ACCESS },
    }),
  ]);
  const userByUuid = new Map<string, Recipient>(users.map((u) => [u.uuid, { type: "user", uuid: u.uuid, name: u.name || u.email || "" }]));
  const agentByUuid = new Map<string, Recipient>(agents.map((a) => [a.uuid, { type: "agent", uuid: a.uuid, name: a.name }]));
  const lookups = {
    ideaByUuid, docCreatorByUuid: new Map(documents.map((d) => [d.uuid, d.createdByUuid])),
    isUserUuid: (uuid: string | null | undefined) => !!uuid && userByUuid.has(uuid),
  };
  for (const round of rounds) {
    if (!latestIdeaRoundUuids.has(round.uuid) || isSelfOnlyQuestionAddressees(round.addressees)) continue;
    const item = targets.get(approvalTargetKey(round));
    if (!item || item.status === "closed") continue;
    add("questions", round.uuid, item, round.createdAt, asUsers(ideaRequesterUuids(item.uuid, lookups)));
  }
  const submittedAt = submissionTimes(activities);
  for (const proposal of proposals) {
    add("proposal_approval", proposal.uuid, { ...proposal, type: "proposal" },
      submittedAt.get(`proposal:${proposal.uuid}`) ?? proposal.updatedAt, asUsers(proposalRequesterUuids(proposal, lookups)));
  }
  for (const task of toVerify) {
    const requesters = taskVerificationRequesters(task, proposalByUuid, lookups);
    if (!requesters) continue;
    add("verification", task.uuid, { ...task, type: "task" },
      submittedAt.get(`task:${task.uuid}`) ?? task.updatedAt, asUsers(requesters));
  }
  const canVerify = new Set(agents.filter((a) => computeAgentPermissions(a).has("task:admin")).map((a) => a.uuid));
  const editorCandidates = drafts.flatMap((draft) => {
    const reviewer = draft.kind === "verification" ? reviewerForTask.get(draft.uuid) : undefined;
    return reviewer && canVerify.has(reviewer) ? [{ agentUuid: reviewer, projectUuid: draft.item.projectUuid }] : [];
  });
  const editableProjects = await editableProjectsByAgent(companyUuid, editorCandidates);

  // Pending offers an unattended request to active local workspace admins who can open its project.
  const activeUsers = new Set(users.filter((user) => user.status === "active").map((user) => user.uuid));
  const workspaceAdmins = users.filter((user) => user.authType === "local" && user.workspaceAdmin && activeUsers.has(user.uuid));
  const unattendedProjects = new Set(drafts.flatMap((draft) =>
    draft.kind === "approval_request" && !draft.recipients.some((user) => activeUsers.has(user.uuid))
      ? [draft.item.projectUuid] : [],
  ));
  const privateMembers = await privateProjectMembers(companyUuid, [...unattendedProjects]);
  const adminsForProject = new Map([...unattendedProjects].map((projectUuid) => {
    const members = privateMembers.get(projectUuid);
    const allowed = members ? new Set(members) : null;
    return [projectUuid, asUsers(workspaceAdmins.filter((user) => !allowed || allowed.has(user.uuid)).map((user) => user.uuid))];
  }));

  const gates: HumanGate[] = [];
  const occupied = new Map<string, Set<string>>();
  const owner = agent?.ownerUuid ? userByUuid.get(agent.ownerUuid) : undefined;
  for (const { recipients, ...draft } of drafts) {
    const reviewer = draft.kind === "verification" ? reviewerForTask.get(draft.uuid) : undefined;
    const assignedReviewer = reviewer && editableProjects.get(reviewer)?.has(draft.item.projectUuid)
      ? agentByUuid.get(reviewer) : undefined;
    const activeAddressees = draft.kind === "approval_request"
      ? recipients.filter((user) => activeUsers.has(user.uuid))
      : recipients;
    const addressees = draft.kind === "approval_request" && activeAddressees.length === 0
      ? adminsForProject.get(draft.item.projectUuid) ?? []
      : activeAddressees;
    const waitingFor = assignedReviewer ? [assignedReviewer] : [...new Map(addressees.flatMap((a) => {
      const person = (a.type === "user" ? userByUuid : agentByUuid).get(a.uuid);
      return person ? [[`${a.type}:${a.uuid}`, person] as const] : [];
    })).values()];
    if (!waitingFor.length && owner && draft.kind !== "approval_request") waitingFor.push(owner);
    gates.push({ ...draft, waitingFor });
    const key = `${draft.item.type}:${draft.item.uuid}`;
    const usersForItem = occupied.get(key) ?? new Set<string>();
    for (const recipient of waitingFor) if (recipient.type === "user") usersForItem.add(recipient.uuid);
    occupied.set(key, usersForItem);
  }

  for (const mention of openMentions) {
    const key = approvalTargetKey(mention);
    const item = targets.get(key)!;
    const recipient = userByUuid.get(mention.mentionedUuid) ?? owner;
    if (recipient && occupied.get(key)?.has(recipient.uuid)) continue;
    const { type, uuid, projectUuid, title } = item;
    gates.push({
      kind: "mention", uuid: mention.uuid, item: { type, uuid, projectUuid, title },
      since: mention.createdAt.toISOString(), waitingFor: recipient ? [recipient] : [], holdsStart: false,
    });
  }

  const defaults = options.projectUuids && new Set(options.projectUuids);
  const waiting: HumanGate[] = [];
  let waitingLeftOut = 0;
  for (const gate of gates.sort((a, b) => a.since.localeCompare(b.since) || a.uuid.localeCompare(b.uuid))) {
    if (options.visibleItemTypes && !options.visibleItemTypes.has(gate.item.type)) continue;
    if (gate.item.type === "task" && taskStatus.has(gate.item.uuid) && gate.kind !== "verification") {
      const list = byTask.get(gate.item.uuid) ?? [];
      list.push(gate);
      byTask.set(gate.item.uuid, list);
    } else if (defaults && !defaults.has(gate.item.projectUuid)) {
      waitingLeftOut += 1;
    } else {
      waiting.push(gate);
    }
  }
  return { byTask, waiting, waitingLeftOut };
}

/** Unstarted tasks with an open question or approval request. */
export async function heldTaskUuids(
  companyUuid: string,
  among?: string[],
  scope: { projectUuid?: string } = {},
): Promise<Set<string>> {
  if (among?.length === 0) return new Set();
  const tasks = await prisma.task.findMany({
    where: { companyUuid, ...scope, status: { in: NOT_STARTED }, ...(among && { uuid: { in: among } }) },
    select: { uuid: true, status: true, isDeploy: true, ...assigneeSelect },
  });
  if (!tasks.length) return new Set();
  const where = { companyUuid, targetType: "task", targetUuid: { in: tasks.map((t) => t.uuid) } };
  const [rounds, requests, instances] = await Promise.all([
    prisma.questionRound.findMany({ where: { ...where, status: "pending_answers" }, select: questionSelect }),
    prisma.approvalRequest.findMany({ where: { ...where, status: "open" }, select: { targetUuid: true } }),
    loadAssigneeInstances(companyUuid, tasks),
  ]);
  const byUuid = new Map(tasks.map((t) => [t.uuid, t]));
  const held = new Set<string>();
  for (const round of rounds) {
    const task = byUuid.get(round.targetUuid);
    if (!task || !holdsTaskStart(task.status, "questions")) continue;
    const opener = round.createdByType === "agent" ? round.createdByUuid : undefined;
    if (questionRecipients(round.addressees, opener, assigneeAgent(task, instances))) held.add(task.uuid);
  }
  for (const request of requests) {
    const task = byUuid.get(request.targetUuid);
    if (task && !task.isDeploy && holdsTaskStart(task.status, "approval_request")) held.add(task.uuid);
  }
  return held;
}
