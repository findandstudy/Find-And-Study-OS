import assert from "node:assert/strict";
import test, { after } from "node:test";
import pg from "pg";
import { readCurrentMigrationCount } from "./current-migration-count.js";

if (process.env.ALLOW_DISPOSABLE_SOCIAL_PUBLICATION_TEST !== "true")
  throw new Error(
    "social_publication_test_requires_explicit_disposable_opt_in",
  );
const actorUrl = process.env.DATABASE_URL;
const adminUrl = process.env.SOCIAL_TEST_ADMIN_DATABASE_URL;
if (!actorUrl || !adminUrl)
  throw new Error("social_publication_test_urls_required");
for (const raw of [actorUrl, adminUrl]) {
  const url = new URL(raw);
  if (
    !["127.0.0.1", "localhost", "::1", "[::1]"].includes(url.hostname) ||
    url.port !== "5433" ||
    url.pathname !== "/fasos_apply_local"
  )
    throw new Error(
      "social_publication_test_requires_disposable_loopback_database",
    );
}
if (new URL(actorUrl).username !== "fas_social_executor")
  throw new Error("social_publication_test_requires_exact_executor_role");

const admin = new pg.Client({ connectionString: adminUrl });
await admin.connect();
assert.equal(
  (
    await admin.query(
      "SELECT count(*)::integer AS count FROM drizzle.__drizzle_migrations",
    )
  ).rows[0]?.count,
  readCurrentMigrationCount(),
);
await admin.query(`DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='fas_social_executor') THEN
    CREATE ROLE fas_social_executor LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END $$`);
await admin.query(
  "ALTER ROLE fas_social_executor NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS",
);
await admin.query(
  "GRANT CONNECT ON DATABASE fasos_apply_local TO fas_social_executor",
);
await admin.query("GRANT USAGE ON SCHEMA public TO fas_social_executor");
await admin.query(
  `GRANT SELECT ON tenants,organizations,users,integrations,countries,universities,programs TO fas_social_executor`,
);
await admin.query(`GRANT SELECT,INSERT,UPDATE ON
  social_accounts,social_content_briefs,social_publication_intents,
  social_performance_sync_state,social_worker_heartbeats,
  social_creative_requests TO fas_social_executor`);
await admin.query(`GRANT SELECT,INSERT ON
  social_media_assets,
  social_content_reviews,social_publication_reviews,social_publication_attempts,
  social_operation_receipts,social_performance_snapshots,
  social_account_verifications,social_performance_attempts,
  social_creative_attempts TO fas_social_executor`);
await admin.query(`GRANT SELECT ON
  social_attributed_leads,social_attributed_applications,social_spend_statements,social_ad_campaigns,social_ad_operations TO fas_social_executor`);

const tenantId = "0199a100-0000-7000-8000-000000000001";
const organizationId = "0199a100-0000-7000-8000-000000000002";
const otherTenantId = "0199a100-0000-7000-8000-000000000003";
const otherOrganizationId = "0199a100-0000-7000-8000-000000000004";
const makerUserId = 992101;
const checkerUserId = 992102;
const accountId = "0199a100-0000-7000-8000-000000000005";
const accountBId = "0199a100-0000-7000-8000-000000000009";
const briefId = "0199a100-0000-7000-8000-000000000006";
const adIntegrationKey = "test_ads_qa_"+crypto.randomUUID().replaceAll("-","");
const secondBriefId = "0199a100-0000-7000-8000-00000000000c";
const intentA = "0199a100-0000-7000-8000-000000000007";
const intentB = "0199a100-0000-7000-8000-000000000008";
const expiredIntent = "0199a100-0000-7000-8000-00000000000a";
const mediaAssetId = "0199a100-0000-7000-8000-00000000000b";
const draftBriefId = "0199a100-0000-7000-8000-00000000000d";
const creativeRequestA = "0199a100-0000-7000-8000-00000000000e";
const creativeRequestB = "0199a100-0000-7000-8000-00000000000f";
const creativeRequestC = "0199a100-0000-7000-8000-000000000010";
const trackingKey = `fas_${briefId.replaceAll("-", "")}`;
const secondTrackingKey = `fas_${secondBriefId.replaceAll("-", "")}`;
const draftTrackingKey = `fas_${draftBriefId.replaceAll("-", "")}`;
const attributedLeadId = 992103;
const attributedStudentId = 992104;
const attributedApplicationId = 992105;

await admin.query(
  `INSERT INTO tenants(id,slug,legal_name,display_name,status,home_region) VALUES
   ($1,'social-orchestration-test','Social Test','Social Test','ACTIVE','eu-test'),
   ($2,'social-orchestration-other','Social Other','Social Other','ACTIVE','eu-test')`,
  [tenantId, otherTenantId],
);
await admin.query(
  `INSERT INTO organizations(id,tenant_id,legal_name,display_name,organization_type,status) VALUES
   ($1,$2,'Social Test','Social Test','OPERATING_ENTITY','ACTIVE'),
   ($3,$4,'Social Other','Social Other','OPERATING_ENTITY','ACTIVE')`,
  [organizationId, tenantId, otherOrganizationId, otherTenantId],
);
await admin.query(
  `INSERT INTO users(id,email,first_name,last_name,role,is_active,email_verified) VALUES
   ($1,'maker@social.test','Social','Maker','manager',true,true),
   ($2,'checker@social.test','Social','Checker','admin',true,true)`,
  [makerUserId, checkerUserId],
);
await admin.query(
  `INSERT INTO social_accounts
     (id,tenant_id,organization_id,provider,account_key,display_name,integration_key,
      external_account_ref_hash,verification_receipt_hash,verified_at,last_verification_at,
      status,created_by_legacy_user_id)
   VALUES
     ($1,$2,$3,'meta','meta:test','Test Account','fixture_page',repeat('b',64),repeat('c',64),now(),now(),'VERIFIED',$4),
     ($5,$2,$3,'linkedin','linkedin:test','Test Account B','fixture_linkedin',repeat('d',64),repeat('e',64),now(),now(),'VERIFIED',$4)`,
  [accountId, tenantId, organizationId, makerUserId, accountBId],
);
await admin.query(
  `INSERT INTO integrations(key,name,category,is_enabled,config)
   VALUES ('fixture_page','Fixture page','social',true,'{}'::jsonb),
          ('fixture_linkedin','Fixture company','social_media',true,'{}'::jsonb),
          ('social_creative_test','Social Creative Test','AI',true,'{}'::jsonb)
   ON CONFLICT (key) DO NOTHING`,
);
const destination=(await admin.query("INSERT INTO countries(name,code,is_active) VALUES('Fixture Land','QZ',true) RETURNING id")).rows[0].id;
const university=(await admin.query("INSERT INTO universities(name,country,is_active) VALUES('Fixture School','Fixture Land',true) RETURNING id")).rows[0].id;
const program=(await admin.query("INSERT INTO programs(name,university_id,is_active) VALUES('Fixture Program',$1,true) RETURNING id",[university])).rows[0].id;
await admin.query(
  `INSERT INTO social_content_briefs
     (id,tenant_id,organization_id,title,objective,audience,content_kind,locales,channels,caption,tracking_key,status,created_by_legacy_user_id,reviewed_by_legacy_user_id,reviewed_at,destination_id,university_id,program_id,channel_copy)
   VALUES
     ($1,$2,$3,'Approved test','Safety','Test','POST',ARRAY['tr','en'],ARRAY['facebook','linkedin'],'Test copy',$4,'APPROVED',$5,$6,now(),$11,$12,$13,'{"facebook:en":"English only"}'),
     ($7,$2,$3,'Second approved test','Safety','Test','POST',ARRAY['tr','en'],ARRAY['facebook','linkedin'],'Second copy',$8,'APPROVED',$5,$6,now(),NULL,NULL,NULL,'{"facebook:tr":"Merhaba","facebook:en":"Hello"}'),
     ($9,$2,$3,'Creative draft','Safety','Test','POST',ARRAY['tr'],ARRAY['instagram'],'Draft copy',$10,'DRAFT',$5,NULL,NULL,NULL,NULL,NULL,'{}')`,
  [
    briefId,
    tenantId,
    organizationId,
    trackingKey,
    makerUserId,
    checkerUserId,
    secondBriefId,
    secondTrackingKey,
    draftBriefId,
    draftTrackingKey,destination,university,program,
  ],
);
await admin.query(
  `INSERT INTO social_creative_requests
     (id,tenant_id,organization_id,brief_id,output_kind,provider,integration_key,
      locale,prompt,max_cost_minor,currency_code,status,request_key,max_attempts,
      created_by_legacy_user_id)
   VALUES
     ($1,$2,$3,$4,'CAPTION','openai','social_creative_test','tr','Caption A',100,'USD',
      'PENDING_APPROVAL','social-creative-request-a',3,$5),
     ($6,$2,$3,$4,'CAPTION','openai','social_creative_test','tr','Caption B',100,'USD',
      'PENDING_APPROVAL','social-creative-request-b',3,$5),
     ($7,$2,$3,$4,'CAPTION','runway','social_creative_test','tr','Caption C',100,'USD',
      'PENDING_APPROVAL','social-creative-request-c',1,$5)`,
  [
    creativeRequestA,
    tenantId,
    organizationId,
    draftBriefId,
    makerUserId,
    creativeRequestB,
    creativeRequestC,
  ],
);
await admin.query(
  `INSERT INTO social_publication_intents
     (id,tenant_id,organization_id,brief_id,account_id,scheduled_for,status,idempotency_key,max_attempts,next_attempt_at,created_by_legacy_user_id,approved_by_legacy_user_id,tracking_key,channel,copy_locale,caption_override)
   VALUES
     ($1,$2,$3,$4,$5,now(),'APPROVED','social-test-intent-a',3,now(),$6,$7,'fas_'||replace($1::uuid::text,'-',''),'facebook','en','English only'),
     ($8,$2,$3,$4,$9,now(),'APPROVED','social-test-intent-b',3,now(),$6,$7,'fas_'||replace($8::uuid::text,'-',''),NULL,NULL,NULL)`,
  [
    intentA,
    tenantId,
    organizationId,
    briefId,
    accountId,
    makerUserId,
    checkerUserId,
    intentB,
    accountBId,
  ],
);
await admin.query(
  `INSERT INTO social_publication_intents
     (id,tenant_id,organization_id,brief_id,account_id,scheduled_for,status,
      idempotency_key,attempt_count,max_attempts,lease_token_hash,leased_at,
      lease_expires_at,worker_id,created_by_legacy_user_id,approved_by_legacy_user_id)
   VALUES ($1,$2,$3,$4,$5,now(),'RUNNING','social-test-intent-expired',1,3,
     repeat('a',64),now()-interval '5 minutes',now()-interval '3 minutes',
     'crashed-worker',$6,$7)`,
  [
    expiredIntent,
    tenantId,
    organizationId,
    briefId,
    accountId,
    makerUserId,
    checkerUserId,
  ],
);

