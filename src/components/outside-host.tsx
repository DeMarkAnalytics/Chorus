import { Children, type ReactNode } from "react";

/** The host of an address, with its port; "" when it has none. Other scripts show as `xn--…`. */
export function hostOf(url: string | undefined): string {
  try {
    // `//host/path` has no scheme of its own but still leaves Chorus.
    return new URL(url?.startsWith("//") ? `https:${url}` : url ?? "").host;
  } catch {
    return "";
  }
}

/** The text of a link's children, or "" when they are more than text. */
export function plainText(children: ReactNode): string {
  const parts = Children.toArray(children);
  return parts.every((part) => typeof part === "string") ? parts.join("") : "";
}

/** The label is the address itself, in characters that are drawn in the order they are written. */
function namesHost(label: string, host: string): boolean {
  const text = label.trim().replace(/^https?:\/\//i, "");
  return /^[\x21-\x7e]+$/.test(text) && text.startsWith(host) && /^(?:$|[/?#])/.test(text.slice(host.length));
}

interface OutsideHostProps {
  url: string | undefined;
  label: string;
  /** Goes before the label instead of after it. */
  before?: boolean;
}

/** The host beside a link that leaves Chorus, so its label cannot pass for another site. */
export function OutsideHost({ url, label, before = false }: OutsideHostProps) {
  const host = hostOf(url);
  if (!host || namesHost(label, host)) return null;
  return (
    <span className="font-normal text-muted-foreground" data-testid="outside-host">
      {before ? "(" : " ("}
      {/* Kept apart from the label, which can hold characters that turn the text around it. */}
      <bdi>{host}</bdi>
      {before ? ") " : ")"}
    </span>
  );
}

const SHORT_LABEL = 60;

/** A link in text that can be collapsed. A long label, or one with line breaks, would push the host out of view. */
export function WithOutsideHost({ url, label, children }: { url: string | undefined; label: string; children: ReactNode }) {
  const before = !label || label.length > SHORT_LABEL;
  return (
    <>
      {before && <OutsideHost url={url} label={label} before />}
      {children}
      {!before && <OutsideHost url={url} label={label} />}
    </>
  );
}
