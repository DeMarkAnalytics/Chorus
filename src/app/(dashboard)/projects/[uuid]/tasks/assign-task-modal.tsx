"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { Loader2, Info, TriangleAlert } from "lucide-react";
import { UserIdentityAvatar as UserAvatar } from "@/components/user-identity-avatar";
import { Button } from "@/components/ui/button";
import { AgentSelect, type AgentSelectOption } from "@/components/agent-select";
import {
  ScrollableDialog,
  ScrollableDialogTitle,
} from "@/components/ui/scrollable-dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  InstancePicker,
  filterOnlineInstances,
  type InstanceCandidate,
} from "@/components/agent-presence/instance-picker";
import {
  formatCwd,
  formatHost,
} from "@/lib/daemon-instance-format";
import { FixedCwdAnchor } from "@/components/agent-presence/fixed-cwd-anchor";
import type { AgentInstances } from "@/lib/agent-instances";
import { MAX_HANDOFF_REASON_LENGTH } from "@/lib/task-handoff";
import {
  claimTaskAction,
  claimTaskToAgentAction,
  claimTaskToUserAction,
  releaseTaskAction,
  getDeveloperAgentsAction,
  getAgentInstancesAction,
  getHandoffAgentsAction,
  handoffTaskAction,
  releaseInProgressTaskAction,
  type HandoffAgent,
} from "./[taskUuid]/actions";

interface Task {
  uuid: string;
  title: string;
  description: string | null;
  status: string;
  assignee: {
    type: string;
    uuid: string;
    name: string;
  } | null;
}

interface Agent {
  uuid: string;
  name: string;
  roles: string[];
  ownerUuid: string | null;
}

interface CompanyUser {
  uuid: string;
  name: string | null;
  email: string | null;
  avatarSeed?: string | null;
}

interface AssignTaskModalProps {
  task: Task;
  projectUuid: string;
  currentUserUuid: string;
  onClose: () => void;
}

type AssignOption = "self" | "agent" | "user" | "release";

/** Refusals the dialog words itself. A code it does not know shows the server's text; no code shows the fallback. */
const HANDOFF_ERROR_KEYS: Record<string, string> = {
  VALIDATION_ERROR: "handoff.errorReason",
  TASK_NOT_IN_PROGRESS: "handoff.errorNotInProgress",
  SAME_ASSIGNEE: "handoff.errorSameAssignee",
  AGENT_AT_PLAN_LIMIT: "handoff.errorAtLimit",
  CONFLICT: "handoff.errorConflict",
  FORBIDDEN: "handoff.errorForbidden",
  NO_ACCESS: "handoff.errorNoAccess",
  NOT_FOUND: "handoff.errorNotFound",
};

