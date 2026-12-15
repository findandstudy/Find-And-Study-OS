import { crmAction } from "../lib/auth";
import { financeAgency, financeBranch, ledgerScope, newLedgerScope, transactionScope, type FinanceActor } from "../lib/financeBranchScope";
import { enqueueLegacyNotification } from "../lib/legacyNotificationOutbox";
import { writeAuditInTransaction } from "../lib/transactionAudit";
import { commissionNetByCurrency, mergeCurrencyAmounts, singleCurrencyAmount, addCurrencyAmount, type CurrencyAmounts } from "@workspace/api-zod";
import { sparsePartial } from "../lib/zodPatch";
import { Router, type IRouter, type ErrorRequestHandler } from "express";
import { recordId, recordIds } from "../lib/recordId";
import { splitEvenMoneyInstallments } from "../lib/moneyInstallments";
import { createHash } from "node:crypto";
import { db, auditLogsTable, invoicesTable, commissionsTable, serviceFeesTable, financialTransactionsTable, financeMutationRequestsTable, agentsTable, programsTable, universitiesTable, usersTable, studentsTable, applicationsTable, settingsTable, staffCommissionsTable, staffCommissionPayoutsTable } from "@workspace/db";
import { eq, sql, and, desc, asc, inArray, isNull, or } from "drizzle-orm";
import { lockWriteActor, handleWriteAuthorityError } from "../lib/writeAuthority";
import { requireAuth, requireRole, requirePermission, requireAgentStaffPermission, logAudit } from "../lib/auth";
import { FINANCE_ROLES, STAFF_ROLES, AGENT_ROLES } from "../lib/roles";
import { z } from "zod";
import { validate, getValidated } from "../middlewares/validate";
import { getAgentRecord } from "../lib/agentVisibility";
import { privateSession } from "../lib/sensitiveRecordAccess";
import { dispatchNotification } from "../lib/notificationDispatcher";
import { getCurrentSeason } from "../lib/season";
import { loadCurrencyCatalog } from "../lib/currencyCatalog";
import * as XLSX from "xlsx";
import { callerOwnsObject, canonicalizeKey } from "../lib/objectAuthz";
import { ObjectStorageService } from "../lib/objectStorage";
import { validateUploadedFileBuffer } from "../lib/fileUploadValidation";
import { consumeFinalizedUploadGrantInDrizzle } from "../lib/uploadGrant";

import { effectiveCommissionStaff, withoutUnassignedAgentCommission } from "../lib/commissionFormPolicy";

const router: IRouter = Router();

const readFinance = ["finance.view"];
const readCommissions = [...readFinance, "finance.commissions_view"];
const manageCommissions = [...readCommissions, "finance.commissions_manage"];
const readFees = [...readFinance, "finance.service_fees_view"];
const manageFees = [...readFees, "finance.service_fees_manage"];
const readSummary = [...readCommissions, "finance.service_fees_view"];

router.use(["/finance", "/commissions", "/financial-transactions", "/service-fees", "/invoices",
  "/currencies-in-use", "/agent/finance-summary", "/agent/commissions", "/agent/service-fees"], (_req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
});
const financeAttachmentStorage = new ObjectStorageService();

async function prepareFinanceAttachment(actorUserId: number, fileUrl: string) {
  const objectKey = canonicalizeKey(fileUrl);
  if (!objectKey) throw new FinanceMutationError(400, "Invalid finance attachment path");
  if (!(await callerOwnsObject(actorUserId, fileUrl))) {
    throw new FinanceMutationError(403, "Finance attachment does not belong to this account");
  }
  const file = await financeAttachmentStorage.getObjectEntityFile(`/objects/${objectKey}`);
  const [metadata] = await file.getMetadata();
  const contentType = String(metadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  const extensions: Record<string, string> = {
    "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
  };
  const extension = extensions[contentType];
  if (!extension) throw new FinanceMutationError(400, "Finance attachment must be PDF, JPEG, PNG or WebP");
  const [bytes] = await file.download();
  if (bytes.length <= 0 || bytes.length > 10 * 1024 * 1024) {
    throw new FinanceMutationError(413, "Finance attachment is empty or exceeds 10 MB");
  }
  if (await validateUploadedFileBuffer(`receipt.${extension}`, contentType, bytes)) {
    throw new FinanceMutationError(400, "Finance attachment content is invalid");
  }
  return { objectPath: fileUrl, bytes, contentType };
}

const CONFIRMED_COMMISSION_STATUSES = ["confirmed", "collected_partial", "collected_full", "settled"] as const;
const INVOICE_STATUSES = ["draft", "sent", "paid", "overdue", "cancelled"] as const;
const invoiceCreateSchema = z.object({
  studentId: z.union([z.number(), z.string()]).refine(v => recordId(v) !== null).transform(v => Number(v)),
  amount: z.coerce.number().finite().positive().max(1_000_000_000),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).default("USD"),
  status: z.enum(INVOICE_STATUSES).default("draft"),
  dueDate: z.coerce.date().optional().nullable(),
  notes: z.string().trim().max(4000).optional().nullable(),
});
const invoiceUpdateSchema = sparsePartial(invoiceCreateSchema
  .omit({ studentId: true })
  .extend({ paidAt: z.coerce.date().optional().nullable() }))
  .refine((value) => Object.keys(value).length > 0, "At least one field is required");

function isConfirmedCommissionStatus(status: string | null | undefined): boolean {
  return CONFIRMED_COMMISSION_STATUSES.includes(status as typeof CONFIRMED_COMMISSION_STATUSES[number]);
}

function agentDisplayName(agent: {
  companyName?: string | null;
  businessName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string | null {
  return agent.companyName
    || agent.businessName
    || [agent.firstName, agent.lastName].filter(Boolean).join(" ").trim()
    || null;
}

function generateInvoiceNumber() {
  const ts = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `INV-${ts}-${rand}`;
}

function toNum(v: any): number {
  return parseFloat(String(v ?? 0)) || 0;
}

class FinanceMutationError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}

type LedgerTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

// Keep attribution stable until the ledger entry and its audit are committed.
async function lockLedgerParties(tx: LedgerTx, actor: FinanceActor, values: {
  applicationId?: number | null; studentId?: number | null; agentId?: number | null;
  subAgentId?: number | null; staffUserId?: number | null;
}) {
  const { applicationId, studentId, agentId, subAgentId, staffUserId } = values;
  if ([applicationId, studentId, agentId, subAgentId, staffUserId].some(id => id != null && recordId(id) === null))
    throw new FinanceMutationError(400, "Invalid finance reference");
  if (actor.role !== "super_admin") {
    const access = await tx.execute(sql`select 1 where ${newLedgerScope(actor, values)}`);
    if (!access.rows.length) throw new FinanceMutationError(403, "Finance reference outside your branch");
  }
  if (studentId != null) {
    const [student] = await tx.select({ id: studentsTable.id }).from(studentsTable)
      .where(and(eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt))).for("share");
    if (!student) throw new FinanceMutationError(409, "Student is no longer available");
  }
  if (applicationId != null) {
    const [app] = await tx.select({ studentId: applicationsTable.studentId, agentId: applicationsTable.agentId })
      .from(applicationsTable).where(and(eq(applicationsTable.id, applicationId), isNull(applicationsTable.deletedAt))).for("share");
    if (!app || app.studentId !== studentId || (agentId != null && app.agentId !== agentId && (subAgentId == null || app.agentId !== subAgentId)))
      throw new FinanceMutationError(409, "Finance references do not match the application");
  }
  if (agentId != null || subAgentId != null) {
    const ids = [agentId, subAgentId].filter((id): id is number => id != null);
    const agents = await tx.select({ id: agentsTable.id, parent: agentsTable.parentAgentId }).from(agentsTable)
      .where(and(inArray(agentsTable.id, ids), isNull(agentsTable.deletedAt), eq(agentsTable.status, "active")))
      .orderBy(asc(agentsTable.id)).for("share");
    if (agents.length !== ids.length || (subAgentId != null && (agentId == null || !agents.some(a => a.id === subAgentId && a.parent === agentId))))
      throw new FinanceMutationError(409, "Invalid agency relationship");
  }
  if (staffUserId != null) {
    const [staff] = await tx.select({ id: usersTable.id }).from(usersTable)
      .where(and(eq(usersTable.id, staffUserId), isNull(usersTable.deletedAt), eq(usersTable.isActive, true),
        inArray(usersTable.role, STAFF_ROLES))).for("share");
    if (!staff) throw new FinanceMutationError(409, "Invalid staff assignment");
  }
}

async function lockUnsettledCommissions(tx: LedgerTx, actor: FinanceActor, filter: { ids: number[] } | { names: string[] }) {
  const rows = await tx.select({ id: commissionsTable.id, name: commissionsTable.universityName,
    collected: commissionsTable.universityCollected, paid: commissionsTable.agentPaid,
    subPaid: commissionsTable.subAgentPaid, offset: commissionsTable.offsetAmount, status: commissionsTable.status })
    .from(commissionsTable).where(and(ledgerScope(actor, commissionsTable, true), "ids" in filter ? inArray(commissionsTable.id, filter.ids)
      : inArray(commissionsTable.universityName, filter.names)))
    .orderBy(asc(commissionsTable.id)).limit(2001).for("update");
  if (rows.length > 2000) throw new FinanceMutationError(400, "Select at most 2000 records");
  if ("ids" in filter ? rows.length !== filter.ids.length : new Set(rows.map(r => r.name)).size !== filter.names.length)
    throw new FinanceMutationError(404, "One or more commissions were not found");
  const ids = rows.map(r => r.id);
  // A row lock prevents a new referencing FK while both settlement histories are checked.
  const [payment] = await tx.select({ id: financialTransactionsTable.id }).from(financialTransactionsTable)
    .where(inArray(financialTransactionsTable.commissionId, ids)).limit(1);
  const [payout] = await tx.select({ id: staffCommissionPayoutsTable.id }).from(staffCommissionPayoutsTable)
    .where(inArray(staffCommissionPayoutsTable.commissionId, ids)).limit(1);
  if (payment || payout || rows.some(r => [r.collected, r.paid, r.subPaid, r.offset].some(v => Number(v ?? 0) !== 0)
    || ["collected_partial", "collected_full", "settled"].includes(r.status)))
    throw new FinanceMutationError(409, "Reconcile recorded payments before deleting a commission");
  return ids;
}

async function lockFeeDeletion(tx: LedgerTx, actor: FinanceActor, ids: number[]) {
  const rows = await tx.select({ first: serviceFeesTable.firstInstallmentPaidAt, second: serviceFeesTable.secondInstallmentPaidAt,
    status: serviceFeesTable.status }).from(serviceFeesTable).where(and(ledgerScope(actor, serviceFeesTable, true), inArray(serviceFeesTable.id, ids)))
    .orderBy(asc(serviceFeesTable.id)).for("update");
  if (rows.length !== ids.length) throw new FinanceMutationError(404, "One or more service fees were not found");
  if (rows.some(r => r.first || r.second || ["partial", "paid", "partially_paid", "fully_paid"].includes(r.status)))
    throw new FinanceMutationError(409, "Reconcile recorded installments before deleting a service fee");
}

function validatePartyChanges(updates: Record<string, unknown>, current: Record<string, unknown>, locked: boolean) {
  let changed = false;
  for (const key of ["studentId", "applicationId", "agentId", "subAgentId", "staffUserId"]) {
    if (updates[key] === undefined) continue;
    if (updates[key] !== null) {
      const id = recordId(updates[key]);
      if (id === null) throw new FinanceMutationError(400, "Invalid finance reference");
      updates[key] = id;
    }
    if (updates[key] !== current[key]) changed = true;
  }
  if (changed && locked) throw new FinanceMutationError(409, "Reconcile payments before changing the recipient");
  return changed;
}

