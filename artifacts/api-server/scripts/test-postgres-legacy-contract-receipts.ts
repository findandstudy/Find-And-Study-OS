import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

test("legacy receipt SQL validates identity, time, revocation and PDF evidence in a rolled-back local fixture", async () => {
  const target = new URL(process.env.DATABASE_URL!);
  assert.equal(target.hostname, "127.0.0.1");
  assert.equal(target.port, "5433");
  assert.equal(target.pathname, "/fasos_apply_local");
  assert.equal(process.env.NODE_ENV, "test");
  const { pool } = await import("@workspace/db");
  const client = await pool.connect();
  const bytes = Buffer.from("%PDF-1.7 TEST ONLY\n%%EOF");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const previous = process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED;
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout=10000");
    assert.equal((await client.query("SELECT to_regclass('public.signed_contract_deliveries') AS relation")).rows[0].relation, null,
      "refuse to shadow or alter any preexisting legacy delivery table");
    await client.query(`CREATE TABLE public.signed_contract_deliveries (
      signed_contract_id integer, signing_session_id integer, state text, accepted_at timestamptz,
      pdf_object_key text, pdf_sha256 text, message_id text, receipt jsonb, evidence_hash text, recipient text);
      CREATE TEMP TABLE signed_contracts(id integer, signing_session_id integer, agent_id integer,
        emailed_at timestamptz, signed_at timestamptz, pdf_object_key text, evidence_hash text, signer_email text);
      CREATE TEMP TABLE signing_sessions(id integer, status text, revoked_at timestamptz);
      INSERT INTO signing_sessions VALUES(72,'signed',NULL);
      INSERT INTO signed_contracts VALUES(19,72,7,'2026-12-02T10:00Z','2026-12-02T09:00Z','TEST.pdf','TEST-EVIDENCE',' Test@example.invalid ');`);
    await client.query(`INSERT INTO public.signed_contract_deliveries VALUES
      (19,72,'accepted','2026-12-02T10:00Z','TEST.pdf',$1,'<TEST@example.invalid>',
       jsonb_build_object('recipient','test@example.invalid','messageId','<TEST@example.invalid>','responseSha256',$2::text),
       'TEST-EVIDENCE','test@example.invalid')`, [hash, "a".repeat(64)]);
    mock.method(pool, "query", ((sql: string, values?: unknown[]) => client.query(sql, values)) as any);
    const { readLegacyContractDeliveryStatus: read } = await import("../src/lib/legacyContractDeliveryStatus");
    process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED = "true";
    assert.equal((await read(72, 7, async () => bytes)).state, "sent");
    assert.equal((await read(72, 8, async () => bytes)).state, "unconfirmed");
    assert.equal((await read(72, 7, async () => Buffer.from("%PDF-tampered"))).state, "unconfirmed");
    for (const update of [
      "INSERT INTO public.signed_contract_deliveries SELECT * FROM public.signed_contract_deliveries",
      "UPDATE signing_sessions SET revoked_at=now()",
      "UPDATE signed_contracts SET signed_at='2026-12-02T11:00Z'",
      "UPDATE signed_contracts SET evidence_hash='OTHER'",
      "UPDATE signed_contracts SET signer_email='other@example.invalid'",
      "UPDATE public.signed_contract_deliveries SET receipt='{}'",
    ]) {
      await client.query("SAVEPOINT invalid_receipt");
      await client.query(update);
      assert.equal((await read(72, 7, async () => bytes)).state, "unconfirmed", update);
      await client.query("ROLLBACK TO invalid_receipt");
    }
    await client.query("UPDATE public.signed_contract_deliveries SET state='sending'");
    assert.equal((await read(72, 7, async () => bytes)).state, "pending");
    await client.query("UPDATE public.signed_contract_deliveries SET state='ambiguous'");
    assert.equal((await read(72, 7, async () => bytes)).state, "attention");
  } finally {
    mock.restoreAll();
    await client.query("ROLLBACK");
    assert.equal((await client.query("SELECT to_regclass('public.signed_contract_deliveries') AS relation")).rows[0].relation, null);
    client.release(); await pool.end();
    if (previous === undefined) delete process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED;
    else process.env.SIGNED_CONTRACT_LEGACY_RECEIPTS_READ_ENABLED = previous;
  }
});
