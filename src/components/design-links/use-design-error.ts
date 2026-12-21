import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { DesignApiError } from "./api";

// Message keys under `designLinks.errors`, by API error code.
const ERROR_KEYS: Record<string, string> = {
  DESIGN_AUTH: "auth",
  DESIGN_NOT_FOUND: "notFound",
  DESIGN_UNSUPPORTED: "unsupported",
  DESIGN_EDITOR_NOT_OPEN: "editorNotOpen",
  DESIGN_TIMEOUT: "timeout",
  DESIGN_UPSTREAM: "upstream",
  FORBIDDEN: "forbidden",
};

export function useDesignErrorText() {
  const t = useTranslations("designLinks");
  return useCallback((error: unknown) => {
    const { code, message } = (error ?? {}) as DesignApiError;
    // Validation and conflict messages are written for the user.
    if ((code === "VALIDATION_ERROR" || code === "CONFLICT") && message) return message;
    return t(`errors.${(code && ERROR_KEYS[code]) || "generic"}`);
  }, [t]);
}