function financeHash(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function stableFinancePayload(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableFinancePayload).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${stableFinancePayload(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

async function prepareFinanceMutation(
  tx: LedgerTx,
  actor: FinanceActor,
  scope: string,
  rawKey: string,
  payload: unknown,
): Promise<{
  keyHash: string | null;
  requestHash: string | null;
  replay: Record<string, unknown> | null;
}> {
  const key = rawKey.trim();
  if (!key) return { keyHash: null, requestHash: null, replay: null };
  if (key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new FinanceMutationError(400, "Idempotency-Key is invalid");
  }
  const keyHash = financeHash(`${scope}\0${key}`);
  const requestHash = financeHash(stableFinancePayload(actor.role === "super_admin"
    ? payload : { role: actor.role, branchId: actor.branchId, payload }));

  // The advisory lock makes the read/claim atomic even before a row exists.
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance-idempotency:${keyHash}`}, 0))`);
  const [existing] = await tx
    .select()
    .from(financeMutationRequestsTable)
    .where(eq(financeMutationRequestsTable.keyHash, keyHash))
    .limit(1);
  if (!existing) return { keyHash, requestHash, replay: null };
  if (existing.createdBy !== actor.id || existing.scope !== scope || existing.requestHash !== requestHash) {
    throw new FinanceMutationError(409, "Idempotency-Key was already used for a different finance request");
  }
  // Replaying the prior response must not restore access after a student transfer.
  if (actor.role !== "super_admin") {
    const response = existing.response as Record<string, unknown>;
    const lines = Array.isArray(response.distributed) ? response.distributed : [response];
    const ids = lines.map(line => recordId(line?.commissionId));
    if (!ids.length || ids.some(id => id === null)) throw new FinanceMutationError(403, "Receipt unavailable");
    const rows = await tx.select({ id: commissionsTable.id }).from(commissionsTable)
      .where(and(inArray(commissionsTable.id, ids as number[]), ledgerScope(actor, commissionsTable, true))).for("share");
    if (rows.length !== ids.length) throw new FinanceMutationError(403, "Receipt unavailable");
  }
  return { keyHash, requestHash, replay: existing.response as Record<string, unknown> };
}

async function persistFinanceMutation(
  tx: any,
  context: { keyHash: string | null; requestHash: string | null },
  scope: string,
  response: Record<string, unknown>,
  createdBy: number,
): Promise<void> {
  if (!context.keyHash || !context.requestHash) return;
  await tx.insert(financeMutationRequestsTable).values({
    keyHash: context.keyHash,
    scope,
    requestHash: context.requestHash,
    response,
    createdBy,
  });
}

function sendFinanceMutationError(res: any, error: unknown): boolean {
  if (!(error instanceof FinanceMutationError)) return false;
  res.status(error.status).json({ error: error.message, ...(error.details ?? {}) });
  return true;
}

// Currency normalization preserves any valid ISO-shaped code so that
// admin-added currencies (e.g. CHF, SAR) flow into per-currency
// aggregation buckets WITHOUT being collapsed into USD. This is critical:
// the system never mixes totals across currencies, so an unrecognised
// code must stay in its own bucket rather than poison the USD bucket.
function normCurrency(c: any): string {
  const s = String(c ?? "USD").toUpperCase().trim();
  return /^[A-Z]{2,5}$/.test(s) ? s : "USD";
}

type CommBucket = {
  allProgramFees: number;
  allUniversityCommission: number;
  allAgentCommission: number;
  allSubAgentCommission: number;
  allStaffCommission: number;
  potentialUniversityCommission: number;
  potentialAgentCommission: number;
  confirmedUniversityCommission: number;
  confirmedAgentCommission: number;
  totalUniversityCommission: number;
  totalUniversityCollected: number;
  totalAgentCommission: number;
  totalAgentPaid: number;
  totalSubAgentCommission: number;
  totalSubAgentPaid: number;
  totalStaffCommission: number;
  totalNetAgency: number;
  totalOffsetAmount: number;
  paidToAgents: number;
  paidToSubAgents: number;
  collectedFromUniversities: number;
  pendingToCollect: number;
  pendingToPay: number;
  pendingToPaySubAgents: number;
  totalStaffPayouts?: number;
  staffPayable?: number;
};
function emptyCommBucket(): CommBucket {
  return {
    allProgramFees: 0, allUniversityCommission: 0, allAgentCommission: 0, allSubAgentCommission: 0, allStaffCommission: 0,
    potentialUniversityCommission: 0, potentialAgentCommission: 0,
    confirmedUniversityCommission: 0, confirmedAgentCommission: 0,
    totalUniversityCommission: 0, totalUniversityCollected: 0,
    totalAgentCommission: 0, totalAgentPaid: 0,
    totalSubAgentCommission: 0, totalSubAgentPaid: 0,
    totalStaffCommission: 0,
    totalNetAgency: 0, totalOffsetAmount: 0,
    paidToAgents: 0, paidToSubAgents: 0,
    collectedFromUniversities: 0,
    pendingToCollect: 0, pendingToPay: 0, pendingToPaySubAgents: 0,
  };
}
function buildCommissionsByCurrency(rows: any[]): Record<string, CommBucket> {
  const buckets: Record<string, CommBucket> = {};
  for (const c of rows) {
    const cur = normCurrency(c.currency);
    const b = buckets[cur] ?? (buckets[cur] = emptyCommBucket());
    const uAmt = toNum(c.universityCommissionAmount);
    const uColl = toNum(c.universityCollected);
    const aAmt = toNum(c.agentCommissionAmount);
    const aPaid = toNum(c.agentPaid);
    const saAmt = toNum(c.subAgentCommissionAmount);
    const saPaid = toNum(c.subAgentPaid);
    const staffAmt = toNum(c.staffCommissionAmount);
    // Read-only gross projections retain the listing's all-active-row scope,
    // including potential rows. Confirmed finance buckets below are unchanged.
    b.allProgramFees += toNum(c.programFee);
    b.allUniversityCommission += uAmt;
    b.allAgentCommission += aAmt;
    b.allSubAgentCommission += saAmt;
    if (staffAmt !== 0) {
      const staffCurrency = normCurrency(c.staffCommissionCurrency || c.currency);
      (buckets[staffCurrency] ?? (buckets[staffCurrency] = emptyCommBucket())).allStaffCommission += staffAmt;
    }
    if (c.status === "potential") {
      b.potentialUniversityCommission += uAmt;
      b.potentialAgentCommission += aAmt;
    } else if (isConfirmedCommissionStatus(c.status)) {
      // Only explicitly confirmed lifecycle states feed actual finance totals.
      b.totalUniversityCommission += uAmt;
      b.totalUniversityCollected += uColl;
      b.totalAgentCommission += aAmt;
      b.totalAgentPaid += aPaid;
      b.totalSubAgentCommission += saAmt;
      b.totalSubAgentPaid += saPaid;
      for (const [code, amount] of Object.entries(commissionNetByCurrency(c))) {
        const netBucket = buckets[code] ?? (buckets[code] = emptyCommBucket());
        netBucket.totalNetAgency += amount;
      }
      b.totalOffsetAmount += toNum(c.offsetAmount);
      b.paidToAgents += aPaid;
      b.paidToSubAgents += saPaid;
      b.collectedFromUniversities += uColl;
      if (staffAmt !== 0) {
        const staffCurrency = normCurrency(c.staffCommissionCurrency || c.currency);
        (buckets[staffCurrency] ?? (buckets[staffCurrency] = emptyCommBucket())).totalStaffCommission += staffAmt;
      }
      b.confirmedUniversityCommission += uAmt;
      b.confirmedAgentCommission += aAmt;
      b.pendingToCollect += (uAmt - uColl);
      b.pendingToPay += (aAmt - aPaid);
      b.pendingToPaySubAgents += (saAmt - saPaid);
    }
  }
  return buckets;
}

function commissionBucketAmounts(buckets: Record<string, CommBucket>, field: keyof CommBucket): CurrencyAmounts {
  return Object.fromEntries(Object.entries(buckets).filter(([, bucket]) => Number(bucket[field] ?? 0) !== 0).map(([code, bucket]) => [code, Number(bucket[field] ?? 0)]));
}

type FeeBucket = {
  totalServiceFees: number;
  totalCollected: number;
  potentialTotal: number;
  confirmedTotal: number;
};
function emptyFeeBucket(): FeeBucket {
  return { totalServiceFees: 0, totalCollected: 0, potentialTotal: 0, confirmedTotal: 0 };
}
function buildFeesByCurrency(rows: any[]): Record<string, FeeBucket> {
  const buckets: Record<string, FeeBucket> = {};
  for (const f of rows) {
    const cur = normCurrency(f.currency);
    const b = buckets[cur] ?? (buckets[cur] = emptyFeeBucket());
    const total = toNum(f.totalAmount);
    const collected = toNum(f.firstInstallmentPaidAt ? f.firstInstallmentAmount : 0) + toNum(f.secondInstallmentPaidAt ? f.secondInstallmentAmount : 0);
    b.totalServiceFees += total;
    if (f.financeStatus === "potential") b.potentialTotal += total;
    else if (f.financeStatus === "confirmed") {
      b.confirmedTotal += total;
      b.totalCollected += collected;
    }
  }
  return buckets;
}

type AgentCommBucket = { potential: number; confirmed: number; paid: number; pending: number };
function buildAgentCommByCurrency(rows: any[], isSubAgent: boolean): Record<string, AgentCommBucket> {
  const buckets: Record<string, AgentCommBucket> = {};
  for (const c of rows) {
    const cur = normCurrency(c.currency);
    const b = buckets[cur] ?? (buckets[cur] = { potential: 0, confirmed: 0, paid: 0, pending: 0 });
    const amt = toNum(isSubAgent ? c.subAgentCommissionAmount : c.agentCommissionAmount);
    const paid = toNum(isSubAgent ? c.subAgentPaid : c.agentPaid);
    if (c.status === "potential") b.potential += amt;
    else if (["confirmed", "collected_partial", "collected_full", "settled"].includes(c.status)) b.confirmed += amt;
    b.paid += paid;
    if (c.status !== "potential") b.pending += (amt - paid);
  }
  return buckets;
}
function buildAgentFeeByCurrency(rows: any[]): Record<string, AgentCommBucket> {
  const buckets: Record<string, AgentCommBucket> = {};
  for (const f of rows) {
    const cur = normCurrency(f.currency);
    const b = buckets[cur] ?? (buckets[cur] = { potential: 0, confirmed: 0, paid: 0, pending: 0 });
    const total = toNum(f.totalAmount);
    const collected = toNum(f.firstInstallmentPaidAt ? f.firstInstallmentAmount : 0) + toNum(f.secondInstallmentPaidAt ? f.secondInstallmentAmount : 0);
    if (f.financeStatus === "potential") b.potential += total;
    else if (f.financeStatus === "confirmed") b.confirmed += total;
    b.paid += collected;
    if (f.status !== "paid") b.pending += (total - collected);
  }
  return buckets;
}

async function enrichWithNames<T extends { staffUserId?: number | null; agentId?: number | null; applicationId?: number | null; studentId?: number | null }>(
  actor: FinanceActor, rows: T[]
): Promise<(T & { agentName: string | null; agentCode: string | null; staffName: string | null; effectiveStaffUserId: number | null })[]> {
  if (rows.length === 0) return [];
  const agentIds = [...new Set(rows.map(r => r.agentId).filter((x): x is number => x != null))];
  const appIds = [...new Set(rows.map(r => r.applicationId).filter((x): x is number => x != null))];
  const stuIds = [...new Set(rows.map(r => r.studentId).filter((x): x is number => x != null))];
  const [agents, apps, stus] = await Promise.all([
    agentIds.length > 0 ? db.select({
      id: agentsTable.id,
      firstName: agentsTable.firstName,
      lastName: agentsTable.lastName,
      companyName: agentsTable.companyName,
      businessName: agentsTable.businessName,
      agencyCode: agentsTable.agencyCode,
    }).from(agentsTable).where(and(financeAgency(actor, agentsTable.id), inArray(agentsTable.id, agentIds))) : Promise.resolve([]),
    appIds.length > 0 ? db.select({ id: applicationsTable.id, assignedToId: applicationsTable.assignedToId }).from(applicationsTable).where(and(financeBranch(actor, applicationsTable.branchId), inArray(applicationsTable.id, appIds))) : Promise.resolve([]),
    stuIds.length > 0 ? db.select({ id: studentsTable.id, assignedToId: studentsTable.assignedToId }).from(studentsTable).where(and(financeBranch(actor, studentsTable.branchId), inArray(studentsTable.id, stuIds))) : Promise.resolve([]),
  ]);
  const staffUserIds = [...new Set([
    ...rows.map(r => r.staffUserId),
    ...apps.map(a => a.assignedToId),
    ...stus.map(s => s.assignedToId),
  ].filter((x): x is number => x != null))];
  const staffUsers = staffUserIds.length > 0
    ? await db.select({ id: usersTable.id, firstName: usersTable.firstName, lastName: usersTable.lastName }).from(usersTable).where(and(financeBranch(actor, usersTable.branchId), inArray(usersTable.id, staffUserIds)))
    : [];
  const agentMap = new Map<number, { name: string | null; code: string | null }>(agents.map(a => [a.id, {
    name: agentDisplayName(a),
    code: a.agencyCode || null,
  }]));
  const appToStaff = new Map<number, number | null>(apps.map(a => [a.id, a.assignedToId]));
  const stuToStaff = new Map<number, number | null>(stus.map(s => [s.id, s.assignedToId]));
  const staffMap = new Map<number, string | null>(staffUsers.map(u => [u.id, `${u.firstName || ""} ${u.lastName || ""}`.trim() || null]));
  return rows.map(r => {
    const agent = r.agentId != null ? agentMap.get(r.agentId) : null;
    const agentName = agent?.name ?? null;
    const agentCode = agent?.code ?? null;
    const suid = effectiveCommissionStaff(r.staffUserId, r.applicationId != null ? appToStaff.get(r.applicationId) : null, r.studentId != null ? stuToStaff.get(r.studentId) : null);
    const staffName = suid != null ? (staffMap.get(suid) ?? null) : null;
    return { ...r, agentName, agentCode, staffName, effectiveStaffUserId: suid };
  });
}

function calcCommissionAmounts(body: any) {
  const programFee = toNum(body.programFee);
  const uRate = toNum(body.universityCommissionRate);
  const aRate = toNum(body.agentCommissionRate);
  const saRate = toNum(body.subAgentCommissionRate);
  const uAmount = body.universityCommissionAmount !== undefined
    ? toNum(body.universityCommissionAmount)
    : programFee > 0 && uRate > 0 ? (programFee * uRate) / 100 : 0;
  const aAmount = body.agentCommissionAmount !== undefined
    ? toNum(body.agentCommissionAmount)
    : uAmount > 0 && aRate > 0 ? (uAmount * aRate) / 100 : 0;
  const saAmount = body.subAgentCommissionAmount !== undefined
    ? toNum(body.subAgentCommissionAmount)
    : aAmount > 0 && saRate > 0 ? (aAmount * saRate) / 100 : 0;
  return { uAmount, aAmount, saAmount };
}

/* ─── CURRENCIES IN USE ──────────────────────────────────────── */

router.get("/currencies-in-use", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFinance), async (req, res): Promise<void> => {
  try {
    const [progRows, commRows, feeRows, catalog] = await Promise.all([
      db.selectDistinct({ currency: programsTable.currency }).from(programsTable),
      db.selectDistinct({ currency: commissionsTable.currency }).from(commissionsTable).where(ledgerScope(req.user!, commissionsTable)),
      db.selectDistinct({ currency: serviceFeesTable.currency }).from(serviceFeesTable).where(ledgerScope(req.user!, serviceFeesTable)),
      loadCurrencyCatalog(),
    ]);
    const set = new Set<string>();
    for (const r of [...progRows, ...commRows, ...feeRows]) {
      const raw = String((r as any).currency ?? "").toUpperCase().trim();
      if (/^[A-Z]{2,5}$/.test(raw)) set.add(raw);
    }
    // Strict intersection: only codes that BOTH appear in real data AND
    // are configured in catalog_options. If an admin deactivates/deletes
    // a currency, it disappears from selectors even if legacy rows still
    // exist (those rows are reported via the delete usage-check instead).
    const ordered = catalog.ordered.filter(c => set.has(c));
    res.json({ currencies: ordered });
  } catch {
    res.json({ currencies: [] });
  }
});

/* ─── FINANCE HELPER ENDPOINTS ──────────────────────────────── */

router.get("/finance/student-search", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFinance), async (req, res): Promise<void> => {
  const q = String(req.query.q || "").trim();
  const limit = Math.min(parseInt(String(req.query.limit || "10"), 10), 20);
  if (q.length < 2) { res.json({ data: [] }); return; }
  const term = `%${q}%`;
  const rows = await db.select({
    id: studentsTable.id,
    firstName: studentsTable.firstName,
    lastName: studentsTable.lastName,
    email: studentsTable.email,
    assignedToId: studentsTable.assignedToId,
    agentId: studentsTable.agentId,
  })
  .from(studentsTable)
  .where(and(
    financeBranch(req.user!, studentsTable.branchId),
    isNull(studentsTable.deletedAt),
    sql`(${studentsTable.firstName} ilike ${term} OR ${studentsTable.lastName} ilike ${term} OR ${studentsTable.email} ilike ${term} OR concat(${studentsTable.firstName}, ' ', ${studentsTable.lastName}) ilike ${term})`
  ))
  .orderBy(desc(studentsTable.id))
  .limit(limit);
  res.json({ data: rows.map(r => ({ id: r.id, name: `${r.firstName || ""} ${r.lastName || ""}`.trim(), email: r.email, assignedToId: r.assignedToId, agentId: r.agentId })) });
});

router.get("/finance/student-applications/:studentId", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFinance), async (req, res): Promise<void> => {
  const studentId = parseInt(String(req.params.studentId), 10);
  if (isNaN(studentId)) { res.json({ data: [] }); return; }
  const [student] = await db.select({ assignedToId: studentsTable.assignedToId }).from(studentsTable)
    .where(and(financeBranch(req.user!, studentsTable.branchId), eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }
  const rows = await db.select({
    id: applicationsTable.id,
    universityName: applicationsTable.universityName,
    programName: applicationsTable.programName,
    stage: applicationsTable.stage,
    season: applicationsTable.season,
    agentId: applicationsTable.agentId,
    assignedToId: applicationsTable.assignedToId,
    universityId: applicationsTable.universityId,
    programId: applicationsTable.programId,
    currency: applicationsTable.currency,
    serviceFeeAmount: applicationsTable.serviceFeeAmount,
    universityType: universitiesTable.universityType,
  })
  .from(applicationsTable)
  .leftJoin(universitiesTable, eq(universitiesTable.id, applicationsTable.universityId))
  .where(and(financeBranch(req.user!, applicationsTable.branchId), isNull(applicationsTable.deletedAt), eq(applicationsTable.studentId, studentId)))
  .orderBy(desc(applicationsTable.createdAt))
  .limit(30);
  res.json({
    studentAssignedToId: student?.assignedToId ?? null,
    data: rows.map(row => ({
      ...row,
      isStateUniversity: ["state", "public"].includes(String(row.universityType || "").toLowerCase()),
    })),
  });
});

/* ─── UNIVERSITY RECEIVABLES & COLLECTION ───────────────────── */

router.get("/finance/university-receivables", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { season } = req.query as Record<string, string>;
  const conditions: any[] = [
    ledgerScope(req.user!, commissionsTable),
    sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full', 'settled')`,
  ];
  if (season) conditions.push(eq(commissionsTable.season, season));

  const rows = await db
    .select({
      universityName: commissionsTable.universityName,
      currency: commissionsTable.currency,
      totalConfirmed: sql<string>`COALESCE(SUM(${commissionsTable.universityCommissionAmount}::numeric), 0)`,
      totalCollected: sql<string>`COALESCE(SUM(${commissionsTable.universityCollected}::numeric), 0)`,
    })
    .from(commissionsTable)
    .where(and(...conditions))
    .groupBy(commissionsTable.universityName, commissionsTable.currency)
    .orderBy(asc(commissionsTable.universityName));

  const data = rows
    .filter(r => r.universityName)
    .map(r => ({
      universityName: r.universityName!,
      currency: r.currency || "USD",
      totalConfirmed: toNum(r.totalConfirmed),
      totalCollected: toNum(r.totalCollected),
      remaining: Math.max(0, toNum(r.totalConfirmed) - toNum(r.totalCollected)),
    }))
    .filter(r => r.remaining > 0.001);

  res.json({ data });
});

const uniCollectionBodySchema = z.object({
  universityName: z.string().min(1),
  currency: z.string().min(1),
  amount: z.number().positive(),
  transactionDate: z.string().min(1),
  reference: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  season: z.string().optional(),
});

router.post("/finance/university-collection", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), validate({ body: uniCollectionBodySchema }), async (req, res): Promise<void> => {
  const { universityName, currency, amount, transactionDate, reference, notes, season } =
    getValidated<{ body: typeof uniCollectionBodySchema }>(req).body;
  const parsedDate = new Date(transactionDate);
  if (Number.isNaN(parsedDate.getTime())) {
    res.status(400).json({ error: "transactionDate is invalid" });
    return;
  }

  const scope = "university-collection";
  const payload = { universityName, currency, amount, transactionDate, reference: reference ?? null, notes: notes ?? null, season: season ?? null };
  try {
    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, manageCommissions);
      const mutation = await prepareFinanceMutation(
        tx,
        req.user!,
        scope,
        String(req.headers["idempotency-key"] ?? ""),
        payload,
      );
      if (mutation.replay) return { response: mutation.replay, replayed: true };

      const businessLock = `finance:university:${universityName}:${normCurrency(currency)}:${season ?? "all"}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${businessLock}, 0))`);

      const collectionConditions: any[] = [
        ledgerScope(req.user!, commissionsTable, true),
        eq(commissionsTable.universityName, universityName),
        eq(commissionsTable.currency, currency),
        sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full')`,
        sql`${commissionsTable.universityCommissionAmount}::numeric > ${commissionsTable.universityCollected}::numeric`,
      ];
      if (season) collectionConditions.push(eq(commissionsTable.season, season));
      const rows = await tx.select().from(commissionsTable)
        .where(and(...collectionConditions))
        .orderBy(asc(commissionsTable.confirmedAt), asc(commissionsTable.id)).for("update");
      if (rows.length === 0) {
        throw new FinanceMutationError(400, "No receivable balance for this university/currency");
      }

      const totalRemaining = rows.reduce((sum, row) =>
        sum + Math.max(0, toNum(row.universityCommissionAmount) - toNum(row.universityCollected)), 0);
      if (amount > totalRemaining + 0.001) {
        throw new FinanceMutationError(400, "Amount exceeds remaining balance", { remaining: totalRemaining });
      }

      let leftover = amount;
      const distributed: { commissionId: number; amount: number }[] = [];
      for (const row of rows) {
        if (leftover <= 0.001) break;
        const rowRemaining = Math.max(0, toNum(row.universityCommissionAmount) - toNum(row.universityCollected));
        if (rowRemaining <= 0.001) continue;
        const toApply = Math.min(rowRemaining, leftover);
        leftover -= toApply;
        distributed.push({ commissionId: row.id, amount: Number(toApply.toFixed(2)) });
      }

      for (const distribution of distributed) {
        await tx.insert(financialTransactionsTable).values({
          commissionId: distribution.commissionId,
          type: "collection",
          amount: String(distribution.amount),
          currency: normCurrency(currency),
          transactionDate: parsedDate,
          reference: reference || null,
          universityName,
          notes: notes || null,
        });
        await recalculateCommissionFinancials(distribution.commissionId, tx);
      }

      const response: Record<string, unknown> = {
        distributed,
        updatedRemaining: Math.max(0, totalRemaining - amount),
      };
      await writeAuditInTransaction(tx,req.user!.id,"record_university_collection","commission",distributed[0]?.commissionId,{universityName,currency,amount,count:distributed.length},req.ip);
      await persistFinanceMutation(tx, mutation, scope, response, req.user!.id);
      return { response, replayed: false };
    });


    res.status(result.replayed ? 200 : 201).json({ ...result.response, replayed: result.replayed });
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }
});

/* ─── AGENT PAYABLES & AGENT PAYMENT ────────────────────────── */

