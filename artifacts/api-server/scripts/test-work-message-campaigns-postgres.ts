import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
assert.equal(
  process.env.DATABASE_URL,
  "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local",
);
assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
assert.equal(process.env.NODE_ENV, "test");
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
  createWorkMessageCampaign,
  sendWorkCampaignRecipient,
  workCampaignInput,
  visibleWorkCampaignIds,
} = await import("../src/lib/workMessageCampaigns");
const { exportWorkRecords } = await import("../src/lib/workPipelineTransfer");
const originalFetch = globalThis.fetch;
let outbound = 0;
globalThis.fetch = (async () => {
  outbound++;
  throw new Error("External request forbidden");
}) as typeof fetch;
let approvalChecks = 0;
const verify = async () => {
  approvalChecks++;
  return {
    ok: true as const,
    template: {
      name: "synthetic",
      language: "en",
      status: "approved",
      category: "utility",
      components: [],
      bodyText: "Hi",
      variableCount: 0,
    },
  };
};
const checks: string[] = [];
const check = (name: string, value: unknown, expected: unknown) => {
  assert.deepEqual(value, expected, name);
  checks.push(name);
};
const denied = async (
  name: string,
  fn: () => Promise<unknown>,
  status?: number,
) => {
  await assert.rejects(
    fn,
    status ? (e: any) => e.status === status : undefined,
  );
  checks.push(name);
};
const users: number[] = [];
let template = 0,
  account = 0;
const boardId = randomUUID(),
  otherBoard = randomUUID(),
  stage = randomUUID(),
  stage2 = randomUUID(),
  ids = [randomUUID(), randomUUID(), randomUUID()],
  now = new Date().toISOString();
