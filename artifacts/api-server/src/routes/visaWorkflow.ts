import type { PoolClient } from "pg";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod/v4";
import { createHash } from "node:crypto";
import {
  visaStageRule,
  visaStageScope,
  visaStageBindingKey,
  visaTestIdentity,
  VISA_TEST_NOTICE,
  publishedVisaVersion,
  visaWorkflowLabels,
  type VisaWorkflowActor,
  type VisaCase,
} from "@workspace/api-zod";
import { requireAuth } from "../lib/auth";
import { getSession, getSessionId } from "../lib/replitAuth";
import {
  visaPreparationScope,
  visaTransaction,
  readVisaCatalog,
} from "../lib/visaPreparation/store";
import {
  readVisaWorkflow,
  writeVisaWorkflow,
} from "../lib/visaPreparation/workflowStore";
import { VisaPreparationError } from "../lib/visaPreparation/catalog";
import {
  activateVisaCase,
  resolveVisaPreparationRoute,
  bindVisaPreparationRoute,
  assessVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  createVisaReport,
  currentVisaRules,
  revokeVisaCase,
  setVisaStageRules,
  submitVisaCase,
  visaCaseAccess,
  visaHash,
  visaReportCurrent,
} from "../lib/visaPreparation/workflow";
import { visaApplicationFixture } from "../lib/visaPreparation/testFixture";
import { configurePipelineNotice } from "../lib/notifications/pipelineNoticeConfiguration";
import {
  visaInvitationDecision,
  recordVisaMockDelivery,
} from "../lib/visaPreparation/mockDelivery";

const router: IRouter = Router(),
  base = "/visa-preparation/workflow";
const managers = ["super_admin", "admin", "manager"];
const expected = z.number().int().min(0).max(0x7fffffff);
const code = visaTestIdentity;
const actor = (req: Request): VisaWorkflowActor => ({
  id: req.user!.id,
  role: req.user!.role,
  synthetic: /^test[-+][^@]+@example\.invalid$/i.test(req.user!.email ?? ""),
});
const manager = (req: Request) => {
  if (!managers.includes(req.user!.role))
    throw new VisaPreparationError(403, "forbidden");
};
function handler(run: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await run(req, res);
    } catch (error) {
      if (error instanceof VisaPreparationError)
        res.status(error.status).json({ error: error.code });
      else if (error instanceof z.ZodError)
        res.status(400).json({ error: "invalid_input" });
      else {
        console.error(
          "[VISA_WORKFLOW] request failed",
          error instanceof Error ? error.name : "unknown",
        );
        res.status(503).json({ error: "not_available" });
      }
    }
  };
}
router.use(
  base,
  (_req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    if (!visaPreparationScope(process.env)) {
      res.status(404).json({ error: "not_available" });
      return;
    }
    next();
  },
  requireAuth,
  async (req, res, next) => {
    const sid = getSessionId(req);
    const session = !req.apiTokenAuth && sid ? await getSession(sid) : null;
    if (
      !session ||
      session.originalSid ||
      session.user.id !== req.user?.id ||
      !req.user.isActive ||
      !req.user.emailVerified
    ) {
      res.status(403).json({ error: "forbidden" });
      return;
    }
    next();
  },
);

router.get(
  base,
  handler(async (req, res) => {
    const result = await visaTransaction(async (client, tenant) => {
      const { revision, document: state } = await readVisaWorkflow(
        client,
        tenant,
      );
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const who = actor(req),
        isManager = managers.includes(who.role);
      const cases = Object.fromEntries(
        Object.entries(state.cases)
          .filter(([, item]) => {
            try {
              visaCaseAccess(item, who, "read");
              return true;
            } catch {
              return false;
            }
          })
          .map(([key, stored]) => {
            const item = stored.routeCode
              ? stored
              : {
                  ...stored,
                  routeCode: resolveVisaPreparationRoute(
                    catalog,
                    stored.application,
                  ),
                };
            const today = new Date().toISOString().slice(0, 10);
            let checklist: unknown[] = [],
              sourceBlocked = false;
            try {
              checklist = currentVisaRules(
                catalog,
                item,
                today,
              ).route.data.requirements.map((row) => ({
                ...row,
                state:
                  item.documents
                    .filter((doc) => doc.requirementCode === row.code)
                    .at(-1)?.status ??
                  (row.requirement === "optional"
                    ? "optional"
                    : row.requirement === "conditional"
                      ? "unresolved"
                      : "missing"),
                critical: row.requirement !== "optional",
              }));
            } catch {
              sourceBlocked = true;
            }
            return [
              key,
              {
                ...item,
                checklist,
                sourceBlocked,
                reports: item.reports.map((report) => ({
                  ...report,
                  current: visaReportCurrent(catalog, item, report, today),
                })),
              },
            ];
          }),
      );
      return {
        revision,
        state: {
          ...state,
          cases,
          ...(!isManager ? { rules: [], invitations: {} } : {}),
        },
        deliveryMode: "test_only",
        realDelivery: false,
      };
    });
    res.json(result);
  }),
);

