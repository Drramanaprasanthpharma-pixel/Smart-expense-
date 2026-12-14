/** Ownership is kept in basis points (10000 = 100%) with effective dates. */
export interface OwnershipPeriod { memberId: string; bps: number; effectiveFrom: string; effectiveTo: string | null }

export function validateSplit(split: Record<string, number>): void {
  const total = Object.values(split).reduce((a, b) => a + b, 0);
  if (Object.values(split).some((v) => v < 0)) throw new Error("Ownership cannot be negative");
  if (total !== 10000) throw new Error(`Ownership must total 100% (got ${total / 100}%)`);
}

/** Ownership in force on an ISO date (YYYY-MM-DD). effectiveTo is exclusive. */
export function ownershipAt(periods: OwnershipPeriod[], date: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of periods) {
    if (p.effectiveFrom <= date && (p.effectiveTo === null || date < p.effectiveTo)) out[p.memberId] = p.bps;
  }
  return out;
}
