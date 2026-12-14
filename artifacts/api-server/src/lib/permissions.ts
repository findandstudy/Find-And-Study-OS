import {
  db,
  usersTable,
  rolesTable,
  DEFAULT_ROLE_PERMISSIONS,
  getAllPermissions,
} from "@workspace/db";
import { and, eq, isNull, sql } from "drizzle-orm";

type PermUser = {
  branchId?: number | null;
  managingAgentId?: number | null;
  id: number;
  role: string;
  effectivePermissions?: string[];
};

// Only the platform Super Admin bypasses the configured role package. Every
// other role, including admin, uses the same stored/fallback permission source
// and remains subject to explicit per-user revocations.
const ALL_PERMISSION_ROLES = new Set(["super_admin"]);
const catalog = new Set(getAllPermissions());
const memberKeys = new Set([
  "leads", "students", "applications", "documents", "course_finder",
  "messages", "commissions", "view_commission_amount", "view_service_fee", "academy",
]);

// This transitional package is a ceiling, never an independent grant. It is
// built from a fresh server lookup, cannot be supplied in a request or session
// and expires with the request actor. New privileges take effect next request.
// It is not a signed tenant context or an institution/partner assignment.
type RequestPackage = Readonly<{
  version: 1;
  id: number;
  role: string;
  branchId: number | null;
  agencyId: number | null;
  grants: ReadonlySet<string>;
  switches: ReadonlySet<string>;
}>;
const packages = new WeakMap<PermUser, RequestPackage>();

export function bindRequestPackage(actor: PermUser, live: ReadonlySet<string>, switches: ReadonlySet<string>) {
  if (packages.has(actor)) throw new Error("request_package_already_bound");
  const grants = new Set([...live].filter(key => catalog.has(key)));
  const enabled = new Set([...switches].filter(key => actor.role === "agent_staff" && memberKeys.has(key)));
  packages.set(actor, Object.freeze({
    version: 1, id: actor.id, role: actor.role, branchId: actor.branchId ?? null,
    agencyId: actor.managingAgentId ?? null, grants, switches: enabled,
  }));
  return { grants: [...grants], switches: [...enabled] };
}

export function matchesRequestPackage(actor: PermUser) {
  const bound = packages.get(actor);
  return !bound || (bound.version === 1 && bound.id === actor.id && bound.role === actor.role &&
    bound.branchId === (actor.branchId ?? null) && bound.agencyId === (actor.managingAgentId ?? null));
}

export function limitToRequest(actor: PermUser, live: ReadonlySet<string>, kind: "grants" | "switches" = "grants") {
  const bound = packages.get(actor);
  if (!matchesRequestPackage(actor)) return new Set<string>();
  const known = kind === "grants" ? catalog : memberKeys;
  return new Set([...live].filter(key => known.has(key) && (!bound || bound[kind].has(key))));
}

export function defaultRoleGrants(role: string) {
  return Object.hasOwn(DEFAULT_ROLE_PERMISSIONS, role) ? DEFAULT_ROLE_PERMISSIONS[role] : [];
}

export function applyPermissionOverrides(
  base: Iterable<string>,
  overrides: Record<string, boolean> | null | undefined,
): Set<string> {
  // The database contains JSON. A cast must never turn a string such as
  // "false" into a grant or a malformed revocation into an inherited right.
  if ((!Array.isArray(base) && !(base instanceof Set)) ||
    Array.from(base).some(key => typeof key !== "string" || !key.trim())) return new Set();
  if (overrides != null && (typeof overrides !== "object" || Array.isArray(overrides)
    || Object.entries(overrides).some(([key, value]) => !key.trim() || typeof value !== "boolean"))) return new Set();
  const set = new Set(base);
  for (const [key, granted] of Object.entries(overrides ?? {})) {
    if (granted) set.add(key);
    else set.delete(key);
  }
  return set;
}

// An agency switch is a ceiling on the member's access. A role grant or
// individual true override cannot switch on a feature the agency disabled.
export function agencyMemberSwitches(raw: unknown, overrides: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set();
  const enabled = applyPermissionOverrides(raw, overrides as Record<string, boolean> | null);
  return new Set(raw.filter(key => memberKeys.has(key) && enabled.has(key)));
}

type MemberBinding = { id: number; role: string; branchId?: number | null; managingAgentId?: number | null };

