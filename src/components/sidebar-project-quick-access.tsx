"use client";

// Pinned and recent projects in the sidebar (desktop and phone menu), shown only outside a project.
// Reads the shared ProjectQuickAccessProvider, so a change from any surface shows here at once.

import { useTranslations } from "next-intl";
import Link from "next/link";
import { Pin, MoreHorizontal, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProjectLockIndicator } from "@/components/project-lock-indicator";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useProjectQuickAccess,
  type QuickAccessProjectRef,
} from "@/contexts/project-quick-access-context";
import {
  getProjectInitials,
  getProjectIconColor,
  projectIconStyle,
} from "@/lib/project-colors";

/** Recent rows shown (the service already caps this; we slice defensively). */
const RECENT_LIMIT = 5;

interface SidebarProjectQuickAccessProps {
  mobile?: boolean;
}

function QuickAccessRow({
  project,
  pinnedRow,
  mobile,
  onPin,
  onUnpin,
  onRemove,
}: {
  project: QuickAccessProjectRef;
  /** True when this row is a pinned project (filled marker + direct unpin). */
  pinnedRow: boolean;
  mobile: boolean;
  onPin: (uuid: string) => void;
  onUnpin: (uuid: string) => void;
  onRemove: (uuid: string) => void;
}) {
  const t = useTranslations();
  const nameSize = mobile ? "text-[14px]" : "text-[13px]";
  // Sidebar-sized project icon — same hash color + initials as the /projects
  // list, but scaled down to fit the 220px sidebar row (20px desktop / 24px
  // mobile) vs. the list's 32-36px badge.
  const initials = getProjectInitials(project.name);
  const iconColor = getProjectIconColor(project.name);
  const iconSize = mobile
    ? "h-6 w-6 rounded-md text-[9px]"
    : "h-5 w-5 rounded text-[8px]";

  // The action control lives OUTSIDE the <Link> (sibling), so activating it
  // never navigates. Pinned rows keep a one-tap unpin button; recent rows get
  // a ⋯ overflow menu ({ Pin to sidebar, Remove from recent }).
  //
  // Reveal rules: mobile has no hover, so the trigger is always visible there;
  // on desktop it fades in on row hover / keyboard focus (matching the prior
  // pin button's affordance).
  const revealClass = mobile
    ? ""
    : "opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100";

  return (
    <div className="group relative flex items-center rounded-md transition-colors hover:bg-secondary">
      <Link
        href={`/projects/${project.uuid}/dashboard`}
        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 leading-tight"
      >
        <span
          className={`project-icon flex shrink-0 items-center justify-center font-bold ${iconSize}`}
          style={projectIconStyle(iconColor)}
          aria-hidden="true"
        >
          {initials}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-1">
            <span className={`truncate text-foreground ${nameSize}`}>
              {project.name}
            </span>
            <ProjectLockIndicator visibility={project.visibility} />
          </span>
          {project.groupName && (
            <span className="truncate text-[11px] text-muted-foreground">
              {project.groupName}
            </span>
          )}
        </span>
      </Link>

      {pinnedRow ? (
        <Button
          variant="ghost"
          size="icon"
          onClick={() => onUnpin(project.uuid)}
          aria-label={t("quickAccess.unpinProject", { name: project.name })}
          title={t("quickAccess.unpin")}
          className="mr-1 h-6 w-6 shrink-0 text-primary hover:text-primary"
        >
          <Pin className="h-3.5 w-3.5 fill-current" />
        </Button>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              aria-label={t("quickAccess.moreActions", { name: project.name })}
              className={`mr-1 h-6 w-6 shrink-0 text-muted-foreground hover:text-primary data-[state=open]:opacity-100 ${revealClass}`}
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[10rem]">
            <DropdownMenuItem onClick={() => onPin(project.uuid)}>
              <Pin className="h-4 w-4" />
              {t("quickAccess.pinToSidebar")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onRemove(project.uuid)}>
              <X className="h-4 w-4" />
              {t("quickAccess.removeFromRecent")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function SidebarProjectQuickAccess({
  mobile = false,
}: SidebarProjectQuickAccessProps) {
  const t = useTranslations();
  const { pinned, recent, pin, unpin, remove } = useProjectQuickAccess();

  const recentCapped = recent.slice(0, RECENT_LIMIT);
  const hasRows = pinned.length + recentCapped.length > 0;
  if (!hasRows) return null;

  const headerTextSize = mobile ? "text-[13px]" : "text-[11px]";

  return (
    <div className="flex flex-col gap-0.5 px-4">
      <div
        className={`px-2 pb-1 font-medium uppercase tracking-wider text-muted-foreground ${headerTextSize}`}
      >
        {t("quickAccess.title")}
      </div>

      <div className="flex flex-col gap-0.5">
        {pinned.map((project) => (
          <QuickAccessRow
            key={project.uuid}
            project={project}
            pinnedRow
            mobile={mobile}
            onPin={pin}
            onUnpin={unpin}
            onRemove={remove}
          />
        ))}
        {recentCapped.map((project) => (
          <QuickAccessRow
            key={project.uuid}
            project={project}
            pinnedRow={false}
            mobile={mobile}
            onPin={pin}
            onUnpin={unpin}
            onRemove={remove}
          />
        ))}
      </div>
    </div>
  );
}
