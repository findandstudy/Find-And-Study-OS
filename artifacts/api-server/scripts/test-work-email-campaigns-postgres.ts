import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(
  process.env.DATABASE_URL,
  "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
);
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.NODE_ENV, "test");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
process.env.ENCRYPTION_KEY = "synthetic-work-email-acceptance-only";
process.env.WORK_PIPELINES_ENABLED = "true";
delete process.env.WORK_PIPELINES_ENV;
const tenant = randomUUID();
process.env.WORK_PIPELINES_TENANT_ID = tenant;
const { pool } = await import("@workspace/db");
assert.deepEqual(
  (await pool.query("select current_database() db,current_user actor")).rows[0],
  { db: "fasos_apply_local", actor: "fas_migrator" },
);
const { workTx, workCardInput } = await import("../src/lib/workPipelines");
const {
  createWorkEmailCampaign,
  workEmailOptions,
  validateWorkEmailQueueItem,
  workEmailInput,
  prepareWorkEmailRenderer,
} = await import("../src/lib/workEmailCampaigns");
const { encryptConfig } = await import("../src/lib/encryption");
const { createCrmEmailCampaign, validateCrmEmailQueueItem } = await import("../src/lib/inbox/crmEmailCampaigns");
const { loadCrmCampaignAudience } = await import("../src/lib/inbox/crmCampaignAudience");
const { __setZernioApiKeyOverrideForTests } = await import("../src/lib/inbox/zernioSend");
const { sendCrmWhatsAppCampaignRecipient } = await import("../src/lib/inbox/startWhatsAppTemplate");
const originalFetch = globalThis.fetch;
let outbound = 0;
globalThis.fetch = (async () => {
  outbound++;
  throw Error("NETWORK_FORBIDDEN");
}) as typeof fetch;
const checks: string[] = [];
const check = (name: string, actual: unknown, expected: unknown) => {
  assert.deepEqual(actual, expected, name);
  checks.push(name);
};
const denied = async (name: string, fn: () => Promise<unknown>) => {
  await assert.rejects(fn);
  checks.push(name);
};
const users: number[] = [],
  queues: number[] = [];
let template = 0,
  version = 0,
  sender = 0,
  waSender = 0,
  waTemplate = 0,
  crmStudent = 0,
  crmAgent = 0;
const crmLeads: number[] = [];
const board = randomUUID(),
  stage = randomUUID(),
  ids = Array.from({ length: 4 }, () => randomUUID());
