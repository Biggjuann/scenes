"use client";

import clsx from "clsx";

export function Button({
  variant = "primary",
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  return (
    <button
      {...props}
      className={clsx(
        "inline-flex items-center justify-center gap-2 rounded-md px-4 py-2.5 text-sm font-medium transition disabled:opacity-50 disabled:cursor-not-allowed min-h-[44px]",
        variant === "primary" && "bg-accent text-black hover:bg-amber-400",
        variant === "secondary" && "border border-border bg-panel hover:border-muted",
        variant === "danger" && "border border-danger/40 text-danger hover:bg-danger/10",
        variant === "ghost" && "text-muted hover:text-text",
        className,
      )}
    />
  );
}

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} className={clsx("rounded-lg border border-border bg-panel p-4 sm:p-5", className)} />;
}

export function Progress({ value, label }: { value: number; label?: string | null }) {
  return (
    <div className="space-y-1">
      <div className="h-2 w-full overflow-hidden rounded bg-border">
        <div className="h-full bg-accent transition-all" style={{ width: `${Math.max(2, Math.min(100, value))}%` }} />
      </div>
      {label && <p className="text-xs text-muted">{label}</p>}
    </div>
  );
}

export function ErrorText({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return <p className="text-sm text-danger">{children}</p>;
}
