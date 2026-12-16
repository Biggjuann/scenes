import Link from "next/link";
import { LogoutButton } from "@/components/LogoutButton";
import { RenderBanner } from "@/components/RenderBanner";

export const dynamic = "force-dynamic";

// Loops and Settings arrive in later phases.
const NAV = [
  { href: "/", label: "Home" },
  { href: "/new", label: "New video" },
  { href: "/music", label: "Music bank" },
];

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="sticky top-0 z-40 border-b border-border bg-panel/80 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-4 px-4">
          <Link href="/" className="flex items-center gap-2 font-semibold tracking-tight">
            <span className="h-6 w-6 rounded bg-gradient-to-br from-amber-400 to-orange-700" />
            Scenes
          </Link>
          <nav className="flex gap-4 overflow-x-auto text-sm text-muted">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className="whitespace-nowrap hover:text-text">
                {n.label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto">{process.env.APP_PASSWORD ? <LogoutButton /> : null}</div>
        </div>
        <RenderBanner />
      </header>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </>
  );
}