async function visaStageAvailable(
  client: PoolClient,
  tenant: string,
  scope: {
    entityType?: "lead" | "student" | "application" | "work";
    boardId?: string;
    stageKey: string;
  },
) {
  const kind = scope.entityType ?? "application";
  if (kind !== "work")
    return Boolean(
      (
        await client.query(
          "SELECT 1 FROM pipeline_stages WHERE entity_type=$1 AND key=$2",
          [kind, scope.stageKey],
        )
      ).rowCount,
    );
  await client.query("SELECT set_config('app.work_pipeline_tenant',$1,true)", [
    tenant,
  ]);
  const result = await client.query(
    "SELECT document FROM local_work_pipelines.boards WHERE tenant_id=$1 AND id=$2",
    [tenant, scope.boardId],
  );
  const board = result.rows[0]?.document;
  return Boolean(
    board &&
    !board.archived &&
    board.stages?.some((stage: { id: string }) => stage.id === scope.stageKey),
  );
}

router.put(
  base + "/rules",
  handler(async (req, res) => {
    manager(req);
    const input = z
      .object({ revision: expected, rules: z.array(visaStageRule).max(100) })
      .parse(req.body);
    const revision = await visaTransaction(async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      // Existing central template/sender IDs only. No new editor, provider, secret
      // resolution or sending is invoked from this module.
      for (const rule of input.rules) {
        const kind = rule.entityType ?? "application";
        if (rule.enabled && !(await visaStageAvailable(client, tenant, rule)))
          throw new VisaPreparationError(422, "unknown_stage");
        for (const channel of rule.enabled ? rule.channels : []) {
          try {
            await configurePipelineNotice(
              req,
              kind,
              channel.channel,
              {
                enabled: true,
                policyVersion: 2,
                recipientType: "auto",
                originTypes: ["direct", "agent", "sub_agent"],
                ...(channel.channel === "email"
                  ? {
                      templateVersionId: channel.templateId,
                      senderAccountId: channel.senderId,
                    }
                  : {
                      templateId: channel.templateId,
                      channelAccountId: channel.senderId,
                    }),
              },
              null,
              client,
            );
          } catch {
            throw new VisaPreparationError(422, "unverified_channel");
          }
        }
      }
      return setVisaStageRules(
        current.document,
        input.rules,
        actor(req),
        new Date().toISOString(),
      )
        ? writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            "rules",
          )
        : current.revision;
    });
    res.json({ revision });
  }),
);

router.post(
  base + "/activate-test",
  handler(async (req, res) => {
    manager(req);
    const input = z
      .object({
        ...visaStageScope.shape,
        revision: expected,
        index: z.number().int().min(1).max(10),
        stageKey: z.string().min(1).max(100),
        agency: z.boolean().default(false),
        manual: z.boolean().default(false),
      })
      .parse(req.body);
    visaStageScope.parse(input);
    const result = await visaTransaction(async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      const { document: catalog } = await readVisaCatalog(client, tenant),
        before = visaHash(current.document);
      if (!(await visaStageAvailable(client, tenant, input)))
        throw new VisaPreparationError(422, "unknown_stage");
      const application = visaApplicationFixture(
        input.index,
        input.stageKey,
        input.agency,
      );
      if (input.entityType)
        application.trigger = {
          entityType: input.entityType,
          ...(input.boardId ? { boardId: input.boardId } : {}),
        };
      const item = activateVisaCase(
        current.document,
        catalog,
        application,
        actor(req),
        new Date().toISOString(),
        input.manual,
      );
      const revision =
        before === visaHash(current.document)
          ? current.revision
          : await writeVisaWorkflow(
              client,
              tenant,
              current.revision,
              current.document,
              req.user!.id,
              "activation",
            );
      return { revision, caseCode: item.application.code };
    });
    res.json(result);
  }),
);

