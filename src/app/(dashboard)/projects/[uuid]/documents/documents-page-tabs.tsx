// The two tabs of the Documents page. They are links, not the Radix `Tabs`: the open tab is part of the address and the
// server reads it, and a Radix tab opens as soon as the arrow keys focus it, which would load a page each time.

import Link from "next/link";
import { FileText, Palette, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export type DocumentsPageTab = "documents" | "designs";

/** The address of a tab. Documents is the page without `?tab=`, so the addresses of the type filter stay as they were. */
export function documentsTabHref(projectUuid: string, tab: DocumentsPageTab): string {
  const base = `/projects/${projectUuid}/documents`;
  return tab === "designs" ? `${base}?tab=designs` : base;
}

interface TabLabel {
  name: string;
  /** Null when the number can't be read: the tab then shows its name alone. */
  count: number | null;
}

interface DocumentsPageTabsProps {
  projectUuid: string;
  open: DocumentsPageTab;
  /** What the `nav` is called for a screen reader. */
  label: string;
  documents: TabLabel;
  designs: TabLabel;
}

const TABS: { tab: DocumentsPageTab; icon: LucideIcon }[] = [
  { tab: "documents", icon: FileText },
  { tab: "designs", icon: Palette },
];

// The look of `TabsList` and `TabsTrigger` (components/ui/tabs.tsx), with `aria-current` in the place of Radix's `data-state`.
const LIST_CLASS = "bg-muted text-muted-foreground flex h-9 w-full items-center justify-center rounded-lg p-[3px] sm:inline-flex sm:w-fit";
const TAB_CLASS = cn(
  "inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] sm:flex-none",
  "aria-[current=page]:bg-background aria-[current=page]:text-foreground aria-[current=page]:shadow-sm",
  "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-ring focus-visible:ring-[3px] focus-visible:outline-1",
  "[&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
);

export function DocumentsPageTabs({ projectUuid, open, label, documents, designs }: DocumentsPageTabsProps) {
  const labels = { documents, designs };
  return (
    <nav aria-label={label} className={LIST_CLASS} data-testid="documents-page-tabs">
      {TABS.map(({ tab, icon: Icon }) => (
        <Link key={tab} href={documentsTabHref(projectUuid, tab)} aria-current={tab === open ? "page" : undefined} className={TAB_CLASS}>
          <Icon aria-hidden />
          <span className="truncate">{labels[tab].name}</span>
          {labels[tab].count !== null && <span className="text-xs font-normal text-muted-foreground tabular-nums">{labels[tab].count}</span>}
        </Link>
      ))}
    </nav>
  );
}
