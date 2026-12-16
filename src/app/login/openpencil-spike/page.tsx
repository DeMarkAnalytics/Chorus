"use client";

import { useCallback, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { OpenPencilCanvas, type OpenPencilMetrics } from "@/components/openpencil-canvas";

export default function OpenPencilSpikePage() {
  const [started, setStarted] = useState(false);
  const [metrics, setMetrics] = useState<OpenPencilMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onMetrics = useCallback((m: OpenPencilMetrics) => {
    setMetrics(m);
    (window as unknown as { __opSpike?: OpenPencilMetrics }).__opSpike = m;
  }, []);
  const onError = useCallback((e: unknown) => {
    setError(String(e instanceof Error ? e.stack : e));
    (window as unknown as { __opSpikeError?: string }).__opSpikeError = String(e);
  }, []);

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-4 p-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            OpenPencil canvas spike <Badge variant="secondary">throwaway</Badge>
          </CardTitle>
          <CardDescription>Renders docs/design.pen through @open-pencil/core (CanvasKit/WASM).</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!started && <Button onClick={() => setStarted(true)}>Load design.pen</Button>}
          <div className="relative h-[560px] w-full overflow-hidden rounded-md border">
            {started && <OpenPencilCanvas src="/openpencil-spike/design.pen" onMetrics={onMetrics} onError={onError} />}
            {started && !metrics && !error && <Skeleton className="absolute inset-0" />}
          </div>
          {error && <pre className="text-destructive text-xs whitespace-pre-wrap">{error}</pre>}
          {metrics && <pre data-testid="metrics" className="text-xs">{JSON.stringify(metrics, null, 2)}</pre>}
        </CardContent>
      </Card>
    </main>
  );
}
