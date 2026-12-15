import { crmAction } from "../lib/auth";
import { createHash, randomUUID } from "node:crypto";
import {
  raw,
  Router,
  type Request,
  type Response,
  type IRouter,
} from "express";
import { z } from "zod/v4";
import { requireAuth, requireRole } from "../lib/auth";
import { getSession, getSessionId } from "../lib/replitAuth";
import {
  publishedVisaVersion,
  visaDestination,
  visaCode,
  visaEditableData,
  visaInstructions,
  visaRoute,
  visaSource,
  visaSourceRoutes,
  type VisaCatalogResponse,
} from "@workspace/api-zod";
import {
  previewVisaPreparation,
  publishVisaRecord,
  saveVisaDestination,
  saveVisaDraft,
  VisaPreparationError,
  visaRouteIssues,
  visaToday,
} from "../lib/visaPreparation/catalog";
import {
  readVisaCatalog,
  visaPreparationScope,
  writeVisaCatalog,
} from "../lib/visaPreparation/store";
import {
  createVisaWorkbook,
  MAX_VISA_WORKBOOK,
  prepareVisaWorkbook,
  visaTestWorkbook,
} from "../lib/visaPreparation/workbook";

import { visaRequestTransaction } from "../lib/visaPreparation/requestAuthority";
import { readVisaCatalogDestinations } from "../lib/visaPreparation/destinations";

const router: IRouter = Router();
const base = "/visa-preparation";
const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const revisionInput = z.number().int().nonnegative().max(0x7fff_ffff);
const reviewer = (role: string) => role === "super_admin";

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
  requireRole("super_admin"),
  async (req, res, next) => {
    try {
      const sid = getSessionId(req);
      const session = !req.apiTokenAuth && sid ? await getSession(sid) : null;
      if (!session || session.originalSid || session.user.id !== req.user?.id) {
        res.status(403).json({ error: "forbidden" });
        return;
      }
      next();
    } catch {
      res.status(503).json({ error: "not_available" });
    }
  },
);

function handle(fn: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await fn(req, res);
    } catch (error) {
      if (error instanceof VisaPreparationError) {
        res.status(error.status).json({ error: error.code });
      } else if (error instanceof z.ZodError) {
        res.status(400).json({
          error: "invalid_input",
          field: error.issues[0]?.path.join("."),
        });
      } else {
        console.error(
          "[VISA_PREPARATION] request failed",
          error instanceof Error ? error.name : "unknown",
        );
        res.status(503).json({ error: "not_available" });
      }
    }
  };
}

function expectRevision(current: number, requested: number) {
  if (current !== requested)
    throw new VisaPreparationError(409, "stale_revision");
}

router.get(
  base,
  crmAction("settings.view"),
  handle(async (req, res) => {
    const {
      revision,
      document: catalog,
      availableDestinations,
    } = await visaRequestTransaction(req, async (client, tenant) => ({
      ...(await readVisaCatalog(client, tenant)),
      availableDestinations: await readVisaCatalogDestinations(client),
    }));
    const today = visaToday();
    const sourceChecks = Object.fromEntries(
      Object.entries(catalog.routes).map(([code, record]) => {
        const active = publishedVisaVersion(record);
        const problems = visaRouteIssues(
          catalog,
          visaEditableData(record),
          today,
          record.draft ? undefined : active?.sourceVersions,
        );
        return [code, active ? problems : ["unapproved" as const, ...problems]];
      }),
    );
    res.json({
      revision,
      catalog,
      availableDestinations,
      sourceChecks,
      activeSourceChecks: Object.fromEntries(
        Object.entries(catalog.routes).map(([code, record]) => {
          const active = publishedVisaVersion(record);
          return [
            code,
            active
              ? visaRouteIssues(
                  catalog,
                  active.data,
                  today,
                  active.sourceVersions,
                )
              : ["unapproved"],
          ];
        }),
      ),
      actorId: req.user!.id,
      canPublish: reviewer(req.user!.role),
    } satisfies VisaCatalogResponse);
  }),
);

