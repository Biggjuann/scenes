"use client";

import clsx from "clsx";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, Card, ErrorText, Progress } from "@/components/ui";
import { LENGTH_CHOICES, fmtBytes, fmtLength, fmtSeconds } from "@/lib/format";

type Asset = { id: string; url: string | null; durationS: number | null; width: number | null; height: number | null; fps: number | null; bytes: number | null };
type Clip = { id: string; position: number; source: "generated" | "upload"; asset: Asset | null };
type Job = { status: string; progress: number; step: string | null; error: string | null };
type Loop = {
  id: string;
  clipIds: string[];
  crossfadeS: number;
  durationS: number | null;
  seamScore: number | null;
  accepted: boolean;
  url: string | null;
  seamUrl: string | null;
  bytes: number | null;
  job: Job | null;
  createdAt: number;
};
type SceneState = { scene: { id: string; status: string }; clips: Clip[]; loops: Loop[] };

const TABS = ["Scene", "Loop", "Music", "Render"] as const;
type Tab = (typeof TABS)[number];
const SEAM_FLAG_BELOW = 0.85;

export function SceneEditor({ id }: { id: string }) {
  const [state, setState] = useState<SceneState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);

  const load = useCallback(async () => {
    const r = await fetch(`/api/scenes/${id}`, { cache: "no-store" });
    const j = await r.json();
    if (!r.ok) {
      setError(j.error ?? "couldn't load this scene");
      return null;
    }
    setState(j);
    return j as SceneState;
  }, [id]);

  // Poll while a loop is building.
  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const s = await load();
      const busy = s?.loops.some((l) => l.job && (l.job.status === "queued" || l.job.status === "running"));
      if (!stop) timer = setTimeout(tick, busy ? 1500 : 10000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [load]);

  // Open on the furthest step reached, once.
  useEffect(() => {
    if (!state || tab) return;
    const accepted = state.loops.find((l) => l.accepted);
    setTab(accepted ? "Music" : state.clips.length ? "Loop" : "Scene");
  }, [state, tab]);

  if (error) return <ErrorText>{error}</ErrorText>;
  if (!state || !tab) return <p className="text-sm text-muted">Loading…</p>;

  const accepted = state.loops.find((l) => l.accepted) ?? null;
  const enabled: Record<Tab, boolean> = {
    Scene: true,
    Loop: state.clips.length > 0,
    Music: !!accepted,
    Render: !!accepted,
  };

  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">New video</h1>
      <div className="flex gap-1 overflow-x-auto rounded-lg border border-border bg-panel p-1">
        {TABS.map((t, i) => (
          <button
            key={t}
            disabled={!enabled[t]}
            onClick={() => setTab(t)}
            className={clsx(
              "min-h-[40px] flex-1 whitespace-nowrap rounded-md px-3 text-sm",
              tab === t ? "bg-accent text-black" : "text-muted hover:text-text",
              !enabled[t] && "opacity-40",
            )}
          >
            {i + 1}. {t}
          </button>
        ))}
      </div>

      {tab === "Scene" && <SceneTab id={id} state={state} onDone={async () => (await load(), setTab("Loop"))} />}
      {tab === "Loop" && <LoopTab id={id} state={state} reload={load} onAccepted={() => setTab("Music")} />}
      {tab === "Music" && <MusicTab onNext={() => setTab("Render")} />}
      {tab === "Render" && accepted && <RenderTab loop={accepted} />}
    </div>
  );
}

/* ── 1. Scene ─────────────────────────────────────────────────────────── */

