import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { activeRenders } from "@/lib/jobs";

export const dynamic = "force-dynamic";

// Phase 1 only has Home. Later phases add New video, Loops, Music bank and Settings here.
const NAV = [{ href: "/", label: "Home" }];

async function renderBanner() {
  try {
    const active = await activeRenders();
    if (active.length === 0) return null;
    const running = active.find((j) => j.status === "running");
    return (
      <div className="bg-accent/15 border-b border-accent/30 text-accent text-sm">
        <div className="mx-auto max-w-5xl px-4 py-2">
          {running
            ? `Render in progress (${running.progress}%). Pushing to GitHub now will restart it.`
            : "A render is queued."}
        </div>
      </div>
    );
  } catch {
    return null; // the database being down is reported by /api/health, not here
  }
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="sticky top-0 z-40 border-b border-border bg-panel/80 backdrop-blur">
        <div className="mx-auto max-w-5xl px-4 h-14 flex items-center gap-4">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="h-6 w-6 rounded bg-gradient-to-br from-amber-400 to-orange-700" />
            Scenes
          </Link>
          <nav className="flex gap-3 text-sm text-muted overflow-x-auto">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className="hover:text-text whitespace-nowrap">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto">{process.env.APP_PASSWORD ? <LogoutButton /> : null}</div>
        </div>
        {await renderBanner()}
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </>
  );
}
