#!/usr/bin/env node
// Seeds the music bank from music/manifest.json through a running app.
// Each entry is a download URL plus the full track record. The app downloads,
// validates and ingests each one; entries that fail are reported and skipped.
//
//   SCENES_URL=https://your-app.up.railway.app npm run seed:music
//   APP_PASSWORD=...   only if the password gate is on
//   MANIFEST=path      defaults to music/manifest.json
import { readFile } from "node:fs/promises";

const base = (process.env.SCENES_URL ?? "http://localhost:3000").replace(/\/$/, "");
const manifestPath = process.env.MANIFEST ?? new URL("../music/manifest.json", import.meta.url).pathname;
let cookie = "";

async function api(path, init = {}) {
  const res = await fetch(base + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}), ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body, res };
}

async function main() {
  const entries = JSON.parse(await readFile(manifestPath, "utf8"));
  if (!Array.isArray(entries)) throw new Error("the manifest must be a JSON array");
  if (entries.length === 0) {
    console.log(`${manifestPath} is empty. See music/manifest.example.json for the format.`);
    return;
  }

  if (process.env.APP_PASSWORD) {
    const r = await api("/api/login", { method: "POST", body: JSON.stringify({ password: process.env.APP_PASSWORD }) });
    if (!r.ok) throw new Error(`login failed: ${r.body.error ?? r.status}`);
    cookie = (r.res.headers.get("set-cookie") ?? "").split(";")[0];
  }

  const themes = new Map((await api("/api/themes")).body.themes.map((t) => [t.name.toLowerCase(), t.id]));
  const existing = (await api("/api/tracks")).body.tracks;
  const results = { added: 0, skipped: 0, failed: 0 };

  for (const [i, e] of entries.entries()) {
    const label = `#${i + 1} ${e.title ?? "(untitled)"}`;
    const same = existing.filter((t) => t.title === e.title && t.sourceUrl === e.sourceUrl);
    if (same.some((t) => t.status !== "error")) {
      console.log(`${label}: already in the bank, skipped`);
      results.skipped++;
      continue;
    }
    // A failed earlier attempt is replaced, not duplicated.
    for (const t of same) await api(`/api/tracks/${t.id}`, { method: "DELETE" });
    const themeIds = [];
    for (const name of e.themes ?? []) {
      let id = themes.get(name.toLowerCase());
      if (!id) {
        const r = await api("/api/themes", { method: "POST", body: JSON.stringify({ name }) });
        if (!r.ok) throw new Error(`couldn't create theme "${name}": ${r.body.error}`);
        id = r.body.id;
        themes.set(name.toLowerCase(), id);
      }
      themeIds.push(id);
    }
    const { themes: _t, ...record } = e;
    const r = await api("/api/tracks", { method: "POST", body: JSON.stringify({ kind: "music", ...record, themeIds }) });
    if (!r.ok) {
      const why = r.body.issues?.map((x) => x.message ?? x).join("; ") ?? r.body.error ?? r.status;
      console.log(`${label}: rejected (${why})`);
      results.failed++;
      continue;
    }
    process.stdout.write(`${label}: ingesting`);
    for (;;) {
      await new Promise((res) => setTimeout(res, 2000));
      const j = (await api(`/api/jobs/${r.body.jobId}`)).body.job;
      if (j?.status === "done") {
        console.log(` done, ${j.output.outputLufs.toFixed(1)} LUFS, ${Math.round(j.output.durationS)} s`);
        results.added++;
        break;
      }
      if (!j || j.status === "error") {
        console.log(` failed (${j?.error ?? "job missing"})`);
        results.failed++;
        break;
      }
      process.stdout.write(".");
    }
  }
  console.log(`\nAdded ${results.added}, skipped ${results.skipped}, failed ${results.failed}.`);
}

main().catch((e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
