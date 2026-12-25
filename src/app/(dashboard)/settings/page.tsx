"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { IntegrationsSettingsCard } from "@/components/workspace-users-navigation";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Plus, Key, X, Globe, ChevronDown, ChevronRight, Activity, Bell, Pencil, Rocket } from "lucide-react";
import Link from "next/link";
import { getAgentDetailHref } from "../agents/navigation";
import { AgentCreateForm } from "@/components/AgentCreateForm";
import { AgentAvatar } from "@/components/ui/agent-avatar";
import { UserAvatarSettings } from "@/components/user-avatar-settings";
import { UserNameSettings } from "@/components/user-name-settings";
import { PixelViewSettings } from "@/components/pixel-view-settings";
import { ResourceLinks } from "@/components/resource-links";
import { AgentFormFields } from "@/components/AgentFormFields";
import type { AgentPermissionPickerChange } from "@/components/AgentPermissionPicker";
import { Badge } from "@/components/ui/badge";
import { useLocale } from "@/contexts/locale-context";
import { getApiKeysAction, getOwnDesignPermissionsAction, createAgentAndKeyAction, deleteApiKeyAction, getAgentSessionsAction, closeSessionAction, reopenSessionAction, updateAgentAction } from "./actions";
import type { SessionResponse } from "@/services/session.service";
import { locales, localeNames, type Locale } from "@/i18n/config";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NotificationPreferencesForm } from "@/components/notification-preferences-form";
import { clientLogger } from "@/lib/logger-client";
import { formatDateTime } from "@/lib/format-date";
import { ROLE_PRESETS, type PresetKey } from "@/lib/authz/presets";
import { assignedPermissions, computeEffectivePermissions, limitDesignPermissions, presetForRole } from "@/lib/authz/permissions";
import type { Permission } from "@/lib/authz/types";

interface ApiKey {
  uuid: string;
  keyPrefix: string;
  name: string | null;
  lastUsed: string | null;
  expiresAt: string | null;
  createdAt: string;
  roles: string[];
  permissions: string[];
  effectivePermissions: string[];
  agentUuid: string;
  persona: string | null;
}

type EditPreset = PresetKey | "custom";

function agentLabel(key: ApiKey): string {
  return key.name || `${key.keyPrefix}...`;
}

// Custom unless the agent has one role and can do exactly what its preset gives,
// so the edit modal never hides a missing or extra permission.
function deriveEditPreset(
  roles: string[],
  effectivePermissions: string[],
  ownDesign: Permission[],
): EditPreset {
  const preset = roles.length === 1 ? presetForRole(roles[0]) : undefined;
  if (!preset) return "custom";
  const expected = limitDesignPermissions(computeEffectivePermissions([], ROLE_PRESETS[preset]), ownDesign);
  const matches =
    expected.size === effectivePermissions.length &&
    effectivePermissions.every(p => expected.has(p as Permission));
  return matches ? preset : "custom";
}

