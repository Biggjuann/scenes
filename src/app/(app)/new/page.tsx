"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ErrorText } from "@/components/ui";

/** Creates a scene and opens it. Each step saves as it goes, so the scene can be resumed later. */
export default function NewVideo() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const r = await fetch("/api/scenes", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const j = await r.json();
      if (!r.ok) return setError(j.error ?? "couldn't create a scene");
      router.replace(`/scenes/${j.id}`);
    })();
  }, [router]);
  return error ? <ErrorText>{error}</ErrorText> : <p className="text-sm text-muted">Starting a new video…</p>;
}
