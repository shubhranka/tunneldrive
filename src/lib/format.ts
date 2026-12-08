/** Formats a block duration the way the design shows it: 0.21s, 4.8s, 12s, 1m 05s. */
export function formatDuration(ms: number): string {
  const s = ms / 1000;
  if (s < 1) return `${s.toFixed(2)}s`;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const total = Math.round(s);
  const m = Math.floor(total / 60);
  const rest = String(total % 60).padStart(2, "0");
  return `${m}m ${rest}s`;
}