process.env.NODE_ENV = "test";
process.env.SOCIAL_OPERATIONS_V1_MODE = "manage";
process.env.SOCIAL_OPERATIONS_TENANT_ID = tenantId;
process.env.SOCIAL_OPERATIONS_ORGANIZATION_ID = organizationId;

const {
  appendSocialOperationReceipt,
  findSocialOperationReplay,
  nextSocialId,
  withSocialOperationsContext,
} = await import("../src/lib/socialOperationsStore");
const { claimSocialPublication, completeSocialPublication, verifySocialPublication } =
  await import("../src/lib/socialPublicationQueue");
const { claimSocialPerformance, completeSocialPerformance } =
  await import("../src/lib/socialPerformanceQueue");
const { claimSocialCreative, completeSocialCreative } =
  await import("../src/lib/socialCreativeQueue");
const {
  createSocialWorkerHeartbeatState,
  isSocialWorkerHeartbeatDue,
  recordSocialWorkerHeartbeat,
  scheduleNextSocialWorkerHeartbeat,
} = await import("../src/lib/socialWorkerRuntime");

after(async () => {
  const tables = [
    "social_spend_statements","social_ad_operation_reviews","social_ad_operations","social_ad_campaigns",
    "social_creative_attempts",
    "social_creative_requests",
    "social_attributed_applications",
    "social_attributed_leads",
    "social_worker_heartbeats",
    "social_media_assets",
    "social_performance_attempts",
    "social_performance_sync_state",
    "social_account_verifications",
    "social_publication_attempts",
    "social_publication_reviews",
    "social_operation_receipts",
    "social_performance_snapshots",
    "social_source_keys",
    "social_publication_intents",
    "social_content_reviews",
    "social_content_briefs",
    "social_accounts",
  ];
  for (const table of tables)
    await admin.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    for (const table of tables)
      await admin.query(`DELETE FROM ${table} WHERE tenant_id=$1`, [tenantId]);
  } finally {
    for (const table of tables)
      await admin.query(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
  await admin.query(
    "DELETE FROM organizations WHERE tenant_id=ANY($1::uuid[])",
    [[tenantId, otherTenantId]],
  );
  await admin.query("DELETE FROM tenants WHERE id=ANY($1::uuid[])", [
    [tenantId, otherTenantId],
  ]);
  await admin.query("DELETE FROM users WHERE id=ANY($1::integer[])", [
    [makerUserId, checkerUserId],
  ]);
  await admin.query("DELETE FROM applications WHERE id=$1", [
    attributedApplicationId,
  ]);
  await admin.query("DELETE FROM leads WHERE id IN ($1,$1::int+2)", [attributedLeadId]);
  await admin.query("DELETE FROM students WHERE id=$1", [attributedStudentId]);
  await admin.query("DELETE FROM integrations WHERE key IN ('social_creative_test','fixture_page','fixture_linkedin')");
  await admin.query("DELETE FROM integrations WHERE key=$1",[adIntegrationKey]);
  await admin.query("DELETE FROM programs WHERE id=$1",[program]);
  await admin.query("DELETE FROM universities WHERE id=$1",[university]);
  await admin.query("DELETE FROM countries WHERE id=$1",[destination]);
  const { pool } = await import("@workspace/db");
  await pool.end();
  await admin.end();
});

test("all social tables force RLS and evidence tables expose no delete policy", async () => {
  const result = await admin.query(`SELECT c.relname,c.relforcerowsecurity,
    count(p.policyname) FILTER(WHERE p.cmd IN ('DELETE','ALL'))::integer AS delete_policies
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_policies p ON p.schemaname=n.nspname AND p.tablename=c.relname
    WHERE n.nspname='public' AND c.relname LIKE 'social_%' AND c.relkind='r'
    GROUP BY c.relname,c.relforcerowsecurity ORDER BY c.relname`);
  assert.equal(result.rowCount, 23);
  for(const name of ["social_spend_statements","social_source_keys"])assert.ok(result.rows.some(r=>r.relname===name));
  assert.equal(
    result.rows.every(
      (row) => row.relforcerowsecurity === true && row.delete_policies === 0,
    ),
    true,
  );
});

test("worker heartbeats are release-bound, throttled and tenant-isolated", async () => {
  const state = createSocialWorkerHeartbeatState({
    workerKind: "publication",
    workerId: "social-worker-heartbeat-a",
    runtimeReleaseId: "test-release-1",
    observedAt: new Date("2090-01-01T00:00:00.000Z"),
  });
  const firstObservedAt = new Date("2090-01-01T00:00:00.000Z");
  const first = isSocialWorkerHeartbeatDue(state, firstObservedAt);
  await withSocialOperationsContext(makerUserId, "manage", (client, context) =>
    recordSocialWorkerHeartbeat(client, context, state, firstObservedAt),
  );
  scheduleNextSocialWorkerHeartbeat(state, "30", firstObservedAt);
  const throttled = isSocialWorkerHeartbeatDue(
    state,
    new Date("2090-01-01T00:00:10.000Z"),
  );
  const refreshedObservedAt = new Date("2090-01-01T00:00:31.000Z");
  const refreshed = isSocialWorkerHeartbeatDue(state, refreshedObservedAt);
  await withSocialOperationsContext(makerUserId, "manage", (client, context) =>
    recordSocialWorkerHeartbeat(client, context, state, refreshedObservedAt),
  );
  scheduleNextSocialWorkerHeartbeat(state, "30", refreshedObservedAt);
  assert.equal(first, true);
  assert.equal(throttled, false);
  assert.equal(refreshed, true);
  const stored = await admin.query(
    `SELECT runtime_release_id,last_seen_at
     FROM social_worker_heartbeats
     WHERE tenant_id=$1 AND organization_id=$2 AND worker_kind='publication'
       AND worker_id='social-worker-heartbeat-a'`,
    [tenantId, organizationId],
  );
  assert.equal(stored.rowCount, 1);
  assert.equal(stored.rows[0].runtime_release_id, "test-release-1");
  assert.equal(
    new Date(stored.rows[0].last_seen_at).toISOString(),
    "2090-01-01T00:00:31.000Z",
  );
  const actor = new pg.Client({ connectionString: actorUrl });
  await actor.connect();
  try {
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [
      otherTenantId,
    ]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      otherOrganizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_worker_heartbeats",
        )
      ).rows[0].count,
      0,
    );
  } finally {
    await actor.query("ROLLBACK").catch(() => undefined);
    await actor.end();
  }
});

