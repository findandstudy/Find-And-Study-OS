import { db, leadsTable, studentsTable, agentsTable, branchesTable, channelAccountsTable } from "@workspace/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { toE164 } from "./phone";
import { activeAgencyBranches } from "../branchAssignment";

export interface IdentityCandidate {
  type: "lead" | "student" | "agent";
  id: number;
  displayName: string;
  email?: string | null;
  phone?: string | null;
}

export interface IdentityResolution {
  outcome: "strong" | "ambiguous" | "none";
  candidates: IdentityCandidate[];
}

/**
 * Resolve an external contact (a phone or email) to a lead/student/agent.
 * Phone matching is performed ONLY against the normalized phone_e164 columns.
 *
 * - "strong":     one search result. This alone never proves the sender's identity.
 * - "ambiguous":  more than one match -> show manual UI.
 * - "none":       no matches -> create unmatched conversation.
 */
export async function resolveIdentity(opts: {
  phone?: string | null;
  email?: string | null;
  // A legacy, normalized raw phone must participate in the same ambiguity
  // check as the E.164 and email matches, never in a second first-row lookup.
  legacyLeadPhone?: string | null;
  alternateEmail?: string | null;
}, executor: Pick<typeof db, "select"> = db): Promise<IdentityResolution> {
  const phoneE164 = toE164(opts.phone || null);
  const email = opts.email ? String(opts.email).trim().toLowerCase() : null;

  const alternate = opts.alternateEmail?.trim().toLowerCase();
  const extra = alternate && alternate !== email ? alternate : null;
  if (!phoneE164 && !email && !extra && !opts.legacyLeadPhone) {
    return { outcome: "none", candidates: [] };
  }

  const candidates: IdentityCandidate[] = [];

  if (phoneE164 || email || extra || opts.legacyLeadPhone) {
    const leads = await executor
      .select({
        id: leadsTable.id,
        firstName: leadsTable.firstName,
        lastName: leadsTable.lastName,
        email: leadsTable.email,
        phone: leadsTable.phone,
      })
      .from(leadsTable)
      .where(
        and(
          isNull(leadsTable.deletedAt),
          // Leads that have already been converted to a student record are the
          // SAME person — the student entry takes over as the canonical candidate.
          // Counting them separately would make a single person look "ambiguous".
          isNull(leadsTable.convertedStudentId),
          or(
            phoneE164 ? eq(leadsTable.phoneE164, phoneE164) : sql`false`,
            email ? eq(sql`lower(${leadsTable.email})`, email) : sql`false`,
            extra ? eq(sql`lower(${leadsTable.email})`, extra) : sql`false`,
            opts.legacyLeadPhone ? eq(leadsTable.phone, opts.legacyLeadPhone) : sql`false`,
          ),
        ),
      )
      .limit(10);

    for (const l of leads) {
      candidates.push({
        type: "lead",
        id: l.id,
        displayName: `${l.firstName} ${l.lastName}`.trim(),
        email: l.email,
        phone: l.phone,
      });
    }

    const students = await executor
      .select({
        id: studentsTable.id,
        firstName: studentsTable.firstName,
        lastName: studentsTable.lastName,
        email: studentsTable.email,
        phone: studentsTable.phone,
      })
      .from(studentsTable)
      .where(
        and(
          isNull(studentsTable.deletedAt),
          or(
            phoneE164 ? eq(studentsTable.phoneE164, phoneE164) : sql`false`,
            email ? eq(sql`lower(${studentsTable.email})`, email) : sql`false`,
            extra ? eq(sql`lower(${studentsTable.email})`, extra) : sql`false`,
          ),
        ),
      )
      .limit(10);

    for (const s of students) {
      candidates.push({
        type: "student",
        id: s.id,
        displayName: `${s.firstName} ${s.lastName}`.trim(),
        email: s.email,
        phone: s.phone,
      });
    }

    const agents = await executor
      .select({
        id: agentsTable.id,
        firstName: agentsTable.firstName,
        lastName: agentsTable.lastName,
        email: agentsTable.email,
        phone: agentsTable.phone,
      })
      .from(agentsTable)
      .where(
        or(
          phoneE164 ? eq(agentsTable.phoneE164, phoneE164) : sql`false`,
          email ? eq(sql`lower(${agentsTable.email})`, email) : sql`false`,
          extra ? eq(sql`lower(${agentsTable.email})`, extra) : sql`false`,
        ),
      )
      .limit(10);

    for (const a of agents) {
      candidates.push({
        type: "agent",
        id: a.id,
        displayName: `${a.firstName} ${a.lastName}`.trim(),
        email: a.email,
        phone: a.phone,
      });
    }
  }

  if (candidates.length === 1) return { outcome: "strong", candidates };
  if (candidates.length > 1) return { outcome: "ambiguous", candidates };
  return { outcome: "none", candidates: [] };
}

type IdentityTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Form submissions, channel events and extraction share the same lock order.
// These locks serialize lookups; they do not confer authority to link records.
export async function lockIdentityKeys(tx: IdentityTx, keys: (string | null)[]) {
  for (const key of [...new Set(keys.filter((value): value is string => !!value))].sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(7311, hashtext(${key}))`);
  }
}

export type SignedSender = {
  provider: "direct" | "zernio";
  accountId: number;
  receivingId: string;
  externalId: string;
  phoneE164: string;
};

// Call only after the provider has authenticated the webhook. Never accept
// contact metadata, form fields or extracted chat content as this proof.
export function signedWhatsAppSender(provider: SignedSender["provider"], accountId: number,
  receivingId: string | null | undefined, externalId: string, phone: unknown): SignedSender | undefined {
  if (!receivingId || !accountId || typeof phone !== "string" || !/^\+?[1-9]\d{6,14}$/.test(phone)) return;
  const number = "+" + phone.replace(/^\+/, "");
  if (externalId !== number && externalId !== number.slice(1)) return;
  if (toE164(number) !== number) return;
  return { provider, accountId, receivingId, externalId, phoneE164: number };
}

// Resolve against the signed sender alone. A second match from the contact's
// email can veto a link but can never supply the positive proof.
export async function verifiedOwner(tx: IdentityTx, proof: SignedSender, candidate: IdentityCandidate) {
  const accounts = await tx.select({ id: channelAccountsTable.id, active: channelAccountsTable.isActive,
    status: channelAccountsTable.status }).from(channelAccountsTable).where(and(
      eq(channelAccountsTable.channel, "whatsapp"), eq(channelAccountsTable.provider, proof.provider),
      eq(channelAccountsTable.externalAccountId, proof.receivingId),
    )).limit(2).for("share");
  if (accounts.length !== 1 || accounts[0].id !== proof.accountId || !accounts[0].active ||
      accounts[0].status !== "active") return false;

  const phone = proof.phoneE164;
  if (candidate.type === "agent") {
    const [agency] = await tx.select({ id: agentsTable.id }).from(agentsTable).where(and(
      eq(agentsTable.id, candidate.id), eq(agentsTable.phoneE164, phone), isNull(agentsTable.deletedAt),
      eq(agentsTable.status, "active"),
    )).for("share");
    if (!agency || !(await activeAgencyBranches(tx, agency.id)).length) return false;
  } else {
    const rows = candidate.type === "student"
      ? await tx.select({ branchId: studentsTable.branchId, agentId: studentsTable.agentId }).from(studentsTable).where(and(
        eq(studentsTable.id, candidate.id), eq(studentsTable.phoneE164, phone),
        eq(studentsTable.status, "active"), isNull(studentsTable.deletedAt),
      )).for("share")
      : await tx.select({ branchId: leadsTable.branchId, agentId: leadsTable.agentId }).from(leadsTable).where(and(
        eq(leadsTable.id, candidate.id), eq(leadsTable.phoneE164, phone),
        isNull(leadsTable.deletedAt), isNull(leadsTable.convertedStudentId),
      )).for("share");
    const owner = rows[0];
    if (!owner?.branchId) return false;
    const [branch] = await tx.select({ id: branchesTable.id }).from(branchesTable)
      .where(and(eq(branchesTable.id, owner.branchId), isNull(branchesTable.archivedAt))).for("share");
    if (!branch) return false;
    if (owner.agentId != null) {
      const [agency] = await tx.select({ id: agentsTable.id }).from(agentsTable)
        .where(and(eq(agentsTable.id, owner.agentId), isNull(agentsTable.deletedAt), eq(agentsTable.status, "active"))).for("share");
      if (!agency || !(await activeAgencyBranches(tx, agency.id)).includes(branch.id)) return false;
    }
  }
  const match = await resolveIdentity({ phone }, tx);
  return match.outcome === "strong" && match.candidates[0].type === candidate.type && match.candidates[0].id === candidate.id;
}
