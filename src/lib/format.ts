export function fmtBytes(n: number | null | undefined) {
  if (n == null) return "-";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
  return `${n} B`;
}

export function fmtLength(s: number) {
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  if (h && m) return `${h} h ${m} min`;
  if (h) return `${h} hour${h > 1 ? "s" : ""}`;
  return `${m} min`;
}

export function fmtSeconds(s: number | null | undefined) {
  return s == null ? "-" : `${s.toFixed(1)} s`;
}

export function fmtDate(epochS: number) {
  return new Date(epochS * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export const LENGTH_CHOICES = [1800, 3600, 7200, 10800, 14400, 18000, 21600, 28800, 36000, 43200];
