import { randomUUID } from "node:crypto";
import { z } from "zod";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(v => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v);
const text = z.string().trim().min(1).max(200).refine(v => !/[\u0000-\u001f]/.test(v));
export const intakeFields = z.object({
  firstName: text, lastName: text, nationality: text, dateOfBirth: date,
  passportNumber: z.string().trim().regex(/^[A-Za-z0-9 -]{3,30}$/),
  passportIssueDate: date, passportExpiry: date, motherName: text, fatherName: text,
  address: z.string().trim().min(1).max(1000), highSchool: text,
  universityBachelor: text, universityMaster: text,
  graduationYear: z.coerce.number().int().min(1900).max(2200),
  gpa: z.string().trim().min(1).max(40), languageScore: z.string().trim().min(1).max(100),
}).partial().strict();
export type IntakeFields = z.infer<typeof intakeFields>;
export const INTAKE_KEYS = Object.keys(intakeFields.shape) as (keyof IntakeFields)[];

// Reject unknown/model-supplied authority fields and discard unreadable values.
export function sanitizeIntakeExtraction(raw: unknown): IntakeFields {
  const result: Record<string, unknown> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  for (const key of INTAKE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value == null || value === "") continue;
    const parsed = intakeFields.shape[key].safeParse(value);
    if (parsed.success) result[key] = parsed.data;
  }
  return result as IntakeFields;
}

export type IntakeProposal = {
  id: string; owner: number; studentId: number; expires: number;
  current: Record<string, unknown>; userNames: Record<string, unknown>;
  fields: IntakeFields; evidence: string; documentIds: number[];
  mode: "ai" | "manual"; state: "ready" | "busy" | "approved";
  approvedChanges?: string;
  types?: Record<string,string>;
};
export class IntakeProposalStore {
  private readonly entries = new Map<string, IntakeProposal>();
  constructor(private readonly now = Date.now) {}
  clearExpired() {
    for (const [id, p] of this.entries) if (p.expires <= this.now()) this.entries.delete(id);
  }
  create(input: Omit<IntakeProposal, "id" | "expires" | "state">): IntakeProposal {
    this.clearExpired();
    if (JSON.stringify(input).length > 65536) throw new Error("INTAKE_SNAPSHOT_LIMIT");
    if (this.entries.size >= 200 || [...this.entries.values()].filter(p => p.owner === input.owner).length >= 4) throw new Error("INTAKE_LIMIT");
    const p = { ...input, id: randomUUID(), expires: this.now() + 10 * 60_000, state: "ready" as const };
    this.entries.set(p.id, p);
    return p;
  }
  get(id: string, owner: number): IntakeProposal {
    this.clearExpired();
    const p = this.entries.get(id);
    if (!p || p.owner !== owner) throw new Error("INTAKE_EXPIRED");
    return p;
  }
  find(owner: number, evidence: string, mode: string, current: Record<string,unknown>): IntakeProposal | undefined {
    this.clearExpired();
    return [...this.entries.values()].find(p=>p.owner===owner&&p.evidence===evidence&&p.mode===mode&&p.state==="ready"&&JSON.stringify(p.current)===JSON.stringify(current));
  }
  claim(id: string, owner: number, changes: IntakeFields, consent: boolean, types: Record<string,string> = {}): { proposal: IntakeProposal; replay: boolean } {
    if (consent !== true || !(Object.keys(changes).length+Object.keys(types).length)) throw new Error("INTAKE_CONSENT_REQUIRED");
    const parsed = intakeFields.parse(changes);
    const p = this.get(id, owner);
    const canonical = JSON.stringify([Object.keys(parsed).sort().map(k => [k, (parsed as any)[k]]),Object.keys(types).sort().map(k=>[k,types[k]])]);
    if(Object.keys(types).some(k=>!p.documentIds.includes(Number(k))))throw new Error("INTAKE_INVALID_DOCUMENT");
    if (p.state === "approved" && p.approvedChanges === canonical) return { proposal: p, replay: true };
    if (p.state !== "ready") throw new Error("INTAKE_ALREADY_USED");
    p.state = "busy";
    p.approvedChanges = canonical;
    return { proposal: p, replay: false };
  }
  finish(p: IntakeProposal, success: boolean) { p.state = success ? "approved" : "ready"; if(success){p.current={};p.userNames={};p.fields={};} }
  discard(p: IntakeProposal) { this.entries.delete(p.id); }
}
