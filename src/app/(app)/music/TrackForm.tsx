"use client";

import clsx from "clsx";
import { useMemo, useState } from "react";
import { Button, ErrorText, Progress } from "@/components/ui";
import type { Theme, Track } from "@/components/types";
import { cutoffs, validateRights, type RightsIssue } from "@/lib/rights";

type Draft = {
  kind: "music" | "ambience";
  title: string;
  composer: string;
  performer: string;
  compositionYear: string;
  recordingYear: string;
  compositionCc0: boolean;
  rightsBasis: Track["rightsBasis"];
  sourceUrl: string;
  licenceUrl: string;
  evidenceNote: string;
  checkedOn: string;
  hasVocals: boolean;
  themeIds: string[];
};

const today = () => new Date().toISOString().slice(0, 10);

function fromTrack(t?: Track): Draft {
  return {
    kind: t?.kind ?? "music",
    title: t?.title ?? "",
    composer: t?.composer ?? "",
    performer: t?.performer ?? "",
    compositionYear: t?.compositionYear?.toString() ?? "",
    recordingYear: t?.recordingYear?.toString() ?? "",
    compositionCc0: t?.compositionCc0 ?? false,
    rightsBasis: t?.rightsBasis ?? "pd_recording",
    sourceUrl: t?.sourceUrl ?? "",
    licenceUrl: t?.licenceUrl ?? "",
    evidenceNote: t?.evidenceNote ?? "",
    checkedOn: t?.checkedOn ?? today(),
    hasVocals: t?.hasVocals ?? false,
    themeIds: t?.themeIds ?? [],
  };
}

const num = (s: string) => (s.trim() === "" ? null : Number(s));

const BASES: { value: Track["rightsBasis"]; label: string; help: string }[] = [
  { value: "pd_recording", label: "Public-domain recording", help: "Both the composition and this recording are old enough to be public domain." },
  { value: "cc0_recording", label: "CC0 recording", help: "The recording's owner released it under CC0 or an explicit public-domain dedication." },
  { value: "own_recording", label: "Own recording", help: "You made this recording of a public-domain composition." },
];

