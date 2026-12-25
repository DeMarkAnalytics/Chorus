"use client";

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode,
} from "react";
import { useTranslations } from "next-intl";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useRouter } from "@/hooks/use-progress-router";
import { isAppPage } from "@/lib/chorus-link";

/** A window above the page (chat, hand-off dialog) that closes when one of its links opens a page. */
interface LinkWindow {
  close: () => void;
}

/** A panel that a link can point at while it is already open. */
interface OpenPanel {
  shows: (target: URL) => boolean;
  reopen: (target: URL) => void;
}

interface PendingLink {
  path: string;
  link: HTMLElement | null;
  leave: () => void;
}

interface UnsentTextStore {
  add: (window: LinkWindow | null) => () => void;
  windows: () => (LinkWindow | null)[];
  hasText: () => boolean;
  subscribe: (notify: () => void) => () => void;
  panels: Set<OpenPanel>;
}

const UnsentTextContext = createContext<{
  store: UnsentTextStore;
  ask: (pending: PendingLink) => void;
} | null>(null);
const LinkWindowContext = createContext<LinkWindow | null>(null);

function createUnsentTextStore(): UnsentTextStore {
  const boxes = new Map<symbol, LinkWindow | null>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    add(window) {
      const id = Symbol();
      boxes.set(id, window);
      notify();
      return () => {
        boxes.delete(id);
        notify();
      };
    },
    windows: () => [...boxes.values()],
    hasText: () => boxes.size > 0,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    panels: new Set(),
  };
}

export function UnsentTextProvider({ children }: { children: ReactNode }) {
  const t = useTranslations("unsentText");
  const router = useRouter();
  const [store] = useState(createUnsentTextStore);
  const [open, setOpen] = useState(false);
  const pending = useRef<PendingLink | null>(null);
  const ask = useCallback((next: PendingLink) => {
    pending.current = next;
    setOpen(true);
  }, []);
  const value = useMemo(() => ({ store, ask }), [store, ask]);

  const openLink = () => {
    const next = pending.current;
    pending.current = null;
    if (!next) return;
    next.leave();
    if (isAppPage(next.path)) router.push(next.path);
    else window.location.assign(next.path);
  };

  return (
    <UnsentTextContext.Provider value={value}>
      {children}
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent
          className="z-[120]"
          overlayClassName="z-[120]"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            pending.current?.link?.focus();
            pending.current = null;
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{t("title")}</AlertDialogTitle>
            <AlertDialogDescription>{t("description")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("stay")}</AlertDialogCancel>
            <AlertDialogAction onClick={openLink}>{t("openLink")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </UnsentTextContext.Provider>
  );
}

/** Wraps the content of a window above the page. `onLeave` closes it when one of its links opens a page. */
export function LinkWindowProvider({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  const latest = useRef(onLeave);
  useEffect(() => { latest.current = onLeave; }, [onLeave]);
  const value = useMemo<LinkWindow>(() => ({ close: () => latest.current() }), []);
  return <LinkWindowContext.Provider value={value}>{children}</LinkWindowContext.Provider>;
}

/** Registers a compose box while `value` holds more than spaces. */
export function useUnsentText(value: string): void {
  const store = useContext(UnsentTextContext)?.store;
  const window = useContext(LinkWindowContext);
  const unsent = value.trim() !== "";
  useEffect(() => (store && unsent ? store.add(window) : undefined), [store, unsent, window]);
}

/** Lets a Chorus link to the panel's own address open the panel fresh, and ask first when text would be lost. */
export function useReopenByLink(panel: OpenPanel): void {
  const store = useContext(UnsentTextContext)?.store;
  const latest = useRef(panel);
  useEffect(() => { latest.current = panel; });
  useEffect(() => {
    if (!store) return;
    const entry: OpenPanel = {
      shows: (target) => latest.current.shows(target),
      reopen: (target) => latest.current.reopen(target),
    };
    store.panels.add(entry);
    return () => { store.panels.delete(entry); };
  }, [store]);
}

const noSubscription = () => () => {};
const noText = () => false;

/**
 * For Chorus links. `beforeOpen` returns false when it asked the user instead, and otherwise
 * closes the window the link is in.
 */
export function useLinkGuard() {
  const unsent = useContext(UnsentTextContext);
  const linkWindow = useContext(LinkWindowContext);
  const hasUnsentText = useSyncExternalStore(
    unsent?.store.subscribe ?? noSubscription,
    unsent?.store.hasText ?? noText,
    noText,
  );
  const beforeOpen = (href: string, link: HTMLElement | null): boolean => {
    if (href.startsWith("#")) return true;
    const { pathname, search } = window.location;
    const target = new URL(href, window.location.href);
    const changesPage = target.pathname !== pathname || target.search !== search;
    const jumps = !changesPage && target.hash !== "";
    const reopened = jumps ? [] : [...(unsent?.store.panels ?? [])].filter((panel) => panel.shows(target));
    const leave = () => {
      linkWindow?.close();
      reopened.forEach((panel) => panel.reopen(target));
    };
    const windows = unsent?.store.windows() ?? [];
    // When the page stays as it is, only the text in the window that is about to close is lost.
    const losesText = changesPage || reopened.length > 0
      ? windows.length > 0
      : !!linkWindow && windows.includes(linkWindow);
    if (unsent && losesText) {
      unsent.ask({ path: target.pathname + target.search + target.hash, link, leave });
      return false;
    }
    leave();
    return true;
  };
  return { hasUnsentText, beforeOpen };
}
