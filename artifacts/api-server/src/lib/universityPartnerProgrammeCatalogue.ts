import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { programsTable, type UniversityOnboardingEntry } from "@workspace/db/schema";
import {
  catalogueProgrammeFields, existingProgrammeRevisionScope, partnerFeeRow, programRowId, programmeCatalogueFee, programmeFeeColumns, publishableProgrammeFeeFields,
  type PartnerCatalogue, type PartnerIntakeView, type PartnerProgrammePublication,
} from "@workspace/api-zod/university-partner-intake";
import { normalizeCatalogCurrency } from "@workspace/api-zod/currencies";
import { z } from "zod/v4";
import type { AuditTransaction } from "./transactionAudit";
import { ONBOARDING_MAX_PROGRAMS } from "./universityOnboarding";
import { partnerProgrammeIdentity } from "./universityPartnerCatalogPreview";
import { programmeCatalogueApprovalKey, programmeCatalogueReceiptKey } from "./universityPartnerIntake";

export const programmeCatalogueProposalIds = z.array(programRowId).min(1).max(750)
  .refine(ids => new Set(ids).size === ids.length);
const approvalValue = z.strictObject({
  proposalIds: programmeCatalogueProposalIds, hash: z.string().regex(/^[a-f0-9]{64}$/),
});
const receiptValue = z.record(programRowId, z.number().int().positive());
export type ProgrammeCatalogueReceipt = z.infer<typeof receiptValue>;
type Entries = Record<string, UniversityOnboardingEntry>;

const packageCatalogueApprovalSource = "partner-intake-catalogue-package-approval";
const existingCatalogueApprovalSource = "partner-intake-existing-programme-approval";
type ProgrammeApprovalScope = typeof existingProgrammeRevisionScope | undefined;

export function readProgrammeCatalogueApproval(entries: Entries, reviewedAt: string | undefined, scope?: ProgrammeApprovalScope) {
  const entry = entries[programmeCatalogueApprovalKey];
  const validSource = scope ? entry?.source === existingCatalogueApprovalSource :
    entry?.source === packageCatalogueApprovalSource && entry.baseline === reviewedAt;
  if (validSource && entry?.actor === "staff" && entry.decision === "approve" && entry.reviewerId && entry.baseline) {
    return { ...approvalValue.parse(JSON.parse(entry.value)), reviewerId: entry.reviewerId, approvedAt: entry.baseline };
  }
  return undefined;
}

export function programmeCatalogueApprovalEntry(proposalIds: string[], plan: PlannedProgramme[], actorId: number, approvedAt: string,
  scope?: ProgrammeApprovalScope): UniversityOnboardingEntry {
  return { value: JSON.stringify({ proposalIds, hash: programmeCataloguePlanHash(plan) }),
    baseline: approvedAt, source: scope ? existingCatalogueApprovalSource : packageCatalogueApprovalSource,
    actor: "staff", actorId, reviewerId: actorId, decision: "approve", draft: false };
}

export function readProgrammeCatalogueReceipt(entries: Entries): ProgrammeCatalogueReceipt {
  const entry = entries[programmeCatalogueReceiptKey];
  return entry?.actor === "staff" ? receiptValue.parse(JSON.parse(entry.value)) : {};
}

export async function loadProgrammeCatalogueRecords(tx: AuditTransaction, universityId: number, lock = false) {
  const query = tx.select({
    id: programsTable.id, name: programsTable.name, degree: programsTable.degree, language: programsTable.language,
    field: programsTable.field, duration: programsTable.duration, intakes: programsTable.intakes, feeType: programsTable.feeType,
    currency: programsTable.currency, tuitionFee: programsTable.tuitionFee, discountedFee: programsTable.discountedFee,
    applicationFee: programsTable.applicationFee, enrollmentFee: programsTable.enrollmentFee, depositFee: programsTable.depositFee,
    updatedAt: programsTable.updatedAt, isActive: programsTable.isActive,
    hasFees: sql<boolean>`num_nonnulls(${programsTable.tuitionFee}, ${programsTable.discountedFee}, ${programsTable.scholarship},
      ${programsTable.applicationFee}, ${programsTable.enrollmentFee}, ${programsTable.depositFee}, ${programsTable.adaptationFee},
      ${programsTable.advancedFee}, ${programsTable.serviceFeeAmount}, ${programsTable.languageFee}) > 0`,
  }).from(programsTable).where(eq(programsTable.universityId, universityId)).orderBy(asc(programsTable.id))
    .limit(ONBOARDING_MAX_PROGRAMS + 1);
  const rows = await (lock ? query.for("update") : query);
  return rows.length <= ONBOARDING_MAX_PROGRAMS ? rows : null;
}

type CatalogueRecord = NonNullable<Awaited<ReturnType<typeof loadProgrammeCatalogueRecords>>>[number];
type ProgrammeFields = Pick<typeof programsTable.$inferInsert, "name" | "degree" | "language" |
  "field" | "duration" | "intakes" | "currency" | "feeType" | "tuitionFee" | "discountedFee" |
  "applicationFee" | "depositFee" | "enrollmentFee">;