router.get("/finance/agent-payables", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { season } = req.query as Record<string, string>;

  const rows = await db.execute<{
    agentId: number;
    agentName: string;
    currency: string;
    totalAgentCommission: string;
    totalAgentPaid: string;
    remaining: string;
  }>(sql`
    SELECT
      c.agent_id AS "agentId",
      COALESCE(
        a.company_name,
        a.business_name,
        NULLIF(TRIM(CONCAT(a.first_name, ' ', a.last_name)), ''),
        CONCAT('Agent #', c.agent_id::text)
      ) AS "agentName",
      c.currency,
      SUM(c.agent_commission_amount::numeric) AS "totalAgentCommission",
      SUM(c.agent_paid::numeric)              AS "totalAgentPaid",
      SUM(c.agent_commission_amount::numeric - c.agent_paid::numeric) AS remaining
    FROM (SELECT * FROM commissions WHERE ${ledgerScope(req.user!, commissionsTable)}) c
    LEFT JOIN agents a ON a.id = c.agent_id
    WHERE c.agent_id IS NOT NULL
      AND c.status NOT IN ('potential', 'excluded')
      AND c.agent_commission_amount::numeric > 0
      ${season ? sql`AND c.season = ${season}` : sql``}
    GROUP BY c.agent_id, a.first_name, a.last_name, a.company_name, a.business_name, c.currency
    HAVING SUM(c.agent_commission_amount::numeric - c.agent_paid::numeric) > 0.001
    ORDER BY "agentName", c.currency
  `);

  res.json({ data: rows.rows });
});

const agentPaymentBodySchema = z.object({
  agentId: z.number().int().positive(),
  currency: z.string().min(1).max(10),
  amount: z.number().positive(),
  transactionDate: z.string().min(1),
  reference: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
  season: z.string().optional(),
});

router.post("/finance/agent-payment", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), validate({ body: agentPaymentBodySchema }), async (req, res): Promise<void> => {
  const { agentId, currency, amount, transactionDate, reference, notes, season } =
    getValidated<{ body: typeof agentPaymentBodySchema }>(req).body;
  const parsedDate = new Date(transactionDate);
  if (Number.isNaN(parsedDate.getTime())) {
    res.status(400).json({ error: "transactionDate is invalid" });
    return;
  }

  const scope = "agent-payment";
  const payload = { agentId, currency, amount, transactionDate, reference: reference ?? null, notes: notes ?? null, season: season ?? null };
  try {
    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, manageCommissions);
      const mutation = await prepareFinanceMutation(
        tx,
        req.user!,
        scope,
        String(req.headers["idempotency-key"] ?? ""),
        payload,
      );
      if (mutation.replay) return { response: mutation.replay, replayed: true };

      const businessLock = `finance:agent:${agentId}:${normCurrency(currency)}:${season ?? "all"}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${businessLock}, 0))`);

      const [agent] = await tx.select().from(agentsTable).where(and(financeAgency(req.user!, agentsTable.id), eq(agentsTable.id, agentId)));
      if (!agent) throw new FinanceMutationError(400, "Agent not found");

      const paymentConditions: any[] = [
        ledgerScope(req.user!, commissionsTable, true),
        eq(commissionsTable.agentId, agentId),
        eq(commissionsTable.currency, currency),
        sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full', 'settled')`,
        sql`${commissionsTable.agentCommissionAmount}::numeric > ${commissionsTable.agentPaid}::numeric`,
      ];
      if (season) paymentConditions.push(eq(commissionsTable.season, season));
      const rows = await tx.select().from(commissionsTable)
        .where(and(...paymentConditions))
        .orderBy(asc(commissionsTable.confirmedAt), asc(commissionsTable.id)).for("update");
      if (rows.length === 0) {
        throw new FinanceMutationError(400, "No agent commission balance for this agent/currency");
      }

      const totalRemaining = rows.reduce((sum, row) =>
        sum + Math.max(0, toNum(row.agentCommissionAmount) - toNum(row.agentPaid)), 0);
      if (amount > totalRemaining + 0.001) {
        throw new FinanceMutationError(400, "Amount exceeds remaining agent balance", { remaining: totalRemaining });
      }

      let toDistribute = amount;
      const distributed: { commissionId: number; amount: number }[] = [];
      for (const row of rows) {
        if (toDistribute <= 0.001) break;
        const rowRemaining = Math.max(0, toNum(row.agentCommissionAmount) - toNum(row.agentPaid));
        if (rowRemaining <= 0.001) continue;
        const take = Math.min(toDistribute, rowRemaining);
        distributed.push({ commissionId: row.id, amount: Number(take.toFixed(2)) });
        toDistribute -= take;
      }

      const resolvedAgentName = agentDisplayName(agent);
      for (const distribution of distributed) {
        await tx.insert(financialTransactionsTable).values({
          commissionId: distribution.commissionId,
          type: "agent_payment",
          amount: String(distribution.amount),
          currency: normCurrency(currency),
          transactionDate: parsedDate,
          reference: reference || null,
          agentId,
          agentName: resolvedAgentName,
          notes: notes || null,
        });
        await recalculateCommissionFinancials(distribution.commissionId, tx);
      }

      const response: Record<string, unknown> = {
        distributed,
        updatedRemaining: Math.max(0, totalRemaining - amount),
      };
      await writeAuditInTransaction(tx,req.user!.id,"create_agent_payment","financial_transaction",agentId,{agentId,currency,amount},req.ip);
      await persistFinanceMutation(tx, mutation, scope, response, req.user!.id);
      return { response, replayed: false };
    });


    res.status(result.replayed ? 200 : 201).json({ ...result.response, replayed: result.replayed });
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }
});

/* ─── STAFF COMMISSION PAYABLES ─────────────────────────────── */

router.get("/finance/staff-payables", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { season } = req.query as Record<string, string>;

  const rows = await db.execute<{
    staffUserId: number;
    staffName: string;
    currency: string;
    totalStaffCommission: string;
    totalPaid: string;
    remaining: string;
  }>(sql`
    SELECT
      c.staff_user_id AS "staffUserId",
      COALESCE(
        NULLIF(TRIM(CONCAT(u.first_name, ' ', u.last_name)), ''),
        u.email,
        CONCAT('Staff #', c.staff_user_id::text)
      ) AS "staffName",
      c.staff_commission_currency AS currency,
      SUM(c.staff_commission_amount::numeric) AS "totalStaffCommission",
      COALESCE(SUM(paid_sub.paid), 0) AS "totalPaid",
      SUM(c.staff_commission_amount::numeric) - COALESCE(SUM(paid_sub.paid), 0) AS remaining
    FROM (SELECT * FROM commissions WHERE ${ledgerScope(req.user!, commissionsTable)}) c
    LEFT JOIN users u ON u.id = c.staff_user_id
    LEFT JOIN LATERAL (
      SELECT COALESCE(SUM(p.amount::numeric), 0) AS paid
      FROM staff_commission_payouts p
      WHERE p.commission_id = c.id AND p.deleted_at IS NULL
        AND p.currency = COALESCE(NULLIF(c.staff_commission_currency, ''), c.currency, 'USD')
    ) paid_sub ON true
    WHERE c.staff_user_id IS NOT NULL
      AND c.status NOT IN ('potential', 'excluded')
      AND c.staff_commission_amount::numeric > 0
      ${season ? sql`AND c.season = ${season}` : sql``}
    GROUP BY c.staff_user_id, u.first_name, u.last_name, u.email, c.staff_commission_currency
    HAVING SUM(c.staff_commission_amount::numeric) - COALESCE(SUM(paid_sub.paid), 0) > 0.001
    ORDER BY "staffName", c.staff_commission_currency
  `);

  res.json({ data: rows.rows });
});

const staffCommissionPaymentBodySchema = z.object({
  staffUserId: z.number().int().positive(),
  currency: z.string().min(1).max(10),
  amount: z.number().positive(),
  transactionDate: z.string().min(1),
  reference: z.string().optional().nullable(),
  attachmentUrl: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

router.post("/finance/staff-commission-payment", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), validate({ body: staffCommissionPaymentBodySchema }), async (req, res): Promise<void> => {
  const { staffUserId, currency, amount, transactionDate, reference, attachmentUrl, notes } =
    getValidated<{ body: typeof staffCommissionPaymentBodySchema }>(req).body;
  const paidAt = new Date(transactionDate);
  if (Number.isNaN(paidAt.getTime())) {
    res.status(400).json({ error: "transactionDate is invalid" });
    return;
  }
  // The payout ledger stores numeric(12,2): do not acknowledge fractions that
  // PostgreSQL would silently round to a different or zero payment.
  const amountCents = Math.round(amount * 100);
  if (!Number.isSafeInteger(amountCents) || amountCents < 1 || amount > 9999999999.99 || Math.abs(amount * 100 - amountCents) > 1e-5) {
    res.status(400).json({ error: "amount must be a positive two-decimal amount" });
    return;
  }
  const scope = `staff-commission-payment:${req.user!.id}`;
  const payload = { staffUserId, currency, amount, transactionDate, reference: reference ?? null, attachmentUrl: attachmentUrl ?? null, notes: notes ?? null };
  try {
    const result = await db.transaction(async (tx) => {
      await lockWriteActor(tx, req, manageCommissions);
      const mutation = await prepareFinanceMutation(tx, req.user!, scope, String(req.headers["idempotency-key"] ?? ""), payload);
      if (mutation.replay) return { response: mutation.replay, replayed: true };
      // Serialize balance reads and all FIFO writes for this staff/currency,
      // including callers using different keys or no idempotency header.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:staff:${staffUserId}:${currency}`}, 0))`);
      const [staffUser] = await tx.select({ id: usersTable.id }).from(usersTable).where(and(financeBranch(req.user!, usersTable.branchId), eq(usersTable.id, staffUserId)));
      if (!staffUser) throw new FinanceMutationError(400, "Staff user not found");
      const commRows = await tx.select().from(commissionsTable).where(and(
        ledgerScope(req.user!, commissionsTable, true),
        eq(commissionsTable.staffUserId, staffUserId),
        eq(commissionsTable.staffCommissionCurrency, currency),
        sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full', 'settled')`,
        sql`${commissionsTable.staffCommissionAmount}::numeric > 0`,
      )).orderBy(asc(commissionsTable.confirmedAt), asc(commissionsTable.id)).for("update");
      if (commRows.length === 0) throw new FinanceMutationError(400, "No staff commission balance for this staff/currency");
      const payoutRows = await tx.select({
        commissionId: staffCommissionPayoutsTable.commissionId,
        total: sql<string>`COALESCE(SUM(${staffCommissionPayoutsTable.amount}::numeric), 0)`,
      }).from(staffCommissionPayoutsTable).where(and(
        inArray(staffCommissionPayoutsTable.commissionId, commRows.map(row => row.id)),
        eq(staffCommissionPayoutsTable.currency, currency),
        isNull(staffCommissionPayoutsTable.deletedAt),
      )).groupBy(staffCommissionPayoutsTable.commissionId);
      const payoutByComm = new Map(payoutRows.map(row => [row.commissionId, toNum(row.total)]));
      const eligible = commRows.map(row => ({ ...row, remainingCents: Math.round((toNum(row.staffCommissionAmount) - (payoutByComm.get(row.id) ?? 0)) * 100) })).filter(row => row.remainingCents > 0);
      const totalCents = eligible.reduce((sum, row) => sum + row.remainingCents, 0);
      if (amountCents > totalCents) throw new FinanceMutationError(400, "Amount exceeds remaining staff balance");
      let leftover = amountCents;
      const distributed: { commissionId: number; amount: number }[] = [];
      for (const row of eligible) {
        if (leftover <= 0) break;
        const cents = Math.min(leftover, row.remainingCents);
        const take = cents / 100;
        await tx.insert(staffCommissionPayoutsTable).values({
          commissionId: row.id, staffUserId, amount: take.toFixed(2), currency, paidAt,
          reference: reference || null, attachmentUrl: attachmentUrl || null, notes: notes || null, createdBy: req.user!.id,
        });
        distributed.push({ commissionId: row.id, amount: take });
        leftover -= cents;
      }
      // Audit and the replay receipt commit with the money, never before it.
      await tx.insert(auditLogsTable).values({
        userId: req.user!.id, action: "create_staff_commission_payment", resource: "staff_commission_payout", resourceId: staffUserId,
        ipAddress: req.ip || null, changes: JSON.stringify({ staffUserId, currency, amount, count: distributed.length }),
      });
      const response = { distributed, updatedRemaining: (totalCents - amountCents) / 100 };
      await persistFinanceMutation(tx, mutation, scope, response, req.user!.id);
      return { response, replayed: false };
    });
    res.status(result.replayed ? 200 : 201).json({ ...result.response, ...(result.replayed ? { replayed: true } : {}) });
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }
});

/* ─── COMMISSIONS ────────────────────────────────────────────── */

const COMMISSION_PATCH_FIELDS = [
  "status", "season", "currency", "studentName", "universityName", "programName",
  "isStateUniversity", "programFee", "universityCommissionRate", "universityCommissionAmount",
  "universityCollected", "agentCommissionRate", "agentCommissionAmount", "agentPaid",
  "subAgentId", "subAgentCommissionRate", "subAgentCommissionAmount", "subAgentPaid",
  "staffUserId", "staffCommissionAmount", "staffCommissionCurrency",
  "confirmedAt", "offsetAmount", "studentId", "agentId", "applicationId", "notes",
];

router.get("/commissions", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { agentId, staffUserId, status, season, search, page = "1", limit = "100", includeExcluded } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = [ledgerScope(req.user!, commissionsTable)];
  if (agentId) conditions.push(eq(commissionsTable.agentId, parseInt(agentId, 10)));
  if (status) conditions.push(eq(commissionsTable.status, status));
  if (season) conditions.push(eq(commissionsTable.season, season));
  if (search) {
    conditions.push(
      sql`(${commissionsTable.studentName} ilike ${"%" + search + "%"} OR ${commissionsTable.universityName} ilike ${"%" + search + "%"})`
    );
  }
  if (staffUserId) {
    const staffId = parseInt(staffUserId, 10);
    if (!isNaN(staffId)) {
      conditions.push(sql`(
        COALESCE(${commissionsTable.staffUserId},
          (SELECT assigned_to_id FROM applications WHERE id = ${commissionsTable.applicationId}),
          (SELECT assigned_to_id FROM students WHERE id = ${commissionsTable.studentId})) = ${staffId}
      )`);
    }
  }
  if (includeExcluded !== "true" && includeExcluded !== "1") {
    conditions.push(sql`${commissionsTable.status} != 'excluded'`);
  }

  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(commissionsTable).where(whereClause);
  const rawData = await db.select().from(commissionsTable).where(whereClause).limit(limitNum).offset(offset)
    .orderBy(desc(commissionsTable.createdAt));
  const data = await enrichWithNames(req.user!, rawData);

  const summaryConditions = conditions.filter(c => c !== sql`${commissionsTable.status} != 'excluded'`);
  summaryConditions.push(sql`${commissionsTable.status} != 'excluded'`);
  const activeOnly = await db.select().from(commissionsTable).where(
    summaryConditions.length > 0 ? and(...summaryConditions) : undefined
  );

  // Query staff commission payouts for the active commission set (for staffPayable)
  const activeCommissionIds = activeOnly.map(c => c.id);
  const staffPayoutsByCurrency: Record<string, number> = {};
  if (activeCommissionIds.length > 0) {
    const payoutRows = await db.select({
      currency: staffCommissionPayoutsTable.currency,
      total: sql<string>`coalesce(sum(${staffCommissionPayoutsTable.amount}::numeric), 0)`,
    }).from(staffCommissionPayoutsTable)
      .where(and(
        inArray(staffCommissionPayoutsTable.commissionId, activeCommissionIds),
        isNull(staffCommissionPayoutsTable.deletedAt)
      ))
      .groupBy(staffCommissionPayoutsTable.currency);
    for (const row of payoutRows) {
      const cur = normCurrency(row.currency);
      staffPayoutsByCurrency[cur] = (staffPayoutsByCurrency[cur] || 0) + toNum(row.total);
    }
  }

  const byCurrency = buildCommissionsByCurrency(activeOnly);
  for (const code of Object.keys(staffPayoutsByCurrency)) byCurrency[code] ??= emptyCommBucket();
  // Enrich each currency bucket with staffPayable
  for (const [cur, bucket] of Object.entries(byCurrency)) {
    bucket.totalStaffPayouts = staffPayoutsByCurrency[cur] ?? 0;
    bucket.staffPayable = Math.max(0, bucket.totalStaffCommission - (staffPayoutsByCurrency[cur] ?? 0));
  }

  // Only confirmed (non-potential) rows count toward staff commission totals

  const summary = {
    potentialCount: activeOnly.filter(c => c.status === "potential").length,
    confirmedCount: activeOnly.filter(c => c.status === "confirmed").length,
    totalUniversityCommission: activeOnly.reduce((s, c) => s + toNum(c.universityCommissionAmount), 0),
    totalUniversityCollected: activeOnly.reduce((s, c) => s + toNum(c.universityCollected), 0),
    totalAgentCommission: activeOnly.reduce((s, c) => s + toNum(c.agentCommissionAmount), 0),
    totalAgentPaid: activeOnly.reduce((s, c) => s + toNum(c.agentPaid), 0),
    totalSubAgentCommission: activeOnly.reduce((s, c) => s + toNum(c.subAgentCommissionAmount), 0),
    totalSubAgentPaid: activeOnly.reduce((s, c) => s + toNum(c.subAgentPaid), 0),
    totalStaffCommission: singleCurrencyAmount(commissionBucketAmounts(byCurrency, "totalStaffCommission")),
    totalStaffPayouts: singleCurrencyAmount(commissionBucketAmounts(byCurrency, "totalStaffPayouts")),
    staffPayable: singleCurrencyAmount(commissionBucketAmounts(byCurrency, "staffPayable")),
    staffPayableByCurrency: commissionBucketAmounts(byCurrency, "staffPayable"),
    // Net Income = University − Agent − SubAgent − Staff
    totalNetAgency: singleCurrencyAmount(activeOnly.reduce((amounts, c) => mergeCurrencyAmounts(amounts, commissionNetByCurrency(c)), {} as CurrencyAmounts)),
    totalNetAgencyByCurrency: activeOnly.reduce((amounts, c) => mergeCurrencyAmounts(amounts, commissionNetByCurrency(c)), {} as CurrencyAmounts),
    totalOffsetAmount: activeOnly.reduce((s, c) => s + toNum(c.offsetAmount), 0),
    byCurrency,
  };

  res.json({
    data,
    summary,
    meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) },
  });
});

