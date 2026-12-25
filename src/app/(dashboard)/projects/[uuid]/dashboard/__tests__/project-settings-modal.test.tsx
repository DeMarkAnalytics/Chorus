// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { forwardRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("settings=agent-cwds"),
}));
const refresh = vi.fn();
vi.mock("@/hooks/use-progress-router", () => ({
  useRouter: () => ({ refresh }),
}));
const updateProjectAction = vi.fn();
vi.mock("../../actions", () => ({
  updateProjectAction: (...args: unknown[]) => updateProjectAction(...args),
  deleteProjectAction: vi.fn(),
}));
vi.mock("@/components/project-agent-cwd-settings", () => ({
  ProjectAgentCwdSettings: forwardRef(function MockCwdSettings(props: { disabled?: boolean }, ref) {
    if (typeof ref === "object" && ref) {
      ref.current = {
        validate: vi.fn().mockResolvedValue({
          upserts: [{
            agentUuid: "agent-1",
            validationRequestUuid: "validation-1",
          }],
          clears: [],
        }),
      };
    }
    return <div data-testid="cwd-settings" data-disabled={String(!!props.disabled)}>cwd settings</div>;
  }),
}));

// The section has its own tests; here it shows what the modal passes in and lets a test change the two values.
vi.mock("../project-design-settings", () => ({
  ProjectDesignSettings: (props: {
    options: unknown; requireDesign: boolean; designerAgentUuid: string; disabled: boolean; saveError: string | null;
    onRequireDesignChange: (next: boolean) => void; onDesignerChange: (next: string) => void;
  }) => (
    <div
      data-testid="design-settings"
      data-loaded={String(!!props.options)}
      data-require={String(props.requireDesign)}
      data-designer={props.designerAgentUuid}
      data-disabled={String(props.disabled)}
      data-error={props.saveError ?? ""}
    >
      <span role="button" tabIndex={0} onClick={() => props.onRequireDesignChange(!props.requireDesign)} onKeyDown={() => {}}>toggle design</span>
      <span role="button" tabIndex={0} onClick={() => props.onDesignerChange("agent-homer")} onKeyDown={() => {}}>pick homer</span>
      <span role="button" tabIndex={0} onClick={() => props.onDesignerChange("")} onKeyDown={() => {}}>clear designer</span>
    </div>
  ),
}));

vi.mock("../project-access-tab", () => ({
  ProjectAccessTab: () => <div data-testid="access-tab" />,
}));

import { ProjectSettingsModal } from "../project-settings-modal";

const marvin = { uuid: "agent-marvin", name: "Marvin" };
const designOn = { requireDesign: true, designerAgent: marvin, designerCandidates: [marvin], designPluginEnabled: true };
const designOff = { requireDesign: false, designerAgent: null, designerCandidates: [marvin], designPluginEnabled: true };

function stubProject(visibility: "public" | "private", accessLevel: "viewer" | "editor" | "admin", design: unknown = designOff, project: Record<string, unknown> = {}) {
  vi.stubGlobal("fetch", vi.fn().mockImplementation(async (url: string) => (
    String(url).endsWith("/design-settings")
      ? design ? new Response(JSON.stringify({ success: true, data: design })) : new Response(JSON.stringify({ success: false }), { status: 500 })
      : new Response(JSON.stringify({ success: true, data: { uuid: "project-1", name: "Project One", visibility, accessLevel, doneVisibleDays: 30, featureBranchPerIdea: false, ...project } }))
  )));
}

function renderModal() {
  return render(
    <ProjectSettingsModal
      projectUuid="project-1"
      projectName="Project One"
      projectDescription={null}
    />,
  );
}

