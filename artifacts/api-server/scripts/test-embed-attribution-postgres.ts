import assert from "node:assert/strict";
import { drizzle } from "drizzle-orm/node-postgres";
import { pool, leadsTable, branchesTable, studentsTable, applicationsTable } from "@workspace/db";
import { createEmbedAttribution, inheritLeadEmbedAttribution, recordEmbedAttribution } from "../src/lib/embedAttribution";
import { readEmbedAttributionReport } from "../src/lib/embedAttributionReport";
import { aggregateReportCsv } from "../src/lib/reportingExport";
import { parseReportingFilters } from "../src/lib/reportingContract";

const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/fasos_apply_local");

const client = await pool.connect();
try {
  const { rows: [identity] } = await client.query("SELECT current_database() AS db, host(inet_server_addr()) AS addr");
  assert.deepEqual(identity, { db: "fasos_apply_local", addr: "127.0.0.1" });
  await client.query("BEGIN");
  // Use the same PostgreSQL transaction for fixture writes and report reads.
  const connection = drizzle(client);
  const date = new Date("2026-12-01T12:00:00Z");
  const [first, second] = await connection.insert(branchesTable).values([
    { name: "TEST embed branch A" }, { name: "TEST embed branch B" },
  ]).returning({ id: branchesTable.id });
  const [leadA, leadB] = await connection.insert(leadsTable).values(
    [first, first, second].map(({ id: branchId }) => ({
      branchId, firstName: "TEST", lastName: "Attribution", source: "embed:shared-widget", createdAt: date,
    })),
  ).returning({ id: leadsTable.id });
  const [student] = await connection.insert(studentsTable).values({
    branchId: first.id, firstName: "TEST", lastName: "Attribution",
  }).returning({ id: studentsTable.id });
  const [application, converted] = await connection.insert(applicationsTable).values([
    { studentId: student.id, leadId: leadA.id, branchId: first.id, createdAt: date },
    { studentId: student.id, leadId: leadB.id, branchId: first.id, createdAt: date },
  ]).returning({ id: applicationsTable.id });

  const siteA = createEmbedAttribution("shared-widget", "https://site-a.example.invalid",
    "https://site-a.example.invalid/graduate?private=ignore#ignore", {
      utmSource: "workshop", utmMedium: "partner", utmCampaign: "Winter 2026",
      referrer: "https://referral.example.invalid/private?secret=ignore", formLanguage: "en",
    });
  const siteB = createEmbedAttribution("shared-widget", "https://site-b.example.invalid",
    "https://site-b.example.invalid/98765432", { utmSource: "no@example.invalid", utmCampaign: "new" });
  assert.equal(siteA.landingPage, "https://site-a.example.invalid/graduate");
  assert.equal(siteA.referrerOrigin, "https://referral.example.invalid");
  assert.equal(siteB.landingPage, siteB.siteOrigin);
  assert.equal(siteB.utmSource, null);

  await recordEmbedAttribution(connection, { leadId: leadA.id }, siteA);
  await recordEmbedAttribution(connection, { leadId: leadA.id }, siteB);
  await recordEmbedAttribution(connection, { leadId: leadB.id }, siteB);
  await recordEmbedAttribution(connection, { applicationId: application.id }, siteB);
  await inheritLeadEmbedAttribution(connection, leadA.id, application.id);
  await inheritLeadEmbedAttribution(connection, leadB.id, converted.id);
  const filters = parseReportingFilters({ from: "2026-12-01", to: "2026-12-01", season: "2026" });
  const report = await readEmbedAttributionReport(client, {
    ...filters, branchId: first.id, allowedBranchIds: [first.id],
  }, Date.now());
  assert.equal(report.data.groupCount, 2);
  assert.deepEqual(report.data.sources.map((row) => [row.siteOrigin, row.leads, row.applications]), [
    [siteB.siteOrigin, 1, 2], [siteA.siteOrigin, 1, 0],
  ]);
  const csv = aggregateReportCsv("lead-attribution", report).bytes.toString("utf8");
  assert.match(csv, /"sources","1","applications","2"/);
  assert.doesNotMatch(csv, /example\.invalid|shared-widget|Winter 2026|TEST/);
  const other = await readEmbedAttributionReport(client, {
    ...filters, branchId: second.id, allowedBranchIds: [second.id],
  }, Date.now());
  assert.deepEqual(other.data.sources.map((row) => [row.siteOrigin, row.leads, row.applications]), [[null, 1, 0]]);
  const hidden = await readEmbedAttributionReport(client, { ...filters, allowedBranchIds: [] }, Date.now());
  assert.equal(hidden.data.groupCount, 0);
  await assert.rejects(
    client.query("INSERT INTO embed_attribution_receipts (widget_slug,site_origin,landing_page) VALUES ('test','https://test.invalid','https://test.invalid')"),
    { code: "23514" },
  );
  console.log("Embed attribution PostgreSQL regression passed for separate sites, immutable receipts and scoped counts.");
} finally {
  await client.query("ROLLBACK");
  client.release();
  await pool.end();
}
