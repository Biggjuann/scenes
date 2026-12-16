"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, Progress, ErrorText } from "@/components/ui";
import { fmtBytes, fmtDate, fmtLength } from "@/lib/format";

type Render = {
  id: string;
  lengthS: number;
  status: string;
  bytes: number | null;
  estimatedBytes: number | null;
  pinned: boolean;
  expiresAt: number | null;
  createdAt: number;
  assetId: string | null;
  tracklistAssetId: string | null;
  loopUrl: string | null;
  seamScore: number | null;
  job: { status: string; progress: number; step: string | null; error: string | null; attempts: number } | null;
};

export function RendersHome() {
  const [renders, setRenders] = useState<Render[] | null>(null);
  const [storage, setStorage] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/renders", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "couldn't load renders");
      setRenders(j.renders);
      setStorage(j.storageBytes);
      setError(null);
      return (j.renders as Render[]).some((x) => x.status === "queued" || x.status === "rendering");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  }, []);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const active = await load();
      if (!stop) timer = setTimeout(tick, active ? 2000 : 15000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [load]);

  async function pin(r: Render) {
    await fetch(`/api/renders/${r.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned: !r.pinned }),
    });
    load();
  }

  async function remove(r: Render) {
    const running = r.status === "queued" || r.status === "rendering";
    if (!confirm(running ? "Stop and delete this render?" : "Delete this render and its files?")) return;
    await fetch(`/api/renders/${r.id}`, { method: "DELETE" });
    load();
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Renders</h1>
        <Link href="/new">
          <Button>New video</Button>
        </Link>
      </div>
      <ErrorText>{error}</ErrorText>

      {renders && renders.length === 0 && (
        <Card className="text-sm text-muted">No renders yet. Start with New video.</Card>
      )}

      <div className="space-y-3">
        {renders?.map((r) => {
          const active = r.status === "queued" || r.status === "rendering";
          return (
            <Card key={r.id} className="flex flex-col gap-4 sm:flex-row">
              {r.loopUrl ? (
                <video
                  src={r.loopUrl}
                  muted
                  playsInline
                  preload="metadata"
                  className="aspect-video w-full rounded bg-black object-cover sm:w-48"
                />
              ) : (
                <div className="aspect-video w-full rounded bg-black sm:w-48" />
              )}
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="font-medium">{fmtLength(r.lengthS)}</span>
                  <span className="text-xs text-muted">{fmtDate(r.createdAt)}</span>
                  <StatusBadge r={r} />
                  {r.pinned && <span className="text-xs text-accent">Pinned</span>}
                </div>
                {active && r.job && (
                  <Progress
                    value={r.status === "queued" ? 0 : r.job.progress}
                    label={
                      r.status === "queued"
                        ? r.job.attempts > 0
                          ? `Restarting after an interruption (attempt ${r.job.attempts + 1} of 3)`
                          : "Waiting for the previous render to finish"
                        : `${r.job.progress}%, ${r.job.step ?? "working"}`
                    }
                  />
                )}
                {r.status === "error" && <ErrorText>{r.job?.error ?? "render failed"}</ErrorText>}
                <p className="text-xs text-muted">
                  {r.bytes ? fmtBytes(r.bytes) : `about ${fmtBytes(r.estimatedBytes)}`}
                  {r.status === "done" && !r.pinned && r.expiresAt ? ` · deleted ${fmtDate(r.expiresAt)}` : ""}
                </p>
                <div className="flex flex-wrap gap-2">
                  {r.status === "done" && (
                    <a href={`/api/renders/${r.id}/download`}>
                      <Button>Download MP4</Button>
                    </a>
                  )}
                  {r.tracklistAssetId && (
                    <a href={`/api/renders/${r.id}/download?file=tracklist`}>
                      <Button variant="secondary">Tracklist</Button>
                    </a>
                  )}
                  {r.status === "done" && (
                    <Button variant="secondary" onClick={() => pin(r)}>
                      {r.pinned ? "Unpin" : "Pin"}
                    </Button>
                  )}
                  <Button variant="danger" onClick={() => remove(r)}>
                    {active ? "Stop" : "Delete"}
                  </Button>
                </div>
              </div>
            </Card>
          );
        })}
      </div>

      <p className="text-xs text-muted">
        Storage used: {fmtBytes(storage)} ·{" "}
        <a className="underline" href="/api/health">
          health
        </a>
      </p>
    </div>
  );
}

function StatusBadge({ r }: { r: Render }) {
  const map: Record<string, string> = {
    queued: "text-muted",
    rendering: "text-accent",
    done: "text-emerald-400",
    error: "text-danger",
  };
  return <span className={`text-xs ${map[r.status] ?? "text-muted"}`}>{r.status}</span>;
}
