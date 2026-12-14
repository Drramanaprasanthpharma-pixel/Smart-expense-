export const secondsLeft = (untilMs: number | undefined, nowMs: number): number =>
  untilMs && untilMs > nowMs ? Math.ceil((untilMs - nowMs) / 1000) : 0;

export function formatCountdown(s: number): string {
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}:${String(s % 60).padStart(2, "0")}` : `${s}s`;
}
