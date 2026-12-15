"use client";

export function LogoutButton() {
  return (
    <button
      className="text-sm text-muted hover:text-text"
      onClick={async () => {
        await fetch("/api/logout", { method: "POST" });
        window.location.href = "/login";
      }}
    >
      Log out
    </button>
  );
}