function SceneTab({ id, state, onDone }: { id: string; state: SceneState; onDone: () => void }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = [...state.clips].reverse().find((c) => c.source === "upload");

  function upload(file: File) {
    setError(null);
    if (file.size > 500 * 1024 * 1024) return setError("Uploads are capped at 500 MB.");
    // XHR rather than fetch, for upload progress. The body is the raw file so
    // the server can stream it without buffering.
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/upload/scenes/${id}/clips`);
    xhr.setRequestHeader("Content-Type", file.type || "video/mp4");
    xhr.setRequestHeader("X-Filename", encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && setProgress((e.loaded / e.total) * 100);
    xhr.onload = () => {
      setProgress(null);
      let body: { error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) onDone();
      else setError(body.error ?? `upload failed (${xhr.status})`);
    };
    xhr.onerror = () => {
      setProgress(null);
      setError("upload failed: network error");
    };
    setProgress(0);
    xhr.send(file);
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <h2 className="font-medium">Upload an MP4</h2>
        <p className="text-sm text-muted">
          Any 16:9 clip of 4 seconds or more, up to 500 MB. The app crossfades its end into its start to make the loop.
          Other shapes are cropped to fill 1920x1080.
        </p>
        <label className="block">
          <span className="sr-only">Choose a video</span>
          <input
            type="file"
            accept="video/mp4,video/quicktime,video/*"
            disabled={progress !== null}
            onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
            className="block w-full text-sm text-muted file:mr-3 file:min-h-[44px] file:rounded-md file:border-0 file:bg-accent file:px-4 file:font-medium file:text-black"
          />
        </label>
        {progress !== null && (
          <Progress value={progress} label={progress < 100 ? `Uploading ${progress.toFixed(0)}%` : "Checking the video…"} />
        )}
        <ErrorText>{error}</ErrorText>
      </Card>

      {latest?.asset && (
        <Card className="space-y-3">
          <h2 className="font-medium">Uploaded clip</h2>
          <video src={latest.asset.url ?? undefined} controls muted playsInline className="aspect-video w-full rounded bg-black" />
          <p className="text-xs text-muted">
            {latest.asset.width}x{latest.asset.height} · {latest.asset.fps?.toFixed(2)} fps · {fmtSeconds(latest.asset.durationS)} ·{" "}
            {fmtBytes(latest.asset.bytes)}
          </p>
          <Button onClick={onDone}>Next: make the loop</Button>
        </Card>
      )}

      <Card className="text-sm text-muted">Scene presets and AI-generated stills arrive in Phase 4.</Card>
    </div>
  );
}

/* ── 2. Loop ──────────────────────────────────────────────────────────── */

function LoopTab({
  id,
  state,
  reload,
  onAccepted,
}: {
  id: string;
  state: SceneState;
  reload: () => Promise<unknown>;
  onAccepted: () => void;
}) {
  const upload = [...state.clips].reverse().find((c) => c.source === "upload");
  const D = upload?.asset?.durationS ?? 8;
  const maxX = Math.min(1.5, Math.floor((D / 4) * 10) / 10);
  const [crossfade, setCrossfade] = useState(Math.min(1.0, maxX));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const loop = state.loops[0] ?? null;
  const building = loop?.job && (loop.job.status === "queued" || loop.job.status === "running");

  async function build() {
    setBusy(true);
    setError(null);
    const r = await fetch(`/api/scenes/${id}/loop`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(upload ? { clipIds: [upload.id], crossfadeS: crossfade } : {}),
    });
    const j = await r.json();
    if (!r.ok) setError(j.error ?? "couldn't start the loop");
    await reload();
    setBusy(false);
  }

  async function accept(l: Loop) {
    setBusy(true);
    const r = await fetch(`/api/loops/${l.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ accepted: true }),
    });
    setBusy(false);
    if (!r.ok) return setError((await r.json()).error ?? "couldn't accept");
    await reload();
    onAccepted();
  }

  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <h2 className="font-medium">Build the loop</h2>
        {upload && (
          <label className="block space-y-1">
            <span className="text-sm text-muted">
              Crossfade at the seam: <span className="text-text">{crossfade.toFixed(1)} s</span>
            </span>
            <input
              type="range"
              min={Math.min(1.0, maxX)}
              max={maxX}
              step={0.1}
              value={crossfade}
              onChange={(e) => setCrossfade(Number(e.target.value))}
              className="w-full accent-amber-500"
            />
            <span className="block text-xs text-muted">
              Longer hides more drift. The loop will be {fmtSeconds(D - crossfade)} long.
            </span>
          </label>
        )}
        <Button onClick={build} disabled={busy || !!building}>
          {loop ? "Rebuild loop" : "Build loop"}
        </Button>
        <ErrorText>{error}</ErrorText>
      </Card>

      {loop && <LoopReview loop={loop} busy={busy} onAccept={() => accept(loop)} />}
    </div>
  );
}

