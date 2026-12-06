import { createHash, randomBytes } from "node:crypto";
import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import type { UniversityOnboardingEntry } from "@workspace/db";

export const ONBOARDING_FILE_LIMIT = 5 * 1024 * 1024;
export const ONBOARDING_MAX_REQUEST_FIELDS = 24;
export const ONBOARDING_MAX_ENTRIES = 80;
export const ONBOARDING_MIMES = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
} as const;

export const FIELDS = ["deadline", "tuitionFee", "discountedFee", "applicationFee", "refundProcess"] as const;
export type FieldType = typeof FIELDS[number];
export type Field = {
  key: string;
  type: FieldType;
  id: number;
  scope: string;
  current: string | null;
  currency: string | null;
  boundary: string | null;
  source: string | null;
  timezone?: string;
};

export function issueOnboardingToken() {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashOnboardingToken(token)!, expiresAt: new Date(Date.now() + 14 * 86_400_000) };
}

export function hashOnboardingToken(token: unknown) {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token)
    ? createHash("sha256").update("university-onboarding-v1:\0").update(token).digest("hex") : null;
}

export function validOnboardingSource(input: string): boolean {
  if (!input || input.length > 1000) return false;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(input)) return true;
  try { const url = new URL(input); return url.protocol === "https:" && !url.username && !url.password; }
  catch { return false; }
}

export function parseOnboardingValue(field: Field, raw: string): string | null {
  const value = raw.trim();
  if (field.type === "refundProcess") return value && value.length <= 3000 ? value : null;
  if (field.type === "deadline") {
    if (!/^(20|21|22)[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(value) || (field.boundary && value < field.boundary)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null;
  }
  if (!field.currency || !normalizeCatalogCurrency(field.currency)) return null;
  if (field.type === "discountedFee" && value === "none") return value;
  if (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  if (field.type === "discountedFee" && (field.boundary == null || amount > Number(field.boundary))) return null;
  return String(amount);
}

export function fieldRevision(field: Field): string {
  return JSON.stringify([field.current, field.currency, field.boundary, field.source, field.timezone]);
}

export function projectOnboardingField(field: Field, entry: UniversityOnboardingEntry | undefined) {
  const status = entry?.draft ? "draft"
    : entry?.decision && entry.baseline === fieldRevision(field) ? "approved"
    : entry ? entry.baseline === fieldRevision(field) ? "pending" : "conflict"
    : field.current == null ? "missing" : "confirmed";
  const proposal = entry ? {
    value: entry.value, source: entry.source, actor: entry.actor, decision: entry.decision,
    document: entry.document ? { name: entry.document.name, bytes: entry.document.bytes } : null,
  } : null;
  return { ...field, status, proposal };
}