router.put(
  base + "/destinations",
  crmAction("settings.edit"),
  handle(async (req, res) => {
    const expected = revisionInput.parse(req.body?.revision),
      data = visaDestination.parse(req.body?.data);
    const revision = await visaRequestTransaction(req, async (client, tenant) => {
      const current = await readVisaCatalog(client, tenant);
      expectRevision(current.revision, expected);
      if (
        !(await readVisaCatalogDestinations(client)).some(
          (row) => row.country === data.country,
        )
      )
        throw new VisaPreparationError(422, "destination_unavailable");
      const changed = saveVisaDestination(
        current.document,
        data,
        req.user!.id,
        new Date().toISOString(),
      );
      return changed
        ? writeVisaCatalog(client, tenant, expected, current.document)
        : current.revision;
    });
    res.json({ revision });
  }),
);

router.put(
  base + "/draft/:kind",
  crmAction("settings.edit"),
  handle(async (req, res) => {
    const kind = z
      .enum(["routes", "sources", "instructions"])
      .parse(req.params.kind);
    const expected = revisionInput.parse(req.body?.revision);
    const actor = req.user!.id;
    const now = new Date().toISOString();
    const revision = await visaRequestTransaction(req, async (client, tenant) => {
      const { revision, document } = await readVisaCatalog(client, tenant);
      expectRevision(revision, expected);
      let changed: boolean;
      if (kind === "routes") {
        const route = visaRoute.parse(req.body.data);
        route.requirements.sort((a, b) => a.code.localeCompare(b.code));
        route.steps.sort((a, b) => a.position - b.position);
        changed = saveVisaDraft(document.routes, route, actor, now, true);
      } else if (kind === "sources") {
        const source = visaSource.parse(req.body.data);
        if (visaSourceRoutes(source).some((code) => !document.routes[code]))
          throw new VisaPreparationError(422, "unknown_route");
        const previous =
          document.sources[source.code] &&
          visaEditableData(document.sources[source.code]);
        if (previous && previous.routeCode !== source.routeCode)
          throw new VisaPreparationError(409, "source_route_conflict");
        changed = saveVisaDraft(
          document.sources,
          { ...source, ...(previous?.pdf ? { pdf: previous.pdf } : {}) },
          actor,
          now,
          true,
        );
      } else {
        changed = saveVisaDraft(
          document.instructions,
          visaInstructions.parse(req.body.data),
          actor,
          now,
          true,
        );
      }
      return changed
        ? writeVisaCatalog(client, tenant, expected, document)
        : revision;
    });
    res.json({ revision });
  }),
);

