"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/hooks/use-progress-router";
import { useTranslations } from "next-intl";
import { Settings, Loader2, Lock } from "lucide-react";
import { isDoneVisibleDays, MAX_DONE_VISIBLE_DAYS } from "@/lib/project-done-window";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { ProjectTeamTab } from "@/components/agent-team/project-team-tab";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { updateProjectAction, deleteProjectAction } from "../actions";
import {
  ProjectAgentCwdSettings,
  type ProjectAgentCwdSettingsHandle,
} from "@/components/project-agent-cwd-settings";
import { ProjectBranchSettings } from "./project-branch-settings";
import { ProjectDesignSettings, type ProjectDesignSaveError } from "./project-design-settings";
import type { ProjectDesignOptions } from "@/services/design-plugins/project-design.service";
import {
  ProjectAccessTab,
  type ProjectAccessLevel,
  type ProjectVisibility,
} from "./project-access-tab";

interface ProjectAccessInfo {
  visibility: ProjectVisibility;
  accessLevel: ProjectAccessLevel;
  publicAllowed?: boolean;
  doneVisibleDays: number;
  featureBranchPerIdea: boolean;
}

interface ProjectSettingsModalProps {
  projectUuid: string;
  projectName: string;
  projectDescription: string | null;
}

export function ProjectSettingsModal({
  projectUuid,
  projectName,
  projectDescription,
}: ProjectSettingsModalProps) {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialSettings = searchParams.get("settings");
  const [open, setOpen] = useState(initialSettings === "agent-cwds" || initialSettings === "team");
  const [activeTab, setActiveTab] = useState(initialSettings === "team" ? "team" : "general");
  const [teamDirty, setTeamDirty] = useState(false);
  const [teamBusy, setTeamBusy] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);

  const navigateSettings = (target: string) => {
    if (teamBusy) return;
    if (teamDirty) {
      setPendingNavigation(target);
      return;
    }
    if (target === "close") setOpen(false);
    else setActiveTab(target);
  };
  const [name, setName] = useState(projectName);
  const [description, setDescription] = useState(projectDescription || "");
  const [doneDaysDraft, setDoneDaysDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const cwdSettingsRef = useRef<ProjectAgentCwdSettingsHandle>(null);
  const [cwdError, setCwdError] = useState<{ agentUuid: string; message: string } | null>(null);
  const [access, setAccess] = useState<ProjectAccessInfo | null>(null);
  const [design, setDesign] = useState<ProjectDesignOptions | null>(null);
  // Unsaved edits of the two design fields; null means "as stored".
  const [requireDesignDraft, setRequireDesignDraft] = useState<boolean | null>(null);
  const [designerDraft, setDesignerDraft] = useState<string | null>(null);
  const [featureBranchDraft, setFeatureBranchDraft] = useState<boolean | null>(null);
  const [designSaveError, setDesignSaveError] = useState<ProjectDesignSaveError | null>(null);
  const [accessFailed, setAccessFailed] = useState(false);

  // The caller's effective access level and the project's visibility drive
  // which settings are editable (private projects: admin only). Re-fetched after
  // member changes in the Access tab (an admin may have demoted themself).
  const [accessReload, setAccessReload] = useState(0);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const [res, designRes] = await Promise.all([
          fetch(`/api/projects/${projectUuid}`),
          fetch(`/api/projects/${projectUuid}/design-settings`),
        ]);
        const [body, designBody] = await Promise.all([res.json(), designRes.json()]);
        if (cancelled) return;
        if (res.ok && body?.success && isDoneVisibleDays(body.data.doneVisibleDays) && designRes.ok && designBody?.success) {
          let publicAllowed = !body.data.groupUuid;
          if (body.data.groupUuid) {
            const groupRes = await fetch(`/api/project-groups/${body.data.groupUuid}`);
            const groupBody = await groupRes.json();
            publicAllowed = groupRes.ok && groupBody?.success && groupBody.data.visibility === "public";
            if (cancelled) return;
          }
          setAccess({
            visibility: body.data.visibility,
            accessLevel: body.data.accessLevel,
            doneVisibleDays: body.data.doneVisibleDays,
            featureBranchPerIdea: body.data.featureBranchPerIdea === true,
            publicAllowed,
          });
          setDesign(designBody.data);
          setAccessFailed(false);
        } else {
          setAccess(null);
          setDesign(null);
          setAccessFailed(true);
        }
      } catch {
        if (!cancelled) {
          setAccess(null);
          setDesign(null);
          setAccessFailed(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, projectUuid, accessReload]);

  // Public projects: every company member manages settings. Private: admins only.
  const lockedByAccess = access?.visibility === "private" && access.accessLevel !== "admin";
  // Also disabled while access is still loading, so a non-admin on a private
  // project never briefly sees enabled controls (the hint shows only once known).
  // Fail closed: also disabled while access is loading or could not be read
  // (the hint shows only once access is known; a load error is shown instead).
  const settingsLocked = lockedByAccess || !access;
  const doneDays = doneDaysDraft ?? String(access?.doneVisibleDays ?? "");
  const invalidDoneDays = doneDays === "" || !isDoneVisibleDays(Number(doneDays));
  const requireDesign = requireDesignDraft ?? design?.requireDesign ?? false;
  const featureBranchPerIdea = featureBranchDraft ?? access?.featureBranchPerIdea ?? false;
  const designerAgentUuid = designerDraft ?? design?.designerAgent?.uuid ?? "";

  const handleVisibilityChange = (visibility: ProjectVisibility) => {
    setAccess((prev) => (prev ? { ...prev, visibility } : prev));
    router.refresh();
  };
  const handleSave = async () => {
    if (settingsLocked || invalidDoneDays || !design) return;
    setSaving(true);
    setCwdError(null);
    setDesignSaveError(null);
    const cwdMutations = await cwdSettingsRef.current?.validate();
    if (!cwdMutations) {
      setSaving(false);
      return;
    }
    const result = await updateProjectAction(projectUuid, {
      name,
      description: description || null,
      ...(Number(doneDays) !== access.doneVisibleDays ? { doneVisibleDays: Number(doneDays) } : {}),
      // Only changed fields are sent, so a setting that is already on still saves after its plugin was disabled.
      ...(requireDesign !== design.requireDesign ? { requireDesign } : {}),
      ...(designerAgentUuid !== (design.designerAgent?.uuid ?? "") ? { designerAgentUuid: designerAgentUuid || null } : {}),
      ...(featureBranchPerIdea !== access.featureBranchPerIdea ? { featureBranchPerIdea } : {}),
      agentCwds: {
        upserts: cwdMutations.upserts.map(({ agentUuid, validationRequestUuid }) => ({
          agentUuid,
          validationRequestUuid,
        })),
        clears: cwdMutations.clears,
      },
    });
    setSaving(false);
    if (result.success) {
      window.dispatchEvent(new CustomEvent("project-cwd-updated", {
        detail: { projectUuid },
      }));
      setOpen(false);
      router.refresh();
    } else if (result.error.agentUuid) {
      setCwdError({ agentUuid: result.error.agentUuid, message: result.error.message });
    } else if (result.error.code === "design_plugin_disabled" || result.error.code === "designer_not_eligible") {
      setDesignSaveError(result.error.code);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    const result = await deleteProjectAction(projectUuid);
    if (result && !result.success) {
      setDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (next) {
        setAccess(null);
        setDesign(null);
        setDoneDaysDraft(null);
        setRequireDesignDraft(null);
        setDesignerDraft(null);
        setFeatureBranchDraft(null);
        setDesignSaveError(null);
        setOpen(true);
      } else {
        navigateSettings("close");
      }
    }}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="gap-1.5 rounded-lg border-[#E5E2DC] dark:border-[#2a2a2e] bg-card text-[12px] font-normal text-foreground hover:border-primary hover:bg-card"
        >
          <Settings className="h-3.5 w-3.5 text-muted-foreground" />
          {t("dashboard.settings")}
        </Button>
      </DialogTrigger>
      <DialogContent aria-describedby={undefined} className="flex max-h-[90svh] flex-col gap-0 overflow-hidden rounded-2xl border-0 p-0 sm:max-w-[620px]">
        <DialogHeader className="px-7 py-6">
          <DialogTitle className="text-[20px] font-semibold tracking-tight text-foreground">
            {t("projectSettings.title")}
          </DialogTitle>
        </DialogHeader>

        <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

        <Tabs value={activeTab} onValueChange={navigateSettings} className="min-h-0 flex-1 gap-0">
        <div className="px-5 pt-4 sm:px-7">
          <TabsList>
            <TabsTrigger value="general">{t("projectAccess.tabs.general")}</TabsTrigger>
            <TabsTrigger value="access">{t("projectAccess.tabs.access")}</TabsTrigger>
            <TabsTrigger value="team">{t("projectTeam.tab")}</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="general" className="min-h-0 overflow-y-auto">
        <div className="flex flex-col gap-7 p-5 sm:p-7">
          {lockedByAccess && (
            <p
              data-testid="settings-locked-hint"
              className="flex items-center gap-2 rounded-lg border border-border bg-muted px-3 py-2 text-[12px] text-muted-foreground"
            >
              <Lock className="h-3.5 w-3.5 shrink-0" />
              {t("projectAccess.settingsLockedHint")}
            </p>
          )}
          {accessFailed && (
            <p
              data-testid="settings-access-failed"
              role="alert"
              className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[12px] text-destructive"
            >
              {t("projectAccess.loadFailed")}
            </p>
          )}
          {/* Basic Information */}
          <div className="flex flex-col gap-5">
            <h3 className="text-[14px] font-semibold text-foreground">
              {t("projectSettings.basicInfo")}
            </h3>

            <div className="flex flex-col gap-1.5">
              <Label className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.projectName")}
              </Label>
              <Input
                value={name}
                onChange={(e) => setName(e.target.value)}
                disabled={settingsLocked}
                className="h-11 rounded-[10px] border-[#E5E2DC] dark:border-[#2a2a2e] text-[14px] text-foreground focus-visible:ring-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.description")}
              </Label>
              <Textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={settingsLocked}
                rows={3}
                className="resize-none rounded-[10px] border-[#E5E2DC] dark:border-[#2a2a2e] text-[14px] text-foreground focus-visible:ring-primary"
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="doneVisibleDays" className="text-[12px] font-medium text-muted-foreground">
                {t("projectSettings.doneVisibleDays")}
              </Label>
              <Input
                id="doneVisibleDays"
                type="number"
                min={0}
                max={MAX_DONE_VISIBLE_DAYS}
                step={1}
                required
                value={doneDays}
                onChange={(e) => setDoneDaysDraft(e.target.value)}
                disabled={settingsLocked}
                aria-invalid={!settingsLocked && invalidDoneDays}
                aria-describedby="doneVisibleDaysHint"
                className="h-11 w-28 rounded-[10px] text-[14px] text-foreground focus-visible:ring-primary"
              />
              <p id="doneVisibleDaysHint" className="text-[12px] text-muted-foreground">
                {t("projectSettings.doneVisibleDaysHint", { max: MAX_DONE_VISIBLE_DAYS })}
              </p>
            </div>
          </div>

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          <ProjectAgentCwdSettings
            disabled={settingsLocked}
            ref={cwdSettingsRef}
            projectUuid={projectUuid}
            agentError={cwdError}
          />

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          <ProjectDesignSettings
            options={design}
            requireDesign={requireDesign}
            designerAgentUuid={designerAgentUuid}
            onRequireDesignChange={setRequireDesignDraft}
            onDesignerChange={setDesignerDraft}
            disabled={settingsLocked || saving}
            saveError={designSaveError}
          />

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          <ProjectBranchSettings
            featureBranchPerIdea={featureBranchPerIdea}
            onChange={setFeatureBranchDraft}
            disabled={settingsLocked || saving}
          />

          <Button
            onClick={handleSave}
            disabled={saving || settingsLocked || invalidDoneDays || !name.trim()}
            className="w-fit rounded-[10px] bg-primary px-6 text-[13px] font-semibold text-white hover:bg-[#B56A42]"
          >
            {saving ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t("projectSettings.saving")}
              </>
            ) : (
              t("projectSettings.saveChanges")
            )}
          </Button>

          <Separator className="bg-[#E5E2DC] dark:bg-[#26241f]" />

          {/* Danger Zone */}
          <div className="flex flex-col gap-4">
            <h3 className="text-[14px] font-semibold text-[#C4574C] dark:text-[#F0897E]">
              {t("projectSettings.dangerZone")}
            </h3>

            <div className="rounded-xl border border-[#C4574C40] bg-[#C4574C08] px-[18px] py-4">
              <div className="flex items-center justify-between">
                <div className="flex flex-col gap-1">
                  <span className="text-[13px] font-semibold text-foreground">
                    {t("projectSettings.deleteTitle")}
                  </span>
                  <span className="text-[12px] text-muted-foreground">
                    {t("projectSettings.deleteDescription")}
                  </span>
                  {lockedByAccess && (
                    <span className="text-[12px] text-muted-foreground">
                      {t("projectAccess.deleteLockedHint")}
                    </span>
                  )}
                </div>
                <AlertDialog>
                  <AlertDialogTrigger asChild>
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={settingsLocked}
                      className="ml-4 shrink-0 rounded-lg bg-[#C4574C] px-[18px] text-[12px] font-medium hover:bg-[#B3463B]"
                    >
                      {t("common.delete")}
                    </Button>
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {t("projectOverview.deleteProject")}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {t("projectOverview.deleteProjectConfirm", {
                          name: projectName,
                        })}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>
                        {t("common.cancel")}
                      </AlertDialogCancel>
                      <AlertDialogAction
                        variant="destructive"
                        onClick={handleDelete}
                        disabled={deleting}
                      >
                        {deleting ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            {t("common.delete")}
                          </>
                        ) : (
                          t("common.delete")
                        )}
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </div>
            </div>
          </div>
        </div>
        </TabsContent>
        <TabsContent value="access" className="min-h-0 overflow-y-auto">
          <div className="p-5 sm:p-7">
            {access ? (
              <ProjectAccessTab
                projectUuid={projectUuid}
                visibility={access.visibility}
                accessLevel={access.accessLevel}
                publicAllowed={access.publicAllowed}
                onVisibilityChange={handleVisibilityChange}
                onMembersChanged={() => setAccessReload((n) => n + 1)}
              />
            ) : accessFailed ? (
              <p className="text-[12px] text-destructive">{t("projectAccess.loadFailed")}</p>
            ) : (
              <p className="flex items-center gap-2 text-[12px] text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("projectAccess.loading")}
              </p>
            )}
          </div>
        </TabsContent>
        <TabsContent value="team" className="min-h-0 overflow-y-auto">
          <div className="p-5 sm:p-7">
            <ProjectTeamTab projectUuid={projectUuid} onDirtyChange={setTeamDirty} onBusyChange={setTeamBusy} onLeave={() => setOpen(false)} />
          </div>
        </TabsContent>
        </Tabs>
        <AlertDialog open={pendingNavigation !== null} onOpenChange={(next) => { if (!next) setPendingNavigation(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("projectTeam.discardTitle")}</AlertDialogTitle>
              <AlertDialogDescription>{t("projectTeam.discardDescription")}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t("projectTeam.keepEditing")}</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => {
                setTeamDirty(false);
                if (pendingNavigation === "close") setOpen(false);
                else if (pendingNavigation) setActiveTab(pendingNavigation);
                setPendingNavigation(null);
              }}>{t("projectTeam.discard")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}
