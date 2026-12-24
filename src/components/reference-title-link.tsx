"use client";

import { ExternalLink } from "lucide-react";
import { ChorusLink, useChorusHref } from "@/components/chorus-link";

const className = "flex min-w-0 items-center gap-1 text-sm font-medium text-primary hover:underline";

/** The title of a reference: a Chorus page opens in the same tab, any other address in a new one. */
export function ReferenceTitleLink({ url, title }: { url: string; title: string }) {
  const chorusHref = useChorusHref(url);
  const label = <span className="truncate">{title}</span>;
  if (chorusHref !== null) {
    return <ChorusLink href={chorusHref} title={title} className={className}>{label}</ChorusLink>;
  }
  return (
    <a href={url} target="_blank" rel="noopener noreferrer" title={title} className={className}>
      {label}
      <ExternalLink className="h-3 w-3 shrink-0" />
    </a>
  );
}