test("media assets are immutable, content-addressed and tenant-isolated", async () => {
  const objectPath = `/objects/social-media/assets/${tenantId}/${organizationId}/${"f".repeat(64)}.mp4`;
  await withSocialOperationsContext(makerUserId, "manage", (client, context) =>
    client.query(
      `INSERT INTO social_media_assets
         (id,tenant_id,organization_id,object_path,content_sha256,media_kind,
          mime_type,size_bytes,original_file_name,created_by_legacy_user_id)
       VALUES ($1,$2,$3,$4,$5,'video','video/mp4',1024,'campaign.mp4',$6)`,
      [
        mediaAssetId,
        context.tenantId,
        context.organizationId,
        objectPath,
        "f".repeat(64),
        makerUserId,
      ],
    ),
  );
  const actor = new pg.Client({ connectionString: actorUrl });
  await actor.connect();
  try {
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      organizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_media_assets",
        )
      ).rows[0].count,
      1,
    );
    await actor.query("ROLLBACK");
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [
      otherTenantId,
    ]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      otherOrganizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_media_assets",
        )
      ).rows[0].count,
      0,
    );
  } finally {
    await actor.query("ROLLBACK").catch(() => undefined);
    await actor.end();
  }
  await assert.rejects(
    admin.query(
      "UPDATE social_media_assets SET original_file_name='tampered.mp4' WHERE tenant_id=$1 AND id=$2",
      [tenantId, mediaAssetId],
    ),
    /social media assets are immutable/,
  );
});

test("tracking-key triggers project CRM outcomes without exposing legacy tables", async () => {
  await admin.query(
    `INSERT INTO students(id,first_name,last_name,status,season)
     VALUES ($1,'Attributed','Student','active','2026')`,
    [attributedStudentId],
  );
  await admin.query(
    `INSERT INTO leads
       (id,first_name,last_name,status,season,utm_content,created_at,updated_at)
     VALUES ($1,'Attributed','Lead','new','2026',$2,now(),now())`,
    [attributedLeadId, trackingKey],
  );
  await admin.query(
    `INSERT INTO applications(id,student_id,lead_id,stage,season,created_at,updated_at)
     VALUES ($1,$2,$3,'inquiry','2026',now(),now())`,
    [attributedApplicationId, attributedStudentId, attributedLeadId],
  );
  await admin.query(
    "UPDATE leads SET status='qualified',converted_student_id=$2 WHERE id=$1",
    [attributedLeadId, attributedStudentId],
  );
  await admin.query(
    "UPDATE applications SET stage='submitted' WHERE id=$1",
    [attributedApplicationId],
  );
  await admin.query(
    "UPDATE leads SET utm_content=$2,status='won' WHERE id=$1",
    [attributedLeadId, secondTrackingKey],
  );

  const projected = await admin.query(
    `SELECT lead.brief_id,lead.lead_status,lead.converted_student_id,app.application_stage
     FROM social_attributed_leads lead
     JOIN social_attributed_applications app
       ON app.tenant_id=lead.tenant_id AND app.lead_id=lead.lead_id
     WHERE lead.tenant_id=$1 AND lead.lead_id=$2`,
    [tenantId, attributedLeadId],
  );
  assert.equal(projected.rowCount, 1);
  assert.deepEqual(projected.rows[0], {
    brief_id: briefId,
    lead_status: "won",
    converted_student_id: attributedStudentId,
    application_stage: "submitted",
  });

  const actor = new pg.Client({ connectionString: actorUrl });
  await actor.connect();
  try {
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      organizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_attributed_leads",
        )
      ).rows[0].count,
      1,
    );
    await actor.query("ROLLBACK");
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [
      otherTenantId,
    ]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      otherOrganizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_attributed_leads",
        )
      ).rows[0].count,
      0,
    );
    await assert.rejects(
      actor.query(
        `INSERT INTO social_attributed_leads
           (tenant_id,organization_id,brief_id,tracking_key,lead_id,lead_status,first_touch_at)
         VALUES ($1,$2,$3,$4,$5,'forged',now())`,
        [tenantId, organizationId, briefId, trackingKey, attributedLeadId + 1],
      ),
      /permission denied|row-level security/i,
    );
  } finally {
    await actor.query("ROLLBACK").catch(() => undefined);
    await actor.end();
  }
});

test("least privilege executor is scoped to the selected tenant and organization", async () => {
  const actor = new pg.Client({ connectionString: actorUrl });
  await actor.connect();
  try {
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [tenantId]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      organizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_accounts",
        )
      ).rows[0].count,
      2,
    );
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [
      otherTenantId,
    ]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      otherOrganizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_accounts",
        )
      ).rows[0].count,
      0,
    );
  } finally {
    await actor.query("ROLLBACK").catch(() => undefined);
    await actor.end();
  }
});

test("operation receipts are transactional, replayable, conflict-safe and append-only", async () => {
  const payload = { action: "test", value: 1 };
  const result = { accepted: true, id: intentA };
  await withSocialOperationsContext(
    makerUserId,
    "manage",
    async (client, context) => {
      await appendSocialOperationReceipt(client, context, {
        operation: "TEST_SOCIAL_RECEIPT",
        entityType: "social_publication_intent",
        entityId: intentA,
        requestKey: "social-test-receipt",
        payload,
        result,
      });
    },
  );
  const replay = await withSocialOperationsContext(
    makerUserId,
    "read",
    (client, context) =>
      findSocialOperationReplay(
        client,
        context,
        "social-test-receipt",
        "TEST_SOCIAL_RECEIPT",
        payload,
      ),
  );
  assert.deepEqual(replay, { ...result, replay: true });
  for (const [who,operation] of [[checkerUserId,"TEST_SOCIAL_RECEIPT"],[makerUserId,"TEST_OTHER_OPERATION"]] as const) {
    await assert.rejects(withSocialOperationsContext(who, "read", (client,context) =>
      findSocialOperationReplay(client,context,"social-test-receipt",operation,payload)),
      /SOCIAL_IDEMPOTENCY_CONFLICT/);
  }
  await assert.rejects(
    withSocialOperationsContext(makerUserId, "read", (client, context) =>
      findSocialOperationReplay(client, context, "social-test-receipt", "TEST_SOCIAL_RECEIPT", {
        action: "tamper",
      }),
    ),
    /SOCIAL_IDEMPOTENCY_CONFLICT/,
  );
  await assert.rejects(
    admin.query(
      "UPDATE social_operation_receipts SET result='{}'::jsonb WHERE tenant_id=$1 AND request_key='social-test-receipt'",
      [tenantId],
    ),
    /append-only/i,
  );
});

