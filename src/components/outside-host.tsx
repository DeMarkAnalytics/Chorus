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
  // One box that no line break or text direction can split. `align-top`: the renderer's link is a
  // button, whose baseline is its last line, and an image can make the line tall.
  return (
    <bdi dir="ltr" className="inline-block max-w-full align-top [&_[data-streamdown=link]]:align-top">
      {host && (
        <span className="align-top font-normal text-muted-foreground" data-testid="outside-host">
          {/* The end of a host says whose it is. */}
          (<bdi>{host.length > HOST_SHOWN ? `…${host.slice(-HOST_SHOWN)}` : host}</bdi>){" "}
        </span>
      )}
      <bdi>{children}</bdi>
    </bdi>
  );
}