export async function currentMemberSwitches(member: MemberBinding): Promise<Set<string>> {
  const agency = member.managingAgentId;
  if (member.role !== "agent_staff" || !agency || !Number.isSafeInteger(agency) || agency < 1) return new Set();
  const [current] = await db.select({
    switches: usersTable.agentStaffPermissions, overrides: usersTable.permissionOverrides,
  }).from(usersTable).where(and(
    eq(usersTable.id, member.id), eq(usersTable.role, "agent_staff"),
    eq(usersTable.managingAgentId, agency), eq(usersTable.isActive, true), isNull(usersTable.deletedAt),
    sql`exists (
      select 1 from agents owner join agent_branches link on link.agent_id=owner.id
      join branches b on b.id=link.branch_id and b.archived_at is null
      where owner.id=${agency} and owner.status='active' and owner.access_tier='full' and owner.deleted_at is null
        and (owner.parent_agent_id is null or exists (
          select 1 from agents parent join agent_branches pl on pl.agent_id=parent.id and pl.branch_id=b.id
          where parent.id=owner.parent_agent_id and parent.deleted_at is null and parent.parent_agent_id is null
            and parent.status='active' and parent.access_tier='full')))`,
    member.branchId == null ? isNull(usersTable.branchId) : eq(usersTable.branchId, member.branchId),
  ));
  return limitToRequest(member, agencyMemberSwitches(current?.switches, current?.overrides), "switches");
}

/**
 * Resolve the effective permission set for a user.
 *
 * Order of resolution:
 *   1. super_admin → all permissions.
 *   2. The stored role row (`roles.permissions`) is authoritative; falls back
 *      to the static DEFAULT_ROLE_PERMISSIONS only when no row exists.
 *   3. Per-user overrides (`users.permission_overrides`, a `{ key: boolean }`
 *      map) are applied last: `true` grants the key, `false` revokes it. This
 *      is a tri-state on top of the role default — keys absent from the map
 *      simply inherit the role.
 */
export async function getEffectivePermissionSet(user: PermUser): Promise<Set<string>> {
  if (!Number.isSafeInteger(user.id) || user.id < 1 || !matchesRequestPackage(user)) return new Set();
  const bound = packages.get(user);
  if (bound) return new Set(bound.grants);
  if (ALL_PERMISSION_ROLES.has(user.role)) {
    return new Set(catalog);
  }

  // authMiddleware resolves this from the same fresh users row it already
  // loads for every authenticated request. Reusing it removes two repeated DB
  // round-trips per permission check while preserving per-request revocation
  // semantics. Non-request callers safely fall back to the canonical DB path.
  if (user.effectivePermissions !== undefined) {
    return Array.isArray(user.effectivePermissions)
      ? limitToRequest(user, applyPermissionOverrides(user.effectivePermissions, null)) : new Set();
  }

  const [roleRow] = await db
    .select({ permissions: rolesTable.permissions })
    .from(rolesTable)
    .where(eq(rolesTable.name, user.role));

  const base = roleRow
    ? ((roleRow.permissions as string[] | null) ?? [])
    : defaultRoleGrants(user.role);

  const [u] = await db
    .select({ overrides: usersTable.permissionOverrides })
    .from(usersTable)
    .where(and(eq(usersTable.id, user.id), eq(usersTable.role, user.role),
      eq(usersTable.isActive, true), isNull(usersTable.deletedAt)));
  if (!u || (!roleRow && !Object.hasOwn(DEFAULT_ROLE_PERMISSIONS, user.role))) return new Set();
  return limitToRequest(user, applyPermissionOverrides(
    base, u.overrides as Record<string, boolean> | null,
  ));
}

export async function userHasPermission(user: PermUser, key: string): Promise<boolean> {
  if (!catalog.has(key)) return false;
  const set = await getEffectivePermissionSet(user);
  return set.has(key);
}

export type AssignmentVisibility =
  | "own"
  | "own_or_unassigned"
  | "assigned"
  | "all";

/**
 * Translate the independent records.view_others and records.view_unassigned
 * grants into a list-query visibility mode. Keeping this decision centralized
 * prevents a query optimization from accidentally treating one grant as the
 * other.
 */
export function getAssignmentVisibility(perms: ReadonlySet<string>): AssignmentVisibility {
  const viewOthers = perms.has("records.view_others");
  const viewUnassigned = perms.has("records.view_unassigned");
  if (viewOthers) return viewUnassigned ? "all" : "assigned";
  return viewUnassigned ? "own_or_unassigned" : "own";
}

/**
 * Decide whether a non-admin staff user may access a record based on its
 * assignment and the user's record-visibility permissions. Admin-tier roles
 * bypass this entirely (handled by callers via ADMIN_ROLES).
 *
 *   - Own records: always accessible.
 *   - Unassigned records: require `records.view_unassigned`.
 *   - Records assigned to someone else: require `records.view_others`.
 */
export function canAccessAssignedRecord(
  perms: Set<string>,
  assignedToId: number | null,
  userId: number,
): boolean {
  if (assignedToId === userId) return true;
  if (assignedToId === null) return perms.has("records.view_unassigned");
  return perms.has("records.view_others");
}
