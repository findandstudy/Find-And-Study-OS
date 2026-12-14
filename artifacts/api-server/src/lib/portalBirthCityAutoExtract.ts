import { and, desc, eq, isNull } from "drizzle-orm";
import { documentsTable, studentsTable } from "@workspace/db";
import { requestDocumentProfileReview } from "./documentProfileReview.js";
import { portalEvidencePredicate, withPortalEvidence, type EvidenceContext } from "./portalEvidenceScope.js";
export interface PortalBirthCityAutoExtractResult {
    status: "review_required" | "updated" | "no_missing_city" | "no_documents" | "low_confidence" | "unreadable" | "ai_unavailable";
    fields: string[];
    source?: "stored" | "ai";
    documentId?: number;
}
interface BirthCityExtraction {
    cityOfBirth?: unknown;
    placeOfBirth?: unknown;
    birthPlace?: unknown;
    birthCity?: unknown;
    cityOfBirthConfidence?: unknown;
    birthPlaceConfidence?: unknown;
    evidenceLabel?: unknown;
    evidenceValue?: unknown;
    sourceDocument?: unknown;
    confidence?: unknown;
}
interface BirthCityDocumentDescriptor {
    type?: string | null;
    name?: string | null;
}
const NON_CITY_TOKEN_RE = /\b(?:address|street|road|avenue|house|building|district|province|region|state|country|postal|school|university|college|campus|issued|issue)\b/iu;
function fold(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLocaleLowerCase("en")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
}
export function cleanBirthCityCandidate(value: unknown): string | null {
    const text = String(value ?? "")
        .trim()
        .replace(/^[,;:/\s]+|[,;:/\s]+$/g, "")
        .replace(/\s+/g, " ");
    if (text.length < 2 ||
        text.length > 80 ||
        /\d/u.test(text) ||
        !/\p{L}/u.test(text) ||
        NON_CITY_TOKEN_RE.test(text) ||
        text.split(/\s+/).length > 6 ||
        !/^[\p{L}\p{M}.'’\-\s]+$/u.test(text)) {
        return null;
    }
    return text;
}
function parseJsonRecord(value: string | null | undefined): Record<string, unknown> | null {
    if (!value)
        return null;
    try {
        const parsed = JSON.parse(value) as unknown;
        return parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : null;
    }
    catch {
        return null;
    }
}
function readBirthCityValue(extracted: BirthCityExtraction): unknown {
    return (extracted.cityOfBirth ??
        extracted.placeOfBirth ??
        extracted.birthPlace ??
        extracted.birthCity);
}
export function parseStoredBirthCityExtraction(extracted: BirthCityExtraction): string | null {
    const confidence = String(extracted.cityOfBirthConfidence ?? extracted.birthPlaceConfidence ?? "")
        .trim()
        .toLowerCase();
    if (confidence !== "high")
        return null;
    return cleanBirthCityCandidate(readBirthCityValue(extracted));
}
export function parseBirthCityAiExtraction(extracted: BirthCityExtraction, documentCount: number): {
    city: string;
    sourceDocument: number;
} | null {
    if (String(extracted.confidence ?? "")
        .trim()
        .toLowerCase() !== "high") {
        return null;
    }
    const city = cleanBirthCityCandidate(readBirthCityValue(extracted));
    const evidenceLabel = String(extracted.evidenceLabel ?? "").trim();
    const evidenceValue = String(extracted.evidenceValue ?? "").trim();
    const sourceDocument = Number(extracted.sourceDocument);
    if (!city ||
        !evidenceLabel ||
        !evidenceValue ||
        !Number.isInteger(sourceDocument) ||
        sourceDocument < 1 ||
        sourceDocument > documentCount ||
        !fold(evidenceValue).includes(fold(city))) {
        return null;
    }
    return { city, sourceDocument };
}
/** Lower values are more authoritative. Negative means ineligible. */
export function birthCityDocumentPriority(doc: BirthCityDocumentDescriptor): number {
    const label = fold(`${doc.type ?? ""} ${doc.name ?? ""}`);
    if (!label || /\b(?:photo|photograph|portrait|selfie)\b/u.test(label))
        return -1;
    if (/\b(?:passport|pasaport)\b/u.test(label))
        return 0;
    if (/\b(?:birth certificate|identity card|national id|id card|kimlik)\b/u.test(label))
        return 1;
    if (/\b(?:transcript|marksheet|mark sheet)\b/u.test(label))
        return 3;
    if (/\b(?:diploma|degree|graduation certificate)\b/u.test(label))
        return 2;
    if (/\b(?:certificate|official|other|document)\b/u.test(label))
        return 4;
    return -1;
}
/** Existing parsers remain available for previews. No city is persisted by readiness. */
export async function autoFillMissingBirthCityFromDocuments(opts: {
    studentId: number;
    actorUserId: number | null;
    authority?: EvidenceContext;
    ip?: string;
    requiredFields?: readonly string[];
    allowAi?: boolean;
}): Promise<PortalBirthCityAutoExtractResult> {
    return withPortalEvidence<PortalBirthCityAutoExtractResult>(opts, async (tx, applicationId) => {
        if (opts.requiredFields && !opts.requiredFields.includes("cityOfBirth"))
            return { status: "no_missing_city", fields: [] };
        const [student] = await tx.select({ cityOfBirth: studentsTable.cityOfBirth }).from(studentsTable).where(and(eq(studentsTable.id, opts.studentId), isNull(studentsTable.deletedAt)));
        if (!student)
            return { status: "unreadable", fields: [] };
        if (student.cityOfBirth?.trim())
            return { status: "no_missing_city", fields: [] };
        const rows = await tx.select({ id: documentsTable.id, type: documentsTable.type, name: documentsTable.name }).from(documentsTable).where(portalEvidencePredicate(opts.studentId, applicationId)).orderBy(desc(documentsTable.createdAt), desc(documentsTable.id)).limit(51).for("share");
        if (rows.length > 50)
            return { status: "review_required", fields: [] };
        const docs = rows.map(doc => ({ ...doc, priority: birthCityDocumentPriority(doc) })).filter(doc => doc.priority >= 0).sort((a, b) => a.priority - b.priority || b.id - a.id).slice(0, 5);
        if (!docs.length)
            return { status: "no_documents", fields: [] };
        let requested = 0;
        for (const doc of docs) {
            if (await requestDocumentProfileReview(tx, opts.studentId, doc.id, opts.actorUserId)) requested++;
        }
        return { status: requested ? "review_required" : "no_documents", fields: [] };
    });
}
