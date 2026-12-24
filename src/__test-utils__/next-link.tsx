import type { ComponentProps } from "react";
import { vi } from "vitest";

/** Navigations that reached the app router through a link. */
export const linkPush = vi.fn<(href: string) => void>();

type LinkProps = ComponentProps<"a"> & {
  href: string;
  prefetch?: boolean;
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

/**
 * Stands in for next/link, which cannot navigate without a mounted app router. Same order as
 * next/link 15.5: onClick, browser default for modified clicks, onNavigate, navigation.
 */
export default function NextLink({ href, onClick, onNavigate, prefetch, ...props }: LinkProps) {
  return (
    <a
      {...props}
      href={href}
      data-prefetch={String(prefetch)}
      onClick={(event) => {
        onClick?.(event);
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        let cancelled = false;
        onNavigate?.({ preventDefault: () => { cancelled = true; } });
        if (!cancelled) linkPush(href);
      }}
    />
  );
}
