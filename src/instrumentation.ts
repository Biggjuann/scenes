// Runs once when the Next.js server boots. Starts the job runner, which wipes
// SCRATCH_DIR and re-queues jobs a redeploy interrupted. The NEXT_RUNTIME test
// must wrap the import so the Edge build drops it.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    if (process.env.NEXT_PHASE === "phase-production-build") return;
    const { startRunner } = await import("./lib/jobs/runner");
    void startRunner().catch((e) => console.error("job runner failed to start:", e));
  }
}
