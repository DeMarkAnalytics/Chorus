// src/app/(dashboard)/projects/[uuid]/documents/page.tsx
// Server Component - UUID obtained from URL

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { FilePlus } from "lucide-react";
import logger from "@/lib/logger";
import { listDocuments } from "@/services/document.service";
import { canWriteDesign, hasDesignPermission } from "@/services/design-plugins/permissions";
import { countProjectDesigns, listProjectDesigns } from "@/services/design-plugins/project-designs.service";
import { requireProjectPageAccess } from "../access-guard";
import { CreateDocumentDialog } from "./create-document-dialog";
import { AnimatedEmptyState } from "@/components/animated-empty-state";
import { DocumentGrid } from "./document-grid";
import { docTypeConfig } from "./doc-type-config";
import { DocumentsPageTabs, type DocumentsPageTab } from "./documents-page-tabs";
import { ProjectDesignsList } from "./project-designs-list";

const log = logger.child({ module: "documents-page" });

/** A failed read of the designs never breaks the page: it is logged, and the tab shows no number or offers "Retry". */
async function designsOrNull<T>(read: Promise<T>, projectUuid: string): Promise<T | null> {
  try {
    return await read;
  } catch (error) {
    log.warn({ err: error, projectUuid }, "Could not read the project's designs for the Documents page");
    return null;
  }
}

interface PageProps {
  params: Promise<{ uuid: string }>;
  searchParams: Promise<{ type?: string; tab?: string }>;
}

export default async function DocumentsPage({ params, searchParams }: PageProps) {
  const { uuid: projectUuid } = await params;
  const { type: filter = "all", tab: tabParam } = await searchParams;
  const t = await getTranslations();

  // Access gate: unauthenticated → /login, no project access → 404
  const { auth, accessLevel } = await requireProjectPageAccess(projectUuid);

  // Without design read permission the page has no tabs and `?tab=` means nothing. An unknown tab opens Documents.
  const canReadDesigns = hasDesignPermission(auth, "read");
  const tab: DocumentsPageTab = canReadDesigns && tabParam === "designs" ? "designs" : "documents";

  // Each tab reads only what it draws, and the number for the other tab's label.
  const [{ documents: allDocuments, total: documentCount }, designs, designCount] = await Promise.all([
    listDocuments({
      companyUuid: auth.companyUuid,
      projectUuid,
      skip: 0,
      take: tab === "documents" ? 1000 : 0,
    }),
    tab === "designs" ? designsOrNull(listProjectDesigns(auth, projectUuid), projectUuid) : null,
    canReadDesigns && tab === "documents" ? designsOrNull(countProjectDesigns(auth, projectUuid), projectUuid) : null,
  ]);

  // Calculate count per type
  const typeCounts = allDocuments.reduce((acc, doc) => {
    acc[doc.type] = (acc[doc.type] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // Filter by selected type
  const filteredDocuments = filter === "all"
    ? allDocuments
    : allDocuments.filter((doc) => doc.type === filter);

  return (
    <div className="p-4 md:p-8">
      {/* Header */}
      {/* The subtitle wraps first. Only when the title itself and the button don't fit in one row does the button move under it, so a narrow phone never scrolls sideways. */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex-1">
          <h1 className="text-2xl font-semibold text-foreground">{t("documents.title")}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{t("documents.subtitle")}</p>
        </div>
        {/* Nothing is created on the Designs tab. */}
        {tab === "documents" && <CreateDocumentDialog projectUuid={projectUuid} />}
      </div>

      {canReadDesigns && (
        <div className="mb-4">
          <DocumentsPageTabs
            projectUuid={projectUuid}
            open={tab}
            label={t("documents.tabsLabel")}
            documents={{ name: t("documents.title"), count: documentCount }}
            designs={{ name: t("designLinks.title"), count: tab === "designs" ? designs?.total ?? null : designCount }}
          />
        </div>
      )}

      {tab === "designs" ? (
        <ProjectDesignsList projectUuid={projectUuid} designs={designs} canWrite={canWriteDesign(auth, accessLevel !== "viewer")} />
      ) : (
        <>
      {/* Filter Tabs */}
      <div className="mb-6 flex gap-2 overflow-x-auto border-b border-border pb-4">
        <Link href={`/projects/${projectUuid}/documents`}>
          <Button variant={filter === "all" ? "default" : "ghost"} size="sm">
            {t("documents.all")} ({allDocuments.length})
          </Button>
        </Link>
        {Object.entries(docTypeConfig).map(([type, config]) => {
          const count = typeCounts[type] || 0;
          if (count === 0) return null;
          return (
            <Link key={type} href={`/projects/${projectUuid}/documents?type=${type}`}>
              <Button variant={filter === type ? "default" : "ghost"} size="sm">
                {t(config.labelKey)} ({count})
              </Button>
            </Link>
          );
        })}
      </div>

      {/* Documents Grid */}
      {filteredDocuments.length === 0 ? (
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
      ) : (
        <DocumentGrid documents={filteredDocuments} projectUuid={projectUuid} />
      )}
        </>
      )}
    </div>
  );
}
