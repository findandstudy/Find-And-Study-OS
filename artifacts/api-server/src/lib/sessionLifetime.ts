export const ABSOLUTE_SESSION_TTL = 24 * 60 * 60 * 1000;

export function resolveSessionIssuedAt(value: unknown, now = Date.now(), legacyCreatedAt?: unknown): number {
  const valid = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x > 0 && x <= now;
  const candidates = [value, legacyCreatedAt].filter(valid);
  // Never restart or extend the clock when an older Apply timestamp is known.
  return candidates.length ? Math.min(...candidates) : now;
}

export function getAbsoluteSessionExpiry(issuedAt: number): number {
  return issuedAt + ABSOLUTE_SESSION_TTL;
}

export function isAbsoluteSessionExpired(issuedAt: number, now = Date.now()): boolean {
  return now >= getAbsoluteSessionExpiry(issuedAt);
}

export function getBoundedSessionExpiry(
  issuedAt: number,
  idleTtlMs: number,
  now = Date.now(),
): number {
  return Math.min(now + idleTtlMs, getAbsoluteSessionExpiry(issuedAt));
}

export function getRemainingSessionCookieTtl(
  issuedAt: number,
  idleTtlMs: number,
  now = Date.now(),
): number {
  return Math.max(0, Math.min(idleTtlMs, getAbsoluteSessionExpiry(issuedAt) - now));
}
