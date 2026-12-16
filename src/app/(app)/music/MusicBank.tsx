"use client";

import clsx from "clsx";
import { useCallback, useEffect, useState } from "react";
import { Button, Card, ErrorText } from "@/components/ui";
import type { Theme, Track } from "@/components/types";
import { TrackForm } from "./TrackForm";

const BASIS_LABEL: Record<Track["rightsBasis"], string> = {
  pd_recording: "PD recording",
  cc0_recording: "CC0",
  own_recording: "Own recording",
};

function mmss(s: number | null) {
  if (s == null) return "-";
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, "0")}`;
}

export function MusicBank() {
  const [themes, setThemes] = useState<Theme[]>([]);
  const [tracks, setTracks] = useState<Track[] | null>(null);
  const [kind, setKind] = useState<"music" | "ambience">("music");
  const [themeId, setThemeId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Track | "new" | null>(null);
  const [managing, setManaging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const q = new URLSearchParams({ kind });
    if (themeId && kind === "music") q.set("themeId", themeId);
    const [t, tr] = await Promise.all([
      fetch("/api/themes", { cache: "no-store" }).then((r) => r.json()),
      fetch(`/api/tracks?${q}`, { cache: "no-store" }).then((r) => r.json()),
    ]);
    setThemes(t.themes ?? []);
    setTracks(tr.tracks ?? []);
    return (tr.tracks as Track[]).some((x) => x.status === "ingesting");
  }, [kind, themeId]);

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      const busy = await load().catch(() => false);
      if (!stop) timer = setTimeout(tick, busy ? 2000 : 20000);
    };
    tick();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [load]);

  async function remove(t: Track) {
    if (!confirm(`Delete "${t.title}" and its files?`)) return;
    const r = await fetch(`/api/tracks/${t.id}`, { method: "DELETE" });
    if (!r.ok) setError((await r.json()).error);
    load();
  }

  async function reingest(t: Track) {
    await fetch(`/api/tracks/${t.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reingest: true }),
    });
    load();
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Music bank</h1>
        {!editing && <Button onClick={() => setEditing("new")}>Add track</Button>}
      </div>

      {editing && (
        <Card>
          <h2 className="mb-4 font-medium">{editing === "new" ? "Add a track" : `Edit "${editing.title}"`}</h2>
          <TrackForm
            key={editing === "new" ? "new" : editing.id}
            track={editing === "new" ? undefined : editing}
            themes={themes}
            onDone={() => {
              setEditing(null);
              load();
            }}
            onCancel={() => setEditing(null)}
          />
        </Card>
      )}

      <div className="flex gap-2">
        {(["music", "ambience"] as const).map((k) => (
          <button
            key={k}
            onClick={() => setKind(k)}
            className={clsx(
              "min-h-[40px] rounded-md px-4 text-sm",
              kind === k ? "bg-accent text-black" : "border border-border text-muted",
            )}
          >
            {k === "music" ? "Music" : "Ambience"}
          </button>
        ))}
      </div>

      {kind === "music" && (
        <div className="flex flex-wrap items-center gap-2">
          <Chip on={!themeId} onClick={() => setThemeId(null)}>
            All
          </Chip>
          {themes.map((t) => (
            <Chip key={t.id} on={themeId === t.id} onClick={() => setThemeId(t.id)}>
              {t.name} <span className="opacity-60">{t.trackCount}</span>
            </Chip>
          ))}
          <button className="text-xs text-muted underline" onClick={() => setManaging((m) => !m)}>
            {managing ? "Done" : "Edit themes"}
          </button>
        </div>
      )}
      {managing && kind === "music" && <ThemeManager themes={themes} reload={load} />}

      <ErrorText>{error}</ErrorText>
      {tracks && tracks.length === 0 && (
        <Card className="text-sm text-muted">
          No {kind} tracks {themeId ? "in this theme " : ""}yet. Add one, or seed from music/manifest.json with{" "}
          <code>npm run seed:music</code>.
        </Card>
      )}

      <div className="space-y-2">
        {tracks?.map((t) => (
          <Card key={t.id} className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="font-medium">{t.title}</span>
              <span className="text-sm text-muted">
                {[t.composer, t.performer].filter(Boolean).join(" · ")}
                {t.recordingYear ? ` · ${t.recordingYear}` : ""}
              </span>
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
              <span>{BASIS_LABEL[t.rightsBasis]}</span>
              <span>{mmss(t.durationS)}</span>
              {t.loudnessLufs != null && <span>{t.loudnessLufs.toFixed(1)} LUFS</span>}
              {t.hasVocals && <span>vocals</span>}
              {t.themeIds.length > 0 && <span>{t.themeIds.map((id) => themes.find((x) => x.id === id)?.name).filter(Boolean).join(", ")}</span>}
              <a href={t.sourceUrl} target="_blank" rel="noreferrer" className="underline">
                source
              </a>
            </div>
            {t.status === "ingesting" && <p className="text-sm text-accent">Normalizing loudness…</p>}
            {t.status === "awaiting_file" && <p className="text-sm text-muted">No audio file yet. Edit to upload one.</p>}
            {t.status === "error" && <ErrorText>{t.error}</ErrorText>}
            {t.auditionUrl && <audio src={t.auditionUrl} controls preload="none" className="h-10 w-full" />}
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => setEditing(t)}>
                Edit
              </Button>
              {t.status === "error" && (
                <Button variant="secondary" onClick={() => reingest(t)}>
                  Retry
                </Button>
              )}
              <Button variant="danger" onClick={() => remove(t)}>
                Delete
              </Button>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "min-h-[36px] rounded-full border px-3 text-sm",
        on ? "border-accent bg-accent/15 text-accent" : "border-border text-muted hover:text-text",
      )}
    >
      {children}
    </button>
  );
}

function ThemeManager({ themes, reload }: { themes: Theme[]; reload: () => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const call = async (url: string, method: string, body?: object) => {
    setError(null);
    const r = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) setError((await r.json()).error);
    reload();
  };
  return (
    <Card className="space-y-3">
      {themes.map((t) => (
        <div key={t.id} className="flex items-center gap-2">
          <input
            defaultValue={t.name}
            onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && call(`/api/themes/${t.id}`, "PATCH", { name: e.target.value })}
            className="flex-1 rounded-md border border-border bg-bg px-3 py-2"
          />
          <Button variant="ghost" onClick={() => confirm(`Remove the theme "${t.name}"? Tracks stay in the bank.`) && call(`/api/themes/${t.id}`, "DELETE")}>
            Remove
          </Button>
        </div>
      ))}
      <div className="flex gap-2">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New theme"
          className="flex-1 rounded-md border border-border bg-bg px-3 py-2"
        />
        <Button
          variant="secondary"
          disabled={!name.trim()}
          onClick={async () => {
            await call("/api/themes", "POST", { name });
            setName("");
          }}
        >
          Add
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
