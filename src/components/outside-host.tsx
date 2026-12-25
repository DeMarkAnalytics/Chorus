import type { ReactNode } from "react";

/** The host of an address, with its port; "" when it has none. Other scripts show as `xn--…`. */
export function hostOf(url: string | undefined): string {
  try {
    // `//host/path` has no scheme of its own but still leaves Chorus.
    return new URL(url?.startsWith("//") ? `https:${url}` : url ?? "").host;
  } catch {
    return "";
  }
}

const HOST_SHOWN = 60;

/**
 * A link that leaves Chorus, with its host first, so its label cannot pass for another site. After
 * the label, the edge of a collapsed box could hide the host. No host is added when `url` has none.
 */
export function WithOutsideHost({ url, children }: { url: string | undefined; children: ReactNode }) {
  const host = hostOf(url);
  return (
    <>
      {host && (
        <span className="font-normal text-muted-foreground" data-testid="outside-host">
          {/* The end of a host says whose it is. */}
          (<bdi>{host.length > HOST_SHOWN ? `…${host.slice(-HOST_SHOWN)}` : host}</bdi>){" "}
        </span>
      )}
      {/* `bdi`: characters around the label must not turn it. The renderer's link is a button, which would
          put the host beside the last line of its label. */}
      <bdi className="[&_[data-streamdown=link]]:align-top">{children}</bdi>
    </>
  );
}
