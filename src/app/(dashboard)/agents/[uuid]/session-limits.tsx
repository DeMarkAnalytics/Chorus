"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { sessionLimits } from "./actions";

type Snapshot = NonNullable<Awaited<ReturnType<typeof sessionLimits>>>;
const fields = ["fiveHourSlowPercent", "fiveHourStopPercent", "weeklySlowPercent", "weeklyStopPercent"] as const;

export function SessionLimits({ uuid, initial, children }: { uuid: string; initial: Snapshot; children?: React.ReactNode }) {
  const t = useTranslations("sessionLimit");
  const [data, setData] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function submit(kind: "agent" | "company", form: FormData | null) {
    const [a, b, c, d] = fields.map(field => Number(form?.get(field)));
    if (form && (![a,b,c,d].every(n => Number.isInteger(n) && n >= 1 && n <= 100) || a >= b || c >= d)) {
      setMessage("invalid");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const next = await sessionLimits(uuid, form ? { kind, value: {
        unit: "percent", fiveHourSlowPercent: a, fiveHourStopPercent: b,
        weeklySlowPercent: c, weeklyStopPercent: d,
      } } : { kind: "clear" });
      if (next) setData(next);
      setMessage(next ? "saved" : "failed");
    } catch {
      setMessage("failed");
    } finally {
      setBusy(false);
    }
  }

  function card(kind: "agent" | "company", values: Snapshot["effective"]) {
    const override = values.source === "override";
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t(kind === "agent" ? "title" : "company")}</CardTitle>
          {kind === "agent" && <p className="text-sm text-muted-foreground">{t(values.source)}</p>}
        </CardHeader>
        <CardContent>
          <form key={JSON.stringify(values)} noValidate className="space-y-4"
            onSubmit={event => {
              event.preventDefault();
              if (data.editable && !busy) void submit(kind, new FormData(event.currentTarget));
            }}>
            <div className="grid grid-cols-2 gap-4">
              {fields.map(field => (
                <div key={field} className="space-y-2">
                  <Label htmlFor={kind + field}>{t(field)}</Label>
                  <Input id={kind + field} type="number" name={field} min={1} max={100}
                    required defaultValue={values[field]} readOnly={!data.editable || busy} />
                </div>
              ))}
            </div>
            {data.editable && <div className="flex gap-2">
              <Button disabled={busy} type="submit">{t("save")}</Button>
              {override && <Button disabled={busy} type="button" variant="outline"
                onClick={() => submit("agent", null)}>{t("clear")}</Button>}
            </div>}
          </form>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 p-6">
      <h1 className="text-2xl font-semibold">{data.name}</h1>
      {children}
      {card("agent", data.effective)}
      {data.company && card("company", data.company)}
      <p role="status" className="text-sm">{message && t(message)}</p>
    </div>
  );
}
