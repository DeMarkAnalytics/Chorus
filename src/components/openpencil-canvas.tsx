"use client";

import { useEffect, useRef } from "react";

export interface OpenPencilMetrics {
  importCoreMs: number;
  canvasKitInitMs: number;
  fetchDocMs: number;
  parseDocMs: number;
  fontsMs: number;
  firstRenderMs: number;
  totalToFirstRenderMs: number;
  docBytes: number;
  nodeCount: number;
  wasmTransferBytes: number | null;
}

interface Props {
  src: string;
  onMetrics?: (m: OpenPencilMetrics) => void;
  onError?: (e: unknown) => void;
}

// Read-only .pen/.fig viewer: @open-pencil/core's SkiaRenderer on a plain <canvas> (SYM spike).
export function OpenPencilCanvas({ src, onMetrics, onError }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;

    (async () => {
      const t0 = performance.now();
      const lap = () => performance.now();

      const [{ getCanvasKit, setCanvasKitLocator }, { SkiaRenderer }, { readPenDocument }, { parseFigFile }] =
        await Promise.all([
          import("@open-pencil/core/canvaskit"),
          import("@open-pencil/core/canvas"),
          import("@open-pencil-spike/pen-read"),
          import("@open-pencil-spike/fig-read"),
        ]);
      const t1 = lap();
      setCanvasKitLocator((file) => new URL(`/openpencil-spike/${file}`, window.location.origin).href);
      const ck = await getCanvasKit();
      const t2 = lap();
      if (cancelled) return;

      const res = await fetch(src);
      const data = new Uint8Array(await res.arrayBuffer());
      const t3 = lap();
      const name = src.split("/").pop() ?? "doc.pen";
      const graph = name.endsWith(".fig")
        ? await parseFigFile(data.buffer as ArrayBuffer)
        : await readPenDocument({ name, data });
      const t4 = lap();
      if (cancelled) return;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      const surface = ck.MakeWebGLCanvasSurface(canvas) ?? ck.MakeSWCanvasSurface(canvas);
      if (!surface) throw new Error("CanvasKit could not create a surface");
      const renderer = new SkiaRenderer(ck, surface);
      destroy = () => renderer.destroy();
      await renderer.loadFonts();
      const t5 = lap();
      if (cancelled) return;

      const page = graph.getPages()[0];
      const first = graph.getNode(page.childIds[0]);
      const pad = 24;
      const zoom = first ? Math.min((w - pad * 2) / first.width, (h - pad * 2) / first.height) : 1;
      renderer.pageId = page.id;
      renderer.dpr = dpr;
      renderer.viewportWidth = w;
      renderer.viewportHeight = h;
      renderer.zoom = zoom;
      renderer.panX = pad - (first?.x ?? 0) * zoom;
      renderer.panY = pad - (first?.y ?? 0) * zoom;
      renderer.render(graph, new Set(), { playing: true });
      surface.flush();
      const t6 = lap();

      let nodeCount = 0;
      for (const _ of graph.getAllNodes()) nodeCount++;
      const wasm = performance
        .getEntriesByType("resource")
        .find((e) => e.name.endsWith("canvaskit.wasm")) as PerformanceResourceTiming | undefined;
      onMetrics?.({
        importCoreMs: t1 - t0,
        canvasKitInitMs: t2 - t1,
        fetchDocMs: t3 - t2,
        parseDocMs: t4 - t3,
        fontsMs: t5 - t4,
        firstRenderMs: t6 - t5,
        totalToFirstRenderMs: t6 - t0,
        docBytes: data.byteLength,
        nodeCount,
        wasmTransferBytes: wasm ? wasm.transferSize : null,
      });
    })().catch((e) => onError?.(e));

    return () => {
      cancelled = true;
      destroy?.();
    };
  }, [src, onMetrics, onError]);

  return <canvas ref={ref} className="h-full w-full rounded-md" />;
}