test("creative requests enforce maker-checker, isolate provider lanes and preserve draft until explicit selection", async () => {
  await assert.rejects(
    admin.query(
      `UPDATE social_creative_requests
       SET status='APPROVED'
       WHERE tenant_id=$1 AND id=$2`,
      [tenantId, creativeRequestA],
    ),
    /social_creative_requests_approval_chk/i,
  );
  await admin.query(
    `UPDATE social_creative_requests
     SET status='APPROVED',approved_by_legacy_user_id=$2,approved_at=now(),
         next_attempt_at=now()
     WHERE tenant_id=$1 AND id=ANY($3::uuid[])`,
    [
      tenantId,
      checkerUserId,
      [creativeRequestA, creativeRequestB, creativeRequestC],
    ],
  );
  await assert.rejects(
    admin.query(
      `UPDATE social_creative_requests SET max_cost_minor=101
       WHERE tenant_id=$1 AND id=$2`,
      [tenantId, creativeRequestA],
    ),
    /social creative request definition is immutable/i,
  );

  const first = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialCreative(client, context, "creative-worker-a"),
  );
  assert.equal(
    first ? [creativeRequestA, creativeRequestB].includes(first.id) : false,
    true,
  );
  const otherLane = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialCreative(client, context, "creative-worker-b"),
  );
  assert.equal(otherLane?.id, creativeRequestC);
  const saturated = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialCreative(client, context, "creative-worker-c"),
  );
  assert.equal(saturated, null);
  if (!first || !otherLane) throw new Error("creative claims missing");

  const pending = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialCreative(
        client,
        context,
        first,
        "creative-worker-a",
        "test-release-creative",
        {
          ok: true,
          state: "PENDING",
          providerReceipt: "creative-pending-receipt-0001",
          providerJobRef: "provider-job-creative-0001",
          resolvedModel: "model-v1",
          usage: { inputUnits: 10, outputUnits: 0 },
        },
      ),
  );
  assert.equal(pending, "QUEUED");
  const deadLetter = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialCreative(
        client,
        context,
        otherLane,
        "creative-worker-b",
        "test-release-creative",
        {
          ok: false,
          retryable: false,
          errorCode: "PROVIDER_RESPONSE_SCHEMA_INVALID",
        },
      ),
  );
  assert.equal(deadLetter, "DEAD_LETTER");

  await admin.query(
    `UPDATE social_creative_requests SET next_attempt_at=now()
     WHERE tenant_id=$1 AND id=$2 AND status='QUEUED'`,
    [tenantId, first.id],
  );
  const poll = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialCreative(client, context, "creative-worker-a"),
  );
  assert.equal(poll?.id, first.id);
  assert.equal(poll?.providerJobRef, "provider-job-creative-0001");
  if (!poll) throw new Error("creative poll claim missing");
  await assert.rejects(
    admin.query(
      `UPDATE social_creative_requests
       SET status='GENERATED',provider_receipt_hash=repeat('a',64),
           result_caption='unmetered result',usage='{"inputUnits":1}'::jsonb,
           lease_token_hash=NULL,leased_at=NULL,lease_expires_at=NULL,worker_id=NULL
       WHERE tenant_id=$1 AND id=$2`,
      [tenantId, poll.id],
    ),
    /social_creative_requests_result_chk/i,
  );
  const generated = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialCreative(
        client,
        context,
        poll,
        "creative-worker-a",
        "test-release-creative",
        {
          ok: true,
          state: "COMPLETED",
          providerReceipt: "creative-completed-receipt-0001",
          resolvedModel: "model-v1",
          usage: {
            inputUnits: 10,
            outputUnits: 12,
            estimatedCostMinor: 3,
            currencyCode: "USD",
          },
          output: { kind: "CAPTION", text: "Generated safe caption" },
        },
      ),
  );
  assert.equal(generated, "GENERATED");

  const state = await admin.query(
    `SELECT request.status,request.attempt_count,request.failure_count,
            request.result_caption,request.applied_at,request.provider_job_ref_hash,
            brief.caption,brief.version
     FROM social_creative_requests request
     JOIN social_content_briefs brief
       ON brief.tenant_id=request.tenant_id AND brief.id=request.brief_id
     WHERE request.tenant_id=$1 AND request.id=$2`,
    [tenantId, first.id],
  );
  assert.deepEqual(
    {
      status: state.rows[0].status,
      attempts: state.rows[0].attempt_count,
      failures: state.rows[0].failure_count,
      result: state.rows[0].result_caption,
      applied: Boolean(state.rows[0].applied_at),
      jobRefHashed: Boolean(state.rows[0].provider_job_ref_hash),
      caption: state.rows[0].caption,
      briefVersion: Number(state.rows[0].version),
    },
    {
      status: "GENERATED",
      attempts: 2,
      failures: 0,
      result: "Generated safe caption",
      applied: false,
      jobRefHashed: true,
      caption: "Draft copy",
      briefVersion: 1,
    },
  );
  assert.equal(
    (
      await admin.query(
        `SELECT count(*)::integer AS count FROM social_creative_attempts
         WHERE tenant_id=$1 AND creative_request_id=$2`,
        [tenantId, first.id],
      )
    ).rows[0].count,
    2,
  );
  await assert.rejects(
    admin.query(
      `UPDATE social_creative_attempts SET outcome='DEAD_LETTER'
       WHERE tenant_id=$1 AND creative_request_id=$2`,
      [tenantId, first.id],
    ),
    /append-only/i,
  );
  await admin.query(
    "UPDATE integrations SET is_enabled=false WHERE key='social_creative_test'",
  );
  assert.equal(
    await withSocialOperationsContext(
      makerUserId,
      "manage",
      (client, context) =>
        claimSocialCreative(client, context, "creative-worker-disabled"),
    ),
    null,
  );

  const actor = new pg.Client({ connectionString: actorUrl });
  await actor.connect();
  try {
    await actor.query("BEGIN");
    await actor.query("SELECT set_config('app.tenant_id',$1,true)", [
      otherTenantId,
    ]);
    await actor.query("SELECT set_config('app.organization_id',$1,true)", [
      otherOrganizationId,
    ]);
    assert.equal(
      (
        await actor.query(
          "SELECT count(*)::integer AS count FROM social_creative_requests",
        )
      ).rows[0].count,
      0,
    );
  } finally {
    await actor.query("ROLLBACK").catch(() => undefined);
    await actor.end();
  }
});

