export function agencyEmailProofExpired(expiresAt: number | null, now = Date.now()): boolean {
  return expiresAt === null || !Number.isFinite(expiresAt) || now >= expiresAt;
}
export function agencyEmailProofRequired(error: unknown): boolean {
  const data = (error as { data?: { code?: unknown; error?: unknown } })?.data;
  return data?.code === "EMAIL_VERIFICATION_REQUIRED" || data?.error === "EMAIL_VERIFICATION_REQUIRED";
}