const postCommissionBodySchema = z.object({
  applicationId: z.number().int().optional().nullable(),
  studentId: z.number().int().optional().nullable(),
  agentId: z.number().int().optional().nullable(),
  subAgentId: z.number().int().optional().nullable(),
  staffUserId: z.number().int().optional().nullable(),
  studentName: z.string().optional().nullable(),
  universityName: z.string().optional().nullable(),
  programName: z.string().optional().nullable(),
  isStateUniversity: z.boolean().optional().default(false),
  season: z.string().optional().nullable(),
  currency: z.string().default("USD"),
  programFee: z.number().optional().nullable(),
  universityCommissionRate: z.number().optional().nullable(),
  agentCommissionRate: z.number().optional().nullable(),
  universityCommissionAmount: z.number().optional().nullable(),
  agentCommissionAmount: z.number().optional().nullable(),
  subAgentCommissionRate: z.number().optional().nullable(),
  subAgentCommissionAmount: z.number().optional().nullable(),
  staffCommissionAmount: z.number().optional().nullable(),
  staffCommissionCurrency: z.string().optional().nullable(),
  universityCollected: z.number().optional().default(0),
  agentPaid: z.number().optional().default(0),
  subAgentPaid: z.number().optional().default(0),
  offsetAmount: z.number().optional().default(0),
  status: z.string().default("potential"),
  notes: z.string().optional().nullable(),
});

router.post("/commissions", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), validate({ body: postCommissionBodySchema }), async (req, res): Promise<void> => {
  let body = getValidated<{ body: typeof postCommissionBodySchema }>(req).body;
  try { body = withoutUnassignedAgentCommission(body); }
  catch (error) { res.status(409).json({ error: (error as Error).message }); return; }
  const {
    applicationId, studentId, agentId, subAgentId, staffUserId,
    studentName, universityName, programName, isStateUniversity,
    season: bodySeason, currency,
    programFee, universityCommissionRate, agentCommissionRate,
    universityCommissionAmount, agentCommissionAmount,
    subAgentCommissionRate, subAgentCommissionAmount,
    staffCommissionAmount, staffCommissionCurrency,
    universityCollected, agentPaid, subAgentPaid, offsetAmount,
    status, notes,
  } = body;
  const season = bodySeason || (await getCurrentSeason());

  const { uAmount, aAmount, saAmount } = calcCommissionAmounts({
    programFee, universityCommissionRate, agentCommissionRate,
    universityCommissionAmount, agentCommissionAmount,
    subAgentCommissionRate, subAgentCommissionAmount,
  });

  const [commission] = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageCommissions);
    await lockLedgerParties(tx, req.user!, { studentId, applicationId, agentId, subAgentId, staffUserId });
    const [commission] = await tx.insert(commissionsTable).values({
    applicationId: applicationId ?? null,
    studentId: studentId ?? null,
    agentId: agentId ?? null,
    subAgentId: subAgentId ?? null,
    staffUserId: staffUserId ?? null,
    studentName: studentName || null,
    universityName: universityName || null,
    programName: programName || null,
    isStateUniversity: isStateUniversity ?? false,
    season,
    currency,
    programFee: programFee != null ? String(programFee) : null,
    universityCommissionRate: universityCommissionRate != null ? String(universityCommissionRate) : null,
    universityCommissionAmount: uAmount > 0 ? String(uAmount) : (universityCommissionAmount != null ? String(universityCommissionAmount) : null),
    universityCollected: String(universityCollected ?? 0),
    agentCommissionRate: agentCommissionRate != null ? String(agentCommissionRate) : null,
    agentCommissionAmount: aAmount > 0 ? String(aAmount) : (agentCommissionAmount != null ? String(agentCommissionAmount) : null),
    agentPaid: String(agentPaid ?? 0),
    subAgentCommissionRate: subAgentCommissionRate != null ? String(subAgentCommissionRate) : null,
    subAgentCommissionAmount: saAmount > 0 ? String(saAmount) : (subAgentCommissionAmount != null ? String(subAgentCommissionAmount) : null),
    subAgentPaid: String(subAgentPaid ?? 0),
    staffCommissionAmount: staffCommissionAmount != null ? String(staffCommissionAmount) : undefined,
    staffCommissionCurrency: staffCommissionCurrency || null,
    status,
    offsetAmount: String(offsetAmount ?? 0),
    notes: notes || null,
  }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_commission", "commission", commission.id, { studentName, universityName }, req.ip);
    return [commission];
  });

  try {
    await dispatchNotification({
      actorUserId: req.user!.id,
      event: "finance.commission_confirmed",
      title: "Commission Created",
      body: `A new commission has been created for ${studentName || "student"} — ${universityName || "University"}.`,
      actionUrl: `/staff/finance`,
      icon: "DollarSign",
      templateVars: { studentName: studentName || "", universityName: universityName || "", programName: programName || "" },
    });
  } catch {}

  res.status(201).json(commission);
});

router.get("/commissions/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const [c] = await db.select().from(commissionsTable).where(and(ledgerScope(req.user!, commissionsTable), eq(commissionsTable.id, id)));
  if (!c) { res.status(404).json({ error: "Commission not found" }); return; }
  res.json(c);
});

router.patch("/commissions/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }

  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body)) { res.status(400).json({ error: "Invalid update" }); return; }
  const result = await db.transaction(async tx => {
    await lockWriteActor(tx, req, manageCommissions);
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:commission:${id}`}, 0))`);
    const [current] = await tx.select().from(commissionsTable).where(and(ledgerScope(req.user!, commissionsTable, true), eq(commissionsTable.id, id))).for("update");
    if (!current) { throw new FinanceMutationError(404, "Commission not found"); }
    let body: Record<string, any> = req.body;
    // Only a deliberate form calculation/payee edit normalizes old rates. Merely
    // reading the record or updating a note never rewrites historical money.
    if (["agentId", "agentCommissionRate", "agentCommissionAmount", "subAgentId", "subAgentCommissionRate", "subAgentCommissionAmount", "agentPaid", "subAgentPaid", "programFee", "universityCommissionRate", "universityCommissionAmount"].some(key => key in body)) {
      try {
        const normalized = withoutUnassignedAgentCommission({ ...current, ...body,
          agentPaid: Math.max(Number(current.agentPaid || 0), Number(body.agentPaid || 0)),
          subAgentPaid: Math.max(Number(current.subAgentPaid || 0), Number(body.subAgentPaid || 0)),
        });
        if (normalized.agentId == null) {
          const [payment] = await tx.select({ id: financialTransactionsTable.id }).from(financialTransactionsTable)
            .where(and(eq(financialTransactionsTable.commissionId, id), inArray(financialTransactionsTable.type, ["agent_payment", "sub_agent_payment"]))).limit(1);
          if (payment) throw new Error("Historical agent payments exist. Reconcile the payment recipient before removing the agent.");
        }
        if (normalized.agentId == null) body = { ...body, agentId: null, agentCommissionRate: 0, agentCommissionAmount: 0, subAgentId: null, subAgentCommissionRate: 0, subAgentCommissionAmount: 0 };
      } catch (error) { throw new FinanceMutationError(409, (error as Error).message); }
    }
    const updates: Record<string, unknown> = {};
    for (const key of COMMISSION_PATCH_FIELDS) {
      if (body[key] !== undefined) updates[key] = body[key];
    }
    if (validatePartyChanges(updates, current, false)) {
      // Recipient changes require the same settlement checks as removal.
      await lockUnsettledCommissions(tx, req.user!, { ids: [id] });
      await lockLedgerParties(tx, req.user!, { ...current, ...updates });
    }
    if (req.body.universityCommissionRate !== undefined || req.body.programFee !== undefined || req.body.agentCommissionRate !== undefined || req.body.subAgentCommissionRate !== undefined) {
      const merged = { ...current, ...body };
      const { uAmount, aAmount, saAmount } = calcCommissionAmounts(merged);
      if (!req.body.universityCommissionAmount && uAmount > 0) updates.universityCommissionAmount = String(uAmount);
      if (!req.body.agentCommissionAmount && aAmount > 0) updates.agentCommissionAmount = String(aAmount);
      if (!req.body.subAgentCommissionAmount && saAmount > 0) updates.subAgentCommissionAmount = String(saAmount);
    }

    if (req.body.status === "confirmed" && !req.body.confirmedAt) {
      updates.confirmedAt = current.confirmedAt ?? new Date();
    } else if (updates.confirmedAt != null) {
      const date = typeof updates.confirmedAt === "string" ? new Date(updates.confirmedAt) : null;
      if (!date || !Number.isFinite(date.getTime())) throw new FinanceMutationError(400, "Invalid confirmation date");
      updates.confirmedAt = date;
    }

    if (Object.keys(updates).length === 0) { throw new FinanceMutationError(400, "No valid fields"); }
    const [commission] = await tx.update(commissionsTable).set(updates).where(eq(commissionsTable.id, id)).returning();
    if (!commission) { throw new FinanceMutationError(404, "Commission not found"); }
    await writeAuditInTransaction(tx,req.user!.id,"update_commission","commission",id,updates,req.ip);
    return { commission, updates };
  }).catch(error => { if (sendFinanceMutationError(res, error)) return null; throw error; });
  if (!result) return;
  const { commission, updates } = result;

  res.json(commission);
});

router.post("/commissions/bulk-delete", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const numericIds = recordIds(req.body?.ids);
  if (!numericIds) { res.status(400).json({ error: "Provide 1 to 2000 valid IDs" }); return; }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageCommissions);
    await lockUnsettledCommissions(tx, req.user!, { ids: numericIds });
    await tx.delete(commissionsTable).where(inArray(commissionsTable.id, numericIds));
    await writeAuditInTransaction(tx, req.user!.id, "bulk_delete_commissions", "commission", null as any, { count: numericIds.length, ids: numericIds }, req.ip);

  });
  res.json({ deleted: numericIds.length });
});

router.post("/commissions/bulk-delete-by-university", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const parsed = z.array(z.string().min(1).max(500).refine(s => s.trim() !== "")).min(1).max(2000)
    .safeParse(req.body?.universityNames);
  if (!parsed.success) { res.status(400).json({ error: "Provide valid university names" }); return; }
  const names = [...new Set(parsed.data)];
  const deleted = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageCommissions);
    const ids = await lockUnsettledCommissions(tx, req.user!, { names });
    await tx.delete(commissionsTable).where(inArray(commissionsTable.id, ids));
    await writeAuditInTransaction(tx, req.user!.id, "bulk_delete_commissions_by_university", "commission", null as any,
      { count: ids.length, ids, universityNames: names }, req.ip);
    return ids.length;
  });
  res.json({ deleted });
});

router.delete("/commissions/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageCommissions);
    await lockUnsettledCommissions(tx, req.user!, { ids: [id] });
    await tx.delete(commissionsTable).where(eq(commissionsTable.id, id));
    await writeAuditInTransaction(tx, req.user!.id, "delete_commission", "commission", id, {}, req.ip);

  });
  res.sendStatus(204);
});

/* ─── SERVICE FEES ───────────────────────────────────────────── */

function validFeeDecimal(value: unknown) {
  return (typeof value === "string" || typeof value === "number") &&
    /^\d{1,10}(?:\.\d{1,2})?$/.test(String(value).trim());
}

const SERVICE_FEE_PATCH_FIELDS = [
  "financeStatus", "season", "currency", "totalAmount", "payerType",
  "studentName", "universityName", "isStateUniversity",
  "firstInstallmentAmount", "firstInstallmentPaidAt",
  "secondInstallmentAmount", "secondInstallmentPaidAt",
  "studentId", "agentId", "applicationId", "notes",
];

router.get("/service-fees", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFees), async (req, res): Promise<void> => {
  const { studentId, agentId, staffUserId, status, financeStatus, season, page = "1", limit = "100", includeExcluded } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = [ledgerScope(req.user!, serviceFeesTable)];
  if (studentId) conditions.push(eq(serviceFeesTable.studentId, parseInt(studentId, 10)));
  if (agentId) conditions.push(eq(serviceFeesTable.agentId, parseInt(agentId, 10)));
  if (status) conditions.push(eq(serviceFeesTable.status, status));
  if (financeStatus) conditions.push(eq(serviceFeesTable.financeStatus, financeStatus));
  if (season) conditions.push(eq(serviceFeesTable.season, season));
  if (staffUserId) {
    const staffId = parseInt(staffUserId, 10);
    if (!isNaN(staffId)) {
      conditions.push(sql`(
        ${serviceFeesTable.applicationId} IN (SELECT id FROM applications WHERE assigned_to_id = ${staffId})
        OR (${serviceFeesTable.applicationId} IS NULL AND ${serviceFeesTable.studentId} IN (SELECT id FROM students WHERE assigned_to_id = ${staffId}))
      )`);
    }
  }
  if (includeExcluded !== "true" && includeExcluded !== "1") {
    conditions.push(sql`${serviceFeesTable.financeStatus} != 'excluded'`);
  }
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(serviceFeesTable).where(whereClause);
  const rawServiceData = await db.select().from(serviceFeesTable).where(whereClause).limit(limitNum).offset(offset)
    .orderBy(desc(serviceFeesTable.createdAt));
  const data = await enrichWithNames(req.user!, rawServiceData);

  const sfSummaryConditions = conditions.filter(c => c !== sql`${serviceFeesTable.financeStatus} != 'excluded'`);
  sfSummaryConditions.push(sql`${serviceFeesTable.financeStatus} != 'excluded'`);
  const activeOnly = await db.select().from(serviceFeesTable).where(
    sfSummaryConditions.length > 0 ? and(...sfSummaryConditions) : undefined
  );
  const summary = {
    totalServiceFees: activeOnly.reduce((s, f) => s + toNum(f.totalAmount), 0),
    totalCollected: activeOnly.reduce((s, f) => s + toNum(f.firstInstallmentPaidAt ? f.firstInstallmentAmount : 0) + toNum(f.secondInstallmentPaidAt ? f.secondInstallmentAmount : 0), 0),
    pendingCount: activeOnly.filter(f => f.status === "pending").length,
    partialCount: activeOnly.filter(f => f.status === "partial").length,
    paidCount: activeOnly.filter(f => f.status === "paid").length,
    potentialCount: activeOnly.filter(f => f.financeStatus === "potential").length,
    confirmedCount: activeOnly.filter(f => f.financeStatus === "confirmed").length,
    potentialTotal: activeOnly.filter(f => f.financeStatus === "potential").reduce((s, f) => s + toNum(f.totalAmount), 0),
    confirmedTotal: activeOnly.filter(f => f.financeStatus === "confirmed").reduce((s, f) => s + toNum(f.totalAmount), 0),
    byCurrency: buildFeesByCurrency(activeOnly),
  };

  res.json({ data, summary, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
});

router.post("/service-fees", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      req.body.firstInstallmentPaidAt != null || req.body.secondInstallmentPaidAt != null ||
      (req.body.notes != null && (typeof req.body.notes !== "string" || req.body.notes.length > 4000 || req.body.notes.includes("\0")))) {
    res.status(400).json({ error: "Create the service fee before recording a payment" });
    return;
  }
  const {
    applicationId, studentId,
    payerType = "student",
    financeStatus = "potential",
    totalAmount, notes,
  } = req.body;
  const parsedApplicationId = recordId(applicationId);
  const parsedStudentId = recordId(studentId);
  if (parsedApplicationId === null || parsedStudentId === null) {
    res.status(400).json({ error: "A linked student and application are required" });
    return;
  }

  const [application] = await db.select({
    updatedAt: applicationsTable.updatedAt,
    id: applicationsTable.id,
    studentId: applicationsTable.studentId,
    agentId: applicationsTable.agentId,

    universityId: applicationsTable.universityId,
    universityName: applicationsTable.universityName,
    season: applicationsTable.season,
    currency: applicationsTable.currency,
    serviceFeeAmount: applicationsTable.serviceFeeAmount,
    universityType: universitiesTable.universityType,
  })
    .from(applicationsTable)
    .leftJoin(universitiesTable, eq(universitiesTable.id, applicationsTable.universityId))
    .where(and(
      financeBranch(req.user!, applicationsTable.branchId),
      eq(applicationsTable.id, parsedApplicationId),
      eq(applicationsTable.studentId, parsedStudentId),
      isNull(applicationsTable.deletedAt),
    ));
  if (!application) {
    res.status(400).json({ error: "The selected application does not belong to this student" });
    return;
  }
  const [student] = await db.select({
    id: studentsTable.id,
    firstName: studentsTable.firstName,
    lastName: studentsTable.lastName,
  }).from(studentsTable).where(and(financeBranch(req.user!, studentsTable.branchId), eq(studentsTable.id, parsedStudentId), isNull(studentsTable.deletedAt)));
  if (!student) {
    res.status(400).json({ error: "Student not found" });
    return;
  }

  if (!["student", "agent"].includes(payerType)) {
    res.status(400).json({ error: "Invalid payer" });
    return;
  }
  const linkedAmount = toNum(application.serviceFeeAmount);
  const total = linkedAmount > 0 ? linkedAmount : (validFeeDecimal(totalAmount) ? Number(totalAmount) : NaN);
  if (total <= 0) { res.status(400).json({ error: "totalAmount must be positive" }); return; }
  let installments: ReturnType<typeof splitEvenMoneyInstallments>;
  try {
    if (total > 9999999999.99) throw new RangeError("Fee exceeds ledger precision");
    installments = splitEvenMoneyInstallments(total);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    res.status(400).json({ error: "totalAmount must be representable as a positive two-decimal fee" });
    return;
  }
  const studentName = `${student.firstName || ""} ${student.lastName || ""}`.trim();
  const universityName = application.universityName || null;
  const season = application.season || (await getCurrentSeason());
  const currency = normCurrency(application.currency);
  const isStateUniversity = ["state", "public"].includes(String(application.universityType || "").toLowerCase());
  if (!["potential", "confirmed", "excluded"].includes(financeStatus)) {
    res.status(400).json({ error: "Invalid financeStatus" });
    return;
  }

  const [fee] = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageFees);
    await lockLedgerParties(tx, req.user!, { ...application, applicationId: application.id });
    const [snapshot] = await tx.select({ updatedAt: applicationsTable.updatedAt }).from(applicationsTable)
      .where(eq(applicationsTable.id, application.id));
    if (snapshot?.updatedAt?.getTime() !== application.updatedAt?.getTime())
      throw new FinanceMutationError(409, "Application changed. Reload the fee before saving.");
    const [fee] = await tx.insert(serviceFeesTable).values({
    applicationId: application.id,
    studentId: student.id,
    agentId: application.agentId || null,
    studentName,
    universityName,
    isStateUniversity,
    payerType,
    season,
    currency,
    totalAmount: String(total),
    firstInstallmentAmount: installments.firstAmount,
    firstInstallmentPaidAt: null,
    secondInstallmentAmount: installments.secondAmount,
    secondInstallmentPaidAt: null,
    financeStatus,
    status: "pending",
    notes: notes || null,
  }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_service_fee", "service_fee", fee.id, {
    studentId: student.id,
    applicationId: application.id,
    totalAmount: total,
  }, req.ip);
    return [fee];
  });
  res.status(201).json(fee);
});