test("a lost lease holds earlier plans for the same account and brief until reconciliation",async()=>{
  // Lock the other account's job so the worker only sees the blocked one.
  await admin.query("BEGIN");
  try {
    await admin.query("SELECT id FROM social_publication_intents WHERE id=$1 FOR UPDATE",[intentB]);
    const job=await withSocialOperationsContext(makerUserId,"manage",(client,ctx)=>
      claimSocialPublication(client,ctx,"hold-probe"));
    assert.equal(job,null);
  } finally { await admin.query("ROLLBACK"); }
  const held=await admin.query("SELECT status,attempt_count FROM social_publication_intents WHERE id=$1",[intentA]);
  assert.deepEqual(held.rows[0],{status:"APPROVED",attempt_count:0});
  assert.equal((await admin.query("UPDATE social_publication_intents SET reconciliation=$2 WHERE id=$1 AND status='DEAD_LETTER'",
    [expiredIntent,{outcome:"NOT_DELIVERED",reviewer:checkerUserId}])).rowCount,1);
});

async function withDisabledConnections(check: () => Promise<void>) {
  const update = (enabled: boolean) => admin.query(
    "UPDATE integrations SET is_enabled=$1 WHERE key IN ('fixture_page','fixture_linkedin')", [enabled]);
  assert.equal((await update(false)).rowCount, 2);
  try { await check(); } finally { await update(true); }
}

test("disabled integrations cannot be claimed for publication", async () => {
  await withDisabledConnections(async () => {
    assert.equal(await withSocialOperationsContext(makerUserId,"manage",(client,ctx) =>
      claimSocialPublication(client,ctx,"disabled-probe")), null);
  });
});

test("concurrent workers claim different jobs and record receipt-bound outcomes", async () => {
  const [first, second] = await Promise.all([
    withSocialOperationsContext(makerUserId, "manage", (client, context) =>
      claimSocialPublication(client, context, "social-worker-a"),
    ),
    withSocialOperationsContext(makerUserId, "manage", (client, context) =>
      claimSocialPublication(client, context, "social-worker-b"),
    ),
  ]);
  assert.ok(first);
  assert.ok(second);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(new Set([first.utm.source, second.utm.source]),new Set(["facebook","linkedin"]));
  assert.deepEqual(first.channels,[first.utm.source]);
  for(const job of [first,second]) {
    const localized=job.id===intentA;
    assert.deepEqual(job.locales,localized?["en"]:["tr","en"]);
    assert.equal(job.caption,localized?"English only":"Test copy");
  }
  const check = (job: typeof first, worker = "social-worker-a") =>
    withSocialOperationsContext(makerUserId, "manage", (client, context) =>
      verifySocialPublication(client, context, job, worker));
  const denied = /SOCIAL_PUBLICATION_AUTHORITY_CHANGED/;
  await check(first);
  await assert.rejects(check(first, "social-worker-b"), denied);
  await assert.rejects(check({ ...first, leaseToken: second.leaseToken }), denied);
  await assert.rejects(check({ ...first, attemptNumber: first.attemptNumber + 1 }), denied);
  await assert.rejects(check({ ...first, organizationId: otherOrganizationId }), denied);
  await assert.rejects(check({ ...first, tenantId: otherTenantId }), denied);
  await assert.rejects(check({ ...first, caption: "unapproved" }), denied);
  await assert.rejects(check({ ...first, accountKey: second.accountKey }), denied);
  await assert.rejects(check({ ...first, mediaRefs: [{ kind: "video", ref: "unapproved" }] }), denied);
  await assert.rejects(withSocialOperationsContext(checkerUserId, "manage", (client, context) =>
    verifySocialPublication(client, context, first, "social-worker-a")), denied);
  // Simulate changes after the claim. Each failed check rolls back its
  // temporary change, leaving the valid lease for the receipt assertions.
  for (const change of [
    "UPDATE social_accounts SET status='DISABLED' WHERE account_key=$1",
    "UPDATE social_accounts SET verification_receipt_hash=repeat('1',64) WHERE account_key=$1",
    "UPDATE social_publication_intents SET leased_at=now()-interval '2 minutes', lease_expires_at=now()-interval '1 minute' WHERE id=$1",
  ]) {
    await assert.rejects(withSocialOperationsContext(makerUserId, "manage", async (client, context) => {
      const updated = await client.query(change, [change.includes("social_accounts") ? first.accountKey : first.id]);
      assert.equal(updated.rowCount, 1);
      await verifySocialPublication(client, context, first, "social-worker-a");
    }), denied);
  }
  await check(first);
  const saturated = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialPublication(client, context, "social-worker-c"),
  );
  assert.equal(saturated, null);
  const published = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialPublication(
        client,
        context,
        first,
        "social-worker-a",
        "test-release-1",
        {
          ok: true,
          providerReceipt: "provider-receipt-a",
          providerPostRef: "provider-post-a",
        },
      ),
  );
  await assert.rejects(check(first), denied);
  const retry = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialPublication(
        client,
        context,
        second,
        "social-worker-b",
        "test-release-1",
        {
          ok: false,
          retryable: true,
          errorCode: "PROVIDER_HTTP_429",
        },
      ),
  );
  assert.equal(published, "PUBLISHED");
  assert.equal(retry, "QUEUED");
  const states = await admin.query(
    "SELECT status,attempt_count,execution_receipt_hash,provider_post_ref_hash,last_error_code FROM social_publication_intents WHERE tenant_id=$1 ORDER BY status",
    [tenantId],
  );
  assert.equal(
    states.rows.some(
      (row) =>
        row.status === "PUBLISHED" &&
        row.attempt_count === 1 &&
        row.execution_receipt_hash &&
        row.provider_post_ref_hash,
    ),
    true,
  );
  assert.equal(
    states.rows.some(
      (row) =>
        row.status === "QUEUED" &&
        row.attempt_count === 1 &&
        row.last_error_code === "PROVIDER_HTTP_429",
    ),
    true,
  );
  assert.equal(
    states.rows.some(
      (row) =>
        row.status === "DEAD_LETTER" &&
        row.attempt_count === 1 &&
        row.last_error_code === "WORKER_LEASE_EXPIRED",
    ),
    true,
  );
  assert.equal(
    (
      await admin.query(
        "SELECT count(*)::integer AS count FROM social_publication_attempts WHERE tenant_id=$1 AND publication_intent_id=$2 AND outcome='DEAD_LETTER'",
        [tenantId, expiredIntent],
      )
    ).rows[0].count,
    1,
  );
  await assert.rejects(
    admin.query(
      "UPDATE social_publication_attempts SET error_code='TAMPER' WHERE tenant_id=$1",
      [tenantId],
    ),
    /append-only/i,
  );
});

test("429 retries keep their key and an ambiguous network result prevents another attempt",async()=>{
  const queued=(await admin.query("UPDATE social_publication_intents SET next_attempt_at=now() WHERE tenant_id=$1 AND status='QUEUED' AND last_error_code='PROVIDER_HTTP_429' RETURNING id",[tenantId])).rows;
  assert.equal(queued.length,1);
  const claim=()=>withSocialOperationsContext(makerUserId,"manage",(client,ctx)=>claimSocialPublication(client,ctx,"retry-test"));
  const job=await claim();
  assert.ok(job);
  assert.equal(job.id,queued[0].id);
  assert.equal(job.attemptNumber,2);
  const outcome=await withSocialOperationsContext(makerUserId,"manage",(client,ctx)=>
    completeSocialPublication(client,ctx,job,"retry-test","test-release-1",{ok:false,retryable:true,errorCode:"PROVIDER_NETWORK_ERROR"}));
  assert.equal(outcome,"DEAD_LETTER");
  assert.equal(await claim(),null);
  assert.equal((await admin.query("SELECT last_error_code FROM social_publication_intents WHERE id=$1",[job.id])).rows[0].last_error_code,"RECONCILE_PROVIDER_NETWORK_ERROR");
});

