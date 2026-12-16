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
  fit?: "first-frame" | "page";
  pageIndex?: number;
  bg?: string; // "r,g,b" 0-1; the host applies the .fig canvas colour (not read by the renderer)
  view?: string; // "x,y,w,h" in design coordinates; overrides fit
  onMetrics?: (m: OpenPencilMetrics) => void;
  onError?: (e: unknown) => void;
}

// Read-only .pen/.fig viewer: @open-pencil/core's SkiaRenderer on a plain <canvas> (SYM spike).
export function OpenPencilCanvas({ src, fit = "first-frame", view, pageIndex = 0, bg, onMetrics, onError }: Props) {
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
        : await readPenDocument({
            name,
            data,
            readAsset: async (path: string) => {
              const r = await fetch(new URL(path, new URL(src, window.location.origin)).href);
              return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
            },
          });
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

      const page = graph.getPages()[pageIndex] ?? graph.getPages()[0];
      const kids = page.childIds.map((id) => graph.getNode(id)).filter((n) => !!n);
      const first = fit === "page" ? undefined : kids[0];
      const bx0 = fit === "page" ? Math.min(...kids.map((n) => n.x)) : (first?.x ?? 0);
      const by0 = fit === "page" ? Math.min(...kids.map((n) => n.y)) : (first?.y ?? 0);
      const bw0 = fit === "page" ? Math.max(...kids.map((n) => n.x + n.width)) - bx0 : first?.width;
      const bh0 = fit === "page" ? Math.max(...kids.map((n) => n.y + n.height)) - by0 : first?.height;
      const v = view?.split(",").map(Number);
      const [bx, by, bw, bh] = v?.length === 4 && v.every(Number.isFinite) ? v : [bx0, by0, bw0, bh0];
      const pad = v?.length === 4 || fit === "page" ? 0 : 24;
      const zoom = bw && bh ? Math.min((w - pad * 2) / bw, (h - pad * 2) / bh) : 1;
      renderer.showRulers = false;
      const c = bg?.split(",").map(Number);
      if (c?.length === 3 && c.every(Number.isFinite)) renderer.pageColor = { r: c[0], g: c[1], b: c[2], a: 1 };
      renderer.pageId = page.id;
      renderer.dpr = dpr;
      renderer.viewportWidth = w;
      renderer.viewportHeight = h;
      renderer.zoom = zoom;
      renderer.panX = pad - bx * zoom;
      renderer.panY = pad - by * zoom;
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
  }, [src, fit, view, pageIndex, bg, onMetrics, onError]);

  return <canvas ref={ref} className="h-full w-full rounded-md" />;
}