type PlannedProgramme = {
  proposalId: string; fields: ProgrammeFields; target?: CatalogueRecord; isActive: boolean;
  changes: NonNullable<PartnerProgrammePublication["rows"][string]["changes"]>;
};
const moneyFields = ["tuitionFee", "discountedFee", "applicationFee", "enrollmentFee", "depositFee"] as const;
type ReviewRow = PartnerProgrammePublication["rows"][string];

export function targetsPublishedProgramme(item: PlannedProgramme, receipt: ProgrammeCatalogueReceipt) {
  return !!item.target && receipt[item.proposalId] === item.target.id;
}

export function planProgrammeCatalogue(view: PartnerIntakeView, catalogue: PartnerCatalogue, records: CatalogueRecord[],
  receipt: ProgrammeCatalogueReceipt, original: PartnerIntakeView = view) {
  const documents = new Set(view.documents.filter(file => file.state === "read").map(file => file.id));
  const originals = new Map((original.programs ?? []).map(row => [row.id, row.values]));
  const previouslyApproved = new Set(view.details?.approvedProgramIds);
  const identityCounts = new Map<string, number>();
  const groupCounts = new Map<string, number>();
  const existing = new Map<string, CatalogueRecord[]>();
  const byId = new Map<number, CatalogueRecord>();
  for (const record of records) {
    byId.set(record.id, record);
    const key = partnerProgrammeIdentity(record.name, record.degree, null, true);
    if (!key) continue;
    const group = existing.get(key) ?? [];
    group.push(record);
    existing.set(key, group);
  }
  const prepared = (view.programs ?? []).map(row => {
    const { mapped, unmatched } = catalogueProgrammeFields(row.values, catalogue);
    const name = row.values.name?.trim() ?? "";
    const degree = mapped.degree?.[0]?.value;
    const language = mapped.language?.[0]?.value ?? null;
    const group = partnerProgrammeIdentity(name, degree, null, true);
    const identity = partnerProgrammeIdentity(name, degree, language, true);
    const readable = documents.has(row.id.split(":", 1)[0]);
    if (identity && group && readable) {
      identityCounts.set(identity, (identityCounts.get(identity) ?? 0) + 1);
      groupCounts.set(group, (groupCounts.get(group) ?? 0) + 1);
    }
    return { row, mapped, identity, group, unmatched, readable, name, degree, language };
  });
  const planned = new Map<string, PlannedProgramme>();
  const rows: PartnerProgrammePublication["rows"] = {};
  for (const { row, mapped, identity, group, unmatched, readable, name, degree, language } of prepared) {
    const candidates = group ? existing.get(group) ?? [] : [];
    const targets = candidates.filter(record => partnerProgrammeIdentity(record.name, record.degree, record.language, true) === identity);
    const source = originals.get(row.id);
    const sourceGroup = source && partnerProgrammeIdentity(source.name, source.degree, null, true);
    const sourceIdentity = source && partnerProgrammeIdentity(source.name, source.degree, source.language, true);
    const origin = sourceGroup && existing.get(sourceGroup);
    const sourceTargets = origin && sourceIdentity ? origin.filter(record =>
      partnerProgrammeIdentity(record.name, record.degree, record.language, true) === sourceIdentity) : [];
    const anchored = byId.get(receipt[row.id]) ?? (sourceTargets.length === 1 && (source?.language || origin && origin.length === 1) ? sourceTargets[0] : undefined);
    const target = anchored ?? targets[0];
    const otherCandidates = candidates.filter(record => record.id !== target?.id);
    const uncertain = !language || otherCandidates.some(record => !record.language?.trim());
    const competingVariant = uncertain && (!group || groupCounts.get(group) !== 1 || otherCandidates.length > 0);
    let status: ReviewRow;
    if (!readable) status = { status: "blocked", reason: "document" };
    else if (!name || name.length > 220 || !row.values.degree) status = { status: "blocked", reason: "identity" };
    else if (!identity || unmatched.some(field => field !== "duration" && field !== "feeType")) status = { status: "blocked", reason: "catalog" };
    else if (identityCounts.get(identity) !== 1 || targets.some(record => record.id !== target?.id) || competingVariant) {
      status = { status: "blocked", reason: "duplicate" };
    }
    else {
      const policies = view.programmePolicies?.[row.id];
      const overriddenFees = publishableProgrammeFeeFields.filter(field => policies?.overrides[field] || policies?.inherit.includes(field));
      const amounts = moneyFields.flatMap(key => {
        if (overriddenFees.some(field => programmeFeeColumns[field] === key)) return [];
        const value = row.values[key]?.trim();
        return value ? [[key, value] as const] : [];
      });
      const currency = normalizeCatalogCurrency(mapped.currency?.[0]?.value);
      const invalidPrice = amounts.some(([, value]) => !partnerFeeRow.shape.amount.safeParse(value).success) ||
        (amounts.length > 0 && !currency) || (currency && target?.hasFees && normalizeCatalogCurrency(target.currency) !== currency);
      const amountValues = Object.fromEntries(amounts.map(([key, value]) => [key, Number(value.replace(",", "."))]));
      let unresolvedOverride = false;
      for (const field of overriddenFees) {
        const override = policies?.overrides[field];
        if (!override) continue;
        const fee = programmeCatalogueFee(override, currency ?? target?.currency ?? null, catalogue.currency);
        if (fee.amount !== undefined) amountValues[programmeFeeColumns[field]] = fee.amount;
        else unresolvedOverride = true;
      }
      const tuition = amountValues.tuitionFee ?? target?.tuitionFee;
      const discounted = amountValues.discountedFee ?? target?.discountedFee;
      const inconsistentDiscount = amounts.some(([key]) => key === "tuitionFee" || key === "discountedFee") &&
        tuition != null && discounted != null && discounted > tuition;
      if (invalidPrice || inconsistentDiscount || unresolvedOverride) {
        status = { status: "blocked", reason: "price" };
      } else {
        const fields: ProgrammeFields = { name, degree, language: language ?? target?.language ?? null, ...amountValues };
        for (const key of ["field", "duration", "feeType", "intakes"] as const) {
          const options = mapped[key];
          if (options?.length) fields[key] = options.map(item => item.value).join(", ");
        }
        // The regular catalogue workbook also accepts these fields as source text.
        if (!fields.duration && row.values.duration?.trim()) fields.duration = row.values.duration.trim();
        if (!fields.feeType && row.values.feeType?.trim()) fields.feeType = row.values.feeType.trim();
        if (currency) fields.currency = currency;
        const isActive = target?.isActive ?? Boolean(language);
        const changes: PlannedProgramme["changes"] = [];
        for (const key of Object.keys(fields) as (keyof ProgrammeFields)[]) {
          const value = fields[key];
          const previous = target?.[key] ?? null;
          if (value != null && value !== previous) changes.push({ field: key, current: previous, proposed: value });
        }
        if (target && !changes.length) status = { status: "saved", programId: target.id, inactive: !isActive };
        else {
          planned.set(row.id, { proposalId: row.id, fields, changes, target, isActive });
          status = target ? { status: "update", programId: target.id, inactive: !isActive, changes } : { status: "create", inactive: !isActive, changes };
        }
      }
    }
    rows[row.id] = status;
  }
  const proposedTargets = new Map<number, string[]>();
  for (const [id, row] of Object.entries(rows)) {
    if (!row.programId) continue;
    const ids = proposedTargets.get(row.programId) ?? [];
    ids.push(id);
    proposedTargets.set(row.programId, ids);
  }
  for (const ids of proposedTargets.values()) {
    if (ids.length < 2) continue;
    for (const id of ids) {
      planned.delete(id);
      rows[id] = { status: "blocked", reason: "duplicate" };
    }
  }
  const suggestedIds = [...planned.keys()].filter(id => previouslyApproved.has(id) ||
    JSON.stringify(view.details?.programEdits?.[id]) !== JSON.stringify(original.details?.programEdits?.[id]));
  return { planned, rows, suggestedIds };
}