test("account verification evidence is immutable and receipt-bound", async () => {
  await withSocialOperationsContext(
    makerUserId,
    "manage",
    async (client, context) => {
      await client.query(
        `INSERT INTO social_account_verifications
           (id,tenant_id,organization_id,account_id,actor_legacy_user_id,request_key,
            outcome,provider_request_hash,provider_receipt_hash,external_account_ref_hash)
         VALUES ($1,$2,$3,$4,$5,'social-account-verification-test','VERIFIED',
           repeat('1',64),repeat('2',64),repeat('3',64))`,
        [
          nextSocialId(),
          context.tenantId,
          context.organizationId,
          accountId,
          context.legacyUserId,
        ],
      );
    },
  );
  assert.equal(
    (
      await admin.query(
        "SELECT count(*)::integer AS count FROM social_account_verifications WHERE tenant_id=$1",
        [tenantId],
      )
    ).rows[0].count,
    1,
  );
  await assert.rejects(
    admin.query(
      "UPDATE social_account_verifications SET outcome='REAUTH_REQUIRED' WHERE tenant_id=$1",
      [tenantId],
    ),
    /append-only/i,
  );
});

test("disabled integrations cannot be claimed for measurement", async () => {
  await withDisabledConnections(async () => {
    assert.equal(await withSocialOperationsContext(makerUserId,"manage",(client,ctx) =>
      claimSocialPerformance(client,ctx,"disabled-metrics")), null);
  });
});

test("performance collection stores bounded snapshots and dead-letters permanent failures", async () => {
  const first = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialPerformance(client, context, "metrics-worker-a"),
  );
  assert.ok(first);
  const snapshot = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialPerformance(
        client,
        context,
        first,
        "metrics-worker-a",
        "test-release-1",
        {
          ok: true,
          providerReceipt: "metrics-receipt-0001",
          observedAt: new Date().toISOString(),
          metrics: {
            impressions: 1200,
            reach: 900,
            engagements: 80,
            clicks: 25,
            leads: 4,
          },
        },
        "900",
      ),
  );
  assert.equal(snapshot, "SNAPSHOT");
  assert.equal(
    (
      await admin.query(
        `SELECT count(*)::integer AS count
         FROM social_performance_snapshots
         WHERE tenant_id=$1 AND publication_intent_id=$2
           AND metrics->>'impressions'='1200'`,
        [tenantId, first.publicationId],
      )
    ).rows[0].count,
    1,
  );
  await assert.rejects(
    admin.query(
      `INSERT INTO social_performance_snapshots
         (id,tenant_id,organization_id,publication_intent_id,metrics,provider_receipt_hash,observed_at)
       VALUES ($1,$2,$3,$4,'{"impressions":-1}'::jsonb,repeat('9',64),now())`,
      [nextSocialId(), tenantId, organizationId, first.publicationId],
    ),
    /social_performance_snapshots_payload_v2_chk/i,
  );
  await admin.query(
    `UPDATE social_performance_sync_state SET next_sync_at=now()
     WHERE tenant_id=$1 AND publication_intent_id=$2 AND status='ACTIVE'`,
    [tenantId, first.publicationId],
  );
  const second = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      claimSocialPerformance(client, context, "metrics-worker-a"),
  );
  assert.ok(second);
  const deadLetter = await withSocialOperationsContext(
    makerUserId,
    "manage",
    (client, context) =>
      completeSocialPerformance(
        client,
        context,
        second,
        "metrics-worker-a",
        "test-release-1",
        {
          ok: false,
          retryable: false,
          errorCode: "PROVIDER_RESPONSE_SCHEMA_INVALID",
        },
      ),
  );
  assert.equal(deadLetter, "DEAD_LETTER");
  assert.equal(
    (
      await admin.query(
        `SELECT count(*)::integer AS count
         FROM social_performance_sync_state
         WHERE tenant_id=$1 AND publication_intent_id=$2
           AND status='DEAD_LETTER' AND last_error_code='PROVIDER_RESPONSE_SCHEMA_INVALID'`,
        [tenantId, first.publicationId],
      )
    ).rows[0].count,
    1,
  );
  await assert.rejects(
    admin.query(
      "UPDATE social_performance_snapshots SET metrics='{}'::jsonb WHERE tenant_id=$1",
      [tenantId],
    ),
    /append-only/i,
  );
});

test("competing choices cannot overwrite a newer brief or another tenant",async()=>{
 const choose=(copy:string)=>withSocialOperationsContext(makerUserId,"manage",async(client,ctx)=>
   (await client.query(`UPDATE social_content_briefs SET caption=$4,version=version+1 WHERE tenant_id=$1 AND organization_id=$2 AND id=$3 AND version=1 AND status='DRAFT'`,[ctx.tenantId,ctx.organizationId,draftBriefId,copy])).rowCount);
 const winners=await Promise.all([choose("Option A"),choose("Option B")]);
 assert.deepEqual(winners.sort(),[0,1]);
 const saved=(await admin.query("SELECT version,previous_versions FROM social_content_briefs WHERE id=$1",[draftBriefId])).rows[0];
 assert.equal(saved.version,"2");assert.equal(saved.previous_versions[0].caption,"Draft copy");
 await assert.rejects(admin.query("UPDATE social_content_briefs SET program_id=99999999 WHERE id=$1",[briefId]),/immutable|invalid|violates/);
});

