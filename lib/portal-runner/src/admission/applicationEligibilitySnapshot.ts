import { createHash } from "node:crypto";
type AssessmentSnapshot = Awaited<ReturnType<typeof import("./applicationEligibilityRepository").assessStudentApplicationEligibility>>;
function canonical(value: unknown, depth = 0): string {
    if (depth > 20)
        throw new Error("ELIGIBILITY_SNAPSHOT_DEPTH");
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return JSON.stringify(value);
    if (typeof value === "number" && Number.isFinite(value))
        return JSON.stringify(value);
    if (Array.isArray(value)) {
        if (value.length > 1000)
            throw new Error("ELIGIBILITY_SNAPSHOT_ARRAY_LIMIT");
        return "[" + value.map(item => canonical(item, depth + 1)).join(",") + "]";
    }
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        const keys = Object.keys(value).sort();
        if (keys.length > 200)
            throw new Error("ELIGIBILITY_SNAPSHOT_OBJECT_LIMIT");
        return "{" + keys.filter(key => (value as Record<string, unknown>)[key] !== undefined)
            .map(key => JSON.stringify(key) + ":" + canonical((value as Record<string, unknown>)[key], depth + 1)).join(",") + "}";
    }
    throw new Error("ELIGIBILITY_SNAPSHOT_INVALID_VALUE");
}
export function freezeApplicationEligibility(snapshot: AssessmentSnapshot) {
    // Date instances are explicitly normalized before canonical encoding; raw
    // implementation objects or undefined array entries are not accepted.
    const normalized = JSON.parse(JSON.stringify({ schemaVersion: 1, ...snapshot })) as Record<string, unknown>;
    const text = canonical(normalized);
    if (Buffer.byteLength(text, "utf8") > 120000)
        throw new Error("ELIGIBILITY_SNAPSHOT_SIZE_LIMIT");
    return { snapshot: normalized, contentHash: createHash("sha256").update(text).digest("hex") };
}
