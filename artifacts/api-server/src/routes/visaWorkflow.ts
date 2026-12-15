import { crmAction } from "../lib/auth";
import type { PoolClient } from "pg";
import { resolveVisaReportBranding } from "../lib/visaPreparation/reportBranding";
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
  visaEditableData,
  visaWorkflowLabels,
  visaRequirementTopic,
  type VisaWorkflowActor,
  type VisaCase,
} from "@workspace/api-zod";
import { requireAuth } from "../lib/auth";
import { getSession, getSessionId } from "../lib/replitAuth";
import {
  visaPreparationScope,
  readVisaCatalog,
} from "../lib/visaPreparation/store";
import {
  readVisaWorkflow,
  writeVisaWorkflow,
} from "../lib/visaPreparation/workflowStore";
import { VisaPreparationError } from "../lib/visaPreparation/catalog";
import {
  activateVisaCase,
  registerVisaApplication,
  resolveVisaPreparationRoute,
  bindVisaPreparationRoute,
  assessVisaCase,
  attachVisaTestDocument,
  consentVisaCase,
  withdrawVisaConsent,
  createVisaReport,
  currentVisaRules,
  revokeVisaCase,
  setVisaStageRules,
  submitVisaCase,
  visaCaseAccess,
  visaHash,
  visaReportCurrent,
} from "../lib/visaPreparation/workflow";
import { visaRequestTransaction, managerApplicationInScope, requestVisaActor,
  visaCaseInScope, requireVisaCaseScope, pendingVisaHelp, VISA_HELP_TTL_MS } from "../lib/visaPreparation/requestAuthority";
import { reconcileVisaApplication } from "../lib/visaPreparation/lifecycle";
import {
  availableVisaStageContexts,
  readVisaStageContext,
} from "../lib/visaPreparation/stageContext";
import { visaDocumentBytes } from "../lib/visaPreparation/documentEvidence";
import { VISA_DOCUMENT_REVIEW_POLICY, runVisaDocumentReview, validateReviewDocuments, visaReviewEnabled } from "../lib/visaPreparation/documentReview";
import {
  beginVisaEvaluation,
  completeVisaEvaluation,
  runVisaKnownAnswers,
} from "../lib/visaPreparation/evaluation";
import { visaApplicationFixture } from "../lib/visaPreparation/testFixture";
import {
  readSyntheticApplication,
  readFinalDocument,
  bridgeApplication,
  validateApplicationBinding,
} from "../lib/visaPreparation/applicationBridge";
import { countryMatches } from "../lib/websiteCatalogFilters";
import { readVisaCatalogDestinations } from "../lib/visaPreparation/destinations";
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
function requireVisaOwner(req: Request) {
  if (req.user?.role !== "super_admin" || req.impersonatedSession)
    throw new VisaPreparationError(403, "forbidden");
}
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
  base + "/access",
  crmAction("applications.view"),
  handler(async (req, res) => {
    const enabled = await visaRequestTransaction(req, async (client, tenant) => {
      const { document } = await readVisaWorkflow(client, tenant);
      for (const item of Object.values(document.cases)) {
        try {
          visaCaseAccess(
            item,
            await requestVisaActor(client, req, item, actor(req)),
            "read",
          );
          await validateApplicationBinding(
            client,
            item,
            new Date().toISOString().slice(0, 10),
            { documents: false },
          );
          return true;
        } catch (error) {
          if (!(error instanceof VisaPreparationError)) throw error;
        }
      }
      return false;
    });
    res.json({ enabled, realDelivery: false });
  }),
);