const sql = (q: string, args: unknown[] = []) => pool.query(q, args);
try {
  for (const role of ["admin", "staff", "staff", "super_admin"])
    users.push(
      (
        await sql(
          "INSERT INTO users(email,role,first_name) VALUES($1,$2,'SYNTHETIC EMAIL') RETURNING id",
          [randomUUID() + "@findandstudy.com", role],
        )
      ).rows[0].id,
    );
  const actor = { id: users[1], role: "staff" },
    outsider = { id: users[2], role: "staff" };
  template = (
    await sql(
      "INSERT INTO message_templates(name,content,channel) VALUES('SYNTHETIC EMAIL','Safe','email') RETURNING id",
    )
  ).rows[0].id;
  version = (
    await sql(
      "INSERT INTO message_template_email_versions(template_id,version,status,subject,content,language,created_by_id,approved_by_id,approved_at) VALUES($1,1,'draft','Hello {{firstName}}','<p>{{recordName}}</p>','en',$2,NULL,NULL) RETURNING id",
      [template, users[0]],
    )
  ).rows[0].id;
  await sql(
    "UPDATE message_template_email_versions SET status='review' WHERE id=$1",
    [version],
  );
  await sql(
    "UPDATE message_template_email_versions SET status='approved',approved_by_id=$2,approved_at=now() WHERE id=$1",
    [version, users[3]],
  );
  const meta = {
    emailSender: {
      revision: 1,
      fromEmail: "sender@example.test",
      fromName: "Synthetic",
      replyTo: "",
      verified: true,
      createdById: users[0],
      lastChangedById: users[0],
      approvedById: users[3],
    },
  };
  sender = (
    await sql(
      "INSERT INTO channel_accounts(channel,display_name,provider,config_encrypted,metadata) VALUES('email','SYNTHETIC EMAIL','smtp',$1,$2) RETURNING id",
      [
        encryptConfig({
          host: "smtp.example.test",
          port: 587,
          username: "sender@example.test",
          password: "synthetic",
        }),
        meta,
      ],
    )
  ).rows[0].id;
  await workTx(async (c, t) => {
    await c.query(
      "INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",
      [
        t,
        board,
        {
          id: board,
          name: "SYNTHETIC EMAIL",
          createdBy: users[0],
          memberIds: [actor.id],
          stages: [
            { id: stage, name: "New", color: "#111111", result: "open" },
          ],
          sources: [],
          archived: false,
          history: [],
        },
      ],
    );
    for (const [i, id] of ids.entries())
      await c.query(
        "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
        [
          t,
          board,
          id,
          {
            ...workCardInput.parse({
              title: "SYNTHETIC <b>" + i,
              contactName: "Synthetic Recipient",
              stageId: stage,
              email:
                i === 2
                  ? ""
                  : i === 3
                    ? "other@example.test"
                    : "recipient@example.test",
            }),
            id,
            notes: [],
            history: [],
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ],
      );
  });
  const input = {
    requestId: randomUUID(),
    cards: ids.map((id) => ({ id, revision: 1 })),
    templateVersionId: version,
    senderAccountId: sender,
    senderRevision: 1,
  };
  check(
    "200-recipient hard limit",
    workEmailInput.safeParse({
      ...input,
      cards: Array.from({ length: 201 }, () => ({
        id: randomUUID(),
        revision: 1,
      })),
    }).success,
    false,
  );
  check(
    "case-insensitive duplicate IDs denied",
    workEmailInput.safeParse({
      ...input,
      cards: [input.cards[0], { ...input.cards[0], id: ids[0].toUpperCase() }],
    }).success,
    false,
  );
  await denied("outsider denied", () =>
    createWorkEmailCampaign(outsider, board, input),
  );
  await denied("cross-board card denied", () =>
    createWorkEmailCampaign(actor, board, {
      ...input,
      cards: [{ id: randomUUID(), revision: 1 }],
    }),
  );
  await denied("stale card denied", () =>
    createWorkEmailCampaign(actor, board, {
      ...input,
      cards: [{ id: ids[0], revision: 2 }],
    }),
  );
  const safeRenderer=await prepareWorkEmailRenderer({subject:"{{firstName}}",content:'<a href="{{email}}">{{recordName}}</a><script>alert(1)</script>'});
  const safe=safeRenderer({firstName:'<img src=x onerror=alert(1)>',email:'javascript:alert(1)',recordName:'<b>Not markup</b>'});
  check("batch renderer removes active elements and unsafe URLs",/<script|javascript:|<img src=x/i.test(safe.html),false);
  check("batch renderer escapes body variables",safe.html.includes("&lt;b&gt;Not markup&lt;/b&gt;"),true);
  assert.throws(()=>safeRenderer({firstName:"header\ninjection",email:"safe@example.test",recordName:"safe"}));checks.push("header injection denied by batch renderer");
  const options = await workEmailOptions(actor, board);
  check(
    "approved versions available",
    options.templates.some((v) => v.id === version),
    true,
  );
  check(
    "verified sender revision projected",
    options.accounts.find((a) => a.id === sender)?.revision,
    1,
  );
  check(
    "sender credentials never projected",
    JSON.stringify(options).includes('synthetic"'),
    false,
  );
  const [one, two] = await Promise.all([
    createWorkEmailCampaign(actor, board, input),
    createWorkEmailCampaign(actor, board, input),
  ]);
  check("concurrent exact replay is one campaign", one.data.id, two.data.id);
  check("missing and duplicate email skipped", one.summary, {
    total: 4,
    queued: 2,
    skipped: 2,
  });
  check("delivery stays disabled", one.deliveryEnabled, false);
  const recipients = (
    await sql(
      "SELECT * FROM message_campaign_recipients WHERE campaign_id=$1 ORDER BY id",
      [one.data.id],
    )
  ).rows;
  queues.push(
    ...recipients.filter((r) => r.email_queue_id).map((r) => r.email_queue_id),
  );
  check(
    "no invented CRM relationships",
    recipients.every(
      (r) =>
        r.lead_id === null &&
        r.student_id === null &&
        r.application_id === null &&
        r.phone_e164 === null,
    ),
    true,
  );
  check(
    "typed work UUID preserved",
    recipients[0].source_snapshot.cardId,
    ids[0],
  );
  check(
    "one atomic audit",
    (
      await sql(
        "SELECT count(*)::int n FROM audit_logs WHERE user_id=$1 AND action='message_campaign.create'",
        [actor.id],
      )
    ).rows[0].n,
    1,
  );
  check(
    "current scope passes pre-send",
    await validateWorkEmailQueueItem(queues[0]),
    true,
  );
  check(
    "HTML values escaped",
    (
      await sql("SELECT html_body FROM email_queue WHERE id=$1", [queues[0]])
    ).rows[0].html_body.includes("&lt;b&gt;"),
    true,
  );
  await denied("request key cannot change audience", () =>
    createWorkEmailCampaign(actor, board, { ...input, name: "changed" }),
  );
  await workTx((c, t) =>
    c.query(
      "UPDATE local_work_pipelines.cards SET document=jsonb_set(document,'{email}','\"changed@example.test\"') WHERE tenant_id=$1 AND id=$2",
      [t, ids[0]],
    ),
  );
  check(
    "changed email blocks delivery",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await workTx((c, t) =>
    c.query(
      "UPDATE local_work_pipelines.cards SET document=jsonb_set(document,'{email}','\"recipient@example.test\"') WHERE tenant_id=$1 AND id=$2",
      [t, ids[0]],
    ),
  );
  await workTx((c, t) =>
    c.query(
      "UPDATE local_work_pipelines.boards SET document=jsonb_set(document,'{memberIds}','[]') WHERE tenant_id=$1 AND id=$2",
      [t, board],
    ),
  );
  check(
    "revoked membership blocks delivery",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await workTx((c, t) =>
    c.query(
      "UPDATE local_work_pipelines.boards SET document=jsonb_set(document,'{memberIds}',$3) WHERE tenant_id=$1 AND id=$2",
      [t, board, JSON.stringify([actor.id])],
    ),
  );
  await sql("UPDATE users SET is_active=false WHERE id=$1", [actor.id]);
  check(
    "inactive creator blocks delivery",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await sql("UPDATE users SET is_active=true WHERE id=$1", [actor.id]);
  await sql("UPDATE message_templates SET is_active=false WHERE id=$1", [
    template,
  ]);
  check(
    "inactive template blocks delivery",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await denied("inactive template cannot queue", () =>
    createWorkEmailCampaign(actor, board, {
      ...input,
      requestId: randomUUID(),
    }),
  );
  await sql("UPDATE message_templates SET is_active=true WHERE id=$1", [
    template,
  ]);
  await sql("UPDATE channel_accounts SET is_active=false WHERE id=$1", [
    sender,
  ]);
  check(
    "inactive sender blocks delivery",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await sql("UPDATE channel_accounts SET is_active=true WHERE id=$1", [sender]);
  await denied("stale sender revision rejected", () =>
    createWorkEmailCampaign(actor, board, {
      ...input,
      requestId: randomUUID(),
      senderRevision: 2,
    }),
  );
  await sql("UPDATE email_queue SET subject=subject||' changed' WHERE id=$1", [
    queues[0],
  ]);
  check(
    "tampered queued content blocked",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await sql("UPDATE email_queue SET subject='Hello Synthetic' WHERE id=$1", [
    queues[0],
  ]);
  await sql(
    "UPDATE message_campaigns SET created_at=now()-interval '25 hours' WHERE id=$1",
    [one.data.id],
  );
  check(
    "expired manual campaign blocked",
    await validateWorkEmailQueueItem(queues[0]),
    false,
  );
  await sql("UPDATE message_campaigns SET created_at=now() WHERE id=$1", [
    one.data.id,
  ]);
  await sql("UPDATE message_campaigns SET status='cancelled' WHERE id=$1",[one.data.id]);
  await sql("UPDATE email_queue SET status='processing',claim_token='synthetic-cancelled',claimed_at=now() WHERE id=$1",[queues[0]]);
  check("queue claim cannot revive cancelled campaign",(await sql("SELECT status FROM message_campaigns WHERE id=$1",[one.data.id])).rows[0].status,"cancelled");
  check("cancelled campaign blocks final delivery",await validateWorkEmailQueueItem(queues[0]),false);
  await sql("UPDATE message_campaigns SET status='running' WHERE id=$1",[one.data.id]);
  await sql(
    "UPDATE email_queue SET status='processing',claim_token='synthetic',claimed_at=now() WHERE id=ANY($1::int[])",
    [queues],
  );
  await Promise.all(
    queues.map((id) =>
      sql(
        "UPDATE email_queue SET status='sent',provider_message_id='SYNTHETIC_NOT_A_REAL_DELIVERY' WHERE id=$1",
        [id],
      ),
    ),
  );
  const receipt = (
    await sql(
      "SELECT status,sent_count,queued_count FROM message_campaigns WHERE id=$1",
      [one.data.id],
    )
  ).rows[0];
  check("concurrent synthetic receipts account exactly once", receipt, {
    status: "completed",
    sent_count: 2,
    queued_count: 0,
  });
  check(
    "receipt audit is transactional",
    (
      await sql(
        "SELECT count(*)::int n FROM audit_logs WHERE user_id=$1 AND action='message_campaign.email_receipt'",
        [actor.id],
      )
    ).rows[0].n,
    2,
  );
  const guard = "synthetic_email_audit_" + randomUUID().replaceAll("-", "");
  await sql(
    `CREATE FUNCTION ${guard}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id=${actor.id} AND NEW.action='message_campaign.create' THEN RAISE EXCEPTION 'synthetic audit rejection'; END IF;RETURN NEW;END $$`,
  );
  await sql(
    `CREATE TRIGGER ${guard} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${guard}()`,
  );
  try {
    await denied("audit failure rolls back campaign and queue", () =>
      createWorkEmailCampaign(actor, board, {
        ...input,
        requestId: randomUUID(),
      }),
    );
    check(
      "no partial campaign after audit failure",
      (
        await sql(
          "SELECT count(*)::int n FROM message_campaigns WHERE created_by_id=$1",
          [actor.id],
        )
      ).rows[0].n,
      1,
    );
    check(
      "no orphan emails after audit failure",
      (
        await sql(
          "SELECT count(*)::int n FROM email_queue WHERE sender_account_id=$1",
          [sender],
        )
      ).rows[0].n,
      2,
    );
  } finally {
    await sql(`DROP TRIGGER ${guard} ON audit_logs`);
    await sql(`DROP FUNCTION ${guard}()`);
  }
  const many = Array.from({ length: 200 }, () => randomUUID());
  await workTx(async (c, t) => {
    for (const [i, id] of many.entries())
      await c.query(
        "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
        [
          t,
          board,
          id,
          {
            ...workCardInput.parse({
              title: "SYNTHETIC MAX " + i,
              contactName: "Synthetic Max",
              stageId: stage,
              email: `synthetic-${i}@example.test`,
            }),
            id,
            notes: [],
            history: [],
          },
        ],
      );
  });
  const began = Date.now();
  const max = await createWorkEmailCampaign(actor, board, {
    ...input,
    requestId: randomUUID(),
    cards: many.map((id) => ({ id, revision: 1 })),
  });
  const elapsed = Date.now() - began;
  check("maximum audience completely enqueued", max.summary, {
    total: 200,
    queued: 200,
    skipped: 0,
  });
  console.log(JSON.stringify({ maxEmailAudienceElapsedMs: elapsed }));
  check("200 recipients under five seconds", elapsed < 5000, true);
  const maxQueue = (
    await sql(
      "SELECT email_queue_id FROM message_campaign_recipients WHERE campaign_id=$1 ORDER BY id LIMIT 1",
      [max.data.id],
    )
  ).rows[0].email_queue_id;
  await sql(
    "UPDATE email_queue SET status='processing',claim_token='synthetic',claimed_at=now() WHERE id=$1",
    [maxQueue],
  );
  const receiptGuard =
    "synthetic_email_receipt_" + randomUUID().replaceAll("-", "");
  await sql(
    `CREATE FUNCTION ${receiptGuard}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id=${actor.id} AND NEW.action='message_campaign.email_receipt' THEN RAISE EXCEPTION 'synthetic receipt audit rejection';END IF;RETURN NEW;END $$`,
  );
  await sql(
    `CREATE TRIGGER ${receiptGuard} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${receiptGuard}()`,
  );
  try {
    await denied("receipt audit failure rolls back queue and accounting", () =>
      sql("UPDATE email_queue SET status='sent' WHERE id=$1", [maxQueue]),
    );
    check(
      "failed receipt stays processing, never pending",
      (await sql("SELECT status FROM email_queue WHERE id=$1", [maxQueue]))
        .rows[0].status,
      "processing",
    );
  } finally {
    await sql(`DROP TRIGGER ${receiptGuard} ON audit_logs`);
    await sql(`DROP FUNCTION ${receiptGuard}()`);
  }
  await sql(
    "UPDATE email_queue SET status='unknown',delivery_error_code='EMAIL_CLAIM_STALE' WHERE id=$1",
    [maxQueue],
  );
  check(
    "ambiguous receipt is failed in campaign",
    (
      await sql(
        "SELECT status FROM message_campaign_recipients WHERE email_queue_id=$1",
        [maxQueue],
      )
    ).rows[0].status,
    "failed",
  );
  const { processEmailQueue } = await import("../src/lib/email");
  check("disabled worker sends nothing", await processEmailQueue(), 0);
  check("no external calls", outbound, 0);
  const superAdmin = { id: users[3], role: "super_admin" };
  const recipientEmail = `${randomUUID()}@example.test`;
  for (const email of [recipientEmail, recipientEmail.toUpperCase(), null]) {
    crmLeads.push((await sql(
      "INSERT INTO leads(first_name,last_name,email,phone,assigned_to_id) VALUES('Test','Lead',$1,'+12025550114',$2) RETURNING id",
      [email, actor.id],
    )).rows[0].id);
  }
  crmStudent = (await sql(
    "INSERT INTO students(first_name,last_name,email,phone,assigned_to_id) VALUES('Test','Student',$1,'+12025550115',$2) RETURNING id",
    [recipientEmail, actor.id],
  )).rows[0].id;
  const crmApplication = (await sql(
    "INSERT INTO applications(student_id,program_name,university_name) VALUES($1,'Selected programme','Test university') RETURNING id", [crmStudent],
  )).rows[0].id;
  await sql(
    "INSERT INTO applications(student_id,program_name,university_name) VALUES($1,'Other programme','Test university')", [crmStudent],
  );
  crmAgent = (await sql(
    "INSERT INTO agents(first_name,last_name,email,phone,company_name) VALUES('Test','Agency',$1,'+12025550116','Test company') RETURNING id",
    [recipientEmail],
  )).rows[0].id;
  const [applicationRecipient] = await loadCrmCampaignAudience(actor, "application", [crmApplication]);
  check("application uses the selected application and its student",
    [applicationRecipient.studentId, applicationRecipient.variables.programName],
    [crmStudent, "Selected programme"]);
  await denied("staff cannot message agencies", () => loadCrmCampaignAudience(actor, "agent", [crmAgent]));
  await denied("manager without matching agency branch is denied", () =>
    loadCrmCampaignAudience({ id: users[0], role: "admin" }, "agent", [crmAgent]));
  await denied("staff cannot message another assignee's leads", () =>
    loadCrmCampaignAudience(outsider, "lead", [crmLeads[0]]));

  const crmInput = { requestId: randomUUID(), entityType: "lead", entityIds: crmLeads, templateVersionId: version,
    senderAccountId: sender, senderRevision: 1 };
  const [crm, crmReplay] = await Promise.all([
    createCrmEmailCampaign(actor, crmInput),
    createCrmEmailCampaign(actor, { ...crmInput, entityIds: [...crmLeads].reverse() }),
  ]);
  check("CRM email deduplicates recipients and skips missing addresses", crm.summary, { total: 3, queued: 1, skipped: 2 });
  check("concurrent CRM email replay uses one campaign", crmReplay.data.id, crm.data.id);
  await denied("reusing a CRM email request for different recipients is denied", () =>
    createCrmEmailCampaign(actor, { ...crmInput, entityIds: [crmLeads[0]] }));
  for (const [entityType, entityId] of [["student", crmStudent], ["application", crmApplication], ["agent", crmAgent]] as const) {
    const result = await createCrmEmailCampaign(entityType === "agent" ? superAdmin : actor, {
      ...crmInput, requestId: randomUUID(), entityType, entityIds: [entityId],
    });
    check(`${entityType} email is queued with transport disabled`,
      [result.summary.queued, result.deliveryEnabled], [1, false]);
  }
  const crmQueue = (await sql(
    "SELECT email_queue_id FROM message_campaign_recipients WHERE campaign_id=$1 AND email_queue_id IS NOT NULL",
    [crm.data.id],
  )).rows[0].email_queue_id;
  await sql("UPDATE email_queue SET status='processing',claim_token='synthetic',claimed_at=now() WHERE id=$1", [crmQueue]);
  check("CRM queue rechecks current record and approved content", await validateCrmEmailQueueItem(crmQueue), true);
  await sql("UPDATE leads SET email='changed@example.test' WHERE id=$1", [crmLeads[0]]);
  check("changed CRM email is denied", await validateCrmEmailQueueItem(crmQueue), false);
  await sql("UPDATE leads SET email=$2 WHERE id=$1", [crmLeads[0], recipientEmail]);
  await sql("UPDATE channel_accounts SET is_active=false WHERE id=$1", [sender]);
  check("disabled CRM email sender cannot deliver queued mail", await validateCrmEmailQueueItem(crmQueue), false);
  await sql("UPDATE channel_accounts SET is_active=true WHERE id=$1", [sender]);
  await sql("UPDATE email_queue SET status='unknown',delivery_error_code='SMTP_OUTCOME_UNKNOWN' WHERE id=$1", [crmQueue]);
  check("CRM queue receipt updates campaign accounting",
    (await sql("SELECT status,queued_count,failed_count FROM message_campaigns WHERE id=$1", [crm.data.id])).rows[0],
    { status: "failed", queued_count: 0, failed_count: 1 });
  const { once } = await import("node:events");
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as any).port}`;
  const sid = await createSession(
    {
      access_token: "synthetic",
      user: {
        id: actor.id,
        role: actor.role,
        isActive: true,
        language: "en",
        firstName: "SYNTHETIC",
        lastName: "HTTP",
        email: "synthetic@findandstudy.com",
      },
    },
    actor.id,
  );
  const startStaffSession = () => createSession(
    {
      access_token: "synthetic",
      user: {
        id: outsider.id,
        role: outsider.role,
        isActive: true,
        language: "en",
        firstName: "SYNTHETIC",
        lastName: "HTTP",
        email: "synthetic2@findandstudy.com",
      },
    },
    outsider.id,
  );
  const outsiderSid = await startStaffSession();
  const post = async (cookie?: string, csrf = true) => {
    const res = await originalFetch(
      origin + `/api/work-pipelines/${board}/email-campaigns`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cookie
            ? { cookie: `sid=${cookie}; csrf_token=synthetic_csrf` }
            : {}),
          ...(csrf ? { "x-csrf-token": "synthetic_csrf" } : {}),
        },
        body: JSON.stringify(input),
      },
    );
    await res.arrayBuffer();
    return res.status;
  };
  try {
    check("HTTP valid staff replay accepted", await post(sid), 201);
    check("HTTP anonymous caller denied", await post(), 403);
    check("HTTP CSRF protection retained", await post(sid, false), 403);
    check("HTTP other-board caller denied", await post(outsiderSid), 404);
    await pool.query("UPDATE users SET role='agent' WHERE id=$1", [
      outsider.id,
    ]);
    check("role change revokes the previous staff session", await post(outsiderSid), 401);
    const agentSid = await createSession({
      access_token: "synthetic",
      user: { id: outsider.id, role: "agent", isActive: true, language: "en",
        firstName: "Synthetic", lastName: "Agent", email: "agent@example.invalid" },
    }, outsider.id);
    check("HTTP agent role denied", await post(agentSid), 403);
    await pool.query("UPDATE users SET role='staff' WHERE id=$1", [
      outsider.id,
    ]);
    check("restoring the role does not revive the revoked session", await post(outsiderSid), 401);
    const restoredSid = await startStaffSession();
    const adminSid = await createSession({
      access_token: "synthetic", user: { ...superAdmin, isActive: true, language: "en", email: "synthetic3@findandstudy.com" },
    }, superAdmin.id);
    const request = (path: string, cookie: string, body?: unknown) => originalFetch(`${origin}/api/message-campaigns${path}`, {
      method: body ? "POST" : "GET",
      headers: { cookie: `sid=${cookie}; csrf_token=synthetic_csrf`, "x-csrf-token": "synthetic_csrf", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const expectedChannels = [
      { id: "whatsapp", label: "WhatsApp", form: "whatsapp-template", deliveryEnabled: false },
      { id: "email", label: "Email", form: "email-template", deliveryEnabled: false },
    ];
    for (const kind of ["lead", "student", "application", "agent"]) {
      const channelResponse = await request(`/channels/${kind}`, kind === "agent" ? adminSid : sid);
      check(`${kind} channel catalogue is private`, channelResponse.headers.get("cache-control"), "private, no-store");
      check(`${kind} catalogue offers WhatsApp and email without delivery`, await channelResponse.json(), { channels: expectedChannels });
    }
    check("staff agency channel catalogue is denied", (await request("/channels/agent", sid)).status, 403);
    check("unsupported audience is rejected", (await request("/channels/telegram", sid)).status, 400);
    const workChannels = (cookie: string) => originalFetch(`${origin}/api/work-pipelines/${board}/campaign-channels`, {
      headers: { cookie: `sid=${cookie}` },
    });
    check("pipeline member sees the same catalogue", await (await workChannels(sid)).json(), { channels: expectedChannels });
    check("pipeline catalogue is denied to a non-member", (await workChannels(restoredSid)).status, 404);
    const optionsResponse = await request("/email/options/agent", adminSid);
    check("manager email options endpoint works", optionsResponse.status, 200);
    check("email options return the verified account", (await optionsResponse.json()).accounts.some((account: { id: number }) => account.id === sender), true);
    check("staff agent email options are denied", (await request("/email/options/agent", sid)).status, 403);
    check("CRM email HTTP replay accepted", (await request("/email", sid, crmInput)).status, 201);
    check("CRM email HTTP denies out-of-scope audiences",
      (await request("/email", restoredSid, { ...crmInput, requestId: randomUUID() })).status, 404);

    const providerAccount = `synthetic-${randomUUID()}`;
    waSender = (await sql(
      "INSERT INTO channel_accounts(channel,display_name,provider,external_account_id) VALUES('whatsapp','SYNTHETIC WHATSAPP','zernio',$1) RETURNING id",
      [providerAccount],
    )).rows[0].id;
    waTemplate = (await sql(
      "INSERT INTO message_templates(name,content,channel,external_template_name,approval_status,language) VALUES('Synthetic','Hello','whatsapp','synthetic_contact','approved','en') RETURNING id",
    )).rows[0].id;
    __setZernioApiKeyOverrideForTests("synthetic-no-network");
    globalThis.fetch = (async (url, init) => {
      assert.equal(String(url), `https://zernio.com/api/v1/whatsapp/templates?accountId=${providerAccount}`);
      assert.equal(init?.method, "GET");
      return Response.json({ templates: [{ name: "synthetic_contact", status: "APPROVED", language: "en" }] });
    }) as typeof fetch;
    for (const [entityType, entityId] of [
      ["lead", crmLeads[0]], ["student", crmStudent], ["application", crmApplication], ["agent", crmAgent],
    ] as const) {
      const body = { entityType, entityIds: [entityId], requestId: randomUUID(), templateId: waTemplate, channelAccountId: waSender };
      const cookie = entityType === "agent" ? adminSid : sid;
      const queued = await request("", cookie, body);
      check(`${entityType} WhatsApp HTTP campaign accepted with mocked line approval`, queued.status, 201);
      const result = await queued.json();
      check(`${entityType} WhatsApp HTTP queues one recipient`, result.summary, { total: 1, queued: 1, skipped: 0 });
      const replay = await request("", cookie, body);
      check(`${entityType} WhatsApp HTTP replay uses one campaign`, (await replay.json()).data.id, result.data.id);
    }
    const [campaignActor] = (await sql(
      `SELECT id, role, is_active AS "isActive" FROM users WHERE id=$1`, [superAdmin.id],
    )).rows;
    await assert.rejects(() => sendCrmWhatsAppCampaignRecipient({
      actor: campaignActor, entityType: "agent", entityId: crmAgent, studentId: null,
      templateId: waTemplate, channelAccountId: waSender, expectedPhoneE164: "+12025550119",
      assertCampaignActive: async () => { assert.fail("Changed recipient must stop before delivery"); },
    }), { code: "recipient_phone_changed" });
    checks.push("changed agency phone cannot redirect a WhatsApp delivery");
    check("campaign setup performed no real provider requests", outbound, 0);
  } finally {
    __setZernioApiKeyOverrideForTests(null);
    await new Promise<void>((r) => server.close(() => r()));
    await (await import("../src/lib/feedBus")).feedBus.shutdown();
    await pool.query("DELETE FROM sessions WHERE user_id=ANY($1::int[])", [
      users,
    ]);
  }

  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: checks,
      providerDeliveries: 0,
      receiptSimulation: true,
    }),
  );
} finally {
  globalThis.fetch = originalFetch;
  await sql("DELETE FROM audit_logs WHERE user_id=ANY($1::int[])", [users]);
  await sql(
    "DELETE FROM message_campaigns WHERE created_by_id=ANY($1::int[])",
    [users],
  );
  await sql("DELETE FROM email_queue WHERE sender_account_id=$1", [sender]);
  if (waSender) await sql("DELETE FROM channel_accounts WHERE id=$1", [waSender]);
  if (waTemplate) await sql("DELETE FROM message_templates WHERE id=$1", [waTemplate]);
  if (crmStudent) await sql("DELETE FROM students WHERE id=$1", [crmStudent]);
  if (crmAgent) await sql("DELETE FROM agents WHERE id=$1", [crmAgent]);
  await sql("DELETE FROM leads WHERE id=ANY($1::int[])", [crmLeads]);
  await workTx(async (c, t) => {
    await c.query("DELETE FROM local_work_pipelines.cards WHERE tenant_id=$1", [
      t,
    ]);
    await c.query(
      "DELETE FROM local_work_pipelines.boards WHERE tenant_id=$1",
      [t],
    );
  });
  if (version) {
    await sql(
      "UPDATE message_template_email_versions SET status='retired' WHERE id=$1 AND status='approved'",
      [version],
    );
    await sql("UPDATE message_templates SET is_active=false WHERE id=$1", [
      template,
    ]);
    await sql("UPDATE users SET is_active=false WHERE id=ANY($1::int[])", [
      users,
    ]);
  } else {
    if (template)
      await sql("DELETE FROM message_templates WHERE id=$1", [template]);
    await sql("DELETE FROM users WHERE id=ANY($1::int[])", [users]);
  }
  if (sender) await sql("DELETE FROM channel_accounts WHERE id=$1", [sender]);
  await pool.end();
}
