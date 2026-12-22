// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

const authFetch = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({ user: { uuid: "u1" } as { uuid: string } | null }));
vi.mock("@/lib/auth-client", () => ({ authFetch }));
vi.mock("@/contexts/auth-context", () => ({ useAuth: () => auth }));

import { PixelViewPreferenceProvider, usePixelViewPreference, type PixelViewPreferenceValue } from "@/contexts/pixel-view-preference-context";

const ok = (flat: boolean) => new Response(JSON.stringify({ success: true, data: { preferences: { pixelViewFlat2d: flat } } }), { status: 200 });
let latest: PixelViewPreferenceValue;
function Probe() {
  latest = usePixelViewPreference();
  return <span data-testid="flat">{String(latest.flat2d)}</span>;
}
const mount = () => render(<PixelViewPreferenceProvider><Probe /></PixelViewPreferenceProvider>);

beforeEach(() => {
  authFetch.mockReset();
  auth.user = { uuid: "u1" };
});
afterEach(cleanup);

describe("PixelViewPreferenceProvider", () => {
  it("defaults to isometric outside the provider", () => {
    render(<Probe />);
    expect(latest.flat2d).toBe(false);
    expect(latest.loaded).toBe(false);
  });

  it("loads the persisted setting for the signed-in user", async () => {
    authFetch.mockResolvedValueOnce(ok(true));
    mount();
    await act(async () => {});
    expect(authFetch).toHaveBeenCalledWith("/api/users/me/preferences", expect.anything());
    expect(screen.getByTestId("flat").textContent).toBe("true");
    expect(latest.loaded).toBe(true);
  });

  it("does not fetch without a user", async () => {
    auth.user = null;
    mount();
    await act(async () => {});
    expect(authFetch).not.toHaveBeenCalled();
  });

  it("flags a failed read and stays isometric", async () => {
    authFetch.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    mount();
    await act(async () => {});
    expect(latest.loadFailed).toBe(true);
    expect(latest.flat2d).toBe(false);
  });

  it("applies a change immediately and persists it with PATCH", async () => {
    authFetch.mockResolvedValueOnce(ok(false));
    mount();
    await act(async () => {});
    let saved: Promise<boolean>;
    authFetch.mockResolvedValueOnce(ok(true));
    act(() => { saved = latest.setFlat2d(true); });
    expect(screen.getByTestId("flat").textContent).toBe("true");
    await act(async () => { await expect(saved).resolves.toBe(true); });
    expect(authFetch).toHaveBeenLastCalledWith("/api/users/me/preferences", expect.objectContaining({
      method: "PATCH",
      body: JSON.stringify({ pixelViewFlat2d: true }),
    }));
    expect(screen.getByTestId("flat").textContent).toBe("true");
  });

  it("ignores a save still in flight from the previous user after the user changes", async () => {
    authFetch.mockResolvedValueOnce(ok(false));
    const view = mount();
    await act(async () => {});
    let resolvePatch!: (response: Response) => void;
    authFetch.mockReturnValueOnce(new Promise<Response>((resolve) => { resolvePatch = resolve; }));
    let saved!: Promise<boolean>;
    act(() => { saved = latest.setFlat2d(true); });
    expect(latest.saving).toBe(true);

    // Logout and login as another user, without remounting the shell; their stored value is false.
    auth.user = { uuid: "u2" };
    authFetch.mockResolvedValueOnce(ok(false));
    view.rerender(<PixelViewPreferenceProvider><Probe /></PixelViewPreferenceProvider>);
    await act(async () => {});
    expect(latest.flat2d).toBe(false);
    expect(latest.saving).toBe(false);

    await act(async () => { resolvePatch(ok(true)); await saved; });
    expect(screen.getByTestId("flat").textContent).toBe("false");
    expect(latest.loaded).toBe(true);
    expect(latest.saving).toBe(false);

    // The revert target is the new user's value, not the stale response.
    authFetch.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await act(async () => { await latest.setFlat2d(true); });
    expect(screen.getByTestId("flat").textContent).toBe("false");
  });

  it("ignores a failed save from the previous user after the user changes", async () => {
    authFetch.mockResolvedValueOnce(ok(true));
    const view = mount();
    await act(async () => {});
    let rejectPatch!: (error: Error) => void;
    authFetch.mockReturnValueOnce(new Promise<Response>((_, reject) => { rejectPatch = reject; }));
    let saved!: Promise<boolean>;
    act(() => { saved = latest.setFlat2d(false); });

    auth.user = { uuid: "u2" };
    authFetch.mockResolvedValueOnce(ok(false));
    view.rerender(<PixelViewPreferenceProvider><Probe /></PixelViewPreferenceProvider>);
    await act(async () => {});

    // u1's revert target was true; it must not be restored over u2's false.
    await act(async () => { rejectPatch(new Error("offline")); await saved; });
    expect(screen.getByTestId("flat").textContent).toBe("false");
  });

  it("reverts when the save fails", async () => {
    authFetch.mockResolvedValueOnce(ok(false));
    mount();
    await act(async () => {});
    authFetch.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await act(async () => { await expect(latest.setFlat2d(true)).resolves.toBe(false); });
    expect(screen.getByTestId("flat").textContent).toBe("false");
  });
});
