/**
 * For `<Button variant="outline">`: the outline and the text of a message, on the button's own surface.
 * Pass, Fail and "Start anyway" use it. The text keeps its color under the pointer, where the fill is the usual one.
 */
// Tailwind only finds whole class names, so none of them is put together from parts.
export const OUTLINE_BUTTON_COLORS = {
  success: "border-success-border text-success-text hover:text-success-text dark:border-success-border",
  warning: "border-warning-border text-warning-text hover:text-warning-text dark:border-warning-border",
  error: "border-error-border text-error-text hover:text-error-text dark:border-error-border",
} as const;