router.post(
  base + "/release",
  crmAction("settings.edit"),
  handle(async (req, res) => {
    const input = z
      .object({
        kind: z.enum(["routes", "sources", "instructions"]),
        code: visaCode,
        action: z.enum(["publish", "archive"]),
        revision: revisionInput,
      })
      .parse(req.body);
    if (!reviewer(req.user!.role))
      throw new VisaPreparationError(403, "forbidden");
    const actor = req.user!.id;
    const revision = await visaRequestTransaction(req, async (client, tenant) => {
      const { revision, document } = await readVisaCatalog(client, tenant);
      expectRevision(revision, input.revision);
      if (input.action === "publish") {
        publishVisaRecord(
          document,
          input.kind,
          input.code,
          actor,
          new Date().toISOString(),
        );
      } else {
        const record = document[input.kind][input.code];
        if (!record?.activeVersion)
          throw new VisaPreparationError(409, "unapproved");
        record.activeVersion = null;
      }
      const next = await writeVisaCatalog(client, tenant, revision, document);
      await client.query(
        `INSERT INTO visa_preparation.publication_receipts
      (tenant_id, revision, kind, code, action, actor_id) VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenant, next, input.kind, input.code, input.action, actor],
      );
      return next;
    });
    res.json({ revision });
  }),
);

router.post(
  base + "/preview",
  crmAction("settings.edit"),
  handle(async (req, res) => {
    const input = z
      .object({
        code: visaCode,
        scenario: z.enum(["complete", "missing", "unresolved"]),
      })
      .parse(req.body);
    const { document } = await visaRequestTransaction(req, readVisaCatalog);
    res.json(
      previewVisaPreparation(document, input.code, input.scenario, visaToday()),
    );
  }),
);

router.get(
  base + "/workbook/:kind",
  crmAction("settings.view"),
  handle(async (req, res) => {
    const kind = z.enum(["template", "export"]).parse(req.params.kind);
    const file =
      kind === "template"
        ? visaTestWorkbook(new Date())
        : createVisaWorkbook((await visaRequestTransaction(req, readVisaCatalog)).document);
    res
      .attachment("visa-preparation-" + kind + ".xlsx")
      .type(xlsx)
      .send(file);
  }),
);

router.post(
  base + "/workbook/:operation",
  crmAction("settings.edit"),
  raw({ type: xlsx, limit: MAX_VISA_WORKBOOK }),
  handle(async (req, res) => {
    const operation = z.enum(["preview", "commit"]).parse(req.params.operation);
    if (!Buffer.isBuffer(req.body))
      throw new VisaPreparationError(400, "invalid_workbook");
    const file = req.body as Buffer;
    const result = await visaRequestTransaction(req, async (client, tenant) => {
      const { document, revision } = await readVisaCatalog(client, tenant);
      const plan = prepareVisaWorkbook(file, document, revision);
      if (operation === "preview") return plan.preview;
      const expectedHash = z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .parse(req.query.hash);
      if (plan.preview.hash !== expectedHash)
        throw new VisaPreparationError(409, "stale_revision");
      if (!plan.preview.canImport)
        throw new VisaPreparationError(422, "invalid_workbook");
      const before = JSON.stringify(document);
      const now = new Date().toISOString();
      for (const destination of plan.destinations)
        saveVisaDestination(document, destination, req.user!.id, now);
      for (const route of plan.routes)
        saveVisaDraft(document.routes, route, req.user!.id, now);
      for (const source of plan.sources)
        saveVisaDraft(document.sources, source, req.user!.id, now);
      const updated =
        before !== JSON.stringify(document)
          ? await writeVisaCatalog(client, tenant, revision, document)
          : revision;
      return { revision: updated };
    });
    res.json(result);
  }),
);

router.put(
  base + "/sources/:code/pdf",
  crmAction("settings.edit"),
  raw({ type: "application/pdf", limit: 5 * 1024 * 1024 }),
  handle(async (req, res) => {
    const code = visaCode.parse(req.params.code);
    const expected = z.coerce
      .number<string>()
      .pipe(revisionInput)
      .parse(req.query.revision);
    const file: unknown = req.body;
    if (
      !Buffer.isBuffer(file) ||
      !/^%PDF-\d\.\d/.test(file.subarray(0, 8).toString("ascii")) ||
      !file.subarray(-1024).includes(Buffer.from("%%EOF"))
    )
      throw new VisaPreparationError(422, "invalid_pdf");
    const hash = createHash("sha256").update(file).digest("hex");
    const revision = await visaRequestTransaction(req, async (client, tenant) => {
      const { document, revision } = await readVisaCatalog(client, tenant);
      expectRevision(revision, expected);
      const record = document.sources[code];
      if (!record) throw new VisaPreparationError(404, "unknown_source");
      const original = visaEditableData(record);
      if (original.pdf?.hash === hash) return revision;
      const name = code + ".pdf";
      const generated = randomUUID();
      await client.query(
        `INSERT INTO visa_preparation.source_pdfs (tenant_id, id, source_code, name, sha256, bytes)
      VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, source_code, sha256) DO NOTHING`,
        [tenant, generated, code, name, hash, file],
      );
      const saved = await client.query<{ id: string }>(
        "SELECT id FROM visa_preparation.source_pdfs WHERE tenant_id = $1 AND source_code = $2 AND sha256 = $3",
        [tenant, code, hash],
      );
      saveVisaDraft(
        document.sources,
        { ...original, pdf: { id: saved.rows[0]!.id, hash, name } },
        req.user!.id,
        new Date().toISOString(),
      );
      return writeVisaCatalog(client, tenant, revision, document);
    });
    res.json({ revision });
  }),
);

router.get(
  base + "/pdf/:id",
  crmAction("settings.view"),
  handle(async (req, res) => {
    const id = z.uuid().parse(req.params.id);
    const stored = await visaRequestTransaction(req,
      async (client, tenant) =>
        (
          await client.query<{
            name: string;
            bytes: Buffer;
            sha256: string;
          }>(
            "SELECT name, bytes, sha256 FROM visa_preparation.source_pdfs WHERE tenant_id = $1 AND id = $2",
            [tenant, id],
          )
        ).rows[0],
    );
    if (
      !stored ||
      createHash("sha256").update(stored.bytes).digest("hex") !== stored.sha256
    ) {
      throw new VisaPreparationError(404, "invalid_pdf");
    }
    res
      .set("X-Content-Type-Options", "nosniff")
      .attachment(stored.name)
      .type("application/pdf")
      .send(stored.bytes);
  }),
);

export default router;
