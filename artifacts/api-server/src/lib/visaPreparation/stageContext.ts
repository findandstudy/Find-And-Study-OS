import type { PoolClient } from "pg";
import type {
  VisaTestApplication,
  VisaWorkflowActor,
} from "@workspace/api-zod";
import { VisaPreparationError } from "./catalog";

type Binding = NonNullable<VisaTestApplication["activationBinding"]>;
type Application = { id: number; studentId: number; stage: string };
function fail(): never {
  throw new VisaPreparationError(422, "application_binding_changed");
}
export async function readVisaStageContext(
  client: PoolClient,
  binding: Binding | undefined,
  app: Application,
  actor?: VisaWorkflowActor,
): Promise<{ stageKey: string; trigger: VisaTestApplication["trigger"] }> {
  const kind = binding?.entityType ?? "application";
  if (kind === "application") {
    if (binding && binding.recordId !== String(app.id)) fail();
    return { stageKey: app.stage, trigger: undefined };
  }
  if (!binding) fail();
  if (kind === "student") {
    if (binding.recordId !== String(app.studentId)) fail();
    const row = (
      await client.query(
        `SELECT status FROM students WHERE id=$1 AND deleted_at IS NULL FOR SHARE`,
        [app.studentId],
      )
    ).rows[0];
    if (!row) fail();
    return { stageKey: String(row.status), trigger: { entityType: kind } };
  }
  if (kind === "lead") {
    const row = (
      await client.query(
        `SELECT status FROM leads WHERE id=$1 AND converted_student_id=$2
      AND deleted_at IS NULL AND first_name ~* '^TEST\\y' AND email ~* '@example[.]invalid$' FOR SHARE`,
        [binding.recordId, app.studentId],
      )
    ).rows[0];
    if (!row) fail();
    return { stageKey: String(row.status), trigger: { entityType: kind } };
  }
  if (!binding.boardId) fail();
  await client.query(
    "SELECT set_config('app.work_pipeline_tenant',current_setting('app.visa_preparation_tenant'),true)",
  );
  const row = (
    await client.query(
      `SELECT b.document AS board,c.document AS card
    FROM local_work_pipelines.cards c JOIN local_work_pipelines.boards b ON b.tenant_id=c.tenant_id AND b.id=c.board_id
    WHERE c.tenant_id::text=current_setting('app.visa_preparation_tenant',true)
      AND b.id=$1 AND c.id=$2 FOR SHARE OF b,c`,
      [binding.boardId, binding.recordId],
    )
  ).rows[0];
  if (
    !row ||
    row.board.archived ||
    row.card.removedAt ||
    !/^TEST\b/i.test(row.board.name) ||
    !/^TEST\b/i.test(row.card.title) ||
    !row.board.stages?.some(
      (stage: { id: string }) => stage.id === row.card.stageId,
    )
  )
    fail();
  if (actor) {
    const { canUseWorkBoard } = await import("../workPipelines");
    if (!canUseWorkBoard(actor, row.board)) fail();
  }
  return {
    stageKey: String(row.card.stageId),
    trigger: { entityType: "work" as const, boardId: binding.boardId },
  };
}

/** No email/phone inference. Non-application triggers must be explicitly selected
 * by an administrator. Only the student's own converted lead or a named TEST
 * work card can become an activation source; CRM records remain independent. */
export async function availableVisaStageContexts(
  client: PoolClient,
  app: Application,
  actor: VisaWorkflowActor,
) {
  const choices: Array<Binding & { stageKey: string; name: string }> = [];
  const add = async (binding: Binding, name: string) => {
    try {
      const context = await readVisaStageContext(client, binding, app, actor);
      choices.push({ ...binding, ...context, name });
    } catch (error) {
      if (!(error instanceof VisaPreparationError)) throw error;
    }
  };
  await add(
    { entityType: "application", recordId: String(app.id) },
    String(app.id),
  );
  await add(
    { entityType: "student", recordId: String(app.studentId) },
    String(app.studentId),
  );
  const leads = (
    await client.query(
      `SELECT id FROM leads WHERE converted_student_id=$1 AND deleted_at IS NULL
    AND first_name ~* '^TEST\\y' AND email ~* '@example[.]invalid$' ORDER BY id LIMIT 100`,
      [app.studentId],
    )
  ).rows;
  for (const lead of leads)
    await add(
      { entityType: "lead", recordId: String(lead.id) },
      String(lead.id),
    );
  await client.query(
    "SELECT set_config('app.work_pipeline_tenant',current_setting('app.visa_preparation_tenant'),true)",
  );
  const cards = (
    await client.query(`SELECT c.id,c.board_id AS "boardId",c.document->>'title' AS name
    FROM local_work_pipelines.cards c JOIN local_work_pipelines.boards b ON b.tenant_id=c.tenant_id AND b.id=c.board_id
    WHERE c.tenant_id::text=current_setting('app.visa_preparation_tenant',true)
      AND b.document->>'name' ~* '^TEST\\y' AND c.document->>'title' ~* '^TEST\\y'
      AND b.document->>'archived'='false' AND c.document->>'removedAt' IS NULL ORDER BY c.id LIMIT 100`)
  ).rows;
  for (const card of cards)
    await add(
      { entityType: "work", recordId: card.id, boardId: card.boardId },
      card.name,
    );
  return choices;
}
