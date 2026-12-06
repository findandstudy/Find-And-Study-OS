import assert from "node:assert/strict";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { DocumentAiFailure } from "../src/lib/documentAiPolicy";
import { onboardingAiSuggestion, onboardingPdfBlocks, type Field } from "../src/lib/universityOnboarding";

// This command has no input path or URL. The only sendable file is generated
// below from fictional data. The HTTP application keeps live delivery off.
const approvedProbe = () => process.argv.length === 3 && process.argv[2] === "--staging-synthetic-pdf"
  && process.env.BASE_URL === "https://staging.findandstudy.com"
  && process.env.ALLOW_LIVE_INTEGRATIONS === "false"
  && process.env.EMAIL_DELIVERY_DISABLED === "true"
  && process.env.BACKGROUND_JOBS_ENABLED === "false"
  && process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "0";

if (!approvedProbe()) throw new Error("STAGING_SYNTHETIC_PDF_ONLY");
const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.username, "fas_app");
assert.equal(target.hostname, "db");
assert.equal(target.pathname, "/fasos_staging");
assert.equal(target.port, "5432");
assert.equal(target.search, "");
const { pool } = await import("@workspace/db");
const { executeDocumentAi, resolveDocumentAiPlan } = await import("../src/lib/documentAiRuntime");

try {
  const { rows: [identity] } = await pool.query("select current_database() as db, current_user as role, current_setting('default_transaction_read_only') as readonly");
  assert.deepEqual(identity, { db: "fasos_staging", role: "fas_app", readonly: "on" });
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const introduction = pdf.addPage();
  introduction.drawText("Synthetic Northfield College - staging fixture", { x: 48, y: 720, size: 18, font });
  introduction.drawText("Cover page. Admission criteria are on the next page.", { x: 48, y: 680, size: 12, font });
  const programme = pdf.addPage();
  programme.drawText("Synthetic Computer Science BSc", { x: 48, y: 720, size: 18, font });
  programme.drawText("Minimum SAT total required: 1260.", { x: 48, y: 680, size: 14, font });
  programme.drawText("This admissions policy is valid through 31 August 2028.", { x: 48, y: 652, size: 14, font });
  const bytes = Buffer.from(await pdf.save());
  assert.ok(bytes.length <= 12_000);
  const field: Field = { key: "sat:1", type: "sat", id: 1, scope: "Synthetic Computer Science BSc", current: null, currency: null, boundary: null, source: null };
  const { plan } = await resolveDocumentAiPlan({ scope: "staff" });
  const response = await executeDocumentAi({
    scope: "staff", plan, blocks: onboardingPdfBlocks(field, bytes), maxTokens: 512, signal: AbortSignal.timeout(35_000),
    // Omit consentHash: this probe authorizes a single configured primary.
    syntheticAllowed: approvedProbe,
    authorize: async () => { if (!approvedProbe()) throw new DocumentAiFailure("POLICY"); },
  });
  const proposal = onboardingAiSuggestion(field, response.text);
  const expected = JSON.stringify({ minimum: 1260, validUntil: "2028-08-31" });
  if (proposal.value !== expected || proposal.page !== 2 || response.usedFallback) throw new DocumentAiFailure("OUTPUT");
  console.log(JSON.stringify({ test: "PASS", provider: response.provider, model: response.model, pdfPages: 2, extractedPage: 2, minimum: 1260, validUntil: "2028-08-31" }));
} catch (error) {
  console.error(JSON.stringify({ test: "FAIL", category: error instanceof DocumentAiFailure ? error.code : "POLICY_OR_ASSERTION", status: error instanceof DocumentAiFailure ? error.status : undefined }));
  process.exitCode = 1;
} finally {
  await pool.end();
}
