import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { db, apiTokensTable, auditLogsTable } from "@workspace/db";
import { eq, and, desc, sql, gt, isNull, or } from "drizzle-orm";
import { requireAuth, requireRole } from "../lib/auth";
import { ADMIN_ROLES } from "../lib/roles";
import { lockWriteActor, handleWriteAuthorityError, WriteAuthorityChanged } from "../lib/writeAuthority";
import { SESSION_COOKIE } from "../lib/replitAuth";
import { adminMfaRequired } from "../lib/adminMfaPolicy";
import { generateToken, validateScopes, isScopeList, SCOPE_PERMISSIONS, AVAILABLE_SCOPES } from "../lib/apiToken";
import { getClientIp } from "../lib/clientIp";

const router: IRouter = Router();

const DEFAULT_TOKEN_LIFETIME_DAYS = 30;
const MAX_TOKEN_LIFETIME_DAYS = 90;

function tokenExpiry(raw: unknown): { expiresAt?: Date; error?: string } {
  const now = Date.now();
  const parsed = raw == null || raw === ""
    ? new Date(now + DEFAULT_TOKEN_LIFETIME_DAYS * 86_400_000)
    : new Date(String(raw));
  if (isNaN(parsed.getTime())) return { error: "expiresAt is not a valid date" };
  if (parsed.getTime() <= now) return { error: "expiresAt must be in the future" };
  if (parsed.getTime() > now + MAX_TOKEN_LIFETIME_DAYS * 86_400_000) {
    return { error: `expiresAt cannot be more than ${MAX_TOKEN_LIFETIME_DAYS} days in the future` };
  }
  return { expiresAt: parsed };
}

// API tokens may only be managed from an interactive (cookie) session. A token
// must never be able to mint or revoke further tokens — that would let a leaked
// token bootstrap persistent, broader access. Block Bearer-authed requests.
function blockTokenAuth(req: Request, res: Response, next: NextFunction): void {
  res.set("Cache-Control", "private, no-store");
  if (req.apiTokenAuth || req.headers.authorization || !req.cookies?.[SESSION_COOKIE]) {
    res.status(403).json({ error: "API tokens cannot manage API tokens" });
    return;
  }
  next();
}

// Non-secret projection — never returns token_hash. Each row a caller can see is
// scoped to their own user_id.
function publicToken(t: typeof apiTokensTable.$inferSelect) {
  return {
    id: t.id,
    name: t.name,
    prefix: t.tokenPrefix,
    scopes: (t.scopes as string[] | null) ?? [],
    lastUsedAt: t.lastUsedAt,
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
    createdAt: t.createdAt,
  };
}

// List of scopes a token may hold, for the management UI.
router.get("/api-tokens/scopes", crmAction("settings.view"), requireAuth, requireRole(...ADMIN_ROLES), blockTokenAuth, async (req, res): Promise<void> => {
  const grants = await db.transaction(tx => lockWriteActor(tx, req, []));
  res.json({ data: AVAILABLE_SCOPES.filter(scope => SCOPE_PERMISSIONS[scope].every(key => grants.has(key))) });
});

// List the current user's own tokens (most recent first).
router.get("/api-tokens", crmAction("settings.view"), requireAuth, requireRole(...ADMIN_ROLES), blockTokenAuth, async (req, res): Promise<void> => {
  const rows = await db.transaction(async tx => {
    await lockWriteActor(tx, req, []);
    return tx
      .select()
      .from(apiTokensTable)
      .where(eq(apiTokensTable.userId, req.user!.id))
      .orderBy(desc(apiTokensTable.createdAt), desc(apiTokensTable.id));
  });
  res.json({ data: rows.map(publicToken) });
});

// Create a token. The plain value is returned exactly once in this response and
// can never be retrieved again.
router.post("/api-tokens", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), blockTokenAuth, async (req, res): Promise<void> => {
  if (adminMfaRequired(req.user!)) {
    res.status(403).json({ error: "API keys are disabled for accounts requiring two-step sign-in" });
    return;
  }
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    res.status(400).json({ error: "name is required" });
    return;
  }
  if (name.length > 100) {
    res.status(400).json({ error: "name must be 100 characters or fewer" });
    return;
  }

  const rawScopes = req.body?.scopes;
  if (!Array.isArray(rawScopes) || rawScopes.length === 0) {
    res.status(400).json({ error: "scopes must be a non-empty array" });
    return;
  }
  if (!rawScopes.every((s) => typeof s === "string")) {
    res.status(400).json({ error: "scopes must be strings" });
    return;
  }
  const scopes = Array.from(new Set(rawScopes as string[]));
  if (!isScopeList(scopes)) {
    const { invalid } = validateScopes(scopes);
    res.status(400).json({ error: "Unknown scope(s)", invalid });
    return;
  }

  const expiry = tokenExpiry(req.body?.expiresAt);
  if (expiry.error || !expiry.expiresAt) {
    res.status(400).json({ error: expiry.error || "expiresAt is required" });
    return;
  }
  const expiresAt = expiry.expiresAt;

  const { plain, prefix, hash } = generateToken();
  const row = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, scopes.flatMap(scope => SCOPE_PERMISSIONS[scope]));
    if (expiresAt.getTime() <= Date.now()) throw new WriteAuthorityChanged();
    const [created] = await tx
      .insert(apiTokensTable)
      .values({
        userId: req.user!.id,
        name,
        tokenHash: hash,
        tokenPrefix: prefix,
        scopes,
        expiresAt,
        createdBy: req.user!.id,
      })
      .returning();
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "create",
      resource: "api_token",
      resourceId: created.id,
      changes: JSON.stringify({ name, scopes, expiresAt }),
      ipAddress: getClientIp(req) ?? null,
    });
    return created;
  });

  // `token` is the only time the plain value is ever exposed.
  res.status(201).json({ token: plain, ...publicToken(row) });
});