// A reversal is a separate authenticated action, never an incidental
// side effect of saving a fee form. It records no external payment or refund.
const reversalBody = z.object({
  installment: z.union([z.literal(1), z.literal(2)]),
  reason: z.string().trim().min(3).max(400).refine(value =>
    !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value) && /\p{L}/u.test(value)),
  expectedUpdatedAt: z.string().datetime(),
}).strict();

router.post("/service-fees/:id/reverse-installment", requireAuth, requireRole("super_admin"),
  requirePermission(...manageFees), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  const parsed = reversalBody.safeParse(req.body);
  if (id === null || !parsed.success) {
    res.status(400).json({ error: "Select a recorded installment and enter a reason" });
    return;
  }
  const { installment, reason, expectedUpdatedAt } = parsed.data;
  try {
    const result = await db.transaction(async tx => {
      await lockWriteActor(tx, req, manageFees);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:service-fee:${id}`}, 0))`);
      const [fee] = await tx.select().from(serviceFeesTable).where(and(
        ledgerScope(req.user!, serviceFeesTable, true), eq(serviceFeesTable.id, id),
      )).for("update");
      if (!fee) throw new FinanceMutationError(404, "Service fee not found");
      const first = installment === 1;
      const previous = first ? fee.firstInstallmentPaidAt : fee.secondInstallmentPaidAt;
      if (!previous || fee.updatedAt.toISOString() !== expectedUpdatedAt) {
        throw new FinanceMutationError(409, "Installment changed. Reload before reversing.");
      }
      const status = (first ? fee.secondInstallmentPaidAt : fee.firstInstallmentPaidAt) ? "partial" : "pending";
      const [updated] = await tx.update(serviceFeesTable).set({
        ...(first ? { firstInstallmentPaidAt: null } : { secondInstallmentPaidAt: null }),
        status, updatedAt: new Date(Math.max(Date.now(), fee.updatedAt.getTime() + 1)),
      }).where(eq(serviceFeesTable.id, id)).returning({ id: serviceFeesTable.id, status: serviceFeesTable.status });
      await writeAuditInTransaction(tx, req.user!.id, "reverse_service_fee_installment", "service_fee", id, {
        installment, reason, previousPaidAt: previous.toISOString(),
        amount: first ? fee.firstInstallmentAmount : fee.secondInstallmentAmount,
        currency: fee.currency, previousStatus: fee.status, status, expectedUpdatedAt,
      }, req.ip);
      return updated;
    });
    res.json(result);
  } catch (error) {
    if (!sendFinanceMutationError(res, error)) throw error;
  }
});

router.patch("/service-fees/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }

  const updates: Record<string, unknown> = {};
  if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
      (req.body.isStateUniversity !== undefined && typeof req.body.isStateUniversity !== "boolean") ||
      (req.body.season !== undefined && (typeof req.body.season !== "string" || !/^\d{4}$/.test(req.body.season))) ||
      ["studentName", "universityName", "notes"].some(key => req.body[key] != null &&
        (typeof req.body[key] !== "string" || req.body[key].includes("\0") || req.body[key].length > (key === "notes" ? 4000 : 500))) ||
      (req.body.payerType !== undefined && !["student", "agent"].includes(req.body.payerType)) ||
      (req.body.financeStatus !== undefined && !["potential", "confirmed", "excluded"].includes(req.body.financeStatus))) {
    res.status(400).json({ error: "Invalid service fee update" }); return;
  }
  for (const key of SERVICE_FEE_PATCH_FIELDS) {
    if (req.body[key] !== undefined) updates[key] = req.body[key];
  }

  for (const key of ["firstInstallmentPaidAt", "secondInstallmentPaidAt"] as const) {
    if (updates[key] === undefined) continue;
    const raw = updates[key];
    if (raw === null || raw === "") {
      updates[key] = null;
      continue;
    }
    const parsed = typeof raw === "string" && /^\d{4}-\d{2}-\d{2}(?:T\d\d:\d\d:\d\d(?:\.\d{1,3})?Z)?$/.test(raw)
      ? new Date(raw) : null;
    if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== String(raw).slice(0, 10)) {
      res.status(400).json({ error: `Invalid date for ${key}` });
      return;
    }
    updates[key] = parsed;
  }

  if (Object.keys(updates).length === 0) { res.status(400).json({ error: "No valid fields" }); return; }
  try {
    const fee = await db.transaction(async tx => {
      await lockWriteActor(tx, req, manageFees);
      // The payment markers and amount edit share one lock and one row snapshot.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:service-fee:${id}`}, 0))`);
      const [existing] = await tx.select().from(serviceFeesTable).where(and(ledgerScope(req.user!, serviceFeesTable, true), eq(serviceFeesTable.id, id))).for("update");
      if (!existing) throw new FinanceMutationError(404, "Service fee not found");
      for (const key of ["firstInstallmentPaidAt", "secondInstallmentPaidAt"] as const) {
        const current = existing[key];
        if (!current || updates[key] === undefined) continue;
        const next = updates[key];
        if (!(next instanceof Date) || next.getTime() !== current.getTime()) {
          throw new FinanceMutationError(409, "A recorded installment requires a separate super admin reversal");
        }
      }
      const firstPaid = updates.firstInstallmentPaidAt !== undefined ? !!updates.firstInstallmentPaidAt : !!existing.firstInstallmentPaidAt;
      const secondPaid = updates.secondInstallmentPaidAt !== undefined ? !!updates.secondInstallmentPaidAt : !!existing.secondInstallmentPaidAt;
      const hasCollection = !!existing.firstInstallmentPaidAt || !!existing.secondInstallmentPaidAt || firstPaid || secondPaid;
      if (!existing.firstInstallmentPaidAt && !existing.secondInstallmentPaidAt &&
          ["partial", "paid", "partially_paid", "fully_paid"].includes(existing.status)) {
        throw new FinanceMutationError(409, "Reconcile the historical payment before editing this fee");
      }
      if (hasCollection && updates.payerType !== undefined && updates.payerType !== existing.payerType) {
        throw new FinanceMutationError(409, "Collected service fee payer cannot be changed directly");
      }
      if (validatePartyChanges(updates, existing, hasCollection)) {
        const next = { ...existing, ...updates };
        if (!next.studentId || !next.applicationId) throw new FinanceMutationError(400, "Student and application required");
        await lockLedgerParties(tx, req.user!, next);
      }
      const money = (value: unknown, field: string) => {
        if (!validFeeDecimal(value)) {
          throw new FinanceMutationError(400, `${field} must be a positive two-decimal amount`);
        }
        const amount = Number(value);
        // Existing zero-value history may be resubmitted unchanged by the full
        // edit form. This does not permit repricing a nonzero fee to zero.
        const unchangedZeroTotal = field === "totalAmount" && amount === 0 && Number(existing.totalAmount) === 0;
        try { if (amount !== 0 || (field === "totalAmount" && !unchangedZeroTotal)) splitEvenMoneyInstallments(amount); } catch { throw new FinanceMutationError(400, `${field} must be a positive two-decimal amount`); }
        if (amount > 9_999_999_999.99) throw new FinanceMutationError(400, `${field} exceeds supported amount`);
        return amount;
      };
      for (const field of ["totalAmount", "firstInstallmentAmount", "secondInstallmentAmount"] as const) {
        if (updates[field] === undefined) continue;
        const amount = money(updates[field], field);
        if (hasCollection && amount !== Number(existing[field])) {
          throw new FinanceMutationError(409, "Collected service fee amounts cannot be changed directly");
        }
        updates[field] = amount.toFixed(2);
      }
      if (updates.currency !== undefined) {
        if (typeof updates.currency !== "string") throw new FinanceMutationError(400, "Invalid currency");
        const currency = String(updates.currency).trim().toUpperCase();
        if (!/^[A-Z]{2,5}$/.test(currency)) throw new FinanceMutationError(400, "Invalid currency");
        if (hasCollection && currency !== normCurrency(existing.currency)) throw new FinanceMutationError(409, "Collected service fee currency cannot be changed directly");
        updates.currency = currency;
      }
      if (updates.totalAmount !== undefined && Number(updates.totalAmount) !== Number(existing.totalAmount)) {
        const schedule = splitEvenMoneyInstallments(Number(updates.totalAmount));
        if ((updates.firstInstallmentAmount !== undefined && updates.firstInstallmentAmount !== schedule.firstAmount) ||
            (updates.secondInstallmentAmount !== undefined && updates.secondInstallmentAmount !== schedule.secondAmount)) {
          throw new FinanceMutationError(400, "Installments conflict with the new fee schedule");
        }
        updates.firstInstallmentAmount = schedule.firstAmount;
        updates.secondInstallmentAmount = schedule.secondAmount;
      } else if (updates.firstInstallmentAmount !== undefined || updates.secondInstallmentAmount !== undefined ||
                 (!existing.firstInstallmentPaidAt && firstPaid) || (!existing.secondInstallmentPaidAt && secondPaid)) {
        const cents = (value: unknown) => Math.round(Number(value) * 100);
        const first = cents(updates.firstInstallmentAmount ?? existing.firstInstallmentAmount);
        const second = cents(updates.secondInstallmentAmount ?? existing.secondInstallmentAmount);
        if (first < 0 || second < 0 || first + second !== cents(existing.totalAmount)) {
          throw new FinanceMutationError(400, "Installments must match the total service fee");
        }
      }
      updates.status = firstPaid && secondPaid ? "paid" : firstPaid || secondPaid ? "partial" : "pending";
      updates.updatedAt = new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1));
      const [saved] = await tx.update(serviceFeesTable).set(updates).where(eq(serviceFeesTable.id, id)).returning();
      await writeAuditInTransaction(tx, req.user!.id, "update_service_fee", "service_fee", id, {
        fields: Object.keys(updates).sort(), previousTotal: existing.totalAmount, total: saved.totalAmount,
        previousStatus: existing.status, status: saved.status, currency: saved.currency,
      }, req.ip);
      return saved;
    });
    res.json(fee);
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }
});

router.post("/service-fees/bulk-delete", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  const numericIds = recordIds(req.body?.ids);
  if (!numericIds) { res.status(400).json({ error: "Provide 1 to 2000 valid IDs" }); return; }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageFees);
    await lockFeeDeletion(tx, req.user!, numericIds);
    await tx.delete(serviceFeesTable).where(inArray(serviceFeesTable.id, numericIds));
    await writeAuditInTransaction(tx, req.user!.id, "bulk_delete_service_fees", "service_fee", null as any, { count: numericIds.length, ids: numericIds }, req.ip);

  });
  res.json({ deleted: numericIds.length });
});

router.delete("/service-fees/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageFees);
    await lockFeeDeletion(tx, req.user!, [id]);
    await tx.delete(serviceFeesTable).where(eq(serviceFeesTable.id, id));
    await writeAuditInTransaction(tx, req.user!.id, "delete_service_fee", "service_fee", id, {}, req.ip);

  });
  res.sendStatus(204);
});

/* ─── FINANCIAL TRANSACTIONS (collections & agent payments) ── */

async function recalculateCommissionFinancials(commissionId: number, client: any = db): Promise<void> {
  const [comm] = await client.select().from(commissionsTable).where(eq(commissionsTable.id, commissionId));
  if (!comm) return;
  const transactions = await client.select().from(financialTransactionsTable)
    .where(eq(financialTransactionsTable.commissionId, commissionId));
  const totalCollected = transactions.filter((t: any) => t.type === "collection").reduce((sum: number, tx: any) => sum + toNum(tx.amount), 0);
  const totalAgentPaid = transactions.filter((t: any) => t.type === "agent_payment").reduce((sum: number, tx: any) => sum + toNum(tx.amount), 0);
  const totalSubAgentPaid = transactions.filter((t: any) => t.type === "sub_agent_payment").reduce((sum: number, tx: any) => sum + toNum(tx.amount), 0);
  const universityTotal = toNum(comm.universityCommissionAmount);
  const agentTotal = toNum(comm.agentCommissionAmount);
  const subAgentTotal = toNum(comm.subAgentCommissionAmount);

  let status = comm.status;
  if (isConfirmedCommissionStatus(comm.status)) {
    const universityPaid = universityTotal <= 0 || totalCollected >= universityTotal - 0.001;
    const agentPaid = agentTotal <= 0 || totalAgentPaid >= agentTotal - 0.001;
    const subAgentPaid = subAgentTotal <= 0 || totalSubAgentPaid >= subAgentTotal - 0.001;
    if (universityPaid && agentPaid && subAgentPaid) status = "settled";
    else if (universityPaid) status = "collected_full";
    else if (totalCollected > 0) status = "collected_partial";
    else status = "confirmed";
  }

  await client.update(commissionsTable).set({
    universityCollected: String(totalCollected),
    agentPaid: String(totalAgentPaid),
    subAgentPaid: String(totalSubAgentPaid),
    status,
  }).where(eq(commissionsTable.id, commissionId));
}

