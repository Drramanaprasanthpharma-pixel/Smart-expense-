/** All money math runs on integer paise to avoid floating point errors. */
export type Paise = number;
export const toPaise = (rupees: number | string): Paise => Math.round(Number(rupees) * 100);
export const toRupees = (p: Paise): string => (p / 100).toFixed(2);

/** Split `total` by basis points (10000 = 100%). Largest-remainder keeps the sum exact. */
export function splitByBasisPoints(total: Paise, shares: Record<string, number>): Record<string, Paise> {
  if (!Number.isInteger(total) || total <= 0) throw new Error("Amount must be a positive number of paise");
  const entries = Object.entries(shares);
  const sum = entries.reduce((a, [, bp]) => a + bp, 0);
  if (sum !== 10000) throw new Error(`Allocations must total 100% (got ${sum / 100}%)`);
  const out: Record<string, Paise> = {};
  const rem: [string, number][] = [];
  let assigned = 0;
  for (const [id, bp] of entries) {
    const raw = total * bp;
    out[id] = Math.floor(raw / 10000);
    assigned += out[id];
    rem.push([id, raw % 10000]);
  }
  rem.sort((a, b) => b[1] - a[1]);
  for (let i = 0; i < total - assigned; i++) out[rem[i][0]] += 1;
  return out;
}

export interface ExpenseRecord {
  payments: Record<string, Paise>;    // who actually paid
  allocations: Record<string, Paise>; // who bears the cost
}
export interface SettlementRecord { from: string; to: string; amount: Paise }

/** Positive = the partner is owed money; negative = the partner owes money. */
export function netBalances(expenses: ExpenseRecord[], settlements: SettlementRecord[]): Record<string, Paise> {
  const net: Record<string, Paise> = {};
  const add = (id: string, v: Paise) => { net[id] = (net[id] ?? 0) + v; };
  for (const e of expenses) {
    for (const [id, v] of Object.entries(e.payments)) add(id, v);
    for (const [id, v] of Object.entries(e.allocations)) add(id, -v);
  }
  for (const s of settlements) { add(s.from, s.amount); add(s.to, -s.amount); }
  return net;
}

/** Fewest-transfer suggestion that clears all balances. */
export function suggestTransfers(net: Record<string, Paise>): SettlementRecord[] {
  const owed = Object.entries(net).filter(([, v]) => v > 0).map(([id, v]) => ({ id, v })).sort((a, b) => b.v - a.v);
  const owes = Object.entries(net).filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v })).sort((a, b) => b.v - a.v);
  const out: SettlementRecord[] = [];
  let i = 0, j = 0;
  while (i < owes.length && j < owed.length) {
    const amt = Math.min(owes[i].v, owed[j].v);
    out.push({ from: owes[i].id, to: owed[j].id, amount: amt });
    owes[i].v -= amt; owed[j].v -= amt;
    if (owes[i].v === 0) i++;
    if (owed[j].v === 0) j++;
  }
  return out;
}