router.get(
  base,
  crmAction("applications.view"),
  handler(async (req, res) => {
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const { revision, document: state } = await readVisaWorkflow(
        client,
        tenant,
      );
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const who = actor(req),
        isManager = managers.includes(who.role);
      const invalidBindings = new Set<string>();
      const invalidIdentities = new Set<string>();
      const memberships = new Map<string, VisaWorkflowActor>();
      for (const item of Object.values(state.cases)) {
        try {
          memberships.set(item.id, await requestVisaActor(client, req, item, who));
        } catch (error) {
          if (error instanceof VisaPreparationError && [403,404].includes(error.status)) continue;
          throw error;
        }
        if (!item.application.recordBinding) continue;
        try {
          await validateApplicationBinding(
            client,
            item,
            new Date().toISOString().slice(0, 10),
            { documents: false },
          );
        } catch {
          invalidIdentities.add(item.id);
        }
        try {
          await validateApplicationBinding(
            client,
            item,
            new Date().toISOString().slice(0, 10),
          );
        } catch {
          invalidBindings.add(item.id);
        }
      }
      const cases = Object.fromEntries(
        Object.entries(state.cases)
          .filter(([, item]) => {
            try {
              const membership = memberships.get(item.id);
              if (!membership) return false;
              visaCaseAccess(item, membership, "read");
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
              sourceBlocked = false,
              evaluationComplete = false;
            try {
              if (invalidIdentities.has(item.id))
                throw new VisaPreparationError(
                  409,
                  "application_binding_changed",
                );
              checklist = currentVisaRules(
                catalog,
                item,
                today,
              ).route.data.requirements.map((row) => ({
                ...row,
                topic: visaRequirementTopic(row),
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
              if (!invalidBindings.has(item.id)) {
                try {
                  const assessment = assessVisaCase(
                    catalog,
                    item,
                    new Date().toISOString(),
                  );
                  evaluationComplete = Boolean(assessment.evaluationHash);
                  checklist = (checklist as Array<{ code: string }>).map(
                    (row) => ({
                      ...row,
                      state:
                        assessment.checks.find(
                          (check) => check.code === row.code,
                        )?.state ?? "unresolved",
                    }),
                  );
                } catch (error) {
                  if (!(error instanceof VisaPreparationError)) throw error;
                }
              }
            } catch {
              sourceBlocked = true;
            }
            return [
              key,
              {
                ...item,
                checklist,
                sourceBlocked,
                assessmentBlocked: invalidBindings.has(item.id),
                evaluationComplete,
                reports: item.reports.map((report) => ({
                  ...report,
                  current:
                    !invalidBindings.has(item.id) &&
                    visaReportCurrent(catalog, item, report, today),
                })),
              },
            ];
          }),
      );
      const registrations: NonNullable<typeof state.registrations> = {};
      if (isManager) for (const [key, record] of Object.entries(state.registrations ?? {})) {
        const binding = record.recordBinding;
        if (binding && await managerApplicationInScope(client, req, binding.applicationId, binding.studentId))
          registrations[key] = record;
      }
      return {
        revision,
        state: {
          ...state,
          cases,
          rules: who.role === "super_admin" ? state.rules : [],
          registrations,
          invitations: isManager ? Object.fromEntries(Object.entries(state.invitations)
            .filter(([, notice]) => Object.hasOwn(cases, notice.applicationCode))) : {},
        },
        deliveryMode: "test_only",
        realDelivery: false,
        documentReviewEnabled: visaReviewEnabled(process.env),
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
  crmAction("settings.edit"),
  handler(async (req, res) => {
    requireVisaOwner(req);
    const input = z
      .object({ revision: expected, rules: z.array(visaStageRule).max(100) })
      .parse(req.body);
    const revision = await visaRequestTransaction(req, async (client, tenant) => {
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

router.get(
  base + "/applications/:id",
  crmAction("applications.view"),
  handler(async (req, res) => {
    const id = z.coerce
      .number()
      .int()
      .positive()
      .max(999999)
      .parse(req.params.id);
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const workflow = await readVisaWorkflow(client, tenant);
      const isManager = managers.includes(req.user!.role);
      const item = workflow.document.cases[`TEST-APPLICATION-${id}`];
      if (isManager && item) await requireVisaCaseScope(client, req, item);
      if (isManager && !(await managerApplicationInScope(client, req, id, item?.application.recordBinding?.studentId)))
        throw new VisaPreparationError(404, "not_found");
      if (!isManager) {
        if (!item) throw new VisaPreparationError(404, "not_found");
        visaCaseAccess(
          item,
          await requestVisaActor(client, req, item, actor(req)),
          "document",
        );
        await validateApplicationBinding(
          client,
          item,
          new Date().toISOString().slice(0, 10),
          { documents: false },
        );
      }
      const application = await readSyntheticApplication(client, id, {
        existingCase: Boolean(item?.application.recordBinding),
      });
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const destinations = await readVisaCatalogDestinations(client);
      const destination = destinations.find((d) =>
        countryMatches(application.country, { name: d.name, code: d.country }),
      );
      const documents = (
        await client.query(
          `SELECT id,file_name AS name FROM application_stage_documents WHERE application_id=$1 AND stage='final_acceptance' AND is_missing_doc_note IS NOT TRUE AND mime_type='application/pdf' AND file_data IS NOT NULL ORDER BY id DESC LIMIT 100`,
          [id],
        )
      ).rows.filter((d) => /^TEST\b/i.test(d.name));
      const existingDocuments = (
        await client.query(
          // Normal uploads retain a profile mirror. Offer the same bytes/type
          // once, preferring this application's record; never delete either row.
          // md5 is only an option-list dedup key, never an evidence/auth hash.
          `WITH candidates AS (
            SELECT id,name,type,application_id,md5(COALESCE(file_key,file_data)) AS option_key
            FROM documents WHERE student_id=$1 AND deleted_at IS NULL
              AND (application_id IS NULL OR application_id=$2)
              AND (file_data IS NOT NULL OR file_key IS NOT NULL)
            ORDER BY id DESC LIMIT 100
          ), ranked AS (
            SELECT *,row_number() OVER (PARTITION BY type,option_key ORDER BY (application_id IS NULL),id DESC) AS position FROM candidates
          ) SELECT id,name,type FROM ranked WHERE position=1 ORDER BY id DESC`,
          [application.studentId, id],
        )
      ).rows.filter((d) => /^TEST\b/i.test(d.name));
      const routes = Object.values(catalog.routes)
        .map(visaEditableData)
        .filter((r) => r.destination === destination?.country)
        .map((r) => ({ code: r.code, name: r.name }));
      return {
        applicationId: id,
        caseCode: `TEST-APPLICATION-${id}`,
        stage: application.stage,
        documents: isManager ? documents : [],
        existingDocuments,
        routes: isManager ? routes : [],
        activationContexts: isManager
          ? await availableVisaStageContexts(client, application, actor(req))
          : [],
        binding:
          workflow.document.cases[`TEST-APPLICATION-${id}`]?.application
            .recordBinding ?? null,
      };
    });
    res.json(result);
  }),
);
router.post(
  base + "/applications/:id/reconcile",
  crmAction("applications.edit"),
  handler(async (req, res) => {
    manager(req);
    const id = z.coerce.number().int().positive().max(999999).parse(req.params.id);
    const input = z.object({ revision: expected }).strict().parse(req.body);
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      if (!(await managerApplicationInScope(client, req, id)))
        throw new VisaPreparationError(404, "not_found");
      // One server-bound registration per retry; no caller-provided stage or scope.
      return reconcileVisaApplication(client, tenant, id, actor(req), new Date().toISOString());
    });
    res.json(result);
  }),
);
router.post(
  base + "/applications/:id/activate",
  crmAction("applications.edit"),
  handler(async (req, res) => {
    manager(req);
    const id = z.coerce
      .number()
      .int()
      .positive()
      .max(999999)
      .parse(req.params.id);
    const input = z
      .object({
        revision: expected,
        routeCode: code,
        finalDocumentId: z.number().int().positive(),
        confirmed: z.literal(true),
        waitForStage: z.boolean().optional(),
        activationBinding: z
          .object({
            entityType: z.enum(["application", "student", "lead", "work"]),
            recordId: z.string().max(40).transform(value => value.toLowerCase()),
            boardId: z.uuid().transform(value => value.toLowerCase()).optional(),
          })
          .refine(
            (value) => (value.entityType === "work") === Boolean(value.boardId),
          )
          .refine((value) =>
            value.entityType === "work"
              ? z.uuid().safeParse(value.recordId).success
              : /^[1-9][0-9]{0,5}$/.test(value.recordId),
          )
          .optional(),
      })
      .parse(req.body);
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      if (!(await managerApplicationInScope(client, req, id)))
        throw new VisaPreparationError(404, "not_found");
      const row = await readSyntheticApplication(client, id);
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const route = catalog.routes[input.routeCode];
      if (!route) throw new VisaPreparationError(422, "route_mismatch");
      const context = visaEditableData(route),
        destinations = await readVisaCatalogDestinations(client);
      if (
        !destinations.some(
          (d) =>
            d.country === context.destination &&
            countryMatches(row.country, { name: d.name, code: d.country }),
        )
      )
        throw new VisaPreparationError(422, "route_mismatch");
      const now = new Date().toISOString(),
        caseCode = `TEST-APPLICATION-${id}`;
      const existing = current.document.cases[caseCode];
      if (existing) await requireVisaCaseScope(client, req, existing);
      const finalDocumentHash = await readFinalDocument(
        client,
        id,
        input.finalDocumentId,
        now.slice(0, 10),
      );
      const proof = existing?.application.recordBinding ?? {
        applicationId: id,
        studentId: row.studentId,
        ...(row.agentId !== null ? { agentId: row.agentId } : {}),
        finalDocumentId: input.finalDocumentId,
        finalDocumentHash,
        confirmedBy: req.user!.id,
        confirmedAt: now,
      };
      if (
        proof.applicationId !== id || proof.studentId !== row.studentId ||
        proof.finalDocumentId !== input.finalDocumentId ||
        proof.finalDocumentHash !== finalDocumentHash
      )
        throw new VisaPreparationError(409, "application_binding_changed");
      const app = bridgeApplication(
        row,
        {
          nationality: context.nationality,
          residence: context.residence,
          applicationCountry: context.applicationCountry,
          destination: context.destination,
          visaType: context.visaType,
          consularRegion: context.consularRegion,
        },
        proof,
      );
      const activation = await readVisaStageContext(
        client,
        input.activationBinding,
        row,
        actor(req),
      );
      app.stageKey = activation.stageKey;
      if (
        input.activationBinding?.entityType &&
        input.activationBinding.entityType !== "application"
      ) {
        app.activationBinding = input.activationBinding;
        app.trigger = activation.trigger;
      }
      const before = visaHash(current.document);
      if (input.waitForStage) {
        registerVisaApplication(current.document, app, actor(req));
        if (before !== visaHash(current.document))
          await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            "activation",
          );
        return reconcileVisaApplication(client, tenant, id, actor(req), now);
      }
      const item = activateVisaCase(
        current.document,
        catalog,
        app,
        actor(req),
        now,
        true,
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
router.post(
  base + "/applications/:id/reuse-document",
  crmAction("applications.view"),
  handler(async (req, res) => {
    const id = z.coerce
      .number()
      .int()
      .positive()
      .max(999999)
      .parse(req.params.id);
    const input = z
      .object({
        revision: expected,
        requirementCode: code,
        documentId: z.number().int().positive(),
        verified: z.boolean().optional(),
      })
      .parse(req.body);
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      const item = current.document.cases[`TEST-APPLICATION-${id}`];
      if (!item?.application.recordBinding)
        throw new VisaPreparationError(404, "not_found");
      const who = await requestVisaActor(client, req, item, actor(req));
      visaCaseAccess(item, who, "document");
      if (input.verified && !managers.includes(who.role))
        throw new VisaPreparationError(403, "forbidden");
      const now = new Date().toISOString();
      await validateApplicationBinding(client, item, now.slice(0, 10), {
        documents: false,
      });
      const source = (
        await client.query(
          `SELECT id,name,file_data AS "fileData",file_key AS "fileKey",file_url AS "fileUrl",mime_type AS "mimeType" FROM documents WHERE id=$1 AND student_id=$2 AND deleted_at IS NULL AND (application_id IS NULL OR application_id=$3) FOR SHARE`,
          [input.documentId, item.application.recordBinding.studentId, id],
        )
      ).rows[0];
      if (!source || !/^TEST\b/i.test(source.name))
        throw new VisaPreparationError(422, "synthetic_document_required");
      const { document: catalog } = await readVisaCatalog(client, tenant);
      bindVisaPreparationRoute(catalog, item, who, now);
      const { hash } = await visaDocumentBytes(source);
      const previous = item.documents
        .filter((d) => d.requirementCode === input.requirementCode)
        .at(-1);
      const status = input.verified
        ? "verified"
        : previous?.sourceDocumentId === input.documentId &&
            previous.hash === hash &&
            !previous.deleted
          ? previous.status
          : "unverified";
      if (
        previous?.sourceDocumentId === input.documentId &&
        previous.hash === hash &&
        previous.status === status &&
        !previous.deleted
      )
        return { revision: current.revision };
      if (previous) previous.deleted = true;
      // Explicit TEST-only review. Upload/AI extraction alone never marks evidence verified.
      const receipt = attachVisaTestDocument(
        catalog,
        item,
        who,
        input.requirementCode,
        status,
        "existing",
        now,
      );
      if (receipt === previous) {
        item.documents.push({
          ...receipt,
          version: receipt.version + 1,
          hash,
          sourceDocumentId: input.documentId,
          receivedAt: now,
        });
        delete item.submission;
        item.revision++;
        item.updatedAt = now;
        item.receipts.push({
          event: "document_replaced",
          actorId: req.user!.id,
          at: now,
        });
      } else
        Object.assign(receipt, { hash, sourceDocumentId: input.documentId });
      return {
        revision: await writeVisaWorkflow(
          client,
          tenant,
          current.revision,
          current.document,
          req.user!.id,
          "document",
        ),
      };
    });
    res.json(result);
  }),
);
router.post(
  base + "/activate-test",
  crmAction("settings.edit"),
  handler(async (req, res) => {
    requireVisaOwner(req);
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
    const result = await visaRequestTransaction(req, async (client, tenant) => {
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
    "withdraw",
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
  const result = await visaRequestTransaction(req, async (client, tenant) => {
    const current = await readVisaWorkflow(client, tenant);
    if (current.revision !== input.revision)
      throw new VisaPreparationError(409, "stale_revision");
    const item = current.document.cases[input.caseCode];
    if (!item) throw new VisaPreparationError(404, "not_found");
    if (simulation) await requireVisaCaseScope(client, req, item);
    const liveActor = simulation ? undefined : await requestVisaActor(client, req, item, actor(req));
    if (input.action !== "withdraw")
      await validateApplicationBinding(
        client,
        item,
        new Date().toISOString().slice(0, 10),
      );
    if (item.application.recordBinding && input.action === "document")
      throw new VisaPreparationError(403, "synthetic_simulation_only");
    const { document: catalog } = await readVisaCatalog(client, tenant);
    const now = new Date().toISOString();
    const who = simulation
      ? {
          id: item.application.studentActorId,
          role: "student",
          synthetic: true,
          simulation: true as const,
          ...(item.application.recordBinding
            ? {
                recordAccess: {
                  applicationId: item.application.recordBinding.applicationId,
                  studentId: item.application.recordBinding.studentId,
                  student: true,
                  agency: false,
                },
              }
            : {}),
        }
      : liveActor!;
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
          : input.action === "withdraw"
            ? "consent"
            : input.action === "submit"
              ? "submit"
              : input.action === "document"
                ? "document"
                : "report",
      );
      if (input.action !== "withdraw")
        bindVisaPreparationRoute(catalog, item, who, now);
    }
    // Resolve private owner assets only after case-level authorization.
    const branding = ["submit", "preliminary", "completed"].includes(
      input.action,
    )
      ? await resolveVisaReportBranding(client, item)
      : undefined;
    if (input.action === "consent")
      consentVisaCase(catalog, item, who, input.notice, now);
    else if (input.action === "withdraw") withdrawVisaConsent(item, who, now);
    else if (input.action === "submit") {
      submitVisaCase(catalog, item, who, now);
      const assessment = assessVisaCase(catalog, item, now);
      report = createVisaReport(
        catalog,
        item,
        who,
        assessment.complete ? "completed" : "preliminary",
        now,
        branding,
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
    } else
      report = createVisaReport(
        catalog,
        item,
        who,
        input.action,
        now,
        branding,
      );
    const operation = {
      consent: "consent",
      withdraw: "consent",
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
  crmAction("applications.view"),
  handler((req, res) => applyCommand(req, res, false)),
);
router.post(
  base + "/simulate-student",
  crmAction("applications.view"),
  handler((req, res) => applyCommand(req, res, true)),
);

router.post(
  base + "/evaluate-test",
  crmAction("applications.view"),
  handler(async (req, res) => {
    const input = z
      .object({ revision: expected, caseCode: code, engine: z.enum(["known_answer", "document_provider"]).default("known_answer") })
      .parse(req.body);
    const provider = input.engine === "document_provider";
    if (provider && !visaReviewEnabled(process.env)) throw new VisaPreparationError(503,"document_review_disabled");
    const claim = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      const item = current.document.cases[input.caseCode];
      if (!item?.application.recordBinding)
        throw new VisaPreparationError(404, "not_found");
      const who = await requestVisaActor(client, req, item, actor(req));
      visaCaseAccess(
        item,
        who,
        managers.includes(who.role) ? "read" : "submit",
      );
      await validateApplicationBinding(
        client,
        item,
        new Date().toISOString().slice(0, 10),
      );
      const { document: catalog } = await readVisaCatalog(client, tenant),
        now = new Date().toISOString();
      const before = visaHash(current.document);
      if (provider && (item.evaluations ?? []).filter(job=>job.policy === VISA_DOCUMENT_REVIEW_POLICY && job.startedAt.slice(0,10) === now.slice(0,10)).length >= 3 &&
          !(item.evaluations ?? []).some(job=>job.policy === VISA_DOCUMENT_REVIEW_POLICY && job.status === "completed" && job.inputHash === assessVisaCase(catalog,item,now).inputHash))
        throw new VisaPreparationError(429,"ai_help_limit");
      if (provider && Object.values(current.document.cases).flatMap(row=>row.evaluations ?? []).filter(job=>job.policy === VISA_DOCUMENT_REVIEW_POLICY && job.startedAt.slice(0,10) === now.slice(0,10)).length >= 20 &&
        !(item.evaluations ?? []).some(job=>job.policy === VISA_DOCUMENT_REVIEW_POLICY && job.status === "completed" && job.inputHash === assessVisaCase(catalog,item,now).inputHash))
        throw new VisaPreparationError(429,"ai_help_limit");
      if (provider) for (const old of item.evaluations ?? []) {
        if (old.policy === VISA_DOCUMENT_REVIEW_POLICY && old.status === "pending" && Date.parse(now)-Date.parse(old.startedAt)>90000)
          old.status = "cancelled";
      }
      const prior = new Set((item.evaluations ?? []).map(job=>job.id));
      const job = beginVisaEvaluation(catalog, item, who, now, provider ? VISA_DOCUMENT_REVIEW_POLICY : undefined);
      if (provider && prior.has(job.id)) {
        if (job.status === "pending") return { catalog, item: structuredClone(item), documents: [], jobId: job.id, pending: true };
        return { catalog, item: structuredClone(item), documents: [], jobId: job.id, cachedResults: job.results };
      }
      const latest = new Map(
        item.documents
          .filter((doc) => !doc.deleted)
          .map((doc) => [doc.requirementCode, doc]),
      );
      const documents: Array<{
        requirementCode: string;
        hash: string;
        bytes: Buffer;
      }> = [];
      let bytes = 0;
      const started = Date.now();
      for (const doc of latest.values()) {
        if (!doc.sourceDocumentId || Date.now() - started > 10000)
          throw new VisaPreparationError(422, "workflow_limit");
        const source = (
          await client.query(
            `SELECT name,file_data AS "fileData",file_key AS "fileKey",file_url AS "fileUrl",mime_type AS "mimeType"
        FROM documents WHERE id=$1 AND student_id=$2 AND (application_id IS NULL OR application_id=$3)
        AND deleted_at IS NULL FOR SHARE`,
            [
              doc.sourceDocumentId,
              item.application.recordBinding.studentId,
              item.application.recordBinding.applicationId,
            ],
          )
        ).rows[0];
        if (!source)
          throw new VisaPreparationError(409, "application_binding_changed");
        const loaded = await visaDocumentBytes(source);
        bytes += loaded.bytes.length;
        if (bytes > 20 * 1024 * 1024 || loaded.hash !== doc.hash)
          throw new VisaPreparationError(409, "application_binding_changed");
        documents.push({
          requirementCode: doc.requirementCode,
          hash: loaded.hash,
          bytes: loaded.bytes,
        });
      }
      if (provider) validateReviewDocuments(documents, process.env);
      if (before !== visaHash(current.document))
        await writeVisaWorkflow(
          client,
          tenant,
          current.revision,
          current.document,
          req.user!.id,
          "ai_help",
        );
      return { catalog, item: structuredClone(item), documents, jobId: job.id };
    });
    if (claim.pending) { res.status(202).json({status:"pending",mode:input.engine,realProcessing:false});return; }
    let results: NonNullable<NonNullable<VisaCase["evaluations"]>[number]["results"]>;
    try {
      results = claim.cachedResults ?? await (provider ? runVisaDocumentReview : runVisaKnownAnswers)(
        claim.catalog, claim.item, claim.documents, new Date().toISOString().slice(0,10));
    } catch {
      // Failed/truncated/provider-unavailable output never becomes verified evidence.
      // No raw provider error, bytes, identity or credential is logged or returned.
      if (provider) await visaRequestTransaction(req, async(client,tenant)=>{
        const current=await readVisaWorkflow(client,tenant),item=current.document.cases[input.caseCode];
        if (!item) throw new VisaPreparationError(404, "not_found");
        const who = await requestVisaActor(client, req, item, actor(req));
        visaCaseAccess(item, who, managers.includes(who.role) ? "read" : "submit");
        const job=item.evaluations?.find(row=>row.id===claim.jobId);
        if(job?.status === "pending") { job.status="cancelled";item.revision++;await writeVisaWorkflow(client,tenant,current.revision,current.document,req.user!.id,"ai_help"); }
      });
      throw new VisaPreparationError(503,"document_review_unavailable");
    }
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant),
        item = current.document.cases[input.caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      const who = await requestVisaActor(client, req, item, actor(req));
      visaCaseAccess(
        item,
        who,
        managers.includes(who.role) ? "read" : "submit",
      );
      await validateApplicationBinding(
        client,
        item,
        new Date().toISOString().slice(0, 10),
      );
      const { document: catalog } = await readVisaCatalog(client, tenant),
        now = new Date().toISOString(),
        before = visaHash(current.document);
      const completed = completeVisaEvaluation(
        catalog,
        item,
        claim.jobId,
        results,
        who,
        now,
      );
      const job = item.evaluations?.find((row) => row.id === claim.jobId);
      if (job?.status !== "completed") {
        if (before !== visaHash(current.document))
          await writeVisaWorkflow(
            client,
            tenant,
            current.revision,
            current.document,
            req.user!.id,
            "ai_help",
          );
        return {
          status: "cancelled",
          mode: input.engine,
          realProcessing: false,
        };
      }
      const assessment = assessVisaCase(catalog, item, now);
      const branding = await resolveVisaReportBranding(client, item);
      const report = createVisaReport(
        catalog,
        item,
        who,
        assessment.complete ? "completed" : "preliminary",
        now,
        branding,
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
              "report",
            );
      return {
        status: "completed",
        mode: input.engine,
        realProcessing: provider,
        realStudentProcessing: false,
        revision,
        reportId: report.id,
        replayed: !completed,
      };
    });
    res.status(result.status === "cancelled" ? 409 : 200).json(result);
  }),
);

router.post(
  base + "/mock-delivery",
  crmAction("settings.edit"),
  handler(async (req, res) => {
    requireVisaOwner(req);
    const input = z.object({ revision: expected }).parse(req.body);
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant);
      if (current.revision !== input.revision)
        throw new VisaPreparationError(409, "stale_revision");
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const now = new Date().toISOString();
      let changed = false,
        processed = 0;
      for (const invitation of Object.values(current.document.invitations)
        .filter((row) => row.status === "recorded")) {
        if (processed >= 20) break;
        const target = current.document.cases[invitation.applicationCode];
        if (!target || !(await visaCaseInScope(client, req, target))) continue;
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
          const item = current.document.cases[invitation.applicationCode];
          try {
            // Reassignment or a withdrawn/replaced final letter must stop even
            // a link-only test notice. Hold the canonical row locks until receipt.
            if (item?.application.recordBinding)
              await validateApplicationBinding(client, item, now.slice(0, 10), { documents: false });
          } catch (error) {
            if (!(error instanceof VisaPreparationError)) throw error;
            decision = "application_binding_changed";
          }
        }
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
  crmAction("applications.view"),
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
    const claim = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant),
        item = current.document.cases[input.caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(
        item,
        await requestVisaActor(client, req, item, actor(req)),
        "read",
      );
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const now = new Date().toISOString();
      await validateApplicationBinding(client, item, now.slice(0, 10));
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
          existing.mode !== mode ||
          existing.inputHash !== payload.inputHash ||
          existing.requirementCode !== input.requirementCode ||
          existing.locale !== input.locale
        )
          throw new VisaPreparationError(409, "idempotency_conflict");
        if (
          existing.status === "pending" &&
          Date.parse(now) - Date.parse(existing.createdAt) > VISA_HELP_TTL_MS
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
    const expectedAttempt = {
      id: input.idempotencyKey,
      requirementCode: input.requirementCode,
      locale: input.locale,
      inputHash: claim.payload.inputHash,
      mode,
    };
    const payloadMatches = async (client: PoolClient, tenant: string, item: VisaCase) => {
      const today = new Date().toISOString();
      await validateApplicationBinding(client, item, today.slice(0, 10));
      const { document: catalog } = await readVisaCatalog(client, tenant);
      const live = visaHelpPayload(catalog, item, input.requirementCode, input.locale, today);
      return visaHash(live) === visaHash(claim.payload);
    };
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
        await visaRequestTransaction(req, async (client, tenant) => {
          const current = await readVisaWorkflow(client, tenant);
          const item = current.document.cases[input.caseCode];
          if (!item) throw new VisaPreparationError(404, "not_found");
          visaCaseAccess(item, await requestVisaActor(client, req, item, actor(req)), "read");
          if (!(await payloadMatches(client, tenant, item)))
            throw new VisaPreparationError(409, "stale_revision");
          pendingVisaHelp(item, expectedAttempt);
        });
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
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaWorkflow(client, tenant),
        item = current.document.cases[input.caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(
        item,
        await requestVisaActor(client, req, item, actor(req)),
        "read",
      );
      let fresh = false;
      try {
        fresh = await payloadMatches(client, tenant, item);
      } catch (err) {
        if (!(err instanceof VisaPreparationError) || err.status >= 500) throw err;
        // Changed consent, source text and evidence invalidate the answer.
      }
      const attempt = pendingVisaHelp(item, expectedAttempt);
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
  crmAction("applications.view"),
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
      visaRequestTransaction(req, async (client, tenant) => {
        const { document } = await readVisaWorkflow(client, tenant),
          item = document.cases[caseCode];
        if (!item) throw new VisaPreparationError(404, "not_found");
        visaCaseAccess(
          item,
          await requestVisaActor(client, req, item, actor(req)),
          "report",
        );
        await validateApplicationBinding(
          client,
          item,
          new Date().toISOString().slice(0, 10),
        );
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
      await visaRequestTransaction(req, async (client, tenant) => {
        const { document } = await readVisaWorkflow(client, tenant),
          item = document.cases[caseCode];
        if (!item) throw new VisaPreparationError(404, "not_found");
        visaCaseAccess(
          item,
          await requestVisaActor(client, req, item, actor(req)),
          "report",
        );
        await validateApplicationBinding(
          client,
          item,
          new Date().toISOString().slice(0, 10),
        );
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
  crmAction("applications.view"),
  handler(async (req, res) => {
    const caseCode = code.parse(req.params.caseCode),
      reportId = z.uuid().parse(req.params.reportId);
    const status = await visaRequestTransaction(req, async (client, tenant) => {
      const { document } = await readVisaWorkflow(client, tenant),
        { document: catalog } = await readVisaCatalog(client, tenant),
        item = document.cases[caseCode];
      if (!item) throw new VisaPreparationError(404, "not_found");
      visaCaseAccess(
        item,
        await requestVisaActor(client, req, item, actor(req)),
        "read",
      );
      const report = item.reports.find((row) => row.id === reportId);
      if (!report) throw new VisaPreparationError(404, "not_found");
      let bindingCurrent = true;
      try {
        await validateApplicationBinding(
          client,
          item,
          new Date().toISOString().slice(0, 10),
        );
      } catch {
        bindingCurrent = false;
      }
      return {
        reference: report.reference,
        version: report.version,
        createdAt: report.createdAt,
        current:
          bindingCurrent &&
          visaReportCurrent(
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