const command = z.object({
  revision: expected,
  caseCode: code,
  action: z.enum([
    "consent",
    "submit",
    "document",
    "preliminary",
    "completed",
    "revoke",
  ]),
  requirementCode: code.optional(),
  status: z
    .enum(["verified", "unreadable", "expired", "conflicting", "unverified"])
    .optional(),
  origin: z.enum(["existing", "new"]).optional(),
  notice: z.literal(VISA_TEST_NOTICE).optional(),
});
async function applyCommand(req: Request, res: Response, simulation: boolean) {
  const input = command.parse(req.body);
  if (simulation) manager(req);
  const result = await visaTransaction(async (client, tenant) => {
    const current = await readVisaWorkflow(client, tenant);
    if (current.revision !== input.revision)
      throw new VisaPreparationError(409, "stale_revision");
    const item = current.document.cases[input.caseCode];
    if (!item) throw new VisaPreparationError(404, "not_found");
    const { document: catalog } = await readVisaCatalog(client, tenant);
    const now = new Date().toISOString();
    const who = simulation
      ? {
          id: item.application.studentActorId,
          role: "student",
          synthetic: true,
        }
      : actor(req);
    // Simulation is explicitly an admin-operated TEST case, never a real
    // student's consent. The transaction receipt retains the actual operator.
    const before = visaHash(current.document);
    let report;
    if (input.action !== "revoke") {
      visaCaseAccess(
        item,
        who,
        input.action === "consent"
          ? "consent"
          : input.action === "submit"
            ? "submit"
            : input.action === "document"
              ? "document"
              : "report",
      );
      bindVisaPreparationRoute(catalog, item, who, now);
    }
    if (input.action === "consent")
      consentVisaCase(catalog, item, who, input.notice, now);
    else if (input.action === "submit") {
      submitVisaCase(catalog, item, who, now);
      const assessment = assessVisaCase(catalog, item, now);
      report = createVisaReport(
        catalog,
        item,
        who,
        assessment.complete ? "completed" : "preliminary",
        now,
      );
    } else if (input.action === "document") {
      if (!input.requirementCode || !input.status || !input.origin)
        throw new VisaPreparationError(400, "invalid_input");
      attachVisaTestDocument(
        catalog,
        item,
        who,
        input.requirementCode,
        input.status,
        input.origin,
        now,
      );
    } else if (input.action === "revoke") {
      manager(req);
      revokeVisaCase(item, actor(req), now);
    } else report = createVisaReport(catalog, item, who, input.action, now);
    const operation = {
      consent: "consent",
      submit: "submission",
      document: "document",
      preliminary: "report",
      completed: "report",
      revoke: "revocation",
    }[input.action];
    const revision =
      before === visaHash(current.document)
        ? current.revision
        : await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            operation,
          );
    return { revision, ...(report ? { reportId: report.id } : {}) };
  });
  res.json(result);
}
router.post(
  base + "/command",
  handler((req, res) => applyCommand(req, res, false)),
);
router.post(
  base + "/simulate-student",
  handler((req, res) => applyCommand(req, res, true)),
);

router.post(
  base + "/mock-delivery",
  handler(async (req, res) => {
    manager(req);
    const input = z.object({ revision: expected }).parse(req.body);
    const result = await visaTransaction(async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const now = new Date().toISOString();
      let changed = false,
        processed = 0;
      for (const invitation of Object.values(current.document.invitations)
        .filter((row) => row.status === "recorded")
        .slice(0, 20)) {
        let decision = visaInvitationDecision(
          current.document,
          catalog,
          invitation,
          now,
        );
        if (
          decision === "ready" &&
          !(await visaStageAvailable(client, tenant, invitation))
        )
          decision = "stage_unavailable";
        if (decision === "ready") {
          try {
            await configurePipelineNotice(
              req,
              invitation.entityType ?? "application",
              invitation.channel,
              {
                enabled: true,
                policyVersion: 2,
                recipientType: "auto",
                originTypes: ["direct", "agent", "sub_agent"],
                ...(invitation.channel === "email"
                  ? {
                      templateVersionId: invitation.templateId,
                      senderAccountId: invitation.senderId,
                    }
                  : {
                      templateId: invitation.templateId,
                      channelAccountId: invitation.senderId,
                    }),
              },
              null,
              client,
            );
          } catch {
            decision = "channel_unavailable";
          }
        }
        if (recordVisaMockDelivery(invitation, decision, now)) {
          changed = true;
          processed++;
        }
      }
      const revision = changed
        ? await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            "mock_delivery",
          )
        : current.revision;
      return {
        revision,
        processed,
        deliveryMode: "test_only",
        realDelivery: false,
      };
    });
    res.json(result);
  }),
);