/** Add or edit a track. Rights are checked inline with the same rules the server enforces. */
export function TrackForm({
  track,
  themes,
  onDone,
  onCancel,
}: {
  track?: Track;
  themes: Theme[];
  onDone: () => void;
  onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>(fromTrack(track));
  const [file, setFile] = useState<File | null>(null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));

  const payload = useMemo(
    () => ({
      kind: d.kind,
      title: d.title.trim(),
      composer: d.composer.trim() || null,
      performer: d.performer.trim() || null,
      compositionYear: num(d.compositionYear),
      recordingYear: num(d.recordingYear),
      compositionCc0: d.rightsBasis === "cc0_recording" ? d.compositionCc0 : false,
      rightsBasis: d.rightsBasis,
      sourceUrl: d.sourceUrl.trim(),
      licenceUrl: d.licenceUrl.trim() || null,
      evidenceNote: d.evidenceNote.trim() || null,
      checkedOn: d.checkedOn.trim() || null,
      hasVocals: d.hasVocals,
      themeIds: d.themeIds,
    }),
    [d],
  );
  const issues = useMemo(() => validateRights(payload), [payload]);
  const issue = (f: RightsIssue["field"]) => (touched ? issues.find((i) => i.field === f)?.message : undefined);
  const cut = cutoffs();
  const needsFile = !track;
  const canSave = !busy && payload.title && issues.length === 0 && (!needsFile || file);

  function uploadFile(trackId: string, f: File) {
    return new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/upload/tracks/${trackId}`);
      xhr.setRequestHeader("Content-Type", f.type || "application/octet-stream");
      xhr.setRequestHeader("X-Filename", encodeURIComponent(f.name));
      xhr.upload.onprogress = (e) => e.lengthComputable && setProgress((e.loaded / e.total) * 100);
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else {
          let msg = `upload failed (${xhr.status})`;
          try {
            msg = JSON.parse(xhr.responseText).error ?? msg;
          } catch {}
          reject(new Error(msg));
        }
      };
      xhr.onerror = () => reject(new Error("upload failed: network error"));
      setProgress(0);
      xhr.send(f);
    });
  }

  async function save() {
    setTouched(true);
    if (!canSave) return;
    setBusy(true);
    setError(null);
    try {
      const r = await fetch(track ? `/api/tracks/${track.id}` : "/api/tracks", {
        method: track ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.issues?.map((i: { message: string }) => i.message).join("; ") ?? j.error);
      const id = track?.id ?? j.id;
      if (file) await uploadFile(id, file);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  }

  const music = d.kind === "music";
  return (
    <div className="space-y-4" onBlur={() => setTouched(true)}>
      <div className="flex gap-2">
        {(["music", "ambience"] as const).map((k) => (
          <button
            key={k}
            onClick={() => set("kind", k)}
            className={clsx(
              "min-h-[40px] rounded-md border px-3 text-sm",
              d.kind === k ? "border-accent bg-accent/15 text-accent" : "border-border text-muted",
            )}
          >
            {k === "music" ? "Music" : "Ambience"}
          </button>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Title" className="sm:col-span-2">
          <Input value={d.title} onChange={(v) => set("title", v)} />
        </Field>
        {music && (
          <>
            <Field label="Composer">
              <Input value={d.composer} onChange={(v) => set("composer", v)} />
            </Field>
            <Field label="Performer">
              <Input value={d.performer} onChange={(v) => set("performer", v)} />
            </Field>
          </>
        )}
        {!music && (
          <Field label="Recorded by" className="sm:col-span-2">
            <Input value={d.performer} onChange={(v) => set("performer", v)} />
          </Field>
        )}
      </div>

      <fieldset className="space-y-2">
        <legend className="mb-1 text-sm text-muted">Rights basis</legend>
        {BASES.map((b) => (
          <label
            key={b.value}
            className={clsx(
              "flex cursor-pointer gap-3 rounded-md border p-3",
              d.rightsBasis === b.value ? "border-accent bg-accent/10" : "border-border",
            )}
          >
            <input
              type="radio"
              name="basis"
              className="mt-1 accent-amber-500"
              checked={d.rightsBasis === b.value}
              onChange={() => set("rightsBasis", b.value)}
            />
            <span>
              <span className="block text-sm font-medium">{b.label}</span>
              <span className="block text-xs text-muted">{b.help}</span>
            </span>
          </label>
        ))}
        <p className="text-xs text-muted">
          US rules this year: compositions published in {cut.composition} or earlier, recordings published in {cut.recording} or
          earlier. Royalty-free library music and Creative Commons licences other than CC0 are not accepted.
        </p>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        {music && (
          <Field label="Composition published (year)" error={issue("compositionYear")}>
            <Input inputMode="numeric" value={d.compositionYear} onChange={(v) => set("compositionYear", v.replace(/\D/g, ""))} />
          </Field>
        )}
        <Field
          label={`Recording published (year)${d.rightsBasis === "pd_recording" ? "" : ", optional"}`}
          error={issue("recordingYear")}
        >
          <Input inputMode="numeric" value={d.recordingYear} onChange={(v) => set("recordingYear", v.replace(/\D/g, ""))} />
        </Field>
        {music && d.rightsBasis === "cc0_recording" && (
          <label className="flex items-center gap-2 text-sm sm:col-span-2">
            <input
              type="checkbox"
              className="accent-amber-500"
              checked={d.compositionCc0}
              onChange={(e) => set("compositionCc0", e.target.checked)}
            />
            The composition itself is also released under CC0
          </label>
        )}
        <Field label="Source URL" className="sm:col-span-2" error={issue("sourceUrl")}>
          <Input value={d.sourceUrl} onChange={(v) => set("sourceUrl", v)} placeholder="https://" />
        </Field>
        {d.rightsBasis === "cc0_recording" && (
          <>
            <Field label="Licence URL" error={issue("licenceUrl")}>
              <Input value={d.licenceUrl} onChange={(v) => set("licenceUrl", v)} placeholder="https://" />
            </Field>
            <Field label="Date checked" error={issue("checkedOn")}>
              <Input type="date" value={d.checkedOn} onChange={(v) => set("checkedOn", v)} />
            </Field>
          </>
        )}
        {d.rightsBasis !== "cc0_recording" && (
          <Field
            label={d.rightsBasis === "pd_recording" ? "Label and catalogue number" : "How you made the recording"}
            className="sm:col-span-2"
            error={issue("evidenceNote")}
          >
            <Input value={d.evidenceNote} onChange={(v) => set("evidenceNote", v)} />
          </Field>
        )}
      </div>

      {music && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="accent-amber-500" checked={d.hasVocals} onChange={(e) => set("hasVocals", e.target.checked)} />
          Has vocals
        </label>
      )}

      {music && themes.length > 0 && (
        <div className="space-y-1">
          <p className="text-sm text-muted">Themes</p>
          <div className="flex flex-wrap gap-2">
            {themes.map((t) => {
              const on = d.themeIds.includes(t.id);
              return (
                <button
                  key={t.id}
                  onClick={() => set("themeIds", on ? d.themeIds.filter((x) => x !== t.id) : [...d.themeIds, t.id])}
                  className={clsx(
                    "min-h-[36px] rounded-full border px-3 text-sm",
                    on ? "border-accent bg-accent/15 text-accent" : "border-border text-muted",
                  )}
                >
                  {t.name}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <Field label={track ? "Replace the audio file (optional)" : "Audio file"}>
        <input
          type="file"
          accept="audio/*,.flac,.mp3,.wav,.ogg,.m4a"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block w-full text-sm text-muted file:mr-3 file:min-h-[40px] file:rounded-md file:border-0 file:bg-border file:px-3 file:text-text"
        />
      </Field>

      {progress !== null && <Progress value={progress} label={`Uploading ${progress.toFixed(0)}%`} />}
      {touched && issues.length > 0 && (
        <ErrorText>
          This track can&apos;t be saved yet: {issues.length} rights {issues.length === 1 ? "check fails" : "checks fail"}.
        </ErrorText>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="flex gap-2">
        <Button onClick={save} disabled={!canSave && touched}>
          {track ? "Save" : "Add track"}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      <p className="text-xs text-muted">
        On upload the app matches loudness to -16 LUFS, adds a 0.5 s fade in and a 3 s fade out, and keeps the original
        too. This records evidence and enforces US date rules. It is not legal advice; you decide each track.
      </p>
    </div>
  );
}

function Field({
  label,
  error,
  className,
  children,
}: {
  label: string;
  error?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <label className={clsx("block space-y-1", className)}>
      <span className="text-sm text-muted">{label}</span>
      {children}
      {error && <span className="block text-xs text-danger">{error}</span>}
    </label>
  );
}

function Input({
  value,
  onChange,
  ...rest
}: { value: string; onChange: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "onChange" | "value">) {
  return (
    <input
      {...rest}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-md border border-border bg-bg px-3 py-2 outline-none focus:border-accent"
    />
  );
}
