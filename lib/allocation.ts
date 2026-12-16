/** Equal cost split in percent (4 decimals) that always totals exactly 100; the last partner absorbs the rounding. */
export function equalPercents(count: number): number[] {
  if (!Number.isInteger(count) || count < 1) throw new Error("At least one partner is required");
  const base = Math.round((100 / count) * 10000) / 10000;
  const out = Array<number>(count).fill(base);
  out[count - 1] = Math.round((100 - base * (count - 1)) * 10000) / 10000;
  return out;
}