router.get("/financial-transactions", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { commissionId, type, page = "1", limit = "100" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(500, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conditions = [transactionScope(req.user!)];
  if (commissionId) conditions.push(eq(financialTransactionsTable.commissionId, parseInt(commissionId, 10)));
  if (type) conditions.push(eq(financialTransactionsTable.type, type));
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(financialTransactionsTable).where(whereClause);
  const data = await db.select().from(financialTransactionsTable).where(whereClause)
    .limit(limitNum).offset(offset).orderBy(desc(financialTransactionsTable.createdAt));

  res.json({ data, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
});

router.post("/financial-transactions", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const {
    commissionId, type, amount, transactionDate,
    reference,
    fileUrl, fileName, notes,
  } = req.body;

  const parsedCommissionId = Number(commissionId);
  if (!Number.isInteger(parsedCommissionId) || parsedCommissionId <= 0 || !type || amount === undefined || amount === null || !transactionDate) {
    res.status(400).json({ error: "commissionId, type, amount, and transactionDate are required" });
    return;
  }

  if (!["collection", "agent_payment", "sub_agent_payment"].includes(type)) {
    res.status(400).json({ error: "type must be 'collection', 'agent_payment', or 'sub_agent_payment'" });
    return;
  }

  const parsedAmount = toNum(amount);
  if (parsedAmount <= 0) {
    res.status(400).json({ error: "amount must be a positive number" });
    return;
  }

  const parsedDate = new Date(transactionDate);
  if (Number.isNaN(parsedDate.getTime())) {
    res.status(400).json({ error: "transactionDate is invalid" });
    return;
  }
  const scope = "financial-transaction";
  const payload = {
    commissionId: parsedCommissionId,
    type,
    amount: parsedAmount,
    transactionDate,
    reference: reference ?? null,
    fileUrl: fileUrl ?? null,
    fileName: fileName ?? null,
    notes: notes ?? null,
  };
  let preparedAttachment: Awaited<ReturnType<typeof prepareFinanceAttachment>> | null = null;
  if (fileUrl) {
    try {
      preparedAttachment = await prepareFinanceAttachment(req.user!.id, String(fileUrl));
    } catch (error) {
      if (sendFinanceMutationError(res, error)) return;
      throw error;
    }
  }

  let result: {
    response: Record<string, unknown>;
    replayed: boolean;
    notification?: { authoritativeAgentName: string | null; currency: string };
  };
  try {
    result = await db.transaction(async (databaseTx) => {
      await lockWriteActor(databaseTx, req, manageCommissions);
      const mutation = await prepareFinanceMutation(
        databaseTx,
        req.user!,
        scope,
        String(req.headers["idempotency-key"] ?? ""),
        payload,
      );
      if (mutation.replay) return { response: mutation.replay, replayed: true };
      if (preparedAttachment && !await consumeFinalizedUploadGrantInDrizzle(databaseTx, {
        ...preparedAttachment, uploadedBy: req.user!.id,
      })) throw new FinanceMutationError(409, "Finance attachment is not finalized or has already been used");

      await databaseTx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:commission:${parsedCommissionId}`}, 0))`);
      const [commission] = await databaseTx.select().from(commissionsTable)
        .where(and(ledgerScope(req.user!, commissionsTable, true), eq(commissionsTable.id, parsedCommissionId))).for("update");
      if (!commission) throw new FinanceMutationError(404, "Commission not found");
      if (!isConfirmedCommissionStatus(commission.status)) {
        throw new FinanceMutationError(400, "Transactions can only be recorded for confirmed commissions");
      }

      const totalForType = type === "collection"
        ? toNum(commission.universityCommissionAmount)
        : type === "agent_payment"
          ? toNum(commission.agentCommissionAmount)
          : toNum(commission.subAgentCommissionAmount);
      const paidForType = type === "collection"
        ? toNum(commission.universityCollected)
        : type === "agent_payment"
          ? toNum(commission.agentPaid)
          : toNum(commission.subAgentPaid);
      const remainingForType = Math.max(0, totalForType - paidForType);
      if (remainingForType <= 0.001) {
        throw new FinanceMutationError(400, "This balance is already fully paid");
      }
      if (parsedAmount > remainingForType + 0.001) {
        throw new FinanceMutationError(400, "Amount exceeds remaining balance", { remaining: remainingForType });
      }

      const authoritativeAgentId = type === "agent_payment"
        ? commission.agentId
        : type === "sub_agent_payment"
          ? commission.subAgentId
          : null;
      let authoritativeAgentName: string | null = null;
      if (authoritativeAgentId) {
        const [agent] = await databaseTx.select({
          firstName: agentsTable.firstName,
          lastName: agentsTable.lastName,
          companyName: agentsTable.companyName,
          businessName: agentsTable.businessName,
        }).from(agentsTable).where(eq(agentsTable.id, authoritativeAgentId));
        authoritativeAgentName = agent ? agentDisplayName(agent) : null;
      }

      const [createdTransaction] = await databaseTx.insert(financialTransactionsTable).values({
        commissionId: parsedCommissionId,
        type,
        amount: String(parsedAmount),
        currency: normCurrency(commission.currency),
        transactionDate: parsedDate,
        reference: reference || null,
        universityName: commission.universityName || null,
        agentId: authoritativeAgentId,
        agentName: authoritativeAgentName,
        studentName: commission.studentName || null,
        fileUrl: fileUrl || null,
        fileName: fileName || null,
        notes: notes || null,
      }).returning();
      await recalculateCommissionFinancials(parsedCommissionId, databaseTx);

      const response = createdTransaction as unknown as Record<string, unknown>;
      await writeAuditInTransaction(databaseTx,req.user!.id,"create_financial_transaction","financial_transaction",createdTransaction.id,{type,amount:parsedAmount},req.ip);
      if (type === "agent_payment" || type === "sub_agent_payment") {
      await enqueueLegacyNotification(databaseTx, {
        actorUserId: req.user!.id,
        event: "finance.agent_payout",
        title: "Agent Payout Processed",
        body: `A ${type === "sub_agent_payment" ? "sub-agent" : "agent"} payout of ${parsedAmount} ${normCurrency(commission.currency)} has been processed.${authoritativeAgentName ? ` Agent: ${authoritativeAgentName}.` : ""}`,
        actionUrl: `/staff/finance`,
        icon: "BadgeDollarSign",
        templateVars: {
          type,
          amount: String(parsedAmount),
          currency: normCurrency(commission.currency),
          agentName: authoritativeAgentName || "",
        },
      });
      }
      await persistFinanceMutation(databaseTx, mutation, scope, response, req.user!.id);
      return {
        response,
        replayed: false,
        notification: { authoritativeAgentName, currency: normCurrency(commission.currency) },
      };
    });
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }



  res.status(result.replayed ? 200 : 201).json({ ...result.response, replayed: result.replayed });
});

router.delete("/financial-transactions/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageCommissions), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }

  try {
    await db.transaction(async (databaseTx) => {
      await lockWriteActor(databaseTx, req, manageCommissions);
      const [financialTransaction] = await databaseTx.select().from(financialTransactionsTable)
        .where(and(transactionScope(req.user!), eq(financialTransactionsTable.id, id)));
      if (!financialTransaction) throw new FinanceMutationError(404, "Transaction not found");
      if (financialTransaction.commissionId) {
        await databaseTx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`finance:commission:${financialTransaction.commissionId}`}, 0))`);
        const [parent] = await databaseTx.select({ id: commissionsTable.id }).from(commissionsTable)
          .where(and(eq(commissionsTable.id, financialTransaction.commissionId), ledgerScope(req.user!, commissionsTable, true))).for("update");
        if (!parent) throw new FinanceMutationError(404, "Transaction not found");
      }
      const [deleted] = await databaseTx.delete(financialTransactionsTable)
        .where(and(transactionScope(req.user!), eq(financialTransactionsTable.id, id))).returning({ id: financialTransactionsTable.id });
      if (!deleted) throw new FinanceMutationError(404, "Transaction not found");
      if (financialTransaction.commissionId) {
        await recalculateCommissionFinancials(financialTransaction.commissionId, databaseTx);
      }
      await databaseTx.insert(auditLogsTable).values({
        userId: req.user!.id, action: "delete_financial_transaction", resource: "financial_transaction",
        resourceId: id, changes: JSON.stringify({ commissionId: financialTransaction.commissionId }),
        ipAddress: req.ip ?? null,
      });
    });
  } catch (error) {
    if (sendFinanceMutationError(res, error)) return;
    throw error;
  }

  res.sendStatus(204);
});

/* ─── UNIVERSITY BREAKDOWN ──────────────────────────────────── */

router.get("/finance/university-breakdown", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { season, currency } = req.query as Record<string, string>;
  const conditions: any[] = [ledgerScope(req.user!, commissionsTable), sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full', 'settled')`];
  if (season) conditions.push(eq(commissionsTable.season, season));
  if (currency && currency !== "all" && /^[A-Za-z]{2,5}$/.test(currency)) {
    conditions.push(eq(commissionsTable.currency, currency.toUpperCase()));
  }
  const allComm = await db.select().from(commissionsTable).where(and(...conditions));

  // Build commissionId → staff payout total map (from staffCommissionPayoutsTable, deletedAt IS NULL)
  const uniBreakdownCommIds = allComm.map(c => c.id);
  const staffPayoutsByCommission: Record<number, CurrencyAmounts> = {};
  if (uniBreakdownCommIds.length > 0) {
    const uniPayoutRows = await db.select({
      commissionId: staffCommissionPayoutsTable.commissionId,
      currency: staffCommissionPayoutsTable.currency,
      total: sql<string>`sum(${staffCommissionPayoutsTable.amount})`,
    }).from(staffCommissionPayoutsTable)
      .where(and(
        inArray(staffCommissionPayoutsTable.commissionId, uniBreakdownCommIds),
        isNull(staffCommissionPayoutsTable.deletedAt),
      ))
      .groupBy(staffCommissionPayoutsTable.commissionId, staffCommissionPayoutsTable.currency);
    for (const row of uniPayoutRows) {
      if (row.commissionId != null) {
        addCurrencyAmount(staffPayoutsByCommission[row.commissionId] ??= {}, row.currency, toNum(row.total));
      }
    }
  }

  const studentIds = [...new Set(allComm.map(c => c.studentId).filter((id): id is number => id != null))];
  const applicationIds = [...new Set(allComm.map(c => c.applicationId).filter((id): id is number => id != null))];
  const [studentRows, applicationRows] = await Promise.all([
    studentIds.length > 0
      ? db.select({
          id: studentsTable.id,
          firstName: studentsTable.firstName,
          lastName: studentsTable.lastName,
          passportNumber: studentsTable.passportNumber,
        }).from(studentsTable).where(and(financeBranch(req.user!, studentsTable.branchId), inArray(studentsTable.id, studentIds)))
      : Promise.resolve([]),
    applicationIds.length > 0
      ? db.select({
          id: applicationsTable.id,
          programName: applicationsTable.programName,
        }).from(applicationsTable).where(and(financeBranch(req.user!, applicationsTable.branchId), inArray(applicationsTable.id, applicationIds)))
      : Promise.resolve([]),
  ]);
  const studentMap = new Map(studentRows.map(student => [student.id, student]));
  const applicationMap = new Map(applicationRows.map(application => [application.id, application]));

  type ReconciliationStudent = {
    studentId: number | null;
    applicationId: number | null;
    firstName: string;
    lastName: string;
    studentName: string;
    passportNumber: string | null;
    programName: string | null;
    currency: string;
    confirmedCommission: number;
    collected: number;
    remaining: number;
  };
  const uniMap: Record<string, {
    key: string;
    universityName: string;
    currency: string;
    totalCommission: number;
    totalCollected: number;
    totalRemaining: number;
    totalAgentCommission: number;
    totalAgentPaid: number;
    totalAgentRemaining: number;
    totalSubAgentCommission: number;
    totalSubAgentPaid: number;
    staffPaidByCurrency: CurrencyAmounts;
    netIncomeByCurrency: CurrencyAmounts;
    staffCommissionByCurrency: CurrencyAmounts;
    studentCount: number;
    commissionCount: number;
    statuses: Record<string, number>;
    oldestUnpaid: Date | null;
    studentsByKey: Map<string, ReconciliationStudent>;
  }> = {};

  for (const c of allComm) {
    const name = c.universityName || "Unknown";
    const rowCurrency = normCurrency(c.currency);
    const key = `${name}::${rowCurrency}`;
    if (!uniMap[key]) {
      uniMap[key] = {
        key,
        universityName: name,
        currency: rowCurrency,
        totalCommission: 0, totalCollected: 0, totalRemaining: 0,
        totalAgentCommission: 0, totalAgentPaid: 0, totalAgentRemaining: 0,
        totalSubAgentCommission: 0, totalSubAgentPaid: 0,
        staffPaidByCurrency: {}, netIncomeByCurrency: {}, staffCommissionByCurrency: {}, studentCount: 0, commissionCount: 0,
        statuses: {}, oldestUnpaid: null,
        studentsByKey: new Map(),
      };
    }
    const u = uniMap[key];
    const uAmt = toNum(c.universityCommissionAmount);
    const uColl = toNum(c.universityCollected);
    const aAmt = toNum(c.agentCommissionAmount);
    const aPaid = toNum(c.agentPaid);
    const saAmt = toNum(c.subAgentCommissionAmount);
    const saPaid = toNum(c.subAgentPaid);
    const staffAmt = toNum(c.staffCommissionAmount);
    u.totalCommission += uAmt;
    u.totalCollected += uColl;
    u.totalRemaining += uAmt - uColl;
    u.totalAgentCommission += aAmt;
    u.totalAgentPaid += aPaid;
    u.totalAgentRemaining += aAmt - aPaid;
    u.totalSubAgentCommission += saAmt;
    u.totalSubAgentPaid += saPaid;
    mergeCurrencyAmounts(u.staffPaidByCurrency, staffPayoutsByCommission[c.id] ?? {});
    // Net Income per commission: University − Agent − SubAgent − Staff
    mergeCurrencyAmounts(u.netIncomeByCurrency, commissionNetByCurrency(c));
    if (staffAmt !== 0) addCurrencyAmount(u.staffCommissionByCurrency, c.staffCommissionCurrency || c.currency, staffAmt);
    u.commissionCount++;
    u.statuses[c.status] = (u.statuses[c.status] || 0) + 1;

    const linkedStudent = c.studentId != null ? studentMap.get(c.studentId) : null;
    const linkedApplication = c.applicationId != null ? applicationMap.get(c.applicationId) : null;
    const snapshotName = String(c.studentName || "").trim();
    const fullName = linkedStudent
      ? `${linkedStudent.firstName || ""} ${linkedStudent.lastName || ""}`.trim()
      : snapshotName;
    const studentKey = c.studentId != null
      ? `student:${c.studentId}`
      : c.applicationId != null
        ? `application:${c.applicationId}`
        : `name:${snapshotName.toLowerCase() || c.id}`;
    const existingStudent = u.studentsByKey.get(studentKey);
    if (existingStudent) {
      existingStudent.confirmedCommission += uAmt;
      existingStudent.collected += uColl;
      existingStudent.remaining += Math.max(0, uAmt - uColl);
    } else {
      const nameParts = fullName.split(/\s+/).filter(Boolean);
      u.studentsByKey.set(studentKey, {
        studentId: c.studentId ?? null,
        applicationId: c.applicationId ?? null,
        firstName: linkedStudent?.firstName || nameParts[0] || "",
        lastName: linkedStudent?.lastName || nameParts.slice(1).join(" "),
        studentName: fullName || "—",
        passportNumber: linkedStudent?.passportNumber || null,
        programName: linkedApplication?.programName || c.programName || null,
        currency: rowCurrency,
        confirmedCommission: uAmt,
        collected: uColl,
        remaining: Math.max(0, uAmt - uColl),
      });
    }

    if (uAmt > uColl && c.confirmedAt) {
      if (!u.oldestUnpaid || c.confirmedAt < u.oldestUnpaid) {
        u.oldestUnpaid = c.confirmedAt;
      }
    }
  }

  const breakdown = Object.values(uniMap).map(({ studentsByKey, ...u }) => ({
    ...u,
    netIncome: singleCurrencyAmount(u.netIncomeByCurrency),
    studentCount: studentsByKey.size,
    students: [...studentsByKey.values()].sort((a, b) => a.studentName.localeCompare(b.studentName)),
    totalStaffCommission: Object.keys(u.staffCommissionByCurrency).every(code => code === u.currency) ? singleCurrencyAmount(u.staffCommissionByCurrency) : null,
    totalStaffPayouts: Object.keys(u.staffPaidByCurrency).every(code => code === u.currency) ? singleCurrencyAmount(u.staffPaidByCurrency) : null,
    totalStaffPaid: Object.keys(u.staffPaidByCurrency).every(code => code === u.currency) ? singleCurrencyAmount(u.staffPaidByCurrency) : null,
    staffPayableByCurrency: Object.fromEntries([...new Set([...Object.keys(u.staffCommissionByCurrency), ...Object.keys(u.staffPaidByCurrency)])].map(code => [code, Math.max(0, (u.staffCommissionByCurrency[code] ?? 0) - (u.staffPaidByCurrency[code] ?? 0))])),
  })).sort((a, b) => b.totalCommission - a.totalCommission);

  const uniTotalStaffCommission = singleCurrencyAmount(breakdown.reduce((amounts, u) => mergeCurrencyAmounts(amounts, u.staffCommissionByCurrency), {} as CurrencyAmounts));
  const uniTotalStaffPayouts = singleCurrencyAmount(breakdown.reduce((amounts, u) => mergeCurrencyAmounts(amounts, u.staffPaidByCurrency), {} as CurrencyAmounts));
  const totals = {
    totalCommission: breakdown.reduce((s, u) => s + u.totalCommission, 0),
    totalCollected: breakdown.reduce((s, u) => s + u.totalCollected, 0),
    totalRemaining: breakdown.reduce((s, u) => s + u.totalRemaining, 0),
    totalAgentCommission: breakdown.reduce((s, u) => s + u.totalAgentCommission, 0),
    totalAgentPaid: breakdown.reduce((s, u) => s + u.totalAgentPaid, 0),
    totalSubAgentCommission: breakdown.reduce((s, u) => s + u.totalSubAgentCommission, 0),
    totalSubAgentPaid: breakdown.reduce((s, u) => s + u.totalSubAgentPaid, 0),
    totalStaffCommission: uniTotalStaffCommission,
    totalStaffPayouts: uniTotalStaffPayouts,
    totalStaffPaid: uniTotalStaffPayouts,
    staffPayable: singleCurrencyAmount(breakdown.reduce((amounts, u) => mergeCurrencyAmounts(amounts, u.staffPayableByCurrency), {} as CurrencyAmounts)),
    totalNetIncome: singleCurrencyAmount(breakdown.reduce((amounts, u) => mergeCurrencyAmounts(amounts, u.netIncomeByCurrency), {} as CurrencyAmounts)),
    totalNetIncomeByCurrency: breakdown.reduce((amounts, u) => mergeCurrencyAmounts(amounts, u.netIncomeByCurrency), {} as CurrencyAmounts),
    universityCount: breakdown.length,
    studentCount: breakdown.reduce((sum, university) => sum + university.studentCount, 0),
  };

  const totalsByCurrency = breakdown.reduce<Record<string, typeof totals>>((buckets, university) => {
    const bucket = buckets[university.currency] ?? (buckets[university.currency] = {
      totalCommission: 0, totalCollected: 0, totalRemaining: 0,
      totalAgentCommission: 0, totalAgentPaid: 0,
      totalSubAgentCommission: 0, totalSubAgentPaid: 0,
      totalStaffCommission: 0, totalStaffPayouts: 0, totalStaffPaid: 0,
      staffPayable: 0, totalNetIncome: 0, totalNetIncomeByCurrency: {}, universityCount: 0, studentCount: 0,
    });
    bucket.totalCommission += university.totalCommission;
    bucket.totalCollected += university.totalCollected;
    bucket.totalRemaining += university.totalRemaining;
    bucket.totalAgentCommission += university.totalAgentCommission;
    bucket.totalAgentPaid += university.totalAgentPaid;
    bucket.totalSubAgentCommission += university.totalSubAgentCommission;
    bucket.totalSubAgentPaid += university.totalSubAgentPaid;



    bucket.universityCount += 1;
    bucket.studentCount += university.studentCount;
    return buckets;
  }, {});

  for (const university of breakdown) {
    for (const code of new Set([...Object.keys(university.netIncomeByCurrency), ...Object.keys(university.staffCommissionByCurrency), ...Object.keys(university.staffPaidByCurrency)])) {
      const bucket = totalsByCurrency[code] ?? (totalsByCurrency[code] = {
        totalCommission: 0, totalCollected: 0, totalRemaining: 0, totalAgentCommission: 0, totalAgentPaid: 0,
        totalSubAgentCommission: 0, totalSubAgentPaid: 0, totalStaffCommission: 0, totalStaffPayouts: 0,
        totalStaffPaid: 0, staffPayable: 0, totalNetIncome: 0, totalNetIncomeByCurrency: {}, universityCount: 0, studentCount: 0,
      });
      bucket.totalNetIncome = (bucket.totalNetIncome ?? 0) + (university.netIncomeByCurrency[code] ?? 0);
      bucket.totalStaffCommission = (bucket.totalStaffCommission ?? 0) + (university.staffCommissionByCurrency[code] ?? 0);
      bucket.totalStaffPayouts = (bucket.totalStaffPayouts ?? 0) + (university.staffPaidByCurrency[code] ?? 0);
      bucket.totalNetIncomeByCurrency[code] = bucket.totalNetIncome;
      bucket.totalStaffPaid = bucket.totalStaffPayouts;
      bucket.staffPayable = Math.max(0, bucket.totalStaffCommission - bucket.totalStaffPayouts);
    }
  }
  res.json({ breakdown, totals, totalsByCurrency });
});

/* ─── FINANCE SUMMARY ────────────────────────────────────────── */