test("authenticated social routes, 101+ jobs, scoped drafts, approvals, replay and rescheduling",async()=>{
 assert.equal(process.env.NODE_ENV,"test");
 assert.notEqual(process.env.ALLOW_LIVE_INTEGRATIONS,"true");
 const {default:express}=await import("express");
 const app=express(),sid=nextSocialId(),actor={id:makerUserId,role:"super_admin",email:"maker@social.test",isActive:true,emailVerified:true};
 // Fixture-only privileges for locking the synthetic actor and session. No grants in product migrations.
 await admin.query("GRANT SELECT,INSERT,UPDATE ON pg_rate_limits TO fas_social_executor");
  await admin.query("GRANT INSERT ON audit_logs TO fas_social_executor");
  await admin.query("GRANT USAGE ON SEQUENCE audit_logs_id_seq TO fas_social_executor");
  await admin.query("GRANT SELECT,UPDATE ON sessions,users TO fas_social_executor");
 await admin.query("UPDATE users SET role='super_admin' WHERE id=$1",[makerUserId]);
 await admin.query("INSERT INTO sessions(sid,sess,expire,user_id) VALUES($1,$2,now()+interval '1 hour',$3)",[sid,{user:actor,issued_at:Date.now()},makerUserId]);
 let current=sid;
 app.use(express.json(),(req,_res,next)=>{req.cookies={sid:current};Object.assign(req,{user:actor});next()});
 app.use((await import("../src/routes/socialOperations")).default);
 app.use((await import("../src/routes/socialAdvertising")).default);
 const server=app.listen(0,"127.0.0.1");
 await new Promise<void>(resolve=>server.once("listening",resolve));
 const port=(server.address() as import("node:net").AddressInfo).port;
 async function api(path:string,body?:unknown,expected=200){
   const r=await fetch("http://127.0.0.1:"+port+"/social/"+path,body?{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});
   assert.ok(r.headers.get("content-type")?.includes("application/json"),path+" "+r.status);const out=await r.json() as any;assert.equal(r.status,expected,path+" "+String(out.code??out.error));return out;
 }
 try{
  current="expired";await api("context",undefined,403);current=sid;
  assert.equal((await api("context")).organizationId,organizationId);
  const filtered=await api("overview?programId="+program);
  assert.equal(filtered.briefs.length,1);
  assert.equal(filtered.briefs[0].university_name,"Fixture School");
  const published=(await admin.query("SELECT tracking_key,id FROM social_publication_intents WHERE tenant_id=$1 AND status='PUBLISHED'",[tenantId])).rows[0];
  await admin.query("INSERT INTO leads(id,first_name,last_name,status,season,utm_content,created_at,updated_at) VALUES($1,'Publication','Fixture','new','2026',$2,now(),now())",[attributedLeadId+2,published.tracking_key]);
  const traffic=await api("attribution?dimension=publication");
  assert.equal(traffic.groups.find((g:any)=>g.id===published.id).leads,1);
  const catalog=await api("attribution?dimension=program");
  const group=catalog.groups.find((g:any)=>g.id===String(program));
  assert.deepEqual([group.label,group.leads,group.students,group.applications,group.spend_minor],["Fixture Program",2,1,1,null]);
  const perf=await api("performance?limit=1&offset=101");
  assert.equal(perf.data.length,0);
  assert.equal(perf.totals.impressions,"1200");
  assert.equal(perf.totals.conversions,null);
  assert.ok(Date.parse(perf.totals.oldest_observation)<=Date.parse(perf.totals.newest_observation));
  await api("overview");await api("ad-campaigns");await api("catalog?kind=destination");
  const option=(await admin.query("SELECT id FROM social_creative_requests WHERE brief_id=$1 AND status='GENERATED'",[draftBriefId])).rows[0];
  const pick={alternativeId:option.id,expectedVersion:"2",requestKey:nextSocialId()};
  const choosePath="briefs/"+draftBriefId+"/revise";
  await api(choosePath,pick,409);
  const selected=await api(choosePath,{...pick,confirmOlderSource:true});
  assert.equal(String(selected.version),"3");
  await api(choosePath,{...pick,confirmOlderSource:true,requestKey:nextSocialId()},409);
  const bilingual={title:"Example",objective:"Test",audience:"Test",contentKind:"POST",channels:["facebook"],locales:["tr","en"],channelCopy:{"facebook:tr":"Merhaba","facebook:en":"Hello"}};
  await api("briefs",{...bilingual,requestKey:nextSocialId(),locales:["en"]},400);
  await api("briefs",{...bilingual,requestKey:nextSocialId()},201);
  const draft=await api("briefs",{requestKey:nextSocialId(),title:"Video idea",objective:"Test",audience:"Test",contentKind:"VIDEO",channels:["youtube"],locales:["en"]},201);
  await api("briefs/"+draft.id+"/submit",{expectedVersion:String(draft.version),requestKey:nextSocialId()},400);

  // A provider-independent path from an empty video draft to a reviewable version.
  const revisePath="briefs/"+draft.id+"/revise";
  let expectedVersion=String(draft.version);
  await api(revisePath,{expectedVersion,mediaAssetIds:[nextSocialId()],requestKey:nextSocialId()},404);
  for (let n=0;n<5;n++) {
    const next=await api(revisePath,{expectedVersion,caption:String(n)+"A".repeat(8000),requestKey:nextSocialId()});
    expectedVersion=String(next.version);
  }
  const attach={expectedVersion,mediaAssetIds:[mediaAssetId],requestKey:nextSocialId()};
  const attached=await api(revisePath,attach);
  assert.equal((await api(revisePath,attach)).version,attached.version);
  await api(revisePath,{...attach,requestKey:nextSocialId()},409);
  const submitPath="briefs/"+draft.id+"/submit";
  await api(submitPath,{requestKey:nextSocialId()},400);
  await api(submitPath,{expectedVersion,requestKey:nextSocialId()},409);
  const command={expectedVersion:String(attached.version),requestKey:nextSocialId()};
  const submitted=await api(submitPath,command);
  assert.equal((await api(submitPath,command)).id,submitted.id);
  await api("briefs/"+draft.id+"/review",{expectedVersion,decision:"APPROVE",requestKey:nextSocialId()},409);
  assert.equal(submitted.status,"IN_REVIEW");
  assert.equal(submitted.previous_versions,undefined);
  const history=(await admin.query("SELECT media_refs,previous_versions FROM social_content_briefs WHERE id=$1",[draft.id])).rows[0];
  assert.equal(history.media_refs[0].kind,"video");assert.equal(history.previous_versions.length,6);
  assert.ok(JSON.stringify(history.previous_versions).length>30000);
  const plan={requestKey:nextSocialId(),briefId:secondBriefId,targets:[{accountId,channel:"facebook"},{accountId:accountBId,channel:"linkedin"}],scheduledFor:"2032-02-10T21:10:00Z",timeZone:"Europe/Istanbul"};
  const options=(await api("briefs/"+secondBriefId+"/targets")).data.filter((t:any)=>t.accountId===accountId && t.channel==="facebook");
  assert.deepEqual(options.map((t:any)=>t.caption).sort(),["Hello","Merhaba","Second copy"]);
  const localPlan=(locale:string,hour:number)=>({...plan,targets:[{accountId,channel:"facebook",locale}],scheduledFor:"2032-02-11T"+hour+":00:00Z",requestKey:nextSocialId()});
  await api("publications",localPlan("fr",10),409);
  await api("publications",{...localPlan("en",10),targets:[{accountId,channel:"facebook",locale:"en",caption:"Merhaba"}]},409);
  for(const [locale,hour,caption] of [["tr",10,"Merhaba"],["en",11,"Hello"]] as const){
    const spec=localPlan(locale,hour);
    const {id}=await api("publications",spec,201);
    assert.equal((await api("publications",spec,201)).id,id);
    assert.deepEqual((await admin.query("SELECT copy_locale,caption_override FROM social_publication_intents WHERE id=$1",[id])).rows,[{copy_locale:locale,caption_override:caption}]);
    await assert.rejects(admin.query("UPDATE social_publication_intents SET copy_locale=NULL WHERE id=$1",[id]),{code:"23514"});
  }
  await api("publications",{...plan,briefId,requestKey:nextSocialId()},409);
    const create=await api("publications",plan,201);
  assert.equal(create.targets.length,2);assert.notEqual(create.targets[0].tracking_key,create.targets[1].tracking_key);
  assert.equal((await api("publications",plan,201)).id,create.id);
  await api("publications",{...plan,requestKey:nextSocialId()},409);
  await api("publications",{...plan,targets:[plan.targets[0],plan.targets[0]],requestKey:nextSocialId()},409);
  const target=create.targets[0];await api("publications",{...plan,replaceId:target.id,targets:[{accountId:target.account_id,channel:target.channel}],
    scheduledFor:"2032-02-10T22:00:00Z",requestKey:nextSocialId()},201);
  assert.equal((await admin.query("SELECT status FROM social_publication_intents WHERE id=$1",[target.id])).rows[0].status,"CANCELED");
  await admin.query(`INSERT INTO social_publication_intents(id,tenant_id,organization_id,brief_id,account_id,scheduled_for,status,idempotency_key,max_attempts,created_by_legacy_user_id)
    SELECT ('0199a101-0000-7000-8000-'||lpad(n::text,12,'0'))::uuid,$1,$2,CASE WHEN n=51 THEN $6::uuid ELSE $3::uuid END,$4,'2032-03-02 05:00:00+00'::timestamptz+(CASE WHEN n=51 THEN 50 ELSE n END)*interval '1 minute','DRAFT','social-calendar-'||n,3,$5 FROM generate_series(1,101)n`,
    [tenantId,organizationId,briefId,accountId,makerUserId,secondBriefId]);
  await api("publications?from=2032-03-03&to=2032-03-01",undefined,400);
  const pages=[];
  for(const offset of [0,50,100])pages.push(await api("publications?from=2032-03-02&to=2032-03-02&limit=50&zone=Europe%2FIstanbul&offset="+offset));
  assert.equal(pages[0].data[49].slot_conflict,true);
  assert.equal(pages[1].data[0].slot_conflict,true);
  assert.equal(pages.flatMap(p=>p.data).filter(r=>r.slot_conflict).length,2);
  await admin.query("UPDATE social_publication_intents SET status='CANCELED' WHERE id=$1",[pages[1].data[0].id]);
  const reloaded=await api("publications?from=2032-03-02&to=2032-03-02&limit=50&zone=Europe%2FIstanbul&offset=0");
  assert.equal(reloaded.data[49].slot_conflict,false);
  assert.equal(pages[2].data[0].program_name,"Fixture Program");
  assert.equal(pages[2].data[0].destination_name,"Fixture Land");
  assert.equal(new Set(pages.flatMap(p=>p.data.map((r:any)=>r.id))).size,101);assert.equal(pages[2].more,false);
    // Create a plan against synthetic registry rows only. There is no provider transport in this fixture.
    const adAccount=nextSocialId(),adBrief=nextSocialId(),legacyId=nextSocialId();
    const {socialHash,socialTrackingKey}=await import("../src/lib/socialOperationsContract");
    const {claimSocialAdOperation}=await import("../src/lib/socialAdvertisingQueue");
    await admin.query("GRANT SELECT,UPDATE ON roles TO fas_social_executor");
    await admin.query("GRANT SELECT,INSERT,UPDATE ON social_ad_operations,social_ad_campaigns,social_spend_statements,social_ad_operation_reviews TO fas_social_executor");
    await admin.query("INSERT INTO integrations(key,name,category,is_enabled,config) VALUES($1,'Test','social',true,'{}'::jsonb)",[adIntegrationKey]);
    await admin.query(`INSERT INTO social_accounts
      (id,tenant_id,organization_id,provider,account_key,display_name,integration_key,external_account_ref_hash,verification_receipt_hash,
       verified_at,last_verification_at,status,account_kind,currency_code,created_by_legacy_user_id)
      VALUES($1,$2,$3,'meta','meta:test:ads','Synthetic',$5,repeat('f',64),repeat('d',64),now(),now(),'VERIFIED','AD_ACCOUNT','USD',$4)`,
      [adAccount,tenantId,organizationId,makerUserId,adIntegrationKey]);
    await admin.query(`INSERT INTO social_content_briefs
     (id,tenant_id,organization_id,title,objective,audience,content_kind,locales,channels,caption,tracking_key,status,
       created_by_legacy_user_id,reviewed_by_legacy_user_id,reviewed_at,media_refs)
     VALUES ($1,$2,$3,'Test','Test','Test','AD_CREATIVE',ARRAY['en'],ARRAY['instagram'],'Test copy',$4,'APPROVED',$5,$6,now(),$7::jsonb)`,
     [adBrief,tenantId,organizationId,socialTrackingKey(adBrief),makerUserId,checkerUserId,JSON.stringify([{kind:"video",ref:"/objects/social-media/assets/"+tenantId+"/"+organizationId+"/"+"f".repeat(64)+".mp4"}])]);
    process.env.SOCIAL_AD_MAX_CAMPAIGN_BUDGET_MINOR="100000";
    const campaignBody={accountId:adAccount,briefId:adBrief,requestKey:nextSocialId(),name:"QA",objective:"LEADS",destinationUrl:"https://example.org/form",countryCodes:["TR"],
     languageCodes:["en"],ageMin:18,ageMax:40,dailyBudgetMinor:100,lifetimeBudgetMinor:5000,currencyCode:"USD",
     startsAt:new Date(Date.now()+86400000).toISOString(),endsAt:new Date(Date.now()+86400000*10).toISOString()};
    const campaign=await api("ad-campaigns",campaignBody,201);
    const saved=(await api("ad-campaigns")).data.find((c:any)=>c.id===campaign.id);
    assert.equal(saved.variants[0].text,"Test copy");assert.equal(saved.tracking_key,socialTrackingKey(campaign.id));
    assert.equal(new URL(saved.tracked_destination).searchParams.get("utm_content"),saved.tracking_key);
    await assert.rejects(admin.query("UPDATE social_ad_campaigns SET approved_plan_sha256=repeat('0',64) WHERE id=$1",[campaign.id]),/immutable/);
    await admin.query(`INSERT INTO social_ad_campaigns
     (id,tenant_id,organization_id,account_id,brief_id,provider,name,objective,destination_url,country_codes,language_codes,age_min,age_max,currency_code,
     requested_daily_budget_minor,requested_lifetime_budget_minor,current_daily_budget_minor,current_lifetime_budget_minor,starts_at,ends_at,status,
     definition_sha256,created_by_legacy_user_id,approved_by_legacy_user_id,approved_at,provider_campaign_ref_hash,provider_receipt_hash)
     VALUES($1,$2,$3,$4,$5,'meta','Prior','LEADS','https://example.org/form',ARRAY['TR'],ARRAY['en'],18,40,'USD',100,5000,100,5000,
     now()-interval '5 days',now()+interval '1 day','PAUSED',repeat('f',64),$6,$7,now(),$8,repeat('b',64))`,
     [legacyId,tenantId,organizationId,adAccount,adBrief,makerUserId,checkerUserId,socialHash("synthetic-campaign")]);
    const path="ad-campaigns/"+legacyId+"/statements";
    const evidence="b".repeat(64),statementBody={requestKey:nextSocialId(),currency:"USD",amountMinor:100,day:new Date(Date.now()-86400000).toISOString().slice(0,10),campaignReference:"synthetic-campaign",evidence};
    await api(path,{...statementBody,campaignReference:"another-campaign"},400);
    const statement=await api(path,statementBody,201);
    assert.equal((await api(path,statementBody,201)).id,statement.id);
    await api(path,{...statementBody,requestKey:nextSocialId()},409);
    const review="ad-statements/"+statement.id+"/review",decision={evidence,requestKey:nextSocialId(),decision:"APPROVE"};
    await api(review,decision,409);
    assert.equal((await api("attribution")).spendByCurrency.length,0);
    const checkerSid=nextSocialId();
    await admin.query("UPDATE users SET role='super_admin' WHERE id=$1",[checkerUserId]);
    actor.id=checkerUserId;actor.email="checker@social.test";
    await admin.query("INSERT INTO sessions(sid,sess,expire,user_id) VALUES($1,$2,now()+interval '1 hour',$3)",[checkerSid,{user:actor,issued_at:Date.now()},checkerUserId]);
    current=checkerSid;
    try{
      const reviewPath="briefs/"+draft.id+"/review";
      await api(reviewPath,{expectedVersion,decision:"APPROVE",requestKey:nextSocialId()},409);
      const approval={expectedVersion:command.expectedVersion,decision:"APPROVE",requestKey:nextSocialId()};
      await api(reviewPath,approval);
      await api(reviewPath,approval);
      await api(review,{...decision,evidence:"a".repeat(64)},409);
      await api(review,decision);
      const costs=await api("attribution?dimension=campaign");
      assert.equal(costs.spendByCurrency[0].spend_minor,"100");assert.equal(costs.groups.find((g:any)=>g.id===legacyId).spend_minor,"100");
      await api("ad-operations/"+saved.latest_operation_id+"/review",{decision:"APPROVE",requestKey:nextSocialId()});
      assert.equal(await withSocialOperationsContext(makerUserId,"manage",(client,ctx)=>claimSocialAdOperation(client,ctx,"blocked-worker",100000)),null);
      assert.equal((await admin.query("SELECT last_error_code FROM social_ad_operations WHERE id=$1",[saved.latest_operation_id])).rows[0].last_error_code,"SOCIAL_AD_CREATIVE_CONTRACT_NOT_ENABLED");
    }finally{
      await admin.query("DELETE FROM sessions WHERE sid=$1",[checkerSid]);
      actor.id=makerUserId;current=sid;
    }
 }finally{server.close();await admin.query("DELETE FROM sessions WHERE sid=$1",[sid]);}
});
