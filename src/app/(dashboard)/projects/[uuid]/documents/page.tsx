// src/app/(dashboard)/projects/[uuid]/documents/page.tsx
// Server Component - UUID obtained from URL

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { CircleAlert, FilePlus, Info } from "lucide-react";
import logger from "@/lib/logger";
import { listDocuments } from "@/services/document.service";
import { canWriteDesign, hasDesignPermission } from "@/services/design-plugins/permissions";
import { listProjectDesigns, listProjectDesignSources, PROJECT_DESIGNS_LIMIT } from "@/services/design-plugins/project-designs.service";
import { requireProjectPageAccess } from "../access-guard";
import { CreateDocumentDialog } from "./create-document-dialog";
import { AnimatedEmptyState } from "@/components/animated-empty-state";
import { DocumentGrid, type DesignsEntry } from "./document-grid";
import { docTypeConfig } from "./doc-type-config";
import { ProjectDesignsList } from "./project-designs-list";
import { ReloadDesignsButton } from "./reload-designs-button";

const log = logger.child({ module: "documents-page" });

interface PageProps {
  params: Promise<{ uuid: string }>;
  searchParams: Promise<{ type?: string }>;
}

// What a card of the grid is sorted by: the last update of a document, the newest link of a design card.
const cardTime = (card: { updatedAt: string | Date } | DesignsEntry) => new Date("newestAt" in card ? card.newestAt : card.updatedAt).getTime();

export default async function DocumentsPage({ params, searchParams }: PageProps) {
  const { uuid: projectUuid } = await params;
  const { type: filter = "all" } = await searchParams;
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth, accessLevel } = await requireProjectPageAccess(projectUuid);

  // Linked designs are a document type on this page: one card per proposal or document under "All", the previews under "Design".
  // Without design read permission the page reads none, and it is the page it was before.
  const canReadDesigns = hasDesignPermission(auth, "read");
  // A failed read of the designs never breaks the page: it is logged, the documents still show, and the page offers "Retry".
  const unread = (error: unknown) => {
    log.warn({ err: error, projectUuid }, "Could not read the project's designs for the Documents page");
    return null;
  };
  // Get all Documents, and the designs in the form the chosen filter draws. Both forms carry the number of designs for the filter row.
  const [{ documents: allDocuments }, designs, designSources] = await Promise.all([
    listDocuments({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: 1000,
    }),
    canReadDesigns && filter === "design" ? listProjectDesigns(auth, projectUuid).catch(unread) : null,
    canReadDesigns && filter !== "design" ? listProjectDesignSources(auth, projectUuid).catch(unread) : null,
  ]);
  const designsRead = designs ?? designSources;
  const designsUnread = canReadDesigns && !designsRead;
  const designCount = designsRead?.total ?? 0;

  // Calculate count per type
  const typeCounts = allDocuments.reduce((acc, doc) => {
    acc[doc.type] = (acc[doc.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);
  typeCounts.design = (typeCounts.design || 0) + designCount;

  // Filter by selected type
  const filteredDocuments = filter === "all"
    ? allDocuments
    : allDocuments.filter((doc) => doc.type === filter);

  // Under "All", each proposal or document with designs has one card among the documents, newest first:
  // a document by its last update, a design card by its newest link.
  const designCards: DesignsEntry[] = filter === "all" ? (designSources?.sources ?? []).map((source) => ({ ...source, kind: "designs" })) : [];
  const cards = [...filteredDocuments, ...designCards];
  if (designCards.length) cards.sort((a, b) => cardTime(b) - cardTime(a));
  const designGroups = designs?.groups ?? [];
  // The two lines about the designs show where designs show.
  const showsDesigns = filter === "all" || filter === "design";

  // Without a number when the designs could not be read: the number would be wrong.
  const filterLabel = (name: string, count: number, counted: boolean) => (counted ? `${name} (${count})` : name);

  return (
    <div className="p-4 md:p-8">
      {/* Header */}
      {/* The subtitle wraps first. Only when the title itself and the button don't fit in one row does the button move under it, so a narrow phone never scrolls sideways. */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex-1">
          <h1 className="text-2xl font-semibold text-foreground">{t("documents.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("documents.subtitle")}</p>
        </div>
        <CreateDocumentDialog projectUuid={projectUuid} />
      </div>

      {/* Filter Tabs */}
      <div className="mb-6 flex gap-2 overflow-x-auto border-b border-border pb-4">
        {/* Each filter is one link, so the Tab key stops on it once. */}
        <Button asChild variant={filter === "all" ? "default" : "ghost"} size="sm">
          <Link href={`/projects/${projectUuid}/documents`} aria-current={filter === "all" ? "page" : undefined}>
            {filterLabel(t("documents.all"), allDocuments.length + designCount, !designsUnread)}
          </Link>
        </Button>
        {Object.entries(docTypeConfig).map(([type, config]) => {
          const count = typeCounts[type] || 0;
          // "Design" stays when the designs could not be read: the page can't know that there are none.
          const uncounted = type === "design" && designsUnread;
          if (count === 0 && !uncounted) return null;
          return (
            <Button key={type} asChild variant={filter === type ? "default" : "ghost"} size="sm">
              <Link href={`/projects/${projectUuid}/documents?type=${type}`} aria-current={filter === type ? "page" : undefined}>
                {filterLabel(t(config.labelKey), count, !uncounted)}
              </Link>
            </Button>
          );
        })}
      </div>

      {showsDesigns && designsUnread && (
        <Card className="mb-4 flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 border-border px-4 py-2.5 shadow-none" role="status" data-testid="designs-load-failed">
          <p className="flex items-start gap-2 text-sm text-foreground">
            <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
            {t("documents.designs.loadFailed")}
          </p>
          <ReloadDesignsButton />
        </Card>
      )}
      {showsDesigns && designsRead?.newestOnly && (
        <p className="mb-4 flex items-start gap-2 text-sm text-muted-foreground" data-testid="designs-newest-only">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {t("documents.designs.showingNewest", { shown: PROJECT_DESIGNS_LIMIT, total: designsRead.total })}
        </p>
      )}

      {/* Documents Grid */}
      {cards.length === 0 && designGroups.length === 0 ? (
        // Not when the designs could not be read under a filter that shows them: the page can't know that there is nothing.
        !(showsDesigns && designsUnread) && (
          <AnimatedEmptyState>
            <Card className="flex flex-col items-center justify-center p-12 text-center border-border">
              <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-[#E8F5E9] dark:bg-[#14281a]">
                <FilePlus className="h-8 w-8 text-[#5A9E6F] dark:text-[#6FD19A]" />
              </div>
              <h3 className="mb-2 text-lg font-medium text-foreground">{t("documents.noDocuments")}</h3>
              <p className="mb-6 max-w-sm text-sm text-muted-foreground">{t("documents.noDocumentsDesc")}</p>
              <CreateDocumentDialog projectUuid={projectUuid} />
            </Card>
          </AnimatedEmptyState>
        )
      ) : (
        // Under "Design": the written documents of that type first, then the previews.
        <div className="space-y-4">
          {cards.length > 0 && <DocumentGrid documents={cards} projectUuid={projectUuid} />}
          {designGroups.length > 0 && (
            <ProjectDesignsList projectUuid={projectUuid} groups={designGroups} canWrite={canWriteDesign(auth, accessLevel !== "viewer")} />
          )}
        </div>
      )}
    </div>
  );
}
