import { Children, type ReactNode } from "react";

/** The host of an http(s) address, with its port; "" for any other. Other scripts show as `xn--…`. */
export function hostOf(url: string | undefined): string {
  try {
    const { protocol, host } = new URL(url ?? "");
    return protocol === "https:" || protocol === "http:" ? host : "";
  } catch {
    return "";
  }
}

/** The text of a link's children, or "" when they are more than text. */
export function plainText(children: ReactNode): string {
  const parts = Children.toArray(children);
  return parts.every((part) => typeof part === "string") ? parts.join("") : "";
}

/** The label is the address itself, so the host is already the first thing it says. */
function namesHost(label: string, host: string): boolean {
  const text = label.trim().replace(/^https?:\/\//i, "");
  return text.startsWith(host) && /^(?:$|[/?#])/.test(text.slice(host.length));
}

/** The host after a link that leaves Chorus, so its label cannot pass for another site. */
export function OutsideHost({ url, label }: { url: string | undefined; label: string }) {
  const host = hostOf(url);
  if (!host || namesHost(label, host)) return null;
  return (
    <span className="font-normal text-muted-foreground" data-testid="outside-host">
      {" ("}
      {/* Kept apart from the label, which can hold characters that turn the text around it. */}
      <bdi>{host}</bdi>
      {")"}
    </span>
  );
}
