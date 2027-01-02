import { Badge } from "@/components/ui/badge";
import { TYPE_TAG } from "@/lib/type-tag";
import { docType } from "../../documents/doc-type-config";

/** The type of a document: the gray tag with square corners and the icon of the type, as in the documents list. */
export function DocTypeTag({ type, label }: { type: string; label: string }) {
  const Icon = docType(type).icon;
  return (
    <Badge className={`shrink-0 text-[10px] ${TYPE_TAG}`}>
      <Icon aria-hidden />
      {label}
    </Badge>
  );
}
