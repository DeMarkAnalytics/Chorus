"use client";

import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FileText } from "lucide-react";
import { useTranslations } from "next-intl";
import { PresenceIndicator } from "@/components/ui/presence-indicator";
import { ExportDropdown } from "@/components/export-dropdown";
import { formatDateTime } from "@/lib/format-date";
import { docTypeConfig } from "./doc-type-config";
import { QuestionsPendingBadge } from "@/components/questions-pending-badge";
import { useOpenQuestionTargets } from "@/hooks/use-open-question-targets";
import type { ProjectDesignSource } from "@/services/design-plugins/project-designs.service";
import { designGroupHref } from "./design-group-anchor";

interface DocumentEntry {
  kind?: undefined;
  uuid: string;
  title: string;
  type: string;
  version: number;
  updatedAt: string | Date;
}

/** A proposal or a document with designs: one card for all of them, which opens its group under the "Design" filter. */
export type DesignsEntry = ProjectDesignSource & { kind: "designs" };

interface DocumentGridProps {
  documents: Array<DocumentEntry | DesignsEntry>;
  projectUuid: string;
}

// The line under a card's title. Document cards and design cards share it, so they read as one set.
const META_CLASS = "mt-1 text-xs text-muted-foreground";

// It has what a document card has in the same places, without a presence marker, a version, an export button or an open-question badge.
function DesignsCard({ entry, projectUuid }: { entry: DesignsEntry; projectUuid: string }) {
  const t = useTranslations();
  const { icon: Icon, color, labelKey } = docTypeConfig.design;
  return (
    // The grid stretches its cells to the height of their row. This cell takes that, and the card keeps its own height, as document cards do.
    <div>
      {/* The whole card is one link, so the focus ring goes around the card. */}
      <Link
        href={designGroupHref(projectUuid, entry)}
        className="group block rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        data-testid="designs-card"
      >
        <Card className="flex flex-col border-border transition-all group-hover:border-primary group-hover:shadow-md group-focus-visible:border-ring">
          <div className="p-5 pb-0">
            <div className="mb-3 flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary">
                <Icon className="h-5 w-5 text-muted-foreground" aria-hidden />
              </div>
              <div className="min-w-0 flex-1">
                <span className="mb-0.5 block text-xs font-medium text-muted-foreground">{t(`documents.designs.${entry.type}`)}</span>
                <h3 className="font-medium text-foreground leading-snug group-hover:text-primary line-clamp-2 wrap-anywhere">{entry.title}</h3>
                <p className={META_CLASS}>
                  {t("documents.designs.designCount", { count: entry.count })} · {t("documents.designs.added", { date: formatDateTime(entry.newestAt) })}
                </p>
              </div>
            </div>
          </div>
          <div className="border-t border-secondary px-5 py-2.5">
            {/* As tall as the export button of a document card. That button sits on a text line there, which makes its row about 3px taller than this one. */}
            <div className="flex min-h-6 items-center">
              <Badge className={`text-[11px] ${color}`}>{t(labelKey)}</Badge>
            </div>
          </div>
        </Card>
      </Link>
    </div>
  );
}

export function DocumentGrid({ documents, projectUuid }: DocumentGridProps) {
  const t = useTranslations();
  const openQuestionDocuments = useOpenQuestionTargets(projectUuid, "document");

  return (
    // One column that is as wide as the page, not as wide as its longest word: a long title without spaces wraps instead of making a phone scroll sideways.
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {documents.map((doc) => {
        if (doc.kind === "designs") return <DesignsCard key={`designs:${doc.type}:${doc.uuid}`} entry={doc} projectUuid={projectUuid} />;
        const typeConf = docTypeConfig[doc.type];
        const Icon = typeConf?.icon || FileText;
        return (
          <PresenceIndicator key={doc.uuid} entityType="document" entityUuid={doc.uuid}>
            <Card className="group relative flex flex-col border-border transition-all hover:border-primary hover:shadow-md">
              <Link
                href={`/projects/${projectUuid}/documents/${doc.uuid}`}
                className="flex flex-1 flex-col p-5 pb-0"
              >
                <div className="mb-3 flex items-start gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary">
                    <Icon className="h-5 w-5 text-muted-foreground" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-medium text-foreground leading-snug group-hover:text-primary line-clamp-2 wrap-anywhere">
                      {doc.title}
                    </h3>
                    <div className={`${META_CLASS} flex items-center gap-2`}>
                      <span>v{doc.version}</span>
                      <span>·</span>
                      <span>{t("documents.updated", { date: formatDateTime(doc.updatedAt) })}</span>
                    </div>
                  </div>
                </div>
              </Link>
              <div className="flex items-center justify-between border-t border-secondary px-5 py-2.5">
                <div className="flex items-center gap-1.5">
                  <Badge className={`text-[11px] ${typeConf?.color || ""}`}>
                    {t(typeConf?.labelKey || "documents.typeOther")}
                  </Badge>
                  {openQuestionDocuments.has(doc.uuid) && <QuestionsPendingBadge />}
                </div>
                <div
                  onClick={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  <ExportDropdown documentUuid={doc.uuid} variant="compact" />
                </div>
              </div>
            </Card>
          </PresenceIndicator>
        );
      })}
    </div>
  );
}