describe("ProjectSettingsModal", () => {
  beforeEach(() => {
    refresh.mockReset();
    updateProjectAction.mockReset();
    updateProjectAction.mockResolvedValue({ success: true });
    stubProject("public", "editor");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("fetches the caller's access and keeps settings editable on a public project", async () => {
    renderModal();
    await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/projects/project-1"));
    expect(screen.getByRole("tab", { name: "projectAccess.tabs.general" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "projectAccess.tabs.access" })).toBeInTheDocument();
    expect(screen.getByDisplayValue("Project One")).toBeEnabled();
    expect(screen.getByRole("button", { name: "projectSettings.saveChanges" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "common.delete" })).toBeEnabled();
    expect(screen.queryByTestId("settings-locked-hint")).not.toBeInTheDocument();
  });

  it("loads the Done window, blocks invalid drafts, and saves zero as a number", async () => {
    renderModal();
    const input = screen.getByRole("spinbutton", { name: "projectSettings.doneVisibleDays" });
    const save = screen.getByRole("button", { name: "projectSettings.saveChanges" });
    await waitFor(() => expect(input).toHaveValue(30));
    for (const value of ["", "-1", "2.5", "366"]) {
      fireEvent.change(input, { target: { value } });
      expect(save).toBeDisabled();
      expect(input).toHaveAttribute("aria-invalid", "true");
    }
    fireEvent.change(input, { target: { value: "365" } });
    expect(save).toBeEnabled();
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.click(save);
    await waitFor(() => expect(updateProjectAction).toHaveBeenCalledWith(
      "project-1", expect.objectContaining({ doneVisibleDays: 0 }),
    ));
  });

  it.each(["viewer", "editor"] as const)(
    "locks basic info and delete for a non-admin %s on a private project",
    async (accessLevel) => {
      stubProject("private", accessLevel);
      renderModal();
      expect(await screen.findByTestId("settings-locked-hint")).toHaveTextContent(
        "projectAccess.settingsLockedHint",
      );
      expect(screen.getByDisplayValue("Project One")).toBeDisabled();
      expect(screen.getByRole("spinbutton")).toBeDisabled();
      expect(screen.getByRole("button", { name: "projectSettings.saveChanges" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "common.delete" })).toBeDisabled();
      expect(screen.getByText("projectAccess.deleteLockedHint")).toBeInTheDocument();
    },
  );

  it("keeps basic info and delete enabled for an admin on a private project", async () => {
    stubProject("private", "admin");
    renderModal();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByDisplayValue("Project One")).toBeEnabled());
    expect(screen.queryByTestId("settings-locked-hint")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "common.delete" })).toBeEnabled();
  });

  it("places Save Changes after cwd settings and announces a successful cwd save", async () => {
    const dispatchEvent = vi.spyOn(window, "dispatchEvent");
    render(
      <ProjectSettingsModal
        projectUuid="project-1"
        projectName="Project One"
        projectDescription={null}
      />,
    );

    const cwdSettings = screen.getByTestId("cwd-settings");
    const save = screen.getByRole("button", { name: "projectSettings.saveChanges" });
    expect(cwdSettings.compareDocumentPosition(save) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();

    // Save is disabled until the caller's access is known (no flash of enabled controls).
    await waitFor(() => expect((save as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(save);

    await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
    expect(dispatchEvent).toHaveBeenCalledWith(expect.objectContaining({
      type: "project-cwd-updated",
      detail: { projectUuid: "project-1" },
    }));
    expect(refresh).toHaveBeenCalled();
  });

  it("keeps settings disabled (without the admin-only hint) while access is still loading", async () => {
    let release!: (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((r) => (release = r)));
    render(<ProjectSettingsModal projectUuid="project-1" projectName="Project One" projectDescription={null} />);
    const save = screen.getByRole("button", { name: "projectSettings.saveChanges" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.queryByTestId("settings-locked-hint")).toBeNull();
    release(new Response(JSON.stringify({ success: true, data: { visibility: "public", accessLevel: "editor", doneVisibleDays: 7 } })));
    await waitFor(() => expect(save.disabled).toBe(false));
  });

  describe("feature branch default", () => {
    const toggle = () => screen.getByRole("switch", { name: "label" });
    const save = () => screen.getByRole("button", { name: "projectSettings.saveChanges" });
    const sent = () => updateProjectAction.mock.calls.at(-1)?.[1] as Record<string, unknown>;

    it.each([true, false])("loads the stored value %s and sends only a changed one", async (stored) => {
      stubProject("public", "editor", designOff, { featureBranchPerIdea: stored });
      renderModal();
      await waitFor(() => expect(save()).toBeEnabled());
      expect(toggle()).toHaveAttribute("aria-checked", String(stored));
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalledTimes(1));
      expect(sent()).not.toHaveProperty("featureBranchPerIdea");
      cleanup();

      renderModal();
      await waitFor(() => expect(save()).toBeEnabled());
      fireEvent.click(toggle());
      expect(toggle()).toHaveAttribute("aria-checked", String(!stored));
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalledTimes(2));
      expect(sent()).toMatchObject({ featureBranchPerIdea: !stored });
    });

    it("is disabled for someone who can't manage the project", async () => {
      stubProject("private", "editor", designOff, { featureBranchPerIdea: true });
      renderModal();
      await screen.findByTestId("settings-locked-hint");
      expect(toggle()).toBeDisabled();
      expect(toggle()).toHaveAttribute("aria-checked", "true");
    });
  });

  describe("design settings", () => {
    const section = () => screen.getByTestId("design-settings");
    const save = () => screen.getByRole("button", { name: "projectSettings.saveChanges" });
    const loaded = () => waitFor(() => expect(section()).toHaveAttribute("data-loaded", "true"));
    const sent = () => updateProjectAction.mock.calls.at(-1)?.[1] as Record<string, unknown>;

    it("loads the stored values, places the section before Save, and sends neither field when nothing changed", async () => {
      stubProject("public", "editor", designOn);
      renderModal();
      await loaded();
      expect(fetch).toHaveBeenCalledWith("/api/projects/project-1/design-settings");
      expect(section()).toHaveAttribute("data-require", "true");
      expect(section()).toHaveAttribute("data-designer", "agent-marvin");
      expect(section()).toHaveAttribute("data-disabled", "false");
      expect(screen.getByTestId("cwd-settings").compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(section().compareDocumentPosition(save()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
      expect(sent()).not.toHaveProperty("requireDesign");
      expect(sent()).not.toHaveProperty("designerAgentUuid");
    });

    it("sends only the field that changed", async () => {
      stubProject("public", "editor", designOn);
      renderModal();
      await loaded();
      fireEvent.click(screen.getByText("toggle design"));
      expect(section()).toHaveAttribute("data-require", "false");
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
      expect(sent()).toMatchObject({ requireDesign: false });
      expect(sent()).not.toHaveProperty("designerAgentUuid");
    });

    it.each([
      ["pick homer", "agent-homer"],
      ["clear designer", null],
    ])("sends the designer after '%s' as %s", async (button, designerAgentUuid) => {
      stubProject("public", "editor", designOn);
      renderModal();
      await loaded();
      fireEvent.click(screen.getByText(button));
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
      expect(sent()).toMatchObject({ designerAgentUuid });
      expect(sent()).not.toHaveProperty("requireDesign");
    });

    it("turns the setting on with a designer in one save", async () => {
      renderModal();
      await loaded();
      fireEvent.click(screen.getByText("toggle design"));
      fireEvent.click(screen.getByText("pick homer"));
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
      expect(sent()).toMatchObject({ requireDesign: true, designerAgentUuid: "agent-homer" });
    });

    it.each(["design_plugin_disabled", "designer_not_eligible"])("shows the section why a save was refused: %s", async (code) => {
      updateProjectAction.mockResolvedValue({ success: false, error: { code, message: "refused" } });
      renderModal();
      await loaded();
      fireEvent.click(screen.getByText("toggle design"));
      fireEvent.click(save());
      await waitFor(() => expect(section()).toHaveAttribute("data-error", code));
      expect(refresh).not.toHaveBeenCalled();
      // The next save clears the message before it is known whether it will be refused again.
      updateProjectAction.mockReturnValue(new Promise(() => {}));
      fireEvent.click(save());
      await waitFor(() => expect(section()).toHaveAttribute("data-error", ""));
      expect(section()).toHaveAttribute("data-disabled", "true");
    });

    it("leaves the section alone for another kind of refusal", async () => {
      updateProjectAction.mockResolvedValue({ success: false, error: { code: "other", message: "refused" } });
      renderModal();
      await loaded();
      fireEvent.click(save());
      await waitFor(() => expect(updateProjectAction).toHaveBeenCalled());
      await waitFor(() => expect(save()).toBeEnabled());
      expect(section()).toHaveAttribute("data-error", "");
    });

    it("is read-only for a person who cannot manage a private project", async () => {
      stubProject("private", "viewer", designOn);
      renderModal();
      await screen.findByTestId("settings-locked-hint");
      expect(section()).toHaveAttribute("data-disabled", "true");
      expect(section()).toHaveAttribute("data-require", "true");
      expect(section()).toHaveAttribute("data-designer", "agent-marvin");
    });

    it("fails closed when the design settings cannot be loaded", async () => {
      stubProject("public", "editor", null);
      renderModal();
      await screen.findByTestId("settings-access-failed");
      expect(save()).toBeDisabled();
      expect(section()).toHaveAttribute("data-disabled", "true");
      expect(section()).toHaveAttribute("data-loaded", "false");
      fireEvent.click(save());
      expect(updateProjectAction).not.toHaveBeenCalled();
    });
  });

  it("fails closed when the access request fails (controls disabled, error shown)", async () => {
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify({ success: false }), { status: 500 }));
    render(<ProjectSettingsModal projectUuid="project-1" projectName="Project One" projectDescription={null} />);
    await screen.findByTestId("settings-access-failed");
    const save = screen.getByRole("button", { name: "projectSettings.saveChanges" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByTestId("cwd-settings").getAttribute("data-disabled")).toBe("true");
  });
});
