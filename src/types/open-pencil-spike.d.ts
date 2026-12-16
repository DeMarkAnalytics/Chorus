declare module "@open-pencil-spike/pen-read" {
  type Graph = Parameters<InstanceType<typeof import("@open-pencil/core/canvas").SkiaRenderer>["render"]>[0];
  export function readPenDocument(input: { name?: string; data: Uint8Array; readAsset?: (path: string) => Promise<Uint8Array | null> }): Promise<Graph>;
}

declare module "@open-pencil-spike/fig-read" {
  type Graph = Parameters<InstanceType<typeof import("@open-pencil/core/canvas").SkiaRenderer>["render"]>[0];
  export function parseFigFile(buffer: ArrayBuffer): Promise<Graph>;
}