router.post(
  base + "/help-test",
  handler(async (req, res) => {
    const input = z
      .object({
        revision: expected,
        caseCode: code,
        requirementCode: code,
        locale: z.string(),
        idempotencyKey: z.uuid(),
      })
      .parse(req.body);
    const mode = process.env.VISA_PREPARATION_AI_MODE ?? "simulation";
    if (!["simulation", "synthetic_provider"].includes(mode))
      throw new VisaPreparationError(503, "invalid_ai_mode");
    const { visaHelpPayload, parseVisaExplanation, simulateVisaExplanation } =
      await import("../lib/visaPreparation/explainer");
    const claim = await visaTransaction(async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant),
        item = current.document.cases[input.caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(item, actor(req), "read");
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const now = new Date().toISOString();
      const payload = visaHelpPayload(
        catalog,
        item,
        input.requirementCode,
        input.locale,
        now,
      );
      const attempts = (item.helpAttempts ??= []);
      const existing = attempts.find((row) => row.id === input.idempotencyKey);
      if (existing) {
        if (
          existing.inputHash !== payload.inputHash ||
          existing.requirementCode !== input.requirementCode ||
          existing.locale !== input.locale
        )
          throw new VisaPreparationError(409, "idempotency_conflict");
        if (
          existing.status === "pending" &&
          Date.parse(now) - Date.parse(existing.createdAt) > 60000
        ) {
          existing.status = "failed";
          await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            "ai_help",
          );
        }
        return { existing, payload };
      }
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      if (
        attempts.length >= 20 ||
        attempts.filter(
          (row) => row.createdAt.slice(0, 10) === now.slice(0, 10),
        ).length >= 5
      )
        throw new VisaPreparationError(429, "ai_help_limit");
      attempts.push({
        id: input.idempotencyKey,
        requirementCode: input.requirementCode,
        locale: input.locale,
        inputHash: payload.inputHash,
        createdAt: now,
        status: "pending",
        mode: mode as "simulation" | "synthetic_provider",
      });
      await writeVisaWorkflow(
        client,
        tenant,
        current.revision,
        current.document,
        req.user!.id,
        "ai_help",
      );
      return { payload };
    });
    if (claim.existing) {
      res
        .status(claim.existing.status === "pending" ? 202 : 200)
        .json({ attempt: claim.existing });
      return;
    }
    let explanation: ReturnType<typeof simulateVisaExplanation> | undefined;
    try {
      if (mode === "simulation")
        explanation = simulateVisaExplanation(claim.payload);
      else {
        const { resolveWebsiteAiIntegration } =
          await import("../lib/websiteAiIntegration");
        const config = await resolveWebsiteAiIntegration();
        if (!config) throw new VisaPreparationError(503, "ai_unavailable");
        const { AiContentService } = await import("../lib/aiService");
        explanation = parseVisaExplanation(
          await new AiContentService(config).explainVisaTestRequirement(
            claim.payload,
          ),
          claim.payload,
        );
      }
    } catch {
      explanation = undefined;
    }
    const sid = getSessionId(req),
      session = sid ? await getSession(sid) : null;
    if (
      !session ||
      session.originalSid ||
      session.user.id !== req.user!.id ||
      session.user.role !== req.user!.role ||
      !session.user.isActive
    )
      throw new VisaPreparationError(403, "forbidden");
    const result = await visaTransaction(async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant),
        item = current.document.cases[input.caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(item, actor(req), "read");
      const attempt = item.helpAttempts?.find(
        (row) => row.id === input.idempotencyKey,
      );
      if (!attempt) throw new VisaPreparationError(409, "stale_revision");
      const { document: catalog } = await readVisaCatalog(client, tenant);
      let fresh = false;
      try {
        fresh =
          visaHelpPayload(
            catalog,
            item,
            input.requirementCode,
            input.locale,
            new Date().toISOString(),
          ).inputHash === claim.payload.inputHash;
      } catch {
        /* Changed consent/source/evidence is never overwritten. */
      }
      if (!fresh) attempt.status = "cancelled";
      else if (!explanation) attempt.status = "failed";
      else {
        attempt.status = "completed";
        Object.assign(attempt, explanation, {
          sourceUrl: claim.payload.source.url,
        });
      }
      await writeVisaWorkflow(
        client,
        tenant,
        current.revision,
        current.document,
        req.user!.id,
        "ai_help",
      );
      return attempt;
    });
    res
      .status(
        result.status === "completed"
          ? 200
          : result.status === "cancelled"
            ? 409
            : 503,
      )
      .json({
        attempt: result,
        error: result.status === "completed" ? undefined : "ai_unavailable",
      });
  }),
);

