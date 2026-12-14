import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export function hashPin(pin: string): string {
  if (!/^\d{4,8}$/.test(pin)) throw new Error("PIN must be 4 to 8 digits");
  const salt = randomBytes(16);
  const key = scryptSync(pin, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("hex")}$${key.toString("hex")}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const [scheme, saltHex, keyHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !keyHex) return false;
  const expected = Buffer.from(keyHex, "hex");
  const actual = scryptSync(pin, Buffer.from(saltHex, "hex"), expected.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(actual, expected);
}

/** Lock after 5 failures; lockout doubles from 1 minute, capped at 1 hour. */
export function lockoutUntil(failedAttempts: number, now: Date): Date | null {
  if (failedAttempts < 5) return null;
  const minutes = Math.min(60, 2 ** (failedAttempts - 5));
  return new Date(now.getTime() + minutes * 60_000);
}