export function AssignTaskModal({
  task,
  projectUuid,
  currentUserUuid,
  onClose,
}: AssignTaskModalProps) {
  const t = useTranslations();
  const router = useRouter();
  const [isLoading, setIsLoading] = useState(false);
  // An in-progress task can't be assigned. It can be handed to another agent or released, each with a reason.
  // The mode is fixed when the dialog opens, so a refusal stays on screen when the task changes underneath it.
  const [isHandoff] = useState(task.status === "in_progress");
  const [selectedOption, setSelectedOption] = useState<AssignOption>(isHandoff ? "agent" : "self");
  const [handoffAgents, setHandoffAgents] = useState<HandoffAgent[]>([]);
  const [reason, setReason] = useState("");
  const [selectedAgentUuid, setSelectedAgentUuid] = useState<string>("");
  const [selectedUserUuid, setSelectedUserUuid] = useState<string>("");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [users, setUsers] = useState<CompanyUser[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // The selected agent's ONLINE (host, cwd) daemon instances for the optional
  // override pin. Default = inherit the idea's pin (a plain agent assignment, no
  // instance). Only online instances are pinnable — an offline instance is not a
  // wake target, so it is filtered out (a fully-offline agent shows no picker and
  // just assigns plainly, inheriting the idea's instance via wake lineage).
  const [instances, setInstances] = useState<InstanceCandidate[]>([]);
  const [isLoadingInstances, setIsLoadingInstances] = useState(false);
  // False for an agent the user may not manage: no picker, a plain assignment.
  const [canPin, setCanPin] = useState(true);
  // The fixed folder or the idea's folder, shown read-only instead of the picker.
  const [folder, setFolder] =
    useState<Pick<AgentInstances, "resolvedTarget" | "followedIdea"> | null>(null);
  const [pinnedConnectionUuid, setPinnedConnectionUuid] = useState<string | null>(
    null,
  );

  const isAssigned = !!task.assignee;

  // The agents a hand-off can go to, each with its plan-limit state. An agent that is no longer offered or
  // has reached its stop is deselected.
  const loadHandoffAgents = useCallback(async () => {
    const result = await getHandoffAgentsAction(task.uuid).catch(() => ({ agents: [] as HandoffAgent[] }));
    setHandoffAgents(result.agents);
    setSelectedAgentUuid((current) =>
      result.agents.some((agent) => agent.uuid === current && agent.limitState !== "stop") ? current : "",
    );
  }, [task.uuid]);

  // Load agents and users
  useEffect(() => {
    async function loadData() {
      setIsLoadingData(true);
      if (isHandoff) {
        await loadHandoffAgents();
        setIsLoadingData(false);
        return;
      }
      const result = await getDeveloperAgentsAction();
      setAgents(result.agents || []);
      setUsers((result.users || []).filter((u: CompanyUser) => u.uuid !== currentUserUuid));
      setIsLoadingData(false);
    }
    loadData();
  }, [currentUserUuid, isHandoff, loadHandoffAgents]);

  const agentOptions: AgentSelectOption[] = isHandoff
    ? handoffAgents.map(({ uuid, name, limitState }) => ({
        uuid,
        name,
        disabled: limitState === "stop",
        description:
          limitState === "stop" ? t("handoff.agentAtStop") : limitState === "slow" ? t("handoff.agentAtSlow") : undefined,
      }))
    : agents;
  const selectedHandoffAgent = handoffAgents.find((agent) => agent.uuid === selectedAgentUuid);
  // A refusal is about the choice that was sent, so another choice clears it.
  const chooseOption = (option: AssignOption) => {
    setSelectedOption(option);
    if (isHandoff) setError(null);
  };
  const chooseAgent = (agentUuid: string) => {
    setSelectedAgentUuid(agentUuid);
    if (isHandoff) setError(null);
  };

  // All developer agents in the company are available for assignment

  // Load the selected agent's daemon instances whenever the agent changes (and
  // the agent option is active). Resets the pin so a stale (host, cwd) from a
  // previously-selected agent never leaks across agents.
  useEffect(() => {
    if (selectedOption !== "agent" || !selectedAgentUuid) {
      setInstances([]);
      setPinnedConnectionUuid(null);
      setFolder(null);
      return;
    }
    let cancelled = false;
    setIsLoadingInstances(true);
    setPinnedConnectionUuid(null);
    setCanPin(true);
    setFolder(null);
    getAgentInstancesAction(selectedAgentUuid, projectUuid, task.uuid)
      .then((res) => {
        if (cancelled) return;
        // Online-only: an offline instance is not a wake target, so it never
        // appears in the picker. A fully-offline agent yields [] → no picker.
        setInstances(filterOnlineInstances(res.instances));
        const locked = res.followedIdea || res.resolvedTarget?.source === "project_fixed";
        setFolder(locked ? res : null);
        setCanPin(res.canPin);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingInstances(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectUuid, task.uuid, selectedOption, selectedAgentUuid]);

  // The instance the owner pinned, resolved from the controlled connectionUuid.
  const pinnedInstance =
    instances.find((i) => i.connectionUuid === pinnedConnectionUuid) ?? null;
  // Host is included in a target confirmation only when it disambiguates — i.e.
  // the agent's instances span 2+ distinct hosts (same rule as the picker rows).
  const isMultiHost = new Set(instances.map((i) => i.host)).size > 1;

  // The CTA label / footer confirmation names the resolved (path · host) of the
  // pinned online instance; host only when it disambiguates (2+ hosts).
  function resolvePinLabel(): string {
    if (selectedOption !== "agent" || !pinnedInstance) {
      return isHandoff ? t("handoff.handOff") : t("common.assign");
    }
    const cwd = formatCwd(pinnedInstance.cwd);
    const pathLabel = cwd.isUnknown ? t(cwd.label) : cwd.label;
    const host = formatHost(pinnedInstance.host);
    const hostLabel = host.isUnknown ? t(host.label) : host.label;
    if (isMultiHost) {
      return t(isHandoff ? "handoff.handOffAtWithHost" : "assignInstance.assignToWithHost", {
        path: pathLabel,
        host: hostLabel,
      });
    }
    return t(isHandoff ? "handoff.handOffAt" : "assignInstance.assignTo", { path: pathLabel });
  }

  // A refused hand-off or release leaves the dialog open with the reason as typed, and says why.
  const submitHandoff = async () => {
    setIsLoading(true);
    setError(null);
    const agentName = selectedHandoffAgent?.name ?? "";
    const result = await (selectedOption === "release"
      ? releaseInProgressTaskAction(task.uuid, reason)
      : handoffTaskAction(task.uuid, selectedAgentUuid, reason, pinnedInstance?.agentInstanceUuid ?? undefined)
    ).catch(() => null);
    setIsLoading(false);
    if (result?.success) {
      onClose();
      router.refresh();
      return;
    }
    const code = result && "code" in result && typeof result.code === "string" ? result.code : undefined;
    const key = code ? HANDOFF_ERROR_KEYS[code] : undefined;
    setError(
      key
        ? t(key, { agent: agentName, max: MAX_HANDOFF_REASON_LENGTH })
        : (code && result?.error) || t(selectedOption === "release" ? "handoff.releaseFailed" : "handoff.handOffFailed"),
    );
    // The list was read before the agent reached its limit; read it again so the agent shows as unavailable.
    if (code === "AGENT_AT_PLAN_LIMIT") await loadHandoffAgents();
  };

  const handleSubmit = async () => {
    if (isHandoff) return submitHandoff();
    setIsLoading(true);
    setError(null);
    let result;

    if (selectedOption === "self") {
      result = await claimTaskAction(task.uuid);
    } else if (selectedOption === "agent" && selectedAgentUuid) {
      // Thread the DURABLE AgentInstance pin when the owner picked one — the
      // stable pointer that survives a daemon restart, NOT the ephemeral
      // connectionUuid. No pin (default = inherit the idea's) → undefined, which
      // assigns the plain agent and lets wake lineage inherit the idea's instance.
      result = await claimTaskToAgentAction(
        task.uuid,
        selectedAgentUuid,
        pinnedInstance?.agentInstanceUuid ?? undefined,
      );
    } else if (selectedOption === "user" && selectedUserUuid) {
      result = await claimTaskToUserAction(task.uuid, selectedUserUuid);
    } else if (selectedOption === "release") {
      result = await releaseTaskAction(task.uuid);
    } else {
      setIsLoading(false);
      return;
    }

    setIsLoading(false);
    if (result?.success) {
      onClose();
      router.refresh();
    } else if (result?.error) {
      setError(result.error);
    }
  };

  const canSubmit = isHandoff
    ? reason.trim().length > 0 && (selectedOption === "release" || (selectedOption === "agent" && !!selectedAgentUuid))
    : selectedOption === "self" ||
      (selectedOption === "agent" && selectedAgentUuid) ||
      (selectedOption === "user" && selectedUserUuid) ||
      (selectedOption === "release" && isAssigned);

  return (
    // Mobile-safe shell: ScrollableDialog (shadcn Dialog) keeps the title and the
    // footer Cancel/Assign pinned and the body scrollable within a dynamic-viewport
    // height cap. Conditionally mounted by the parent (no `open` prop there), so we
    // render it always-open and route every close path back to onClose.
    <ScrollableDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      className="bg-card sm:max-w-[400px]"
      header={
        <ScrollableDialogTitle className="text-base font-semibold text-foreground">
          {isHandoff ? t("handoff.title") : t("tasks.assignTask")}
        </ScrollableDialogTitle>
      }
      footer={
        <div className="flex w-full items-center justify-end gap-4">
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isLoading}
            className="border-border"
          >
            {t("common.cancel")}
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={isLoading || !canSubmit}
            className="bg-primary hover:bg-[#B56A42] text-white"
          >
            {isLoading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : selectedOption === "release" ? (
              t("common.release")
            ) : (
              // When an instance is pinned the CTA names the resolved (path · host)
              // target (cwd-addressable instances, T4); otherwise the plain label.
              resolvePinLabel()
            )}
          </Button>
        </div>
      }
      bodyClassName="space-y-4"
    >
      {/* Body */}
      {/* Task Info */}
          <div className="rounded-lg bg-background p-3">
            <p className="text-[13px] font-medium text-foreground">{task.title}</p>
            {task.description && (
              <p className="mt-1 text-[11px] text-muted-foreground line-clamp-2">
                {task.description}
              </p>
            )}
          </div>

          {/* Current Assignee (if assigned) */}
          {isAssigned && (
            <div className="rounded-lg bg-[#E3F2FD] dark:bg-[#13253a] p-3">
              <p className="text-xs text-[#1976D2] dark:text-[#5AA9F0]">
                {t("common.currentAssignee")}: <span className="font-medium">{task.assignee?.name}</span>
              </p>
            </div>
          )}

          {error && !isHandoff && (
            <div className="rounded-lg bg-[#FEE2E2] dark:bg-[#331619] p-3">
              <p className="text-xs text-[#D32F2F] dark:text-[#F08078]">{error}</p>
            </div>
          )}

          <p className="text-[13px] text-muted-foreground">
            {isHandoff ? t("handoff.choose") : t("assign.selectAssignee")}
          </p>

          {isLoadingData ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <RadioGroup
              value={selectedOption}
              onValueChange={(value) => chooseOption(value as AssignOption)}
              className="space-y-3"
            >
              {/* Option 1: Assign to myself */}
              {!isHandoff && (
              <div
                className={`rounded-[10px] p-4 transition-colors cursor-pointer ${
                  selectedOption === "self"
                    ? "bg-[#FDF8F6] dark:bg-[#201d1b] border-2 border-primary"
                    : "bg-card border border-border hover:border-primary/50"
                }`}
                onClick={() => chooseOption("self")}
              >
                <div className="flex items-center gap-2.5">
                  <RadioGroupItem value="self" id="self" className="border-primary text-primary" />
                  <Label htmlFor="self" className="text-sm font-medium text-foreground cursor-pointer">
                    {t("assign.assignToMyself")}
                  </Label>
                </div>
                <p className="mt-2 ml-6 text-xs text-muted-foreground leading-relaxed">
                  {t("assign.assignToMyselfDesc")}
                </p>
              </div>
              )}

              {/* Option 2: Assign to specific agent */}
              <div
                className={`rounded-[10px] p-4 transition-colors ${
                  selectedOption === "agent"
                    ? "bg-[#FDF8F6] dark:bg-[#201d1b] border-2 border-primary"
                    : "bg-card border border-border"
                }`}
              >
                <div
                  className="flex items-center gap-2.5 cursor-pointer"
                  onClick={() => chooseOption("agent")}
                >
                  <RadioGroupItem value="agent" id="agent" className="border-primary text-primary" />
                  <Label htmlFor="agent" className="text-sm font-medium text-foreground cursor-pointer">
                    {isHandoff ? t("handoff.toAgent") : t("assign.orAssignToAgent")}
                  </Label>
                </div>
                <p className="mt-2 ml-6 text-xs text-muted-foreground leading-relaxed">
                  {isHandoff ? t("handoff.toAgentDesc") : t("tasks.onlySelectedAgentCanWork")}
                </p>

                {selectedOption === "agent" && (
                  <div className="mt-3 ml-6 space-y-3">
                    <AgentSelect
                      agents={agentOptions}
                      value={selectedAgentUuid}
                      onValueChange={chooseAgent}
                      placeholder={t("tasks.selectAgent")}
                      emptyLabel={isHandoff ? t("handoff.noAgents") : t("tasks.noAgentsAvailable")}
                      nameOnlyWhenSelected={isHandoff}
                    />
                    {selectedHandoffAgent?.limitState === "slow" && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-[#FFF3E0] dark:bg-[#33230f] p-2.5 text-[11px] leading-relaxed text-[#B45309] dark:text-[#F0B36A]">
                        <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span>{t("handoff.slowNote", { agent: selectedHandoffAgent.name })}</span>
                      </div>
                    )}

                    {/* Working-directory pin (cwd-addressable instances).
                        ONLINE-only: an offline instance is not a wake target, so
                        it is filtered out and never shown. A fully-offline agent
                        yields no instances → no picker; the task is assigned
                        plainly with no pin (a plain notification, no wake). */}
                    {selectedAgentUuid && canPin && (
                      <div className="space-y-2">
                        <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                          {t("assignInstance.workingDirectory")}
                        </span>
                        {isLoadingInstances ? (
                          <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {t("assignInstance.loadingInstances")}
                          </div>
                        ) : folder?.resolvedTarget ? (
                          <FixedCwdAnchor target={folder.resolvedTarget} followedIdea={folder.followedIdea} />
                        ) : instances.length === 0 ? (
                          <p className="rounded-lg bg-background p-2.5 text-[11px] leading-relaxed text-muted-foreground">
                            {t("assignInstance.noInstances")}
                          </p>
                        ) : (
                          <InstancePicker
                            instances={instances}
                            selectedConnectionUuid={pinnedConnectionUuid}
                            onSelect={(inst) =>
                              setPinnedConnectionUuid(inst.connectionUuid)
                            }
                            ariaLabel={t("assignInstance.workingDirectory")}
                          />
                        )}
                        {!folder && (
                          <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-[#9A8C7E]">
                            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                            <span>{t("assignInstance.pinNote")}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Option 3: Assign to another user */}
              {!isHandoff && (
              <div
                className={`rounded-[10px] p-4 transition-colors ${
                  selectedOption === "user"
                    ? "bg-[#FDF8F6] dark:bg-[#201d1b] border-2 border-primary"
                    : "bg-card border border-border"
                }`}
              >
                <div
                  className="flex items-center gap-2.5 cursor-pointer"
                  onClick={() => chooseOption("user")}
                >
                  <RadioGroupItem value="user" id="user" className="border-primary text-primary" />
                  <Label htmlFor="user" className="text-sm font-medium text-foreground cursor-pointer">
                    {t("assign.orAssignToUser")}
                  </Label>
                </div>

                {selectedOption === "user" && (
                  <div className="mt-3 ml-6">
                    <Select
                      value={selectedUserUuid}
                      onValueChange={setSelectedUserUuid}
                    >
                      <SelectTrigger className="w-full border-border">
                        <SelectValue placeholder={t("tasks.selectUser")} />
                      </SelectTrigger>
                      <SelectContent className="z-[120]">
                        {users.length > 0 ? (
                          users.map((user) => (
                            <SelectItem key={user.uuid} value={user.uuid}>
                              <div className="flex items-center gap-2">
                                <UserAvatar userUuid={user.uuid} name={user.name} avatarSeed={user.avatarSeed} size={16} decorative />
                                <span>{user.name || user.email}</span>
                              </div>
                            </SelectItem>
                          ))
                        ) : (
                          <div className="px-3 py-2 text-xs text-muted-foreground">
                            {t("tasks.noUsersAvailable")}
                          </div>
                        )}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>
              )}

              {/* Option 4: Release (Clear Assignee) */}
              {(isAssigned || isHandoff) && (
                <div
                  className={`rounded-[10px] p-4 transition-colors cursor-pointer ${
                    selectedOption === "release"
                      ? "bg-[#FDF8F6] dark:bg-[#201d1b] border-2 border-primary"
                      : "bg-card border border-border hover:border-primary/50"
                  }`}
                  onClick={() => chooseOption("release")}
                >
                  <div className="flex items-center gap-2.5">
                    <RadioGroupItem value="release" id="release" className="border-primary text-primary" />
                    <Label htmlFor="release" className="text-sm font-medium text-foreground cursor-pointer">
                      {isHandoff ? t("handoff.release") : t("assign.releaseAssignee")}
                    </Label>
                  </div>
                  <p className="mt-2 ml-6 text-xs text-muted-foreground leading-relaxed">
                    {isHandoff ? t("handoff.releaseDesc") : t("assign.releaseAssigneeDesc")}
                  </p>
                </div>
              )}
            </RadioGroup>
          )}

          {/* One reason serves both options of an in-progress task. It appears with them, so the dialog opens
              with its focus where the assign dialog has it. */}
          {isHandoff && !isLoadingData && (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="handoff-reason" className="text-[13px] font-medium text-foreground">
                  {t("handoff.reason")}
                </Label>
                <span className="text-[11px] text-muted-foreground">{t("handoff.required")}</span>
              </div>
              <Textarea
                id="handoff-reason"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                maxLength={MAX_HANDOFF_REASON_LENGTH}
                required
                disabled={isLoading}
                placeholder={t(selectedOption === "release" ? "handoff.reasonPlaceholderRelease" : "handoff.reasonPlaceholder")}
                aria-describedby="handoff-reason-help"
                className="max-h-40 min-h-20 border-border bg-card text-sm"
              />
              <div className="flex items-start justify-between gap-3 text-[11px] leading-relaxed text-muted-foreground">
                <span id="handoff-reason-help">
                  {t(selectedOption === "release" ? "handoff.reasonHelpRelease" : "handoff.reasonHelp")}
                </span>
                <span className="shrink-0 tabular-nums">
                  {t("handoff.reasonCount", { count: reason.length, max: MAX_HANDOFF_REASON_LENGTH })}
                </span>
              </div>
            </div>
          )}

          {error && isHandoff && (
            <div role="alert" className="rounded-lg bg-[#FEE2E2] dark:bg-[#331619] p-3">
              <p className="text-xs text-[#D32F2F] dark:text-[#F08078]">{error}</p>
            </div>
          )}
    </ScrollableDialog>
  );
}