try {
  for (const role of ["admin", "staff", "staff"])
    users.push(
      (
        await pool.query(
          "INSERT INTO users(email,role,first_name) VALUES($1,$2,'SYNTHETIC WORK CAMPAIGN') RETURNING id",
          [randomUUID() + "@findandstudy.com", role],
        )
      ).rows[0].id,
    );
  const actor = { id: users[1], role: "staff" };
  const outsider = { id: users[2], role: "staff" };
  template = (
    await pool.query(
      "INSERT INTO message_templates(name,content,channel,external_template_name,approval_status) VALUES('SYNTHETIC WORK','Hi','whatsapp','synthetic_work','approved') RETURNING id",
    )
  ).rows[0].id;
  account = (
    await pool.query(
      "INSERT INTO channel_accounts(channel,display_name,provider,external_account_id) VALUES('whatsapp','SYNTHETIC WORK','zernio','synthetic-no-provider') RETURNING id",
    )
  ).rows[0].id;
  await workTx(async (c, t) => {
    for (const id of [boardId, otherBoard])
      await c.query(
        "INSERT INTO local_work_pipelines.boards(tenant_id,id,document) VALUES($1,$2,$3)",
        [
          t,
          id,
          {
            id,
            name: "SYNTHETIC",
            createdBy: users[0],
            memberIds: id === boardId ? [actor.id] : [],
            stages: [
              { id: stage, name: "New", color: "#111111", result: "open" },
              { id: stage2, name: "Other", color: "#222222", result: "open" },
            ],
            sources: [],
            archived: false,
            history: [],
            createdAt: now,
            updatedAt: now,
          },
        ],
      );
    for (const [i, id] of ids.entries())
      await c.query(
        "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
        [
          t,
          boardId,
          id,
          {
            ...workCardInput.parse({
              title: "SYNTHETIC " + i,
              stageId: i === 2 ? stage2 : stage,
              phone: i === 2 ? "" : "+12025550123",
              contactName: "SYNTHETIC RECIPIENT",
            }),
            id,
            createdAt: now,
            updatedAt: now,
            notes: [],
            history: [],
          },
        ],
      );
  });
  const input = {
    requestId: randomUUID(),
    cards: ids.map((id) => ({ id, revision: 1 })),
    templateId: template,
    channelAccountId: account,
  };
  check(
    "200-record hard limit",
    workCampaignInput.safeParse({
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
    workCampaignInput.safeParse({
      ...input,
      cards: [
        { id: ids[0], revision: 1 },
        { id: ids[0].toUpperCase(), revision: 1 },
      ],
    }).success,
    false,
  );
  await denied(
    "outsider blocked before provider check",
    () => createWorkMessageCampaign(outsider, boardId, input, verify),
    404,
  );
  check("no provider preflight for outsider", approvalChecks, 0);
  await denied(
    "cross-board records denied",
    () => createWorkMessageCampaign(actor, otherBoard, input, verify),
    404,
  );
  await denied(
    "stale selection denied",
    () =>
      createWorkMessageCampaign(
        actor,
        boardId,
        { ...input, cards: [{ id: ids[0], revision: 9 }] },
        verify,
      ),
    409,
  );
  const [one, two] = await Promise.all([
    createWorkMessageCampaign(actor, boardId, input, verify),
    createWorkMessageCampaign(actor, boardId, input, verify),
  ]);
  check(
    "concurrent exact retry returns one campaign",
    one.data.id,
    two.data.id,
  );
  check("dedup and missing number skip", one.summary, {
    total: 3,
    queued: 1,
    skipped: 2,
  });
  const rows = (
    await pool.query(
      "SELECT * FROM message_campaign_recipients WHERE campaign_id=$1 ORDER BY entity_id",
      [one.data.id],
    )
  ).rows;
  check("one durable record per selected card", rows.length, 3);
  check(
    "UUID preserved without CRM conversion",
    rows[0].source_snapshot.cardId,
    ids[0],
  );
  check(
    "no false lead relation",
    rows.every(
      (r) =>
        r.lead_id === null &&
        r.student_id === null &&
        r.application_id === null,
    ),
    true,
  );
  check(
    "one transactional campaign audit",
    (
      await pool.query(
        "SELECT count(*)::int n FROM audit_logs WHERE resource='message_campaign' AND resource_id=$1 AND user_id=$2",
        [one.data.id, actor.id],
      )
    ).rows[0].n,
    1,
  );
  await denied(
    "request key cannot change audience",
    () =>
      createWorkMessageCampaign(
        actor,
        boardId,
        { ...input, cards: [{ id: ids[0], revision: 1 }] },
        verify,
      ),
    409,
  );
  const r = rows[0],
    sendInput = {
      actor: actor as any,
      recipientId: r.id,
      templateId: template,
      channelAccountId: account,
      phone: r.phone_e164,
      snapshot: r.source_snapshot,
      createdAt: new Date(),
    };
  let accepted = 0;
  const simulate = async (p: any) => {
    await p.beforeSend();
    accepted++;
    return {
      channelAccountId: account,
      conversationId: 1,
      messageId: 1,
      renderedContent: "Hi",
      externalMessageId: null,
      providerBroadcastId: null,
      variables: {},
      simulated: true,
    } as any;
  };
  await denied(
    "expired manual campaign never sends",
    () =>
      sendWorkCampaignRecipient(
        { ...sendInput, createdAt: new Date(Date.now() - 2 * 86400000) },
        simulate,
      ),
    409,
  );
  await sendWorkCampaignRecipient(sendInput, simulate);
  check("valid current scope reaches isolated adapter", accepted, 1);
  await denied(
    "tampered tenant blocked at execution",
    () =>
      sendWorkCampaignRecipient(
        {
          ...sendInput,
          snapshot: { ...r.source_snapshot, tenantId: randomUUID() },
        },
        simulate,
      ),
    409,
  );
  await denied(
    "tampered scope shape blocked",
    () =>
      sendWorkCampaignRecipient(
        { ...sendInput, snapshot: { ...r.source_snapshot, extra: true } },
        simulate,
      ),
    409,
  );
  await denied(
    "frozen phone enforced",
    () =>
      sendWorkCampaignRecipient(
        { ...sendInput, phone: "+12025550124" },
        simulate,
      ),
    409,
  );
  await workTx(async (c, t) => {
    await c.query(
      "UPDATE local_work_pipelines.boards SET document=jsonb_set(document,'{memberIds}','[]') WHERE tenant_id=$1 AND id=$2",
      [t, boardId],
    );
  });
  check(
    "revoked board hidden from campaign history",
    [
      ...(await visibleWorkCampaignIds(actor, [
        {
          id: one.data.id,
          sourceEntityType: "work",
          metadata: { tenantId: tenant, boardId },
        },
      ])),
    ],
    [],
  );
  await denied(
    "membership revocation stops queued send",
    () => sendWorkCampaignRecipient(sendInput, simulate),
    409,
  );
  await workTx(async (c, t) => {
    await c.query(
      "UPDATE local_work_pipelines.boards SET document=jsonb_set(document,'{memberIds}',$3) WHERE tenant_id=$1 AND id=$2",
      [t, boardId, JSON.stringify([actor.id])],
    );
  });
  await pool.query("UPDATE users SET is_active=false WHERE id=$1", [actor.id]);
  await denied(
    "inactive creator stops delivery",
    () => sendWorkCampaignRecipient(sendInput, simulate),
    409,
  );
  await pool.query("UPDATE users SET is_active=true WHERE id=$1", [actor.id]);
  await denied(
    "pre-send revalidation blocks a race",
    () =>
      sendWorkCampaignRecipient(sendInput, async (p: any) => {
        await workTx((c, t) =>
          c.query(
            "UPDATE local_work_pipelines.cards SET revision=revision+1 WHERE tenant_id=$1 AND id=$2",
            [t, ids[0]],
          ),
        );
        await p.beforeSend();
        throw new Error("must not deliver");
      }),
    409,
  );
  check("stale revision does not reach transport", accepted, 1);
  const exported = await exportWorkRecords(actor, boardId, {
    stage: [stage, stage2].join(","),
    assignee: "none",
  });
  check("multi-select export includes both stages", exported.rows.length, 3);
  const filtered = await exportWorkRecords(actor, boardId, {
    stage: stage2,
    assignee: "none",
  });
  check("single stage export unchanged", filtered.rows.length, 1);
  await denied(
    "unapproved provider template fails closed",
    () =>
      createWorkMessageCampaign(
        actor,
        boardId,
        {
          ...input,
          requestId: randomUUID(),
          cards: [{ id: ids[1], revision: 1 }],
        },
        async () => ({
          ok: false as const,
          reason: "provider_unavailable" as const,
        }),
      ),
    409,
  );
  // Real HTTP boundary: no provider calls or business creation for invalid callers.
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
  const outsiderSid = await createSession(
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
  const post = async (cookie?: string, csrf = true) => {
    const res = await originalFetch(
      origin + `/api/work-pipelines/${boardId}/message-campaigns`,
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
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await (await import("../src/lib/feedBus")).feedBus.shutdown();
    await pool.query("DELETE FROM sessions WHERE user_id=ANY($1::int[])", [
      users,
    ]);
  }
  check("no external network requests", outbound, 0);
  check(
    "campaign count unchanged by rejected attempts",
    (
      await pool.query(
        "SELECT count(*)::int n FROM message_campaigns WHERE created_by_id=$1",
        [actor.id],
      )
    ).rows[0].n,
    1,
  );
  // Injected audit failure must roll back campaign and recipients together.
  const auditGuard = "synthetic_work_" + randomUUID().replaceAll("-", "");
  await pool.query(
    `CREATE FUNCTION ${auditGuard}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.user_id=${actor.id} AND NEW.action='message_campaign.create' THEN RAISE EXCEPTION 'synthetic audit rejection'; END IF; RETURN NEW; END $$`,
  );
  await pool.query(
    `CREATE TRIGGER ${auditGuard} BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION ${auditGuard}()`,
  );
  try {
    await denied("audit failure rolls back whole campaign", () =>
      createWorkMessageCampaign(
        actor,
        boardId,
        {
          ...input,
          requestId: randomUUID(),
          cards: [{ id: ids[1], revision: 1 }],
        },
        verify,
      ),
    );
  } finally {
    await pool.query(`DROP TRIGGER ${auditGuard} ON audit_logs`);
    await pool.query(`DROP FUNCTION ${auditGuard}()`);
  }
  check(
    "no partial campaign after audit failure",
    (
      await pool.query(
        "SELECT count(*)::int n FROM message_campaigns WHERE created_by_id=$1",
        [actor.id],
      )
    ).rows[0].n,
    1,
  );
  const extra = Array.from({ length: 197 }, () => randomUUID());
  await workTx(async (c, t) => {
    for (const id of extra)
      await c.query(
        "INSERT INTO local_work_pipelines.cards(tenant_id,board_id,id,document) VALUES($1,$2,$3,$4)",
        [
          t,
          boardId,
          id,
          {
            ...workCardInput.parse({
              title: "SYNTHETIC LIMIT",
              stageId: stage,
            }),
            id,
            createdAt: now,
            updatedAt: now,
            history: [],
            notes: [],
          },
        ],
      );
  });
  const allCards = [
    ...ids.map((id, i) => ({ id, revision: i === 0 ? 2 : 1 })),
    ...extra.map((id) => ({ id, revision: 1 })),
  ];
  const started = performance.now();
  const largest = await createWorkMessageCampaign(
    actor,
    boardId,
    { ...input, requestId: randomUUID(), cards: allCards },
    verify,
  );
  const elapsedMs = Math.round(performance.now() - started);
  check("maximum supported audience is complete", largest.summary.total, 200);
  check("local maximum audience under five seconds", elapsedMs < 5000, true);
  console.log(JSON.stringify({ maxAudienceElapsedMs: elapsedMs }));
  console.log(
    JSON.stringify({
      checks: checks.length,
      passed: checks,
      outboundRequests: outbound,
    }),
  );
} finally {
  await pool.query("DELETE FROM audit_logs WHERE user_id=ANY($1::int[])", [
    users,
  ]);
  await pool.query(
    "DELETE FROM message_campaigns WHERE created_by_id=ANY($1::int[])",
    [users],
  );
  await workTx(async (c, t) => {
    await c.query("DELETE FROM local_work_pipelines.cards WHERE tenant_id=$1", [
      t,
    ]);
    await c.query(
      "DELETE FROM local_work_pipelines.boards WHERE tenant_id=$1",
      [t],
    );
  });
  if (template)
    await pool.query("DELETE FROM message_templates WHERE id=$1", [template]);
  if (account)
    await pool.query("DELETE FROM channel_accounts WHERE id=$1", [account]);
  await pool.query("DELETE FROM users WHERE id=ANY($1::int[])", [users]);
  await pool.end();
}
