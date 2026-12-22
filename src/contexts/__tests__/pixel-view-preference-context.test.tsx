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

  it("reverts when the save fails", async () => {
    authFetch.mockResolvedValueOnce(ok(false));
    mount();
    await act(async () => {});
    authFetch.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    await act(async () => { await expect(latest.setFlat2d(true)).resolves.toBe(false); });
    expect(screen.getByTestId("flat").textContent).toBe("false");
  });
});