router.get("/finance/summary", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readSummary), async (req, res): Promise<void> => {
  const { season } = req.query as Record<string, string>;
  const conditions = [ledgerScope(req.user!, commissionsTable), sql`${commissionsTable.status} != 'excluded'`];
  const sfConditions = [ledgerScope(req.user!, serviceFeesTable), sql`${serviceFeesTable.financeStatus} != 'excluded'`];
  if (season) {
    conditions.push(eq(commissionsTable.season, season));
    sfConditions.push(eq(serviceFeesTable.season, season));
  }
  const whereComm = and(...conditions);
  const whereSF = and(...sfConditions);

  const commissions = await db.select().from(commissionsTable).where(whereComm);
  const fees = await db.select().from(serviceFeesTable).where(whereSF);

  // Aggregate staff commission payouts for these commissions (deletedAt IS NULL)
  const allCommissionIds = commissions.filter(c => isConfirmedCommissionStatus(c.status)).map(c => c.id);
  const staffSummaryPayoutsByCurrency: Record<string, number> = {};
  let summaryTotalStaffPayouts = 0;
  if (allCommissionIds.length > 0) {
    const payoutRows = await db.select({
      currency: staffCommissionPayoutsTable.currency,
      total: sql<string>`sum(${staffCommissionPayoutsTable.amount})`,
    }).from(staffCommissionPayoutsTable)
      .where(and(
        inArray(staffCommissionPayoutsTable.commissionId, allCommissionIds),
        isNull(staffCommissionPayoutsTable.deletedAt),
      ))
      .groupBy(staffCommissionPayoutsTable.currency);
    for (const row of payoutRows) {
      const cur = normCurrency(row.currency);
      staffSummaryPayoutsByCurrency[cur] = (staffSummaryPayoutsByCurrency[cur] || 0) + toNum(row.total);
      summaryTotalStaffPayouts += toNum(row.total);
    }
  }

  const confirmedCommissions = commissions.filter(c => isConfirmedCommissionStatus(c.status));
  const confirmedFees = fees.filter(f => f.financeStatus === "confirmed");
  const totalConfirmedCommission = confirmedCommissions.reduce((s, c) => s + toNum(c.universityCommissionAmount), 0);
  const totalOffsetUsed = commissions.reduce((s, c) => s + toNum(c.offsetAmount), 0);
  const availableOffset = Math.min(totalConfirmedCommission * 0.7, totalConfirmedCommission - totalOffsetUsed);

  const overdueItems = commissions.filter(c => {
    if (c.status === "potential") return false;
    const uAmt = toNum(c.universityCommissionAmount);
    const uColl = toNum(c.universityCollected);
    if (uColl >= uAmt) return false;
    if (!c.confirmedAt) return false;
    const confirmedDate = new Date(c.confirmedAt);
    const daysSince = (Date.now() - confirmedDate.getTime()) / (1000 * 60 * 60 * 24);
    return daysSince > 90;
  });

  const potentialComms = commissions.filter(c => c.status === "potential");
  const confirmedComms = confirmedCommissions;
  const paidComms = commissions.filter(c => c.status === "collected_partial" || c.status === "collected_full" || c.status === "settled");

  // Only confirmed (non-potential) rows count toward staff commission totals

  // Build byCurrency and enrich each bucket with staffPayable
  const summaryByCurrency = buildCommissionsByCurrency(commissions);
  for (const code of Object.keys(staffSummaryPayoutsByCurrency)) summaryByCurrency[code] ??= emptyCommBucket();
  for (const [cur, bucket] of Object.entries(summaryByCurrency)) {
    bucket.totalStaffPayouts = staffSummaryPayoutsByCurrency[cur] ?? 0;
    bucket.staffPayable = Math.max(0, bucket.totalStaffCommission - (staffSummaryPayoutsByCurrency[cur] ?? 0));
  }

  res.json({
    season: season || "all",
    commissions: {
      potential: potentialComms.length,
      confirmed: confirmedComms.length,
      totalUniversityCommission: confirmedCommissions.reduce((s, c) => s + toNum(c.universityCommissionAmount), 0),
      totalUniversityCollected: confirmedCommissions.reduce((s, c) => s + toNum(c.universityCollected), 0),
      totalUniversityPending: confirmedCommissions.reduce((s, c) => s + (toNum(c.universityCommissionAmount) - toNum(c.universityCollected)), 0),
      totalAgentCommission: confirmedCommissions.reduce((s, c) => s + toNum(c.agentCommissionAmount), 0),
      totalAgentPaid: confirmedCommissions.reduce((s, c) => s + toNum(c.agentPaid), 0),
      totalAgentPending: confirmedCommissions.reduce((s, c) => s + (toNum(c.agentCommissionAmount) - toNum(c.agentPaid)), 0),
      totalSubAgentCommission: confirmedCommissions.reduce((s, c) => s + toNum(c.subAgentCommissionAmount), 0),
      totalSubAgentPaid: confirmedCommissions.reduce((s, c) => s + toNum(c.subAgentPaid), 0),
      totalSubAgentPending: confirmedCommissions.reduce((s, c) => s + (toNum(c.subAgentCommissionAmount) - toNum(c.subAgentPaid)), 0),
      // Only confirmed rows
      totalStaffCommission: singleCurrencyAmount(commissionBucketAmounts(summaryByCurrency, "totalStaffCommission")),
      totalStaffPayouts: singleCurrencyAmount(commissionBucketAmounts(summaryByCurrency, "totalStaffPayouts")),
      staffPayable: singleCurrencyAmount(commissionBucketAmounts(summaryByCurrency, "staffPayable")),
      staffPayableByCurrency: commissionBucketAmounts(summaryByCurrency, "staffPayable"),
      // Net Income = University − Agent − SubAgent − Staff
      totalNetAgency: singleCurrencyAmount(confirmedCommissions.reduce((amounts, c) => mergeCurrencyAmounts(amounts, commissionNetByCurrency(c)), {} as CurrencyAmounts)),
      totalNetAgencyByCurrency: confirmedCommissions.reduce((amounts, c) => mergeCurrencyAmounts(amounts, commissionNetByCurrency(c)), {} as CurrencyAmounts),
      overdueCount: overdueItems.length,
      overdueAmount: overdueItems.reduce((s, c) => s + (toNum(c.universityCommissionAmount) - toNum(c.universityCollected)), 0),
      potentialUniversityCommission: potentialComms.reduce((s, c) => s + toNum(c.universityCommissionAmount), 0),
      potentialAgentCommission: potentialComms.reduce((s, c) => s + toNum(c.agentCommissionAmount), 0),
      confirmedUniversityCommission: confirmedComms.reduce((s, c) => s + toNum(c.universityCommissionAmount), 0),
      confirmedAgentCommission: confirmedComms.reduce((s, c) => s + toNum(c.agentCommissionAmount), 0),
      paidToAgents: confirmedCommissions.reduce((s, c) => s + toNum(c.agentPaid), 0),
      paidToSubAgents: confirmedCommissions.reduce((s, c) => s + toNum(c.subAgentPaid), 0),
      collectedFromUniversities: confirmedCommissions.reduce((s, c) => s + toNum(c.universityCollected), 0),
      pendingToCollect: confirmedComms.reduce((s, c) => s + (toNum(c.universityCommissionAmount) - toNum(c.universityCollected)), 0),
      pendingToPay: confirmedComms.reduce((s, c) => s + (toNum(c.agentCommissionAmount) - toNum(c.agentPaid)), 0),
      pendingToPaySubAgents: confirmedComms.reduce((s, c) => s + (toNum(c.subAgentCommissionAmount) - toNum(c.subAgentPaid)), 0),
      byCurrency: summaryByCurrency,
    },
    serviceFees: {
      total: fees.reduce((s, f) => s + toNum(f.totalAmount), 0),
      collected: confirmedFees.reduce((s, f) => {
        return s + toNum(f.firstInstallmentPaidAt ? f.firstInstallmentAmount : 0) + toNum(f.secondInstallmentPaidAt ? f.secondInstallmentAmount : 0);
      }, 0),
      pending: fees.filter(f => f.status === "pending").length,
      partial: fees.filter(f => f.status === "partial").length,
      paid: fees.filter(f => f.status === "paid").length,
      potentialCount: fees.filter(f => f.financeStatus === "potential").length,
      confirmedCount: fees.filter(f => f.financeStatus === "confirmed").length,
      potentialTotal: fees.filter(f => f.financeStatus === "potential").reduce((s, f) => s + toNum(f.totalAmount), 0),
      confirmedTotal: fees.filter(f => f.financeStatus === "confirmed").reduce((s, f) => s + toNum(f.totalAmount), 0),
      byCurrency: buildFeesByCurrency(fees),
    },
    offset: {
      totalConfirmedCommission,
      totalOffsetUsed,
      availableForOffset: Math.max(0, availableOffset),
      maxOffsetRate: 70,
    },
  });
});

/* ─── INVOICES (kept for backward compat) ────────────────────── */

/* ─── STAFF BONUSES ─────────────────────────────────────────── */

router.get("/finance/staff-bonuses", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { staffUserId, season } = req.query as Record<string, string>;
  const [settingsRow] = await db.select({ directStudentEnrollmentBonusRate: settingsTable.directStudentEnrollmentBonusRate }).from(settingsTable);
  const rate = Number(settingsRow?.directStudentEnrollmentBonusRate ?? 0) || 0;
  if (!staffUserId) {
    // Domain: all direct/no-agent students (regardless of current status — to include historical paid)
    const directBaseConds: any[] = [
      financeBranch(req.user!, studentsTable.branchId),
      eq(studentsTable.originType, "direct"),
      isNull(studentsTable.agentId),
      isNull(studentsTable.deletedAt),
    ];
    if (season) directBaseConds.push(eq(studentsTable.season, season));
    const allDirectStudents = await db.select({ id: studentsTable.id })
      .from(studentsTable)
      .where(and(...directBaseConds));
    const allDirectIds = allDirectStudents.map(s => s.id);

    // totalPaid: paid commissions scoped to direct/no-agent domain only
    let paidForDirectTotal = 0;
    const paidByCurrency: CurrencyAmounts = {};
    if (allDirectIds.length > 0) {
      const directPaidRows = await db.select({ currency: staffCommissionsTable.currency, total: sql<string>`coalesce(sum(amount::numeric), 0)` })
        .from(staffCommissionsTable)
        .where(and(ledgerScope(req.user!, staffCommissionsTable), eq(staffCommissionsTable.status, "paid"), inArray(staffCommissionsTable.studentId, allDirectIds)))
        .groupBy(staffCommissionsTable.currency);
      for (const row of directPaidRows) addCurrencyAmount(paidByCurrency, row.currency, toNum(row.total));
      paidForDirectTotal = paidByCurrency.USD ?? 0;
    }

    // totalPending: currently enrolled direct students × rate − historically-paid (rate changes reprice unpaid)
    const allEnrolledDirect = await db.select({ id: studentsTable.id })
      .from(studentsTable)
      .where(and(...directBaseConds, eq(studentsTable.status, "enrolled")));
    const denominationReviewRequired = Object.entries(paidByCurrency).some(([code, amount]) => code !== "USD" && amount !== 0);
    // The configured legacy rate has no currency column. Do not invent an FX
    // equivalence for foreign historical bonus payments or reprice those debts.
    const totalPending = denominationReviewRequired ? null : Math.max(0, allEnrolledDirect.length * rate - paidForDirectTotal);

    res.json({ rate, totalPaid: singleCurrencyAmount(paidByCurrency), paidByCurrency, totalPending, denominationReviewRequired, perStaff: [] });
    return;
  }
  const staffId = parseInt(staffUserId, 10);
  if (isNaN(staffId)) { res.status(400).json({ error: "Invalid staffUserId" }); return; }
  const stdConds: any[] = [
    financeBranch(req.user!, studentsTable.branchId),
    eq(studentsTable.assignedToId, staffId),
    eq(studentsTable.originType, "direct"),
    isNull(studentsTable.agentId),
    isNull(studentsTable.deletedAt),
  ];
  if (season) stdConds.push(eq(studentsTable.season, season));
  const directStudents = await db.select({
    id: studentsTable.id, status: studentsTable.status,
    firstName: studentsTable.firstName, lastName: studentsTable.lastName,
  }).from(studentsTable).where(and(...stdConds));
  const directIds = directStudents.map(s => s.id);
  let paidComms: any[] = [];
  if (directIds.length > 0) {
    paidComms = await db.select().from(staffCommissionsTable).where(
      and(ledgerScope(req.user!, staffCommissionsTable), eq(staffCommissionsTable.userId, staffId), eq(staffCommissionsTable.status, "paid"), inArray(staffCommissionsTable.studentId, directIds))
    );
  }
  const paidStudentIds = new Set(paidComms.map(c => c.studentId).filter(Boolean));
  const paidTotal = paidComms.reduce((s, c) => s + toNum(c.amount), 0);
  // Separate enrolled vs potential, independent of paid status
  const allEnrolled = directStudents.filter(s => s.status === "enrolled");
  const allPotential = directStudents.filter(s => s.status !== "enrolled");
  // Confirmed/potential buckets: exclude paid students from counts (they've been settled)
  const confirmedUnpaid = allEnrolled.filter(s => !paidStudentIds.has(s.id));
  const potentialUnpaid = allPotential.filter(s => !paidStudentIds.has(s.id));
  // Pending amount: total eligible earned (ALL enrolled × rate) minus historically-paid amounts
  // This ensures rate changes reprice the unpaid portion dynamically
  const pendingAmount = Math.max(0, allEnrolled.length * rate - paidTotal);
  res.json({
    staffUserId: staffId, rate,
    potential: { count: potentialUnpaid.length, amount: potentialUnpaid.length * rate },
    confirmed: { count: confirmedUnpaid.length, amount: confirmedUnpaid.length * rate },
    paid: { count: paidComms.length, amount: paidTotal },
    pending: { count: confirmedUnpaid.length, amount: pendingAmount },
    directStudentCount: directStudents.length,
  });
});

router.get("/invoices", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFees), async (req, res): Promise<void> => {
  const { studentId, status, page = "1", limit = "20" } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;
  const conditions = [ledgerScope(req.user!, invoicesTable)];
  if (studentId) conditions.push(eq(invoicesTable.studentId, parseInt(studentId, 10)));
  if (status) conditions.push(eq(invoicesTable.status, status));
  const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(invoicesTable).where(whereClause);
  const data = await db.select().from(invoicesTable).where(whereClause).limit(limitNum).offset(offset).orderBy(desc(invoicesTable.createdAt));
  res.json({ data, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
});

router.post("/invoices", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  const parsed = invoiceCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid invoice", details: parsed.error.flatten() });
    return;
  }
  const { studentId, amount, currency, status, dueDate, notes } = parsed.data;
  const [student] = await db.select({ id: studentsTable.id }).from(studentsTable)
    .where(and(financeBranch(req.user!, studentsTable.branchId), eq(studentsTable.id, studentId), isNull(studentsTable.deletedAt)));
  if (!student) { res.status(404).json({ error: "Student not found" }); return; }
  const [invoice] = await db.transaction(async (tx) => {
    await lockWriteActor(tx, req, manageFees);
    await lockLedgerParties(tx, req.user!, { studentId });
    const [invoice] = await tx.insert(invoicesTable).values({
    studentId, amount: amount.toFixed(2), currency, status, invoiceNumber: generateInvoiceNumber(),
    dueDate: dueDate ?? null, notes: notes ?? null,
  }).returning();
    await writeAuditInTransaction(tx, req.user!.id, "create_invoice", "invoice", invoice.id, { studentId, amount }, req.ip);
    return [invoice];
  });
  res.status(201).json(invoice);
});

router.patch("/invoices/:id", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...manageFees), async (req, res): Promise<void> => {
  const id = recordId(req.params.id);
  if (id === null) { res.status(400).json({ error: "Invalid id" }); return; }
  const parsed = invoiceUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid invoice update", details: parsed.error.flatten() });
    return;
  }
  const updates: Record<string, unknown> = { ...parsed.data };
  if (parsed.data.amount !== undefined) updates.amount = parsed.data.amount.toFixed(2);
  const invoice = await db.transaction(async tx => {
    await lockWriteActor(tx, req, manageFees);
    const [current] = await tx.select().from(invoicesTable).where(and(ledgerScope(req.user!, invoicesTable, true), eq(invoicesTable.id, id))).for("update");
    if (!current) return undefined;
    await lockLedgerParties(tx, req.user!, current);
    if ((current.status === "paid" || current.paidAt) &&
        ((updates.amount !== undefined && Number(updates.amount) !== Number(current.amount)) ||
         (updates.currency !== undefined && updates.currency !== current.currency)))
      throw new FinanceMutationError(409, "Reconcile payment before editing a paid invoice");
    const [changed] = await tx.update(invoicesTable).set(updates).where(eq(invoicesTable.id,id)).returning();
    if (changed) await writeAuditInTransaction(tx,req.user!.id,"update_invoice","invoice",id,{changedFields:Object.keys(updates).sort()},req.ip);
    return changed;
  });
  if (!invoice) { res.status(404).json({ error: "Invoice not found" }); return; }
  res.json(invoice);
});

// The report permission covers both ledgers. Never serialize internal payout
// fields or the counterparty's commission to an agency portal.
const commissionHistory = {
  id: commissionsTable.id, studentName: commissionsTable.studentName, universityName: commissionsTable.universityName,
  currency: commissionsTable.currency, status: commissionsTable.status, createdAt: commissionsTable.createdAt,
};
const feeHistory = {
  id: serviceFeesTable.id, studentName: serviceFeesTable.studentName, universityName: serviceFeesTable.universityName,
  currency: serviceFeesTable.currency, status: serviceFeesTable.status, createdAt: serviceFeesTable.createdAt,
  totalAmount: serviceFeesTable.totalAmount,
  firstInstallmentAmount: serviceFeesTable.firstInstallmentAmount, firstInstallmentPaidAt: serviceFeesTable.firstInstallmentPaidAt,
  secondInstallmentAmount: serviceFeesTable.secondInstallmentAmount, secondInstallmentPaidAt: serviceFeesTable.secondInstallmentPaidAt,
};

