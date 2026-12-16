"use client";

import { useEffect, useState } from "react";

type Active = { id: string; status: string; job: { status: string; progress: number; step: string | null } | null };

/** Shown on every screen while a render is queued or running. A push to GitHub restarts it. */
export function RenderBanner() {
  const [active, setActive] = useState<Active[]>([]);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const r = await fetch("/api/renders?active=1", { cache: "no-store" });
        if (r.ok && !stop) setActive((await r.json()).renders);
      } catch {}
      if (!stop) setTimeout(tick, 5000);
    };
    tick();
    return () => {
      stop = true;
    };
  }, []);
  if (active.length === 0) return null;
  const running = active.find((a) => a.job?.status === "running");
  return (
    <div className="border-b border-accent/30 bg-accent/15 text-sm text-accent">
      <div className="mx-auto max-w-5xl px-4 py-2">
        {running
          ? `Render in progress, ${running.job!.progress}% (${running.job!.step ?? "working"}). A push to GitHub will restart it.`
          : `${active.length} render${active.length > 1 ? "s" : ""} queued.`}
      </div>
    </div>
  );
}
