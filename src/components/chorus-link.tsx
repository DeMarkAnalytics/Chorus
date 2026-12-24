"use client";

import { useRef, useSyncExternalStore, type ComponentProps } from "react";
import Link from "next/link";
import { useOptionalAuth } from "@/contexts/auth-context";
import { useLinkGuard } from "@/contexts/unsent-text-context";
import { chorusPath, isAppPage } from "@/lib/chorus-link";

// Stands in for the browser address until hydration, so an absolute link starts as external.
const SERVER_URL = "http://chorus.invalid/";
const subscribe = () => () => {};
const browserUrl = () => window.location.href;
const serverUrl = () => SERVER_URL;

/** The address to give `ChorusLink` when `href` is a link to this Chorus server, otherwise null. */
export function useChorusHref(href: string | undefined): string | null {
  const currentUrl = useSyncExternalStore(subscribe, browserUrl, serverUrl);
  const publicOrigin = useOptionalAuth()?.publicOrigin;
  const path = chorusPath(href, { currentUrl, publicOrigin });
  // `#` and `?` links stay as written: the page query can change without a render here.
  return path !== null && /^\s*[#?]/.test(href!) ? href!.trim() : path;
}

type ChorusLinkProps = Omit<ComponentProps<"a">, "href" | "target" | "rel"> & { href: string };

/** A same-tab link to a Chorus address. Asks first when unsent text would be lost. */
export function ChorusLink({ href, onClick, ...props }: ChorusLinkProps) {
  const { hasUnsentText, beforeOpen } = useLinkGuard();
  const clicked = useRef<HTMLElement | null>(null);
  // BProgress reads this at click time, before the click can be cancelled. Its
  // `data-disable-progress` is read only when the link is first drawn.
  const progress = { "data-prevent-progress": hasUnsentText ? "true" : undefined };
  // Formatted text hands over a target="_blank" that Streamdown put there.
  const sameTab = { target: undefined, rel: undefined };

  if (!isAppPage(href)) {
    return (
      <a
        {...props}
        {...sameTab}
        // The browser shows its own progress here. A download would leave the bar running.
        data-prevent-progress="true"
        href={href}
        onClick={(event) => {
          onClick?.(event);
          if (event.defaultPrevented || event.button !== 0) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          if (!beforeOpen(href, event.currentTarget)) event.preventDefault();
        }}
      />
    );
  }
  return (
    <Link
      {...props}
      {...progress}
      {...sameTab}
      href={href}
      prefetch={false}
      onClick={(event) => {
        clicked.current = event.currentTarget;
        onClick?.(event);
      }}
      onNavigate={(event) => {
        if (!beforeOpen(href, clicked.current)) event.preventDefault();
      }}
    />
  );
}