const commissionAmounts = {
  currency: commissionsTable.currency, status: commissionsTable.status, agentCommissionAmount: commissionsTable.agentCommissionAmount,
  agentPaid: commissionsTable.agentPaid, subAgentCommissionAmount: commissionsTable.subAgentCommissionAmount,
  subAgentPaid: commissionsTable.subAgentPaid,
};
const serviceFeeAmounts = {
  currency: serviceFeesTable.currency, status: serviceFeesTable.status, financeStatus: serviceFeesTable.financeStatus,
  totalAmount: feeHistory.totalAmount, firstInstallmentAmount: feeHistory.firstInstallmentAmount,
  secondInstallmentAmount: feeHistory.secondInstallmentAmount, firstInstallmentPaidAt: feeHistory.firstInstallmentPaidAt,
  secondInstallmentPaidAt: feeHistory.secondInstallmentPaidAt,
};

router.get("/agent/finance-summary", crmAction("agency.commissions"), requireAuth, requireRole(...AGENT_ROLES), privateSession, requireAgentStaffPermission("commissions"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const agent = await getAgentRecord(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const agentId = agent.id;
  const isSubAgent = userRole === "sub_agent" || !!agent.parentAgentId;

  const commissions = await db.select(commissionAmounts).from(commissionsTable).where(and(
    ledgerScope({ agencyId: agent.id }, commissionsTable),
    isSubAgent ? eq(commissionsTable.subAgentId, agentId) : eq(commissionsTable.agentId, agentId),
    sql`${commissionsTable.status} != 'excluded'`,
  ));
  const fees = await db.select(serviceFeeAmounts).from(serviceFeesTable).where(
    and(ledgerScope({ agencyId: agent.id }, serviceFeesTable), eq(serviceFeesTable.agentId, agentId), sql`${serviceFeesTable.financeStatus} != 'excluded'`)
  );

  // The client renders the currency buckets. A legacy scalar is only
  // meaningful when there is at most one denomination.
  const report = (byCurrency: Record<string, AgentCommBucket>) => {
    const values = Object.values(byCurrency);
    const totals = values.length > 1
      ? { potential: null, confirmed: null, paid: null, pending: null }
      : values[0] ?? { potential: 0, confirmed: 0, paid: 0, pending: 0 };
    return { ...totals, byCurrency };
  };
  res.json({
    commissions: report(buildAgentCommByCurrency(commissions, isSubAgent)),
    serviceFees: report(buildAgentFeeByCurrency(fees)),
  });
});

router.get("/agent/commissions", crmAction("agency.commissions"), requireAuth, requireRole(...AGENT_ROLES), privateSession, requireAgentStaffPermission("commissions"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const agent = await getAgentRecord(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const isSubAgent = userRole === "sub_agent" || !!agent.parentAgentId;

  const { page = "1", limit = "50", currency } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conds = [
    ledgerScope({ agencyId: agent.id }, commissionsTable),
    isSubAgent ? eq(commissionsTable.subAgentId, agent.id) : eq(commissionsTable.agentId, agent.id),
    sql`${commissionsTable.status} != 'excluded'`,
  ];
  if (currency && /^[A-Za-z]{2,5}$/.test(currency)) {
    conds.push(eq(commissionsTable.currency, currency.toUpperCase()));
  }
  const whereClause = and(...conds);
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(commissionsTable).where(whereClause);
  const fields = isSubAgent
    ? { ...commissionHistory, subAgentCommissionAmount: commissionsTable.subAgentCommissionAmount, subAgentPaid: commissionsTable.subAgentPaid }
    : { ...commissionHistory, programFee: commissionsTable.programFee,
        agentCommissionAmount: commissionsTable.agentCommissionAmount, agentPaid: commissionsTable.agentPaid };
  const data = await db.select(fields).from(commissionsTable).where(whereClause)
    .orderBy(desc(commissionsTable.createdAt)).limit(limitNum).offset(offset);
  const allRows = await db.select(commissionAmounts).from(commissionsTable).where(and(
    ledgerScope({ agencyId: agent.id }, commissionsTable),
    isSubAgent ? eq(commissionsTable.subAgentId, agent.id) : eq(commissionsTable.agentId, agent.id),
    sql`${commissionsTable.status} != 'excluded'`,
  ));
  const byCurrency = buildAgentCommByCurrency(allRows, isSubAgent);

  res.json({ data, isSubAgent, byCurrency, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
});

router.get("/agent/service-fees", crmAction("agency.commissions"), requireAuth, requireRole(...AGENT_ROLES), privateSession, requireAgentStaffPermission("commissions"), async (req, res): Promise<void> => {
  const userId = req.user!.id;
  const userRole = req.user!.role;
  const agent = await getAgentRecord(userId, userRole);
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }

  const { page = "1", limit = "50", currency } = req.query as Record<string, string>;
  const pageNum = Math.max(1, parseInt(page, 10));
  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10)));
  const offset = (pageNum - 1) * limitNum;

  const conds = [ledgerScope({ agencyId: agent.id }, serviceFeesTable), eq(serviceFeesTable.agentId, agent.id), sql`${serviceFeesTable.financeStatus} != 'excluded'`];
  if (currency && /^[A-Za-z]{2,5}$/.test(currency)) {
    conds.push(eq(serviceFeesTable.currency, currency.toUpperCase()));
  }
  const whereClause = and(...conds);
  const [{ count }] = await db.select({ count: sql<number>`count(*)` }).from(serviceFeesTable).where(whereClause);
  const data = await db.select(feeHistory).from(serviceFeesTable).where(whereClause)
    .orderBy(desc(serviceFeesTable.createdAt)).limit(limitNum).offset(offset);
  const allRows = await db.select(serviceFeeAmounts).from(serviceFeesTable).where(and(
    ledgerScope({ agencyId: agent.id }, serviceFeesTable),
    eq(serviceFeesTable.agentId, agent.id), sql`${serviceFeesTable.financeStatus} != 'excluded'`,
  ));
  const byCurrency = buildAgentFeeByCurrency(allRows);

  res.json({ data, byCurrency, meta: { total: Number(count), page: pageNum, limit: limitNum, totalPages: Math.ceil(Number(count) / limitNum) } });
});

/* ─── EXCEL EXPORT HELPERS & ENDPOINTS ──────────────────────── */

function sendXlsx(res: any, data: Record<string, any>[], filename: string, sheetName: string) {
  const empty = data.length === 0;
  const rows = empty ? [{ "No Data": "No records found" }] : data;
  const ws = XLSX.utils.json_to_sheet(rows);
  const colWidths = Object.keys(rows[0] || {}).map(key => {
    const maxLen = Math.max(key.length, ...rows.map(row => String(row[key] ?? "").length));
    return { wch: Math.min(maxLen + 2, 50) };
  });
  ws["!cols"] = colWidths;
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(Buffer.from(buf));
}

function sendXlsxSheets(
  res: any,
  sheets: { name: string; data: Record<string, any>[] }[],
  filename: string,
) {
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    const rows = sheet.data.length > 0 ? sheet.data : [{ "No Data": "No records found" }];
    const worksheet = XLSX.utils.json_to_sheet(rows);
    worksheet["!cols"] = Object.keys(rows[0] || {}).map(key => ({
      wch: Math.min(Math.max(key.length, ...rows.map(row => String(row[key] ?? "").length)) + 2, 50),
    }));
    XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name.slice(0, 31));
  }
  const buffer = XLSX.write(workbook, { type: "buffer", bookType: "xlsx" });
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.send(Buffer.from(buffer));
}

function xlsxDate(v: any): string {
  if (!v) return "";
  const d = typeof v === "string" ? new Date(v) : v;
  return isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB");
}

router.get("/finance/export/commissions", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { status, season, search, currency } = req.query as Record<string, string>;
  const conditions: any[] = [ledgerScope(req.user!, commissionsTable), sql`${commissionsTable.status} != 'excluded'`];
  if (status && status !== "all") conditions.push(eq(commissionsTable.status, status));
  if (season) conditions.push(eq(commissionsTable.season, season));
  if (search) {
    conditions.push(sql`(${commissionsTable.studentName} ilike ${"%" + search + "%"} OR ${commissionsTable.universityName} ilike ${"%" + search + "%"})`);
  }
  if (currency && currency !== "all" && /^[A-Za-z]{2,5}$/.test(currency)) {
    conditions.push(eq(commissionsTable.currency, currency.toUpperCase()));
  }

  const rows = await db.select().from(commissionsTable).where(and(...conditions)).orderBy(desc(commissionsTable.createdAt));

  const enrichedExportRows = await enrichWithNames(req.user!, rows);
  const data = enrichedExportRows.map(c => ({
    "Student": c.studentName || "",
    "Agent": c.agentName || "",
    "Staff": c.staffName || "",
    "University": c.universityName || "",
    "Program": c.programName || "",
    "Season": c.season || "",
    "Currency": c.currency || "",
    "Program Fee": c.programFee ?? "",
    "Univ. Commission Rate (%)": c.universityCommissionRate ?? "",
    "Univ. Commission": c.universityCommissionAmount ?? "",
    "Collected from Univ.": c.universityCollected ?? "",
    "Agent Rate (%)": c.agentCommissionRate ?? "",
    "Agent Commission": c.agentCommissionAmount ?? "",
    "Agent Paid": c.agentPaid ?? "",
    "Sub-Agent Commission": c.subAgentCommissionAmount ?? "",
    "Sub-Agent Paid": c.subAgentPaid ?? "",
    "Staff Commission": c.staffCommissionAmount ?? "",
    "Staff Currency": normCurrency(c.staffCommissionCurrency || c.currency),
    "Net Income": Object.entries(commissionNetByCurrency(c)).map(([code, value]) => `${code} ${value.toFixed(2)}`).join("; "),
    "Status": c.status || "",
    "State University": c.isStateUniversity ? "Yes" : "No",
    "Offset Amount": c.offsetAmount ?? "",
    "Notes": c.notes || "",
    "Confirmed At": xlsxDate(c.confirmedAt),
    "Created": xlsxDate(c.createdAt),
  }));

  sendXlsx(res, data, `commissions_${season || "all"}_${new Date().toISOString().slice(0, 10)}.xlsx`, "Commissions");
});

router.get("/finance/export/university-breakdown", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readCommissions), async (req, res): Promise<void> => {
  const { season, currency, universityName } = req.query as Record<string, string>;
  const conditions: any[] = [ledgerScope(req.user!, commissionsTable), sql`${commissionsTable.status} IN ('confirmed', 'collected_partial', 'collected_full', 'settled')`];
  if (season) conditions.push(eq(commissionsTable.season, season));
  if (currency && currency !== "all" && /^[A-Za-z]{2,5}$/.test(currency)) {
    conditions.push(eq(commissionsTable.currency, currency.toUpperCase()));
  }
  if (universityName) conditions.push(eq(commissionsTable.universityName, universityName));

  const allComm = await db.select().from(commissionsTable).where(and(...conditions));
  const studentIds = [...new Set(allComm.map(c => c.studentId).filter((id): id is number => id != null))];
  const students = studentIds.length > 0
    ? await db.select({
        id: studentsTable.id,
        firstName: studentsTable.firstName,
        lastName: studentsTable.lastName,
        passportNumber: studentsTable.passportNumber,
      }).from(studentsTable).where(and(financeBranch(req.user!, studentsTable.branchId), inArray(studentsTable.id, studentIds)))
    : [];
  const studentMap = new Map(students.map(student => [student.id, student]));

  const uniMap: Record<string, {
    universityName: string;
    currency: string;
    commissionCount: number;
    studentCount: number;
    totalCommission: number;
    totalCollected: number;
    totalRemaining: number;
    totalAgentCommission: number;
    totalAgentPaid: number;
    totalSubAgentCommission: number;
    netIncomeByCurrency: CurrencyAmounts;
    staffCommissionByCurrency: CurrencyAmounts;
  }> = {};

  const studentKeys = new Set<string>();
  for (const c of allComm) {
    const name = c.universityName || "Unknown";
    const rowCurrency = normCurrency(c.currency);
    const universityKey = `${name}::${rowCurrency}`;
    if (!uniMap[universityKey]) {
      uniMap[universityKey] = { universityName: name, currency: rowCurrency, commissionCount: 0, studentCount: 0, totalCommission: 0, totalCollected: 0, totalRemaining: 0, totalAgentCommission: 0, totalAgentPaid: 0, totalSubAgentCommission: 0, netIncomeByCurrency: {}, staffCommissionByCurrency: {} };
    }
    const u = uniMap[universityKey];
    const uAmt = toNum(c.universityCommissionAmount);
    const uColl = toNum(c.universityCollected);
    const aAmt = toNum(c.agentCommissionAmount);
    const aPaid = toNum(c.agentPaid);
    const saAmt = toNum(c.subAgentCommissionAmount);
    const staffAmt = toNum(c.staffCommissionAmount);
    u.totalCommission += uAmt;
    u.totalCollected += uColl;
    u.totalRemaining += uAmt - uColl;
    u.totalAgentCommission += aAmt;
    u.totalAgentPaid += aPaid;
    u.totalSubAgentCommission += saAmt;
    // Net Income = University − Agent − SubAgent − Staff
    mergeCurrencyAmounts(u.netIncomeByCurrency, commissionNetByCurrency(c));
    if (staffAmt !== 0) addCurrencyAmount(u.staffCommissionByCurrency, c.staffCommissionCurrency || c.currency, staffAmt);
    u.commissionCount++;
    if (c.studentId || c.studentName) {
      const key = `${universityKey}::${c.studentId || String(c.studentName).toLowerCase()}`;
      if (!studentKeys.has(key)) { studentKeys.add(key); u.studentCount++; }
    }
  }

  const breakdown = Object.values(uniMap).sort((a, b) => b.totalCommission - a.totalCommission);

  const data = breakdown.map(u => ({
    "University": u.universityName,
    "Currency": u.currency,
    "Commissions": u.commissionCount,
    "Students": u.studentCount,
    "Total Commission": u.totalCommission.toFixed(2),
    "Collected": u.totalCollected.toFixed(2),
    "Remaining": u.totalRemaining.toFixed(2),
    "Agent Commission": u.totalAgentCommission.toFixed(2),
    "Agent Paid": u.totalAgentPaid.toFixed(2),
    "Sub-Agent Commission": u.totalSubAgentCommission.toFixed(2),
    "Staff Commission": Object.entries(u.staffCommissionByCurrency).map(([code, value]) => `${code} ${value.toFixed(2)}`).join("; "),
    "Net Income": Object.entries(u.netIncomeByCurrency).map(([code, value]) => `${code} ${value.toFixed(2)}`).join("; "),
    "Collection %": u.totalCommission > 0 ? Math.round((u.totalCollected / u.totalCommission) * 100) + "%" : "0%",
  }));

  const studentData = allComm.map(commission => {
    const student = commission.studentId != null ? studentMap.get(commission.studentId) : null;
    const snapshotParts = String(commission.studentName || "").trim().split(/\s+/).filter(Boolean);
    return {
      "University": commission.universityName || "",
      "First Name": student?.firstName || snapshotParts[0] || "",
      "Last Name": student?.lastName || snapshotParts.slice(1).join(" "),
      "Passport Number": student?.passportNumber || "",
      "Program / Department": commission.programName || "",
      "Student ID": commission.studentId || "",
      "Application ID": commission.applicationId || "",
      "Currency": normCurrency(commission.currency),
      "Confirmed Commission": toNum(commission.universityCommissionAmount).toFixed(2),
      "Collected": toNum(commission.universityCollected).toFixed(2),
      "Remaining": Math.max(0, toNum(commission.universityCommissionAmount) - toNum(commission.universityCollected)).toFixed(2),
      "Commission Status": commission.status,
    };
  });

  const suffix = universityName
    ? universityName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")
    : "all";
  sendXlsxSheets(res, [
    { name: "University Summary", data },
    { name: "Net by Currency", data: breakdown.flatMap(u => Object.entries(u.netIncomeByCurrency).map(([code, value]) => ({
      "University": u.universityName, "Commission Currency": u.currency, "Net Currency": code,
      "Net Income": value, "Staff Commission": u.staffCommissionByCurrency[code] ?? 0,
    }))) },
    { name: "Confirmed Students", data: studentData },
  ], `university_reconciliation_${suffix}_${season || "all"}_${new Date().toISOString().slice(0, 10)}.xlsx`);
});

router.get("/finance/export/service-fees", requireAuth, requireRole(...FINANCE_ROLES), requirePermission(...readFees), async (req, res): Promise<void> => {
  const { season, status, financeStatus, currency } = req.query as Record<string, string>;
  const conditions: any[] = [ledgerScope(req.user!, serviceFeesTable), sql`${serviceFeesTable.financeStatus} != 'excluded'`];
  if (season) conditions.push(eq(serviceFeesTable.season, season));
  if (status && status !== "all") conditions.push(eq(serviceFeesTable.status, status));
  if (financeStatus && financeStatus !== "all") conditions.push(eq(serviceFeesTable.financeStatus, financeStatus));
  if (currency && currency !== "all" && /^[A-Za-z]{2,5}$/.test(currency)) {
    conditions.push(eq(serviceFeesTable.currency, currency.toUpperCase()));
  }

  const rawFeeRows = await db.select().from(serviceFeesTable).where(and(...conditions)).orderBy(desc(serviceFeesTable.createdAt));
  const rows = await enrichWithNames(req.user!, rawFeeRows);

  const data = rows.map(f => ({
    "Student": f.studentName || "",
    "University": f.universityName || "",
    "Agent": f.agentName || "",
    "Staff": f.staffName || "",
    "Payer": f.payerType || "",
    "Season": f.season || "",
    "Currency": f.currency || "",
    "Total Amount": f.totalAmount ?? "",
    "1st Installment": f.firstInstallmentAmount ?? "",
    "1st Paid At": xlsxDate(f.firstInstallmentPaidAt),
    "2nd Installment": f.secondInstallmentAmount ?? "",
    "2nd Paid At": xlsxDate(f.secondInstallmentPaidAt),
    "Status": f.status || "",
    "Finance Status": f.financeStatus || "",
    "State University": f.isStateUniversity ? "Yes" : "No",
    "Notes": f.notes || "",
    "Created": xlsxDate(f.createdAt),
  }));

  sendXlsx(res, data, `service_fees_${season || "all"}_${new Date().toISOString().slice(0, 10)}.xlsx`, "Service Fees");
});

const handleLedgerError: ErrorRequestHandler = (error, _req, res, next) => {
  if (!sendFinanceMutationError(res, error)) next(error);
};
router.use(handleLedgerError);
router.use(handleWriteAuthorityError);
export default router;
