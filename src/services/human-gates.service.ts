import { prisma } from "@/lib/prisma";
import { AGENT_OWNER_ACCESS, computeAgentPermissions } from "@/lib/authz/permissions";
import {
  isQuestionTargetType, isSelfOnlyQuestionAddressees, QUESTION_TARGET_TYPES, type Addressee, type QuestionTargetType,
} from "@/types/question-round";
import { loadApprovalRecipients } from "./approval-recipients";
import { approvalTargetKey, loadApprovalTargets } from "./approval-request-target";
import {
  ideaRequesterUuids, latestPendingIdeaRounds, proposalRequesterUuids, stringArray,
  submissionTimes, taskRequesterUuids, taskVerificationRequesters,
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
  questionCount: number | null;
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
type GateDraft = Omit<HumanGate, "waitingFor" | "questionCount"> & { recipients: Addressee[] };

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

export const verificationTaskSelect = {
  ...itemSelect, ...assigneeSelect, ...requesterSelect, proposalUuid: true, ideaUuid: true, isDesign: true,
} as const;

export type VerificationTask = ItemWithoutType & Assignment & {
  createdByUuid: string;
  assignedByType: string | null;
  assignedByUuid: string | null;
  proposalUuid: string | null;
  ideaUuid: string | null;
  isDesign: boolean;
};
type ItemWithoutType = Omit<Item, "type">;
export type LoadTaskReviewers = (tasks: VerificationTask[]) => Promise<Map<string, Recipient[]>>;

async function loadTaskRequesterSources(companyUuid: string, tasks: VerificationTask[], visibleProjects: ReadonlySet<string>) {
  const proposals = await prisma.proposal.findMany({
    where: { companyUuid, uuid: { in: tasks.flatMap((task) => task.proposalUuid ? [task.proposalUuid] : []) } },
    select: proposalSelect,
  });
  const proposalByUuid = new Map(proposals.map((p) =>
    [p.uuid, visibleProjects.has(p.projectUuid) ? p : { ...p, inputUuids: [] }],
  ));
  const inputs = [...proposalByUuid.values()];
  const [ideas, documents] = await Promise.all([
    prisma.idea.findMany({
      where: { companyUuid, projectUuid: { in: [...visibleProjects] }, uuid: { in: [
        ...tasks.flatMap((task) => task.ideaUuid ? [task.ideaUuid] : []),
        ...inputs.filter((p) => p.inputType === "idea").flatMap((p) => stringArray(p.inputUuids)),
      ] } },
      select: { uuid: true, ...assigneeSelect, ...requesterSelect },
    }),
    prisma.document.findMany({
      where: { companyUuid, projectUuid: { in: [...visibleProjects] }, uuid: { in:
        inputs.filter((p) => p.inputType === "document").flatMap((p) => stringArray(p.inputUuids)),
      } },
      select: { uuid: true, createdByUuid: true },
    }),
  ]);
  return { proposalByUuid, ideas, documents };
}

async function loadEligibleTaskUsers(
  companyUuid: string, tasks: VerificationTask[], ideas: Awaited<ReturnType<typeof loadTaskRequesterSources>>["ideas"],
  documents: Awaited<ReturnType<typeof loadTaskRequesterSources>>["documents"],
  { activeOnly = false, extraUuids = [] }: { activeOnly?: boolean; extraUuids?: string[] } = {},
) {
  const [privateEditors, users] = await Promise.all([
    privateProjectMembers(companyUuid, [...new Set(tasks.map((task) => task.projectUuid))], "editor"),
    prisma.user.findMany({
      where: { companyUuid, deletedAt: null, ...(activeOnly && { status: "active" }), uuid: { in: [...new Set([
        ...[...ideas, ...tasks].flatMap((row) => [
          row.createdByUuid, ...(row.assignedByType === "user" && row.assignedByUuid ? [row.assignedByUuid] : []),
        ]),
        ...documents.map((doc) => doc.createdByUuid),
        ...extraUuids,
      ])] } },
      select: { uuid: true, name: true, email: true },
    }),
  ]);
  const usersByUuid = new Map<string, Recipient>(users.map((u) => [u.uuid, { type: "user", uuid: u.uuid, name: u.name || u.email || "" }]));
  const lookups = {
    ideaByUuid: new Map(ideas.map((idea) => [idea.uuid, idea])),
    docCreatorByUuid: new Map(documents.map((d) => [d.uuid, d.createdByUuid])),
    isUserUuid: (uuid: string | null | undefined) => !!uuid && usersByUuid.has(uuid),
  };
  const editorsByProject = new Map([...privateEditors].map(([uuid, editors]) => [uuid, new Set(editors)]));
  const eligibleUser = (projectUuid: string, uuid: string) =>
    editorsByProject.get(projectUuid)?.has(uuid) === false ? undefined : usersByUuid.get(uuid);
  return { lookups, eligibleUser };
}

function eligibleRequesters(requesters: Set<string>, projectUuid: string, eligibleUser: (projectUuid: string, uuid: string) => Recipient | undefined) {
  return [...requesters].flatMap((uuid) => {
    const user = eligibleUser(projectUuid, uuid);
    return user ? [user] : [];
  });
}

/** The human requesters of a task who can edit it. */
export async function getTaskRequesters(
  companyUuid: string, tasks: VerificationTask[], visibleProjects: ReadonlySet<string>,
): Promise<Map<string, Recipient[]>> {
  if (!tasks.length) return new Map();
  const { proposalByUuid, ideas, documents } = await loadTaskRequesterSources(companyUuid, tasks, visibleProjects);
  const { lookups, eligibleUser } = await loadEligibleTaskUsers(companyUuid, tasks, ideas, documents, { activeOnly: true });
  return new Map(tasks.map((task) => [
    task.uuid, eligibleRequesters(taskRequesterUuids(task, proposalByUuid, lookups), task.projectUuid, eligibleUser),
  ]));
}

/** Routes verification to an eligible Idea agent, then the requesters, then the task agent's owner.
 * Missing entries are design tasks that cannot be verified yet.
 */
export async function getTaskReviewers(
  companyUuid: string,
  tasks: VerificationTask[],
  visibleProjects: ReadonlySet<string>,
): Promise<Map<string, Recipient[]>> {
  if (tasks.length === 0) return new Map();
  const { proposalByUuid, ideas, documents } = await loadTaskRequesterSources(companyUuid, tasks, visibleProjects);
  const instances = await loadAssigneeInstances(companyUuid, [...ideas, ...tasks]);
  const ideaByUuid = new Map(ideas.map((idea) => [idea.uuid, idea]));
  const assignees = new Map(tasks.map((task) => [task.uuid, assigneeAgent(task, instances)]));
  const candidates = tasks.flatMap((task) => {
    const proposal = task.proposalUuid ? proposalByUuid.get(task.proposalUuid) : undefined;
    const ideaUuid = task.ideaUuid ?? (proposal && directIdeaUuidOfProposal(proposal));
    const idea = ideaUuid ? ideaByUuid.get(ideaUuid) : undefined;
    const agentUuid = idea && assigneeAgent(idea, instances);
    return agentUuid && agentUuid !== assignees.get(task.uuid)
      ? [{ taskUuid: task.uuid, agentUuid, projectUuid: task.projectUuid }] : [];
  });
  const agents = await prisma.agent.findMany({
    where: { companyUuid, uuid: { in: [...new Set([
      ...candidates.map((c) => c.agentUuid), ...[...assignees.values()].filter((uuid) => uuid !== undefined),
    ])] } },
    select: { uuid: true, name: true, roles: true, permissions: true, ownerUuid: true, owner: AGENT_OWNER_ACCESS },
  });
  const agentByUuid = new Map(agents.map((agent) => [agent.uuid, agent]));
  const canVerify = new Set(agents.filter((agent) => computeAgentPermissions(agent).has("task:admin")).map((agent) => agent.uuid));
  const [editable, { lookups, eligibleUser }] = await Promise.all([
    editableProjectsByAgent(companyUuid, candidates.filter((candidate) => canVerify.has(candidate.agentUuid))),
    loadEligibleTaskUsers(companyUuid, tasks, ideas, documents, {
      extraUuids: agents.flatMap((agent) => agent.ownerUuid ? [agent.ownerUuid] : []),
    }),
  ]);
  const assignedReviewers = new Map(candidates.filter((c) => editable.get(c.agentUuid)?.has(c.projectUuid))
    .map((c) => [c.taskUuid, agentByUuid.get(c.agentUuid)!]));
  const result = new Map<string, Recipient[]>();
  for (const task of tasks) {
    const requesters = taskVerificationRequesters(task, proposalByUuid, lookups);
    if (!requesters) continue;
    const reviewer = assignedReviewers.get(task.uuid);
    if (reviewer) {
      result.set(task.uuid, [{ type: "agent", uuid: reviewer.uuid, name: reviewer.name }]);
      continue;
    }
    const recipients = eligibleRequesters(requesters, task.projectUuid, eligibleUser);
    const assignee = agentByUuid.get(assignees.get(task.uuid) ?? "");
    const owner = assignee?.ownerUuid ? eligibleUser(task.projectUuid, assignee.ownerUuid) : undefined;
    result.set(task.uuid, recipients.length === 0 && owner ? [owner] : recipients);
  }
  return result;
}

/** The same question and approval rules used for queue entries, scoped to prerequisite tasks. */
export async function getTaskQuestionAndApprovalGates(
  companyUuid: string, agentUuid: string, tasks: { uuid: string; status: string }[],
  visibleProjects: ReadonlySet<string>,
): Promise<Map<string, HumanGate[]>> {
  if (!tasks.length) return new Map();
  return (await getHumanGates(companyUuid, agentUuid, tasks, { visibleProjects, taskQuestionsAndApprovalsOnly: true })).byTask;
}

/** Gates on the given tasks and other waits initiated by this agent. */
export async function getHumanGates(
  companyUuid: string,
  agentUuid: string,
  tasks: { uuid: string; status: string }[],
  options: {
    visibleProjects: ReadonlySet<string>;
    taskQuestionsAndApprovalsOnly?: boolean;
    visibleItemTypes?: ReadonlySet<QuestionTargetType>;
    loadReviewers?: LoadTaskReviewers;
    projectUuids?: string[];
  },
): Promise<{ byTask: Map<string, HumanGate[]>; waiting: HumanGate[]; waitingLeftOut: number }> {
  const byTask = new Map<string, HumanGate[]>();
  if (options.visibleProjects.size === 0 || options.visibleItemTypes?.size === 0) return { byTask, waiting: [], waitingLeftOut: 0 };

  const taskUuids = [...new Set(tasks.map((task) => task.uuid))];
  const inVisibleProjects = { in: [...options.visibleProjects] };
  const onGivenTasks = { targetType: "task", targetUuid: { in: taskUuids } };
  const taskOnly = options.taskQuestionsAndApprovalsOnly;
  const [ownedInstances, rounds, approvals, proposals, mentions, agent] = await Promise.all([
    taskOnly ? [] : prisma.agentInstance.findMany({ where: { companyUuid, agentUuid }, select: { uuid: true } }),
    prisma.questionRound.findMany({
      where: {
        companyUuid, status: "pending_answers",
        ...(taskOnly ? onGivenTasks : { OR: [onGivenTasks, { createdByType: "agent", createdByUuid: agentUuid }] }),
      },
      select: questionSelect,
    }),
    prisma.approvalRequest.findMany({
      where: { companyUuid, status: "open", ...(taskOnly ? onGivenTasks : { OR: [onGivenTasks, { createdByUuid: agentUuid }] }) },
      select: approvalSelect,
    }),
    taskOnly ? [] : prisma.proposal.findMany({
      where: { companyUuid, projectUuid: inVisibleProjects, status: "pending", createdByType: "agent", createdByUuid: agentUuid },
      select: proposalSelect,
    }),
    taskOnly ? [] : loadHumanMentions(companyUuid, agentUuid),
    taskOnly ? null : prisma.agent.findFirst({ where: { companyUuid, uuid: agentUuid }, select: { ownerUuid: true } }),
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
          ...(taskOnly ? [] : [{ status: "to_verify", OR: verificationAssignees }]),
        ],
      },
      select: {
        ...verificationTaskSelect, status: true, updatedAt: true,
      },
    }),
    loadApprovalTargets(companyUuid, approvals),
    taskOnly ? [] : prisma.questionRound.findMany({
      where: { companyUuid, targetType: "idea", targetUuid: { in: ideaRoundUuids } },
      select: { uuid: true, targetUuid: true, status: true, roundNumber: true },
    }),
  ]);
  const ownedInstanceUuids = new Set(ownedInstances.map((i) => i.uuid));
  const toVerify = taskOnly ? [] : taskRows.filter((t) => t.status === "to_verify" &&
    ((t.assigneeType === "agent" && t.assigneeUuid === agentUuid) ||
      (t.assigneeType === "agent_instance" && !!t.assigneeUuid && ownedInstanceUuids.has(t.assigneeUuid))));

  const proposalUuids = targetUuids("proposal");
  const proposalRows = taskOnly ? [] : await prisma.proposal.findMany({
    where: { companyUuid, uuid: { in: [...new Set(proposalUuids)] } },
    select: proposalSelect,
  });
  const proposalByUuid = new Map([...proposalRows, ...proposals].map((p) =>
    [p.uuid, options.visibleProjects.has(p.projectUuid) ? p : { ...p, inputUuids: [] }],
  ));
  const proposalInputs = (type: string) => [...proposalByUuid.values()]
    .filter((p) => p.inputType === type).flatMap((p) => stringArray(p.inputUuids));
  const [ideas, documents, activities, reviewers] = await Promise.all([
    taskOnly ? [] : prisma.idea.findMany({
      where: {
        companyUuid, projectUuid: inVisibleProjects,
        uuid: { in: [...new Set([
          ...targetUuids("idea"), ...proposalInputs("idea"),
        ])] },
      },
      select: { ...itemSelect, ...assigneeSelect, ...requesterSelect, status: true, elaborationStatus: true },
    }),
    taskOnly ? [] : prisma.document.findMany({
      where: {
        companyUuid, projectUuid: inVisibleProjects,
        uuid: { in: [...new Set([...targetUuids("document"), ...proposalInputs("document")])] },
      },
      select: { ...itemSelect, createdByUuid: true },
    }),
    taskOnly ? [] : prisma.activity.findMany({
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
    options.loadReviewers
      ? options.loadReviewers(toVerify)
      : getTaskReviewers(companyUuid, toVerify, options.visibleProjects),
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

  const questionFallbackAgents = new Map<string, string[]>();
  for (const round of rounds) {
    const item = targets.get(approvalTargetKey(round));
    if (!item || item.status === "closed") continue;
    if (item.type === "idea") continue;
    const task = item.type === "task" ? taskByUuid.get(item.uuid) : undefined;
    const openerAgent = round.createdByType === "agent" ? round.createdByUuid : undefined;
    const taskAgent = task && assigneeAgent(task, instances);
    const recipients = questionRecipients(round.addressees, openerAgent, taskAgent);
    if (!recipients) continue;
    add("questions", round.uuid, item, round.createdAt, recipients);
    // A task question belongs to its own work context, even when another agent is waiting on it.
    if (taskOnly && item.type === "task") {
      const candidates = [openerAgent, taskAgent].filter((uuid): uuid is string => uuid !== undefined);
      if (candidates.length) questionFallbackAgents.set(round.uuid, candidates);
    }
  }
  for (const request of approvals) {
    const target = approvalTargets.get(approvalTargetKey(request));
    if (!target || target.unavailable || !options.visibleProjects.has(target.projectUuid) || !isQuestionTargetType(request.targetType)) continue;
    add("approval_request", request.uuid, {
      ...target, type: request.targetType, uuid: request.targetUuid,
    }, request.createdAt, readAddressees(request.addressees).filter((a) => a.type === "user"));
  }

  const countRounds = [
    ...drafts.filter((draft) => draft.kind === "questions" && options.visibleItemTypes?.has(draft.item.type) !== false)
      .map((draft) => draft.uuid),
    ...(options.visibleItemTypes?.has("idea") === false ? [] : latestIdeaRoundUuids),
  ];
  const fallbackProjects = [...new Set(drafts.flatMap((draft) => questionFallbackAgents.has(draft.uuid) ? [draft.item.projectUuid] : []))];
  const [openMentions, unanswered, fallbackAgents, projectEditors] = await Promise.all([
    unresolvedHumanMentions(companyUuid, mentions, targets, ideaByUuid),
    countRounds.length ? prisma.question.groupBy({
      by: ["roundUuid"],
      where: { roundUuid: { in: countRounds }, answeredAt: null },
      _count: { _all: true },
    }) : [],
    questionFallbackAgents.size ? prisma.agent.findMany({
      where: { companyUuid, uuid: { in: [...new Set([...questionFallbackAgents.values()].flat())] } },
      select: { uuid: true, ownerUuid: true },
    }) : [],
    privateProjectMembers(companyUuid, fallbackProjects, "editor"),
  ]);
  const unansweredByRound = new Map(unanswered.map((round) => [round.roundUuid, round._count._all]));
  const fallbackOwnerByAgent = new Map(fallbackAgents.map((agent) => [agent.uuid, agent.ownerUuid]));
  const privateEditors = new Map([...projectEditors].map(([uuid, editors]) => [uuid, new Set(editors)]));

  const userUuids = new Set(drafts.flatMap((draft) => draft.kind === "approval_request"
    ? []
    : draft.recipients.filter((a) => a.type === "user").map((a) => a.uuid)));
  const agentUuids = new Set(drafts.flatMap((draft) => draft.recipients.filter((a) => a.type === "agent").map((a) => a.uuid)));
  for (const row of ideas) {
    userUuids.add(row.createdByUuid);
    if (row.assignedByType === "user" && row.assignedByUuid) userUuids.add(row.assignedByUuid);
  }
  for (const doc of documents) userUuids.add(doc.createdByUuid);
  for (const mention of openMentions) userUuids.add(mention.mentionedUuid);
  if (agent?.ownerUuid) userUuids.add(agent.ownerUuid);
  for (const ownerUuid of fallbackOwnerByAgent.values()) if (ownerUuid) userUuids.add(ownerUuid);
  const [users, agents, approvalRecipients] = await Promise.all([
    prisma.user.findMany({
      where: { companyUuid, uuid: { in: [...userUuids] }, deletedAt: null },
      select: { uuid: true, name: true, email: true },
    }),
    prisma.agent.findMany({
      where: { companyUuid, uuid: { in: [...agentUuids] } },
      select: { uuid: true, name: true },
    }),
    loadApprovalRecipients(companyUuid, drafts.flatMap((draft) => draft.kind === "approval_request"
      ? [{ uuid: draft.uuid, projectUuid: draft.item.projectUuid, addressees: draft.recipients }]
      : [])),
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
    if (!reviewers.has(task.uuid)) continue;
    add("verification", task.uuid, { ...task, type: "task" },
      submittedAt.get(`task:${task.uuid}`) ?? task.updatedAt, []);
  }

  const gates: HumanGate[] = [];
  const occupied = new Map<string, Set<string>>();
  const owner = agent?.ownerUuid ? userByUuid.get(agent.ownerUuid) : undefined;
  for (const { recipients, ...draft } of drafts) {
    const waitingFor = draft.kind === "approval_request" ? approvalRecipients.get(draft.uuid) ?? []
      : draft.kind === "verification" ? reviewers.get(draft.uuid) ?? []
      : [...new Map(recipients.flatMap((a) => {
        const person = (a.type === "user" ? userByUuid : agentByUuid).get(a.uuid);
        return person ? [[`${a.type}:${a.uuid}`, person] as const] : [];
      })).values()];
    if (!waitingFor.length && draft.kind !== "approval_request" && draft.kind !== "verification") {
      if (taskOnly && draft.kind === "questions" && draft.item.type === "task") {
        const editors = privateEditors.get(draft.item.projectUuid);
        const person = questionFallbackAgents.get(draft.uuid)?.map((uuid) => {
          const ownerUuid = fallbackOwnerByAgent.get(uuid);
          return ownerUuid ? userByUuid.get(ownerUuid) : undefined;
        }).find((candidate) => candidate && editors?.has(candidate.uuid) !== false);
        if (person) waitingFor.push(person);
      } else if (owner) {
        waitingFor.push(owner);
      }
    }
    gates.push({
      ...draft,
      waitingFor,
      questionCount: draft.kind === "questions" ? unansweredByRound.get(draft.uuid) ?? 0 : null,
    });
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
      since: mention.createdAt.toISOString(), waitingFor: recipient ? [recipient] : [], holdsStart: false, questionCount: null,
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