// Revoke a token (soft — keeps the row for audit/last-used history). Only the
// owner may revoke their own token; revoking an already-revoked token is a no-op
// returning the current state.
router.post("/api-tokens/:id/revoke", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), blockTokenAuth, async (req, res): Promise<void> => {
  const id = Number(req.params.id);
  if (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, []);
    const [existing] = await tx
      .select()
      .from(apiTokensTable)
      .where(and(eq(apiTokensTable.id, id), eq(apiTokensTable.userId, req.user!.id)))
      .for("update");
    if (!existing) return { kind: "missing" as const };
    if (existing.revokedAt) return { kind: "existing" as const, row: existing };
    const [updated] = await tx
      .update(apiTokensTable)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiTokensTable.id, id), eq(apiTokensTable.userId, req.user!.id)))
      .returning();
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "revoke",
      resource: "api_token",
      resourceId: id,
      changes: JSON.stringify({ name: existing.name }),
      ipAddress: getClientIp(req) ?? null,
    });
    return { kind: "updated" as const, row: updated };
  });
  if (result.kind === "missing") {
    res.status(404).json({ error: "Token not found" });
    return;
  }
  res.json(publicToken(result.row));
});

// Atomically replace an active token. The old token is revoked in the same
// transaction that creates its replacement, so rotation cannot leave two
// indefinitely active credentials. The new plain token is returned once.
router.post("/api-tokens/:id/rotate", crmAction("settings.edit"), requireAuth, requireRole(...ADMIN_ROLES), blockTokenAuth, async (req, res): Promise<void> => {
  if (adminMfaRequired(req.user!)) {
    res.status(403).json({ error: "API keys are disabled for accounts requiring two-step sign-in" });
    return;
  }
  const id = Number(req.params.id);
  if (!/^[1-9]\d*$/.test(String(req.params.id)) || !Number.isSafeInteger(id) || id > 2147483647) {
    res.status(400).json({ error: "Invalid id" });
    return;
  }
  const expiry = tokenExpiry(req.body?.expiresAt);
  if (expiry.error || !expiry.expiresAt) {
    res.status(400).json({ error: expiry.error || "expiresAt is required" });
    return;
  }
  const result = await db.transaction(async (tx) => {
    const grants = await lockWriteActor(tx, req, []);
    const active = and(eq(apiTokensTable.id, id), eq(apiTokensTable.userId, req.user!.id),
      isNull(apiTokensTable.revokedAt), or(isNull(apiTokensTable.expiresAt),
        gt(apiTokensTable.expiresAt, sql`clock_timestamp()`)));
    const [existing] = await tx.select().from(apiTokensTable).where(active).for("update");
    if (!existing || existing.revokedAt || !isScopeList(existing.scopes)) return null;
    if (!existing.scopes.every(scope => SCOPE_PERMISSIONS[scope].every(key => grants.has(key)))) {
      throw new WriteAuthorityChanged();
    }
    if (expiry.expiresAt!.getTime() <= Date.now()) return null;
    // Recheck the expiry after waiting for a concurrent revoke or rotation.
    const [retired] = await tx.update(apiTokensTable).set({ revokedAt: new Date() })
      .where(active).returning({ id: apiTokensTable.id });
    if (!retired) return null;
    const generated = generateToken();
    const [replacement] = await tx
      .insert(apiTokensTable)
      .values({
        userId: existing.userId,
        name: `${existing.name} (rotated)`.slice(0, 100),
        tokenHash: generated.hash,
        tokenPrefix: generated.prefix,
        scopes: existing.scopes,
        expiresAt: expiry.expiresAt,
        createdBy: req.user!.id,
      })
      .returning();
    await tx.insert(auditLogsTable).values({
      userId: req.user!.id,
      action: "rotate",
      resource: "api_token",
      resourceId: replacement.id,
      changes: JSON.stringify({ previousTokenId: existing.id, expiresAt: replacement.expiresAt }),
      ipAddress: getClientIp(req) ?? null,
    });
    return { plain: generated.plain, replacement, previous: existing };
  });
  if (!result) {
    res.status(404).json({ error: "Active token not found" });
    return;
  }
  res.status(201).json({ token: result.plain, ...publicToken(result.replacement) });
});

router.use(handleWriteAuthorityError);
export default router;
