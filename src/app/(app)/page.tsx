import { storageMode } from "@/lib/storage";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Renders</h1>
      <div className="rounded-lg border border-border bg-panel p-6 text-muted text-sm">
        No renders yet. Loop building and rendering arrive in Phase 2.
      </div>
      <p className="text-xs text-muted">
        Storage: {storageMode === "s3" ? "bucket" : "local disk (development)"} ·{" "}
        <a className="underline" href="/api/health">
          health
        </a>
      </p>
    </div>
  );
}
