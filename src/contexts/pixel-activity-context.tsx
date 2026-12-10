"use client";

// Pixel-activity bridge: the shell-level open-state signal that lets the bottom-right
// daemon-presence entry open the workspace view mounted beside it.

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export interface PixelActivityValue {
  // Is the pixel-canvas view open?
  open: boolean;
  setOpen: (open: boolean) => void;
}

const PixelActivityContext = createContext<PixelActivityValue | null>(null);

export function PixelActivityProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const value = useMemo<PixelActivityValue>(() => ({ open, setOpen }), [open]);
  return (
    <PixelActivityContext.Provider value={value}>
      {children}
    </PixelActivityContext.Provider>
  );
}

/** Read the pixel-activity bridge. Throws outside the provider (a wiring bug). */
export function usePixelActivity(): PixelActivityValue {
  const ctx = useContext(PixelActivityContext);
  if (!ctx) {
    throw new Error(
      "usePixelActivity must be used within a PixelActivityProvider",
    );
  }
  return ctx;
}

/** Non-throwing variant: null outside the provider, so the entry omits "View activity". */
export function usePixelActivityOptional(): PixelActivityValue | null {
  return useContext(PixelActivityContext);
}
