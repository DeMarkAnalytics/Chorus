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

const HOST_SHOWN = 60;

/**
 * A link that leaves Chorus, with its host first, so its label cannot pass for another site. After
 * the label, the edge of a collapsed box could hide the host. No host is added when `url` has none.
 */
export function WithOutsideHost({ url, label, children }: { url: string | undefined; label: string; children: ReactNode }) {
  const host = hostOf(url);
  return (
    <>
      {host && !namesHost(label, host) && (
        <span className="font-normal text-muted-foreground" data-testid="outside-host">
          {/* The end of a host says whose it is. */}
          (<bdi>{host.length > HOST_SHOWN ? `…${host.slice(-HOST_SHOWN)}` : host}</bdi>){" "}
        </span>
      )}
      {/* Characters around the label must not turn it, nor the label the text around it. */}
      <bdi>{children}</bdi>
    </>
  );
}
