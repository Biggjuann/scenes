import { Suspense } from "react";
import { redirect } from "next/navigation";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export default function LoginPage() {
  if (!process.env.APP_PASSWORD) redirect("/");
  return (
    <main className="min-h-screen flex items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-xl border border-border bg-panel p-6 space-y-4">
        <div className="flex items-center gap-2 font-semibold">
          <span className="h-6 w-6 rounded bg-gradient-to-br from-amber-400 to-orange-700" />
          Scenes
        </div>
        <Suspense>
          <LoginForm />
        </Suspense>
      </div>
    </main>
  );
}
