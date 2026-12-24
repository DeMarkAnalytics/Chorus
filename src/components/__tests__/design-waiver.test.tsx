// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import en from "../../../messages/en.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import zh from "../../../messages/zh.json";

const { authFetch, toast, refresh } = vi.hoisted(() => ({ authFetch: vi.fn(), toast: { success: vi.fn(), error: vi.fn() }, refresh: vi.fn() }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-progress-router", () => ({ useRouter: () => ({ refresh }) }));
import { PROPOSAL_DESIGN_CHANGED } from "../design-links/api";
import { DesignWaiverNotice, NoDesignNeeded } from "../design-links/design-waiver";

const PROPOSAL = "p-1";
const URL = `/api/proposals/${PROPOSAL}/design-waiver`;
const text = en.designLinks.waiver;
const waiver = { waivedBy: { name: "Bill W" }, waivedAt: "2026-12-21T10:00:00Z", reason: "Copy change only.\nNo layout moves." };
const ok = () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 });
const fail = (code: string, message: string, status: number) => new Response(JSON.stringify({ success: false, error: { code, message } }), { status });

const messages = { en, zh, ja, ko };
function mount(ui: React.ReactNode, locale: keyof typeof messages = "en") {
  const onError = vi.fn();
  render(<NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC" onError={onError}>{ui}</NextIntlClientProvider>);
  return onError;
}
const requests = () => authFetch.mock.calls.map(([url, init]) => [init?.method, String(url), init?.body ? JSON.parse(init.body) : undefined]);

let changed: Mock<(event: Event) => void>;
beforeEach(() => {
  authFetch.mockReset();
  toast.success.mockReset();
  toast.error.mockReset();
  refresh.mockReset();
  changed = vi.fn<(event: Event) => void>();
  window.addEventListener(PROPOSAL_DESIGN_CHANGED, changed);
});
afterEach(() => {
  window.removeEventListener(PROPOSAL_DESIGN_CHANGED, changed);
  cleanup();
});

describe("NoDesignNeeded", () => {
  const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: text.title }));
    return within(await screen.findByRole("dialog"));
  };

  it("asks for a reason, and keeps Confirm disabled until one is typed", async () => {
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const dialog = await openDialog(user);
    expect(dialog.getByRole("heading", { name: text.title })).toBeInTheDocument();
    expect(dialog.getByText(text.dialogDescription)).toBeInTheDocument();
    const reason = dialog.getByRole("textbox", { name: text.reason });
    expect(reason).toBeRequired();
    expect(reason).toHaveAccessibleDescription(text.required);
    expect(reason).toHaveAttribute("placeholder", text.reasonPlaceholder);
    expect(dialog.getByRole("button", { name: text.confirm })).toBeDisabled();
    await user.type(reason, "   ");
    expect(dialog.getByRole("button", { name: text.confirm })).toBeDisabled();
    await user.type(reason, "x");
    expect(dialog.getByRole("button", { name: text.confirm })).toBeEnabled();
    expect(authFetch).not.toHaveBeenCalled();
  });

  it("sends the trimmed reason, closes, and tells the page and the checklist", async () => {
    authFetch.mockImplementation(async () => ok());
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    const dialog = await openDialog(user);
    await user.type(dialog.getByRole("textbox", { name: text.reason }), "  Copy change only.  ");
    await user.click(dialog.getByRole("button", { name: text.confirm }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(requests()).toEqual([["POST", URL, { reason: "Copy change only." }]]);
    expect(toast.success).toHaveBeenCalledWith(text.waived);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    // A second waiver starts from an empty reason.
    const again = await openDialog(user);
    expect(again.getByRole("textbox", { name: text.reason })).toHaveValue("");
  });

  it("blocks a second send and dismissal while saving", async () => {
    let finish: (response: Response) => void = () => {};
    authFetch.mockImplementation(() => new Promise<Response>((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    const dialog = await openDialog(user);
    await user.type(dialog.getByRole("textbox", { name: text.reason }), "Copy change only.");
    await user.click(dialog.getByRole("button", { name: text.confirm }));
    await waitFor(() => expect(dialog.getByRole("button", { name: text.confirm })).toBeDisabled());
    expect(dialog.getByRole("button", { name: en.common.cancel })).toBeDisabled();
    expect(dialog.getByRole("textbox", { name: text.reason })).toBeDisabled();
    expect(dialog.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    finish(ok());
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(authFetch).toHaveBeenCalledTimes(1);
  });

  it("shows a refusal in the dialog and keeps the reason", async () => {
    authFetch.mockImplementation(async () => fail("VALIDATION_ERROR", "The reason can have at most 2000 characters", 422));
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    const dialog = await openDialog(user);
    await user.type(dialog.getByRole("textbox", { name: text.reason }), "Copy change only.");
    await user.click(dialog.getByRole("button", { name: text.confirm }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("The reason can have at most 2000 characters");
    expect(dialog.getByRole("textbox", { name: text.reason })).toHaveValue("Copy change only.");
    expect(toast.success).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    // Cancel closes; opening again does not show the old error.
    await user.click(dialog.getByRole("button", { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect((await openDialog(user)).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("closes, says the proposal changed and reloads the page when it is no longer a draft", async () => {
    authFetch.mockImplementation(async () => fail("BAD_REQUEST", "The design waiver can only change on draft proposals", 400));
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    const dialog = await openDialog(user);
    await user.type(dialog.getByRole("textbox", { name: text.reason }), "Copy change only.");
    await user.click(dialog.getByRole("button", { name: text.confirm }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(toast.error.mock.calls).toEqual([[text.stale]]);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("gives a general message when the request cannot be made", async () => {
    authFetch.mockRejectedValue(new Error("offline"));
    const user = userEvent.setup();
    mount(<NoDesignNeeded proposalUuid={PROPOSAL} />);
    const dialog = await openDialog(user);
    await user.type(dialog.getByRole("textbox", { name: text.reason }), "Copy change only.");
    await user.click(dialog.getByRole("button", { name: text.confirm }));
    expect(await dialog.findByRole("alert")).toHaveTextContent(en.designLinks.errors.generic);
  });
});

describe("DesignWaiverNotice", () => {
  it("shows everyone who waived, when and why, with no Undo unless allowed", () => {
    mount(<DesignWaiverNotice proposalUuid={PROPOSAL} waiver={waiver} canUndo={false} />);
    const notice = screen.getByTestId("design-waiver-notice");
    expect(notice).toHaveTextContent(text.title);
    expect(notice).toHaveTextContent("Copy change only.");
    expect(notice).toHaveTextContent("No layout moves.");
    expect(notice).toHaveTextContent("Bill W ·");
    expect(within(notice).getByText(/2026/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("says a person waived when the person is no longer known", () => {
    mount(<DesignWaiverNotice proposalUuid={PROPOSAL} waiver={{ ...waiver, waivedBy: null }} canUndo={false} />);
    expect(screen.getByTestId("design-waiver-notice")).toHaveTextContent(`${text.unknownPerson} ·`);
  });

  it("undoes the waiver and tells the page and the checklist", async () => {
    authFetch.mockImplementation(async () => ok());
    const user = userEvent.setup();
    mount(<DesignWaiverNotice proposalUuid={PROPOSAL} waiver={waiver} canUndo />);
    await user.click(screen.getByRole("button", { name: text.undo }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(text.undone));
    expect(requests()).toEqual([["DELETE", URL, undefined]]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: text.undo })).toBeEnabled();
  });

  it("reports a refused Undo and leaves the notice as it was", async () => {
    authFetch.mockImplementation(async () => fail("FORBIDDEN", "no", 403));
    const user = userEvent.setup();
    mount(<DesignWaiverNotice proposalUuid={PROPOSAL} waiver={waiver} canUndo />);
    await user.click(screen.getByRole("button", { name: text.undo }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.designLinks.errors.forbidden));
    expect(toast.success).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: text.undo })).toBeEnabled();
  });
});

describe("DesignWaiverNotice, undone elsewhere", () => {
  it("says the proposal changed and reloads the page when the waiver is already gone", async () => {
    authFetch.mockImplementation(async () => fail("BAD_REQUEST", "This proposal's design is not waived", 400));
    const user = userEvent.setup();
    mount(<DesignWaiverNotice proposalUuid={PROPOSAL} waiver={waiver} canUndo />);
    await user.click(screen.getByRole("button", { name: text.undo }));
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[text.stale]]));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe.each(Object.keys(messages) as (keyof typeof messages)[])("texts in %s", (locale) => {
  const waiverText = messages[locale].designLinks.waiver;

  it("has every text of the button, the dialog and the notice", async () => {
    const user = userEvent.setup();
    const onError = mount(
      <>
        <DesignWaiverNotice proposalUuid={PROPOSAL} waiver={{ ...waiver, waivedBy: null }} canUndo />
        <NoDesignNeeded proposalUuid={PROPOSAL} />
      </>,
      locale,
    );
    const notice = screen.getByTestId("design-waiver-notice");
    for (const value of [waiverText.title, waiverText.unknownPerson, waiverText.undo]) expect(notice).toHaveTextContent(value);
    await user.click(screen.getAllByRole("button", { name: waiverText.title })[0]);
    const dialog = await screen.findByRole("dialog");
    for (const value of [waiverText.title, waiverText.dialogDescription, waiverText.reason, waiverText.required, waiverText.confirm]) expect(dialog).toHaveTextContent(value);
    expect(within(dialog).getByRole("textbox")).toHaveAttribute("placeholder", waiverText.reasonPlaceholder);
    expect(onError).not.toHaveBeenCalled();
    for (const key of Object.keys(text) as (keyof typeof text)[]) expect(waiverText[key], key).toBeTruthy();
  });
});
