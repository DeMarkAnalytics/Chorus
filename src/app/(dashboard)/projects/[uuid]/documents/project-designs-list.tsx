// The Designs tab of the Documents page: every design linked in the project, grouped by its proposal or document.
// View only. The server read the list, so nothing here asks for it again and nothing contacts a design tool.

import Link from "next/link";
import { useTranslations } from "next-intl";
import { CircleAlert, FileText, GitPullRequest, Info, Palette, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { DesignLinkCard } from "@/components/design-links/design-link-card";
import type { ProjectDesignGroup, ProjectDesigns } from "@/services/design-plugins/project-designs.service";
import { ReloadDesignsButton } from "./reload-designs-button";

const GROUP_KIND: Record<ProjectDesignGroup["type"], { icon: LucideIcon; path: string }> = {
  proposal: { icon: GitPullRequest, path: "proposals" },
  document: { icon: FileText, path: "documents" },
};

const LINK_CLASS = "font-medium text-primary underline-offset-4 hover:underline";

function TabMessage({ icon: Icon, title, children, testId }: { icon: LucideIcon; title: string; children?: React.ReactNode; testId: string }) {
  return (
    <Card className="flex flex-col items-center justify-center gap-0 border-border p-8 text-center sm:p-12" data-testid={testId}>
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-secondary">
        <Icon className="h-6 w-6 text-foreground" aria-hidden />
      </div>
      <h2 className="text-base font-medium text-foreground">{title}</h2>
      {children}
    </Card>
  );
}

interface ProjectDesignsListProps {
  projectUuid: string;
  /** Null when the designs could not be read. */
  designs: ProjectDesigns | null;
  /** Design write permission and edit access to the project: only then does a design offer "Open in editor". */
  canWrite: boolean;
}

export function ProjectDesignsList({ projectUuid, designs, canWrite }: ProjectDesignsListProps) {
  const t = useTranslations("documents.designsTab");
  const tLinks = useTranslations("designLinks");

  if (!designs) {
    return (
      <TabMessage icon={CircleAlert} title={t("loadFailed")} testId="designs-load-failed">
        <div className="mt-4"><ReloadDesignsButton /></div>
      </TabMessage>
    );
  }
  // Also when every link read lost its proposal or document: there is nothing to list.
  if (designs.groups.length === 0) {
    return (
      <TabMessage icon={Palette} title={tLinks("emptyReadOnly")} testId="designs-empty">
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">{t("emptyDesc")}</p>
      </TabMessage>
    );
  }

  return (
    <div className="space-y-4">
      {designs.newestOnly && (
        <p className="flex items-start gap-2 text-sm text-muted-foreground" data-testid="designs-newest-only">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {t("showingNewest", { shown: designs.groups.reduce((sum, group) => sum + group.designs.length, 0), total: designs.total })}
        </p>
      )}
      {designs.groups.map((group) => {
        const { icon: Icon, path } = GROUP_KIND[group.type];
        return (
          <Card key={`${group.type}:${group.uuid}`} className="gap-0 overflow-hidden border-border py-0" data-testid="design-group">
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
