"use client";

// Read-only references of an idea-tracker row. IdeaCard fetches them; editing lives in ReferencesSection.

import { useTranslations } from "next-intl";
import { Link as LinkIcon, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  referenceTypeConfig as typeConfig,
  isKnownReferenceType as isKnownType,
} from "@/components/reference-type-config";
import { TYPE_TAG } from "@/lib/type-tag";
import { ReferenceNotes } from "@/components/reference-notes";
import { ReferenceTitleLink } from "@/components/reference-title-link";
import type { ReferenceArtifactResponse } from "@/services/reference-artifact.service";

interface IdeaReferencesContentProps {
  references: ReferenceArtifactResponse[];
  isLoading: boolean;
}

export function IdeaReferencesContent({
  references,
  isLoading,
}: IdeaReferencesContentProps) {
  const t = useTranslations();

  return (
    <div className="space-y-2">
      {isLoading ? (
        <p className="flex items-center gap-1.5 text-xs italic text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          {t("references.loading")}
        </p>
      ) : references.length === 0 ? (
        <p className="text-xs italic text-muted-foreground">
          {t("references.empty")}
        </p>
      ) : (
        references.map((ref) => {
          const cfg = isKnownType(ref.type) ? typeConfig[ref.type] : null;
          const TypeIcon = cfg?.icon ?? LinkIcon;
          return (
            <div
              key={ref.uuid}
              className="rounded-lg border border-border bg-background p-2.5"
            >
              <div className="mb-1 flex items-center gap-2">
                <Badge
                  className={`gap-1 border-0 text-[10px] font-medium ${
                    cfg?.badgeClass ?? TYPE_TAG
                  }`}
                >
                  <TypeIcon className="h-3 w-3" />
                  {cfg ? t(cfg.labelKey) : ref.type}
                </Badge>
              </div>
              <ReferenceTitleLink url={ref.url} title={ref.title} />
              <ReferenceNotes notes={ref.notes} />
            </div>
          );
        })
      )}
    </div>
  );
}