export function selectProgrammeCataloguePlan(planned: Map<string, PlannedProgramme>, ids: string[]) {
  const rows = ids.flatMap(id => planned.get(id) ?? []);
  if (rows.length !== ids.length) return null;
  return rows.sort((a, b) => a.proposalId.localeCompare(b.proposalId));
}

export function programmeCataloguePlanHash(rows: PlannedProgramme[]) {
  return createHash("sha256").update(JSON.stringify(rows.map(({ proposalId, fields, changes, target, isActive }) =>
    [proposalId, fields, changes, target?.id, target?.updatedAt, isActive]))).digest("hex");
}

export async function writeProgrammeCatalogue(tx: AuditTransaction, universityId: number, year: number, plan: PlannedProgramme[], approvedAt: string) {
  const source = { sourceName: "University onboarding · " + year + "–" + (year + 1), verifiedAt: approvedAt };
  const saved: ProgrammeCatalogueReceipt = {};
  for (const { proposalId, target, fields, changes, isActive } of plan) {
    if (target) {
      const values = Object.fromEntries(changes.map(({ field, proposed }) => [field, proposed]));
      const evidence = Object.fromEntries(changes.map(({ field }) => [field, source]));
      await tx.update(programsTable).set({ ...values, sourceMetadata: sql`${programsTable.sourceMetadata} || ${JSON.stringify(evidence)}::jsonb` })
        .where(and(eq(programsTable.id, target.id), eq(programsTable.universityId, universityId)));
      saved[proposalId] = target.id;
    } else {
      const evidence = Object.fromEntries(Object.keys(fields).map(key => [key, source]));
      const [record] = await tx.insert(programsTable).values({ universityId, isActive, currency: null,
        ...fields, sourceMetadata: evidence }).returning({ id: programsTable.id });
      saved[proposalId] = record.id;
    }
  }
  return saved;
}
