"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { usePixelViewPreference } from "@/contexts/pixel-view-preference-context";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

/** Settings card for the per-user "Flat 2D view" switch of the Pixel View. */
export function PixelViewSettings() {
  const t = useTranslations("settings.pixelView");
  const { flat2d, loaded, loadFailed, saving, setFlat2d } = usePixelViewPreference();
  const [feedback, setFeedback] = useState<"saved" | "failed" | null>(null);
  const switchId = useId();

  return (
    <Card className="mb-8" aria-busy={!loaded || saving}>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <div className="flex items-center gap-3">
          <Switch
            id={switchId}
            checked={flat2d}
            disabled={!loaded || saving}
            aria-describedby={`${switchId}-hint`}
            onCheckedChange={async (next) => {
              setFeedback(null);
              setFeedback((await setFlat2d(next)) ? "saved" : "failed");
            }}
          />
          <Label htmlFor={switchId}>{t("label")}</Label>
        </div>
        <p id={`${switchId}-hint`} className="text-xs text-muted-foreground">{t("hint")}</p>
        <p role="status" aria-live="polite" className={feedback === "failed" || loadFailed ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>
          {loadFailed ? t("loadFailed") : !loaded ? t("loading") : feedback ? t(feedback) : null}
        </p>
      </CardContent>
    </Card>
  );
}
