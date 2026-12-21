import { useTranslations } from "next-intl";
import { errorKey, isUserMessage, type DesignApiError } from "./api";

export function useDesignErrorText() {
  const t = useTranslations("designLinks");
  return (error: unknown) => {
    const failure = (error ?? {}) as DesignApiError;
    if (isUserMessage(failure)) return failure.message as string;
    return t(`errors.${errorKey(failure)}`);
  };
}
