"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChorusLink, useChorusHref } from "@/components/chorus-link";
import { plainText, WithOutsideHost } from "@/components/outside-host";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { isKnownReferenceType, referenceTypeConfig } from "@/components/reference-type-config";
import type { CitationStore } from "@/lib/reference-citation-store";
import { safeReferenceUrl } from "@/lib/reference-citations";
import { cn } from "@/lib/utils";

export function ReferenceCitation({
  uuid,
  store,
  guardOutside = false,
  children,
}: {
  uuid: string;
  store: CitationStore;
  /** See `MarkdownContent`. */
  guardOutside?: boolean;
  children: ReactNode;
}) {
  const t = useTranslations();
  const anchor = useRef<HTMLAnchorElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    });
    if (anchor.current) observer.observe(anchor.current);
    return () => observer.disconnect();
  }, []);
  const subscribe = useCallback(
    (notify: () => void) => visible ? store.subscribe(uuid, notify) : () => {},
    [store, uuid, visible],
  );
  const snapshot = useCallback(() => store.snapshot(uuid), [store, uuid]);
  const state = useSyncExternalStore(subscribe, snapshot, store.serverSnapshot);
  const reference = state.status === "ready" ? state.reference : undefined;
  const href = reference ? safeReferenceUrl(reference.url) : undefined;
  const chorusHref = useChorusHref(href);
  const sameTab = chorusHref !== null;
  const focused = useRef(false);
  // The two kinds of link are different elements, so a change between them drops the focus.
  useLayoutEffect(() => {
    if (focused.current) anchor.current?.focus({ preventScroll: true });
  }, [sameTab]);
  const description = reference
    ? `${reference.title} — ${t(sameTab ? "references.citationOpenHere" : href ? "references.citationOpen" : "references.citationUnsafe")}`
    : t(`references.citation${state.status === "loading" ? "Loading" : state.status === "missing" ? "Missing" : "Error"}`);

  const link = {
    ref: anchor,
    role: "link",
    tabIndex: 0,
    "aria-disabled": !href,
    "aria-label": description,
    "data-citation-state": state.status,
    onMouseEnter: () => { setVisible(true); store.refresh(uuid); },
    onFocus: () => { focused.current = true; setVisible(true); store.refresh(uuid); },
    onBlur: () => { focused.current = false; },
    className: cn(
      "inline rounded-sm px-0.5 text-xs font-medium align-super focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      // Keep unavailable citations muted inside prose wrappers that color all anchors.
      href ? "text-primary hover:underline" : "text-muted-foreground aria-disabled:text-muted-foreground",
    ),
    children: <>[{children}]</>,
  };

  const citation = (
    <Tooltip>
      <TooltipTrigger asChild>
        {sameTab ? <ChorusLink {...link} href={chorusHref} /> : (
          <a
            {...link}
            href={href}
            target={href ? "_blank" : undefined}
            rel={href ? "noopener noreferrer" : undefined}
          />
        )}
      </TooltipTrigger>
      <TooltipContent
        sideOffset={4}
        className="max-w-[min(24rem,calc(100vw-2rem))] max-h-[var(--radix-tooltip-content-available-height)] overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
      >
        {reference ? (
          <span className="flex flex-col gap-1">
            <span className="font-semibold">{reference.title}</span>
            <span>
              {isKnownReferenceType(reference.type)
                ? t(referenceTypeConfig[reference.type].labelKey)
                : reference.type}
            </span>
            <span>{reference.url}</span>
            {reference.notes?.trim() && <span>{reference.notes}</span>}
            {!href && <span>{t("references.citationUnsafe")}</span>}
            {state.status === "ready" && state.refreshError && <span>{t("references.citationRefreshError")}</span>}
          </span>
        ) : description}
      </TooltipContent>
    </Tooltip>
  );
  return (
    <WithOutsideHost url={guardOutside && !sameTab ? href : undefined} label={plainText(children)}>
      {citation}
    </WithOutsideHost>
  );
}
