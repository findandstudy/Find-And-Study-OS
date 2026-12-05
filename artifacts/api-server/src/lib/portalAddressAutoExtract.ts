import { and, eq, isNull } from "drizzle-orm";
import { db, studentsTable } from "@workspace/db";
export interface PortalAddressAutoExtractResult {
    status: "review_required" | "updated" | "no_missing_city" | "no_address" | "low_confidence" | "unreadable" | "ai_unavailable";
    fields: string[];
    source?: "deterministic" | "ai";
}
interface AddressCityExtraction {
    city?: unknown;
    evidence?: unknown;
    confidence?: unknown;
}
const ADDRESS_TOKEN_RE = /\b(?:street|st\.?|road|rd\.?|avenue|ave\.?|boulevard|blvd\.?|house|plot|apartment|apt\.?|building|floor|block|village|district|province|region|state|mahallesi|mahalle|sokak|cadde|caddesi)\b/iu;
function fold(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLocaleLowerCase("en")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
        .replace(/\s+/g, " ");
}
function cleanCityCandidate(value: unknown): string | null {
    const text = String(value ?? "")
        .trim()
        .replace(/^[,.;:/\s]+|[,.;:/\s]+$/g, "")
        .replace(/\s+/g, " ")
        .replace(/\s+city$/iu, "")
        .trim();
    if (text.length < 2 ||
        text.length > 80 ||
        /\d/u.test(text) ||
        !/\p{L}/u.test(text) ||
        ADDRESS_TOKEN_RE.test(text) ||
        text.split(/\s+/).length > 5) {
        return null;
    }
    return text;
}
function differsFromNationality(candidate: string, nationality: string | null | undefined): boolean {
    const nation = fold(nationality ?? "");
    return !nation || fold(candidate) !== nation;
}
/**
 * Only resolves shapes that are self-proving without a model:
 * - "KHIRDALAN CITY" in an address segment
 * - a single bare city token such as "GUJRAT"
 */
export function deriveDeterministicAddressCity(address: string, nationality?: string | null): string | null {
    const raw = address.trim();
    if (!raw)
        return null;
    const segments = raw
        .split(/[,\n\r]+/)
        .map((part) => part.trim())
        .filter(Boolean);
    for (const segment of segments) {
        if (!/\bcity\s*$/iu.test(segment))
            continue;
        const candidate = cleanCityCandidate(segment);
        if (candidate && differsFromNationality(candidate, nationality)) {
            return candidate;
        }
    }
    if (segments.length === 1) {
        const candidate = cleanCityCandidate(segments[0]);
        if (candidate &&
            candidate.split(/\s+/).length <= 2 &&
            differsFromNationality(candidate, nationality)) {
            return candidate;
        }
    }
    return null;
}
export function parseAddressCityExtraction(address: string, nationality: string | null | undefined, extracted: AddressCityExtraction): string | null {
    if (String(extracted.confidence ?? "").toLowerCase() !== "high") {
        return null;
    }
    const candidate = cleanCityCandidate(extracted.city);
    const evidence = String(extracted.evidence ?? "").trim();
    if (!candidate || !evidence || !differsFromNationality(candidate, nationality)) {
        return null;
    }
    const foldedAddress = fold(address);
    const foldedEvidence = fold(evidence);
    const foldedCandidate = fold(candidate);
    if (!foldedEvidence ||
        !foldedAddress.includes(foldedEvidence) ||
        !foldedEvidence.includes(foldedCandidate)) {
        return null;
    }
    return candidate;
}
/** Legacy compatibility boundary: an address is not consent to derive and save a city. */
export async function autoFillMissingAddressCity(opts: {
    studentId: number;
    actorUserId: number | null;
    ip?: string;
    requiredFields?: readonly string[];
}): Promise<PortalAddressAutoExtractResult> {
    if (opts.requiredFields && !opts.requiredFields.includes("addressCity"))
        return { status: "no_missing_city", fields: [] };
    const [student] = await db.select({ address: studentsTable.address, addressCity: studentsTable.addressCity }).from(studentsTable).where(and(eq(studentsTable.id, opts.studentId), isNull(studentsTable.deletedAt)));
    if (!student)
        return { status: "unreadable", fields: [] };
    if (student.addressCity?.trim())
        return { status: "no_missing_city", fields: [] };
    if (!student.address?.trim())
        return { status: "no_address", fields: [] };
    return { status: "review_required", fields: [] };
}