function LoopReview({ loop, busy, onAccept }: { loop: Loop; busy: boolean; onAccept: () => void }) {
  const seamRef = useRef<HTMLVideoElement>(null);
  const job = loop.job;

  if (job && (job.status === "queued" || job.status === "running")) {
    return (
      <Card>
        <Progress value={job.status === "queued" ? 0 : job.progress} label={job.status === "queued" ? "Queued" : `${job.progress}%, ${job.step ?? "working"}`} />
      </Card>
    );
  }
  if (job?.status === "error") {
    return (
      <Card>
        <ErrorText>The loop failed: {job.error}</ErrorText>
      </Card>
    );
  }
  if (!loop.url) return null;

  const flagged = loop.seamScore != null && loop.seamScore < SEAM_FLAG_BELOW;
  const playSeam = () => {
    const v = seamRef.current;
    if (!v || !v.duration) return;
    // Start three seconds before the midpoint, where the loop repeats.
    v.currentTime = Math.max(0, v.duration / 2 - 3);
    void v.play();
  };

  return (
    <Card className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-1">
          <p className="text-sm text-muted">The loop, on repeat</p>
          <video src={loop.url} autoPlay loop muted playsInline className="aspect-video w-full rounded bg-black" />
        </div>
        <div className="space-y-1">
          <p className="text-sm text-muted">The seam only</p>
          <video
            ref={seamRef}
            src={loop.seamUrl ?? undefined}
            muted
            playsInline
            controls
            onLoadedMetadata={playSeam}
            className="aspect-video w-full rounded bg-black"
          />
          <Button variant="ghost" onClick={playSeam} className="px-0">
            Replay the seam
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span>
          Seam score{" "}
          <span className={clsx("font-semibold", flagged ? "text-danger" : "text-emerald-400")}>
            {loop.seamScore?.toFixed(2) ?? "-"}
          </span>
          {flagged && <span className="text-danger"> (below {SEAM_FLAG_BELOW}: watch the seam closely)</span>}
        </span>
        <span className="text-muted">{fmtSeconds(loop.durationS)} loop</span>
        <span className="text-muted">{loop.crossfadeS} s crossfade</span>
        <span className="text-muted">{fmtBytes(loop.bytes)}</span>
      </div>
      <p className="text-xs text-muted">
        The score compares the seam with ordinary neighbouring frames, where 1.0 means the seam looks like any other frame.
        The previews are the real test.
      </p>

      {loop.accepted ? (
        <p className="text-sm text-emerald-400">Accepted.</p>
      ) : (
        <Button onClick={onAccept} disabled={busy}>
          Accept this loop
        </Button>
      )}
    </Card>
  );
}

/* ── 3. Music ─────────────────────────────────────────────────────────── */

function MusicTab({ onNext }: { onNext: () => void }) {
  return (
    <Card className="space-y-3">
      <h2 className="font-medium">Music</h2>
      <p className="text-sm text-muted">
        The music bank and ambience arrive in Phase 3. Until then, renders have a silent audio track.
      </p>
      <Button onClick={onNext}>Next: length and render</Button>
    </Card>
  );
}

/* ── 4. Render ────────────────────────────────────────────────────────── */

function RenderTab({ loop }: { loop: Loop }) {
  const router = useRouter();
  const [lengthS, setLengthS] = useState(3600);
  const [estimate, setEstimate] = useState<{ estimatedBytes: number; allowed: boolean; message: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setEstimate(null);
    fetch("/api/renders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loopId: loop.id, lengthS, estimateOnly: true }),
    })
      .then((r) => r.json())
      .then((j) => !cancelled && setEstimate(j))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [loop.id, lengthS]);

  async function start() {
    setBusy(true);
    setError(null);
    const r = await fetch("/api/renders", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loopId: loop.id, lengthS }),
    });
    const j = await r.json();
    if (!r.ok) {
      setBusy(false);
      return setError(j.error ?? "couldn't start the render");
    }
    router.push("/");
  }

  return (
    <Card className="space-y-4">
      <h2 className="font-medium">Length and render</h2>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {LENGTH_CHOICES.map((s) => (
          <button
            key={s}
            onClick={() => setLengthS(s)}
            className={clsx(
              "min-h-[44px] rounded-md border px-2 text-sm",
              s === lengthS ? "border-accent bg-accent/15 text-accent" : "border-border text-muted hover:text-text",
            )}
          >
            {fmtLength(s)}
          </button>
        ))}
      </div>
      <p className="text-sm">
        Estimated file size:{" "}
        <span className="font-semibold">{estimate ? fmtBytes(estimate.estimatedBytes) : "…"}</span>
        <span className="text-muted"> · H.264 1080p with AAC audio · silent until Phase 3</span>
      </p>
      {estimate && !estimate.allowed && <ErrorText>{estimate.message}</ErrorText>}
      <Button onClick={start} disabled={busy || !estimate || !estimate.allowed}>
        Start render
      </Button>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
