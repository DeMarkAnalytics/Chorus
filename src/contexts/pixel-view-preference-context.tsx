"use client";

// Shell-level copy of the user's "Flat 2D view" setting, shared by the settings card and the
// Pixel View dialog so a change in one applies to the other without a reload.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { useAuth } from "@/contexts/auth-context";
import { authFetch } from "@/lib/auth-client";

const PREFERENCES_URL = "/api/users/me/preferences";
const preferencesResponse = z.object({
  success: z.literal(true),
  data: z.object({ preferences: z.object({ pixelViewFlat2d: z.boolean() }) }),
});

export interface PixelViewPreferenceValue {
  // True when the user chose the flat 2D view. False (isometric) until loaded.
  flat2d: boolean;
  loaded: boolean;
  // The initial read failed; the view stays isometric and the switch cannot be used until a reload.
  loadFailed: boolean;
  saving: boolean;
  // Persist a new value. Applies immediately and reverts if the save fails; resolves to whether it saved.
  setFlat2d: (next: boolean) => Promise<boolean>;
}

const DEFAULT_VALUE: PixelViewPreferenceValue = {
  flat2d: false,
  loaded: false,
  loadFailed: false,
  saving: false,
  setFlat2d: async () => false,
};

const PixelViewPreferenceContext = createContext<PixelViewPreferenceValue | null>(null);

export function PixelViewPreferenceProvider({ children }: { children: ReactNode }) {
  const userUuid = useAuth().user?.uuid;
  const [flat2d, setFlat2dState] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  // Bumped by every save and every user change. A response whose revision is no longer current is
  // ignored, so a save wins over an earlier read, and nothing from a previous user lands on the next.
  const revision = useRef(0);
  // The last value the server confirmed (or the default), restored when a save fails.
  const confirmed = useRef(false);

  useEffect(() => {
    const started = ++revision.current;
    confirmed.current = false;
    setFlat2dState(false);
    setLoaded(false);
    setLoadFailed(false);
    setSaving(false);
    if (!userUuid) return;
    const controller = new AbortController();
    void authFetch(PREFERENCES_URL, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Preference read failed");
        const parsed = preferencesResponse.parse(await response.json());
        if (controller.signal.aborted || revision.current !== started) return;
        confirmed.current = parsed.data.preferences.pixelViewFlat2d;
        setFlat2dState(confirmed.current);
        setLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted && revision.current === started) setLoadFailed(true);
      });
    return () => controller.abort();
  }, [userUuid]);

  const setFlat2d = useCallback(async (next: boolean) => {
    const current = ++revision.current;
    setFlat2dState(next);
    setSaving(true);
    try {
      const response = await authFetch(PREFERENCES_URL, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pixelViewFlat2d: next }),
      });
      if (!response.ok) throw new Error("Preference save failed");
      const parsed = preferencesResponse.parse(await response.json());
      if (revision.current === current) {
        confirmed.current = parsed.data.preferences.pixelViewFlat2d;
        setFlat2dState(confirmed.current);
        setLoaded(true);
      }
      return true;
    } catch {
      if (revision.current === current) setFlat2dState(confirmed.current);
      return false;
    } finally {
      if (revision.current === current) setSaving(false);
    }
  }, []);

  const value = useMemo(
    () => ({ flat2d, loaded, loadFailed, saving, setFlat2d }),
    [flat2d, loaded, loadFailed, saving, setFlat2d],
  );
  return <PixelViewPreferenceContext.Provider value={value}>{children}</PixelViewPreferenceContext.Provider>;
}

/** The user's Pixel View setting; isometric defaults outside the provider. */
export function usePixelViewPreference(): PixelViewPreferenceValue {
  return useContext(PixelViewPreferenceContext) ?? DEFAULT_VALUE;
}
