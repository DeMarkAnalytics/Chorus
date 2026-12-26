// The previews under the "Design" filter of the Documents page: every design linked in the project, grouped by its proposal or document.
// View only. The server read the list, so nothing here asks for it again and nothing contacts a design tool.

import Link from "next/link";
import { useTranslations } from "next-intl";
import { FileText, GitPullRequest, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { DesignLinkCard } from "@/components/design-links/design-link-card";
import type { ProjectDesignGroup } from "@/services/design-plugins/project-designs.service";
import { designGroupId } from "./design-group-anchor";
import { ScrollToDesignGroup } from "./scroll-to-design-group";

const GROUP_KIND: Record<ProjectDesignGroup["type"], { icon: LucideIcon; path: string }> = {
  proposal: { icon: GitPullRequest, path: "proposals" },
  document: { icon: FileText, path: "documents" },
};

const LINK_CLASS = "font-medium text-primary underline-offset-4 hover:underline";

interface ProjectDesignsListProps {
  projectUuid: string;
  groups: ProjectDesignGroup[];
  /** Design write permission and edit access to the project: only then does a design offer "Open in editor". */
  canWrite: boolean;
}

export function ProjectDesignsList({ projectUuid, groups, canWrite }: ProjectDesignsListProps) {
  const t = useTranslations("documents.designs");

  return (
    <div className="space-y-4">
      <ScrollToDesignGroup />
      {groups.map((group) => {
        const { icon: Icon, path } = GROUP_KIND[group.type];
        return (
          // A design card under another filter opens the page at this group.
          <Card key={`${group.type}:${group.uuid}`} id={designGroupId(group)} className="scroll-mt-4 gap-0 overflow-hidden border-border py-0" data-testid="design-group">
            <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3 sm:px-5 sm:py-4">
              <div className="flex min-w-0 items-start gap-3">
                <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <h2 className="min-w-0 text-sm">
                  <span className="block text-xs font-medium text-muted-foreground">{t(group.type)}</span>
                  <Link href={`/projects/${projectUuid}/${path}/${group.uuid}`} className={`${LINK_CLASS} wrap-anywhere`}>{group.title}</Link>
                </h2>
              </div>
              <Badge variant="secondary" className="shrink-0 text-[11px] font-normal text-muted-foreground">
                {t("designCount", { count: group.designs.length })}
              </Badge>
            </div>
            <ul className="space-y-5 px-4 py-4 sm:px-5">
              {group.designs.map(({ link, providerName, alsoOnDocument }) => (
                <DesignLinkCard
                  key={link.uuid}
                  viewOnly
                  link={link}
                  providerName={providerName}
                  canWrite={canWrite}
                  detail={alsoOnDocument && (
                    <p className="mt-1 flex items-start gap-1 text-xs text-muted-foreground" data-testid="also-on-document">
                      <FileText className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
                      <span className="min-w-0 wrap-anywhere">
                        {t.rich("alsoOnDocument", {
                          title: alsoOnDocument.title,
                          link: (chunks) => <Link href={`/projects/${projectUuid}/documents/${alsoOnDocument.uuid}`} className={LINK_CLASS}>{chunks}</Link>,
                        })}
                      </span>
                    </p>
                  )}
                />
              ))}
            </ul>
          </Card>
        );
      })}
    </div>
  );
}