router.get(
  base + "/reports/:caseCode/:reportId.pdf",
  handler(async (req, res) => {
    const caseCode = code.parse(req.params.caseCode),
      reportId = z.uuid().parse(req.params.reportId);
    const locale =
      req.query.locale === undefined
        ? "en"
        : z.string().parse(req.query.locale);
    if (!visaWorkflowLabels[locale])
      throw new VisaPreparationError(400, "unsupported_language");
    const digest = (bytes: Uint8Array) =>
      createHash("sha256").update(bytes).digest("hex");
    const load = async () =>
      visaTransaction(async (client, tenant) => {
        const { document } = await readVisaWorkflow(client, tenant),
          item = document.cases[caseCode];
        if (!item) throw new VisaPreparationError(404, "not_found");
        visaCaseAccess(item, actor(req), "report");
        const report = item.reports.find((row) => row.id === reportId);
        if (!report) throw new VisaPreparationError(404, "not_found");
        const { rows } = await client.query<{
          bytes: Buffer;
          sha256: string;
          snapshot_hash: string;
        }>(
          "SELECT bytes,sha256,snapshot_hash FROM visa_preparation.report_artifacts WHERE tenant_id=$1 AND case_code=$2 AND report_id=$3 AND locale=$4",
          [tenant, caseCode, reportId, locale],
        );
        return { report, artifact: rows[0] };
      });
    let stored = await load();
    if (!stored.artifact) {
      const { renderVisaReportPdf } =
        await import("../lib/visaPreparation/reportPdf");
      const pdf = await renderVisaReportPdf(stored.report, locale);
      // Rendering occurs outside the DB transaction. Recheck current session and
      // ownership before committing or returning any immutable artifact.
      const sid = getSessionId(req),
        session = sid ? await getSession(sid) : null;
      if (
        !session ||
        session.originalSid ||
        session.user.id !== req.user!.id ||
        session.user.role !== req.user!.role ||
        !session.user.isActive
      )
        throw new VisaPreparationError(403, "forbidden");
      const frozen = stored.report.snapshotHash;
      await visaTransaction(async (client, tenant) => {
        const { document } = await readVisaWorkflow(client, tenant),
          item = document.cases[caseCode];
        if (!item) throw new VisaPreparationError(404, "not_found");
        visaCaseAccess(item, actor(req), "report");
        const report = item.reports.find((row) => row.id === reportId);
        if (!report || report.snapshotHash !== frozen)
          throw new VisaPreparationError(409, "report_integrity");
        await client.query(
          "INSERT INTO visa_preparation.report_artifacts(tenant_id,case_code,report_id,locale,snapshot_hash,sha256,bytes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
          [
            tenant,
            caseCode,
            reportId,
            locale,
            frozen,
            digest(pdf),
            Buffer.from(pdf),
            req.user!.id,
          ],
        );
      });
      stored = await load();
    }
    const artifact = stored.artifact;
    if (
      !artifact ||
      artifact.snapshot_hash !== stored.report.snapshotHash ||
      digest(artifact.bytes) !== artifact.sha256
    )
      throw new VisaPreparationError(409, "report_integrity");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    res
      .attachment(`TEST-VISA-${reportId}-${locale}.pdf`)
      .type("pdf")
      .send(artifact.bytes);
  }),
);

router.get(
  base + "/reports/:caseCode/:reportId/status",
  handler(async (req, res) => {
    const caseCode = code.parse(req.params.caseCode),
      reportId = z.uuid().parse(req.params.reportId);
    const status = await visaTransaction(async (client, tenant) => {
      const { document } = await readVisaWorkflow(client, tenant),
        { document: catalog } = await readVisaCatalog(client, tenant),
        item = document.cases[caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(item, actor(req), "read");
      const report = item.reports.find((row) => row.id === reportId);
      if (!report) throw new VisaPreparationError(404, "not_found");
      return {
        reference: report.reference,
        version: report.version,
        createdAt: report.createdAt,
        current: visaReportCurrent(
          catalog,
          item,
          report,
          new Date().toISOString().slice(0, 10),
        ),
      };
    });
    res.json(status);
  }),
);

export default router;
