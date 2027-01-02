import { BookMarked, BookOpen, ClipboardList, DraftingCompass, File, FileEdit, FileText, Palette, Scale, type LucideIcon } from "lucide-react";

/** The types of a document, in the order of the filter row. */
export const docTypeConfig: Record<string, { labelKey: string; icon: LucideIcon }> = {
  prd: { labelKey: "documents.typePrd", icon: ClipboardList },
  tech_design: { labelKey: "documents.typeTechDesign", icon: DraftingCompass },
  adr: { labelKey: "documents.typeAdr", icon: Scale },
  spec: { labelKey: "documents.typeSpec", icon: FileEdit },
  guide: { labelKey: "documents.typeGuide", icon: BookMarked },
  design: { labelKey: "documents.typeDesign", icon: Palette },
  note: { labelKey: "documents.typeNote", icon: BookOpen },
  report: { labelKey: "documents.typeReport", icon: FileText },
  other: { labelKey: "documents.typeOther", icon: File },
};

/** A type that the list does not know is shown as "Other". */
export const docType = (type: string) => (Object.hasOwn(docTypeConfig, type) ? docTypeConfig[type] : docTypeConfig.other);