export default function SettingsPage() {
  const t = useTranslations();
  const { locale, setLocale } = useLocale();
  const [apiKeys, setApiKeys] = useState<ApiKey[]>([]);
  // What the signed-in user may do with designs, which limits every agent they own.
  const [ownDesign, setOwnDesign] = useState<Permission[]>(["design:read"]);
  const [loading, setLoading] = useState(true);
  const [showModal, setShowModal] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [keyToDelete, setKeyToDelete] = useState<ApiKey | null>(null);

  // Session state
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({});
  const [agentSessions, setAgentSessions] = useState<Record<string, SessionResponse[]>>({});
  const [loadingSessions, setLoadingSessions] = useState<Record<string, boolean>>({});

  // Edit modal state
  const [showEditModal, setShowEditModal] = useState(false);
  const [editingKey, setEditingKey] = useState<ApiKey | null>(null);
  const [editName, setEditName] = useState("");
  const [grantsChanged, setGrantsChanged] = useState(false);
  const [editPreset, setEditPreset] = useState<EditPreset>("custom");
  const [editPermissions, setEditPermissions] = useState<Permission[]>([]);
  const [editPersona, setEditPersona] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetchApiKeys();
  }, []);

  const fetchApiKeys = async () => {
    try {
      const [result, design] = await Promise.all([getApiKeysAction(), getOwnDesignPermissionsAction()]);
      setOwnDesign(design);
      if (result.success && result.data) {
        setApiKeys(result.data);
      }
    } catch (error) {
      clientLogger.error("Failed to fetch API keys:", error);
    } finally {
      setLoading(false);
    }
  };

  const openDeleteConfirm = (key: ApiKey) => {
    setKeyToDelete(key);
    setDeleteConfirmOpen(true);
  };

  const handleDeleteAgent = async () => {
    if (!keyToDelete) return;

    try {
      const result = await deleteApiKeyAction(keyToDelete.uuid);
      if (result.success) {
        // The action deletes the key's agent, so its other keys are gone too.
        setApiKeys((prev) => prev.filter((k) => k.agentUuid !== keyToDelete.agentUuid));
      } else {
        clientLogger.error("Failed to delete agent:", result.error);
      }
    } catch (error) {
      clientLogger.error("Failed to delete agent:", error);
    } finally {
      setDeleteConfirmOpen(false);
    }
  };

  const closeModal = () => {
    setShowModal(false);
  };

  const toggleSessions = async (agentUuid: string) => {
    const isExpanded = expandedSessions[agentUuid];
    setExpandedSessions((prev) => ({ ...prev, [agentUuid]: !isExpanded }));

    if (!isExpanded && !agentSessions[agentUuid]) {
      setLoadingSessions((prev) => ({ ...prev, [agentUuid]: true }));
      const result = await getAgentSessionsAction(agentUuid);
      if (result.success && result.data) {
        setAgentSessions((prev) => ({ ...prev, [agentUuid]: result.data! }));
      }
      setLoadingSessions((prev) => ({ ...prev, [agentUuid]: false }));
    }
  };

  const handleCloseSession = async (sessionUuid: string, agentUuid: string) => {
    const result = await closeSessionAction(sessionUuid);
    if (result.success) {
      setAgentSessions((prev) => ({
        ...prev,
        [agentUuid]: (prev[agentUuid] || []).map((s) =>
          s.uuid === sessionUuid ? { ...s, status: "closed" } : s
        ),
      }));
    }
  };

  const handleReopenSession = async (sessionUuid: string, agentUuid: string) => {
    const result = await reopenSessionAction(sessionUuid);
    if (result.success) {
      setAgentSessions((prev) => ({
        ...prev,
        [agentUuid]: (prev[agentUuid] || []).map((s) =>
          s.uuid === sessionUuid ? { ...s, status: "active", lastActiveAt: new Date().toISOString() } : s
        ),
      }));
    }
  };

  // Edit modal helpers
  const openEditModal = (key: ApiKey) => {
    const preset = deriveEditPreset(key.roles, key.effectivePermissions, ownDesign);
    const effective = key.effectivePermissions as Permission[];
    const pickerPermissions: Permission[] =
      preset === "custom" ? effective : [];
    setGrantsChanged(false);
    setEditingKey(key);
    setEditName(key.name || "");
    setEditPreset(preset);
    setEditPermissions(pickerPermissions);
    setEditPersona(key.persona || "");
    setShowEditModal(true);
  };

  const closeEditModal = () => {
    setShowEditModal(false);
    setEditingKey(null);
    setEditName("");
    setEditPreset("custom");
    setEditPermissions([]);
    setEditPersona("");
  };

  const handlePickerChange = (next: AgentPermissionPickerChange) => {
    setGrantsChanged(true);
    setEditPreset(next.preset);
    setEditPermissions(next.permissions as Permission[]);
  };

  const handleUpdateAgent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingKey || !editName) return;

    // A metadata-only save must not reassign a legacy agent's roles.
    const saveRoles = grantsChanged ? (editPreset === "custom" ? [] : [editPreset]) : editingKey.roles;
    const savePermissions = grantsChanged
      ? assignedPermissions(saveRoles, editPreset === "custom" ? editPermissions : [])
      : editingKey.permissions;

    setSaving(true);
    try {
      const result = await updateAgentAction({
        agentUuid: editingKey.agentUuid,
        name: editName,
        ...(grantsChanged && { roles: saveRoles, permissions: savePermissions }),
        persona: editPersona || null,
      });

      if (result.success) {
        const nextEffective = Array.from(
          limitDesignPermissions(computeEffectivePermissions(saveRoles, savePermissions), ownDesign),
        );
        setApiKeys((prev) =>
          prev.map((k) =>
            k.agentUuid === editingKey.agentUuid
              ? {
                  ...k,
                  name: editName,
                  roles: saveRoles,
                  permissions: savePermissions,
                  effectivePermissions: nextEffective,
                  persona: editPersona || null,
                }
              : k
          )
        );
        closeEditModal();
      } else {
        clientLogger.error("Failed to update agent:", result.error);
      }
    } catch (error) {
      clientLogger.error("Failed to update agent:", error);
    } finally {
      setSaving(false);
    }
  };

  const deleteName = keyToDelete ? agentLabel(keyToDelete) : "";

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="text-muted-foreground">{t("common.loading")}</div>
      </div>
    );
  }

  return (
    <div className="p-4 md:p-8">
      {/* Breadcrumb */}
      <div className="mb-6 text-xs text-[#9A9A9A]">{t("settings.breadcrumb")}</div>

      {/* Header */}
      <div className="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-foreground">{t("settings.title")}</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            {t("settings.subtitle")}
          </p>
        </div>
        <ResourceLinks variant="inline" />
      </div>

      <UserAvatarSettings />
      <UserNameSettings />
      <PixelViewSettings />

      <Card className="mb-8">
        <CardHeader>
          <CardTitle>{t("settings.teams.title")}</CardTitle>
          <CardDescription>{t("settings.teams.subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" asChild>
            <Link href="/settings/teams">{t("settings.teams.manage")}</Link>
          </Button>
        </CardContent>
      </Card>

      <Card className="mb-8">
        <CardHeader>
          <CardTitle>{t("designPlugins.title")}</CardTitle>
          <CardDescription>{t("designPlugins.manageDesc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button variant="outline" asChild>
            <Link href="/settings/design-plugins">{t("designPlugins.manage")}</Link>
          </Button>
        </CardContent>
      </Card>

      <IntegrationsSettingsCard />

      {/* Language Section */}
      <div className="mb-8 space-y-4">
        <div className="flex items-center gap-2">
          <Globe className="h-5 w-5 text-muted-foreground" />
          <h2 className="text-base font-semibold text-foreground">{t("settings.language")}</h2>
        </div>
        <p className="text-[13px] text-muted-foreground">
          {t("settings.languageDesc")}
        </p>
        <div className="flex gap-3">
          {locales.map((loc) => (
            <Button
              key={loc}
              variant={locale === loc ? "default" : "outline"}
              size="sm"
              onClick={() => setLocale(loc as Locale)}
              className="min-w-[100px]"
            >
              {localeNames[loc]}
            </Button>
          ))}
        </div>
      </div>

      {/* Setup Guide Section */}
      <Card className="mb-8">
        <CardHeader>
          <div className="flex items-center gap-2">
            <Rocket className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("settings.setupGuide")}</CardTitle>
          </div>
          <CardDescription>
            {t("settings.setupGuideDesc")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/onboarding">
            <Button variant="outline">
              {t("settings.openSetupGuide")}
            </Button>
          </Link>
        </CardContent>
      </Card>

      <div className="mb-8 border-t border-border" />

      {/* Agents Section */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-foreground">{t("settings.agents")}</h2>
          <Button onClick={() => setShowModal(true)}>
            <Plus className="mr-2 h-4 w-4" />
            {t("settings.createApiKey")}
          </Button>
        </div>

        <p className="text-[13px] text-muted-foreground">
          {t("settings.agentsDesc")}
        </p>

        {/* API Keys List */}
        {apiKeys.length === 0 ? (
          <div className="rounded-xl border border-border bg-card p-12 text-center">
            <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-secondary">
              <Key className="h-6 w-6 text-muted-foreground" />
            </div>
            <p className="text-sm text-muted-foreground">
              {t("settings.noApiKeys")}
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {apiKeys.map((key) => (
              <div
                key={key.uuid}
                className="rounded-xl border border-border bg-card p-5"
              >
                {/* Header Row */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3">
                    {/* Owning-agent identity — the shared DiceBear <AgentAvatar>
                        seeded by the agent's display name (key.name resolves to
                        key.agent?.name in the action, so a rename syncs), NOT the
                        key prefix. A key with no agent name falls back to the
                        original Key icon square. */}
                    {key.name ? (
                      <AgentAvatar name={key.name} size={36} className="rounded-lg" />
                    ) : (
                      <div
                        className={`flex h-9 w-9 items-center justify-center rounded-lg ${
                          key.roles.includes("developer_agent")
                            ? "bg-green-100"
                            : "bg-primary/10"
                        }`}
                      >
                        <Key
                          className={`h-[18px] w-[18px] ${
                            key.roles.includes("developer_agent")
                              ? "text-green-600"
                              : "text-primary"
                          }`}
                        />
                      </div>
                    )}
                    <div>
                      <div className="text-sm font-medium text-foreground">
                        {agentLabel(key)}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {key.keyPrefix}... · {t("settings.created")}{" "}
                        {formatDateTime(key.createdAt)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEditModal(key)}
                    >
                      <Pencil className="mr-1.5 h-3.5 w-3.5" />
                      {t("settings.editAgent")}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openDeleteConfirm(key)}
                      className="text-destructive hover:text-destructive"
                    >
                      {t("settings.deleteAgent")}
                    </Button>
                  </div>
                </div>

                {/* Sessions Section */}
                <div className="mt-4 border-t border-border pt-3">
                  <Link className="mb-2 inline-block text-sm hover:underline" href={getAgentDetailHref(key.agentUuid, { from: "settings" })}>{t("sessionLimit.title")}</Link>
                  <button
                    onClick={() => toggleSessions(key.agentUuid)}
                    className="flex w-full items-center gap-2 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {expandedSessions[key.agentUuid] ? (
                      <ChevronDown className="h-3.5 w-3.5" />
                    ) : (
                      <ChevronRight className="h-3.5 w-3.5" />
                    )}
                    <Activity className="h-3.5 w-3.5" />
                    <span>{t("sessions.title")}</span>
                    {agentSessions[key.agentUuid] && (
                      <Badge variant="secondary" className="ml-1 h-4 px-1.5 text-[10px]">
                        {agentSessions[key.agentUuid].length}
                      </Badge>
                    )}
                  </button>

                  {expandedSessions[key.agentUuid] && (
                    <div className="mt-2 space-y-2">
                      {loadingSessions[key.agentUuid] ? (
                        <div className="text-xs text-muted-foreground py-2">{t("common.loading")}</div>
                      ) : !agentSessions[key.agentUuid]?.length ? (
                        <div className="text-xs text-muted-foreground py-2 italic">{t("sessions.noSessions")}</div>
                      ) : (
                        agentSessions[key.agentUuid].map((session) => (
                          <div
                            key={session.uuid}
                            className={`flex items-center justify-between rounded-lg p-2.5 text-xs ${
                              session.status === "closed"
                                ? "bg-muted/50 text-muted-foreground"
                                : "bg-secondary"
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <div
                                className={`h-2 w-2 rounded-full flex-shrink-0 ${
                                  session.status === "active"
                                    ? "bg-green-500"
                                    : "bg-gray-400"
                                }`}
                              />
                              <span className="font-medium truncate">{session.name}</span>
                              <Badge
                                variant="outline"
                                className={`text-[10px] h-4 px-1 ${
                                  session.status === "active"
                                    ? "border-green-300 text-green-700"
                                    : "border-gray-300 text-gray-500"
                                }`}
                              >
                                {t(`sessions.status${session.status.charAt(0).toUpperCase() + session.status.slice(1)}`)}
                              </Badge>
                              <span className="text-muted-foreground">
                                {t("sessions.checkins", { count: session.checkins.length })}
                              </span>
                            </div>
                            {session.status === "closed" ? (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 px-2 text-[10px] text-green-600 hover:text-green-700"
                                onClick={() => handleReopenSession(session.uuid, key.agentUuid)}
                              >
                                {t("sessions.reopen")}
                              </Button>
                            ) : (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-6 px-2 text-[10px] text-destructive hover:text-destructive"
                                onClick={() => handleCloseSession(session.uuid, key.agentUuid)}
                              >
                                {t("sessions.close")}
                              </Button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="mb-8 border-t border-border" />

      {/* Notifications Section */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Bell className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t("notifications.preferences.title")}</CardTitle>
          </div>
          <CardDescription>
            {t("notifications.preferences.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <NotificationPreferencesForm />
        </CardContent>
      </Card>

      {/* Create API Key Modal */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-card shadow-xl">
            <AgentCreateForm
              createAgentAndKey={createAgentAndKeyAction}
              ownerDesignPermissions={ownDesign}
              onAgentCreated={() => {
                fetchApiKeys();
              }}
              onClose={closeModal}
            />
          </div>
        </div>
      )}

      {/* Edit Agent Modal */}
      {showEditModal && editingKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/25">
          <div className="max-h-[90vh] w-full max-w-[520px] overflow-y-auto rounded-2xl bg-card shadow-xl">
            <form onSubmit={handleUpdateAgent}>
              {/* Modal Header */}
              <div className="flex items-center justify-between border-b border-border px-6 py-5">
                <h3 className="text-lg font-semibold text-foreground">
                  {t("settings.editAgent")}
                </h3>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={closeEditModal}
                  className="h-8 w-8"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>

              {/* Modal Body */}
              <div className="p-6">
                <AgentFormFields
                  name={editName}
                  onNameChange={setEditName}
                  preset={editPreset}
                  permissions={editPermissions}
                  ownerDesignPermissions={ownDesign}
                  onPermissionsChange={handlePickerChange}
                  persona={editPersona}
                  onPersonaChange={setEditPersona}
                  nameInputId="editName"
                  personaInputId="edit-agent-persona"
                />
              </div>

              {/* Modal Footer */}
              <div className="flex justify-end gap-3 border-t border-border px-6 py-4">
                <Button
                  type="button"
                  variant="outline"
                  onClick={closeEditModal}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="submit"
                  disabled={
                    !editName ||
                    (editPreset === "custom" && editPermissions.length === 0) ||
                    saving
                  }
                >
                  {saving ? t("settings.saving") : t("settings.saveChanges")}
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.confirmDeleteTitle", { name: deleteName })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("settings.confirmDeleteDesc", { name: deleteName })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteAgent}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {t("settings.deleteAgent")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
