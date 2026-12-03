import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveEmbedAutomationSelection, resolveWidgetActive, normalizeOptionalPositiveId,
  type EmbedAutomationRepository,
} from "../src/lib/embedAutomationSelection";
import { preserveEmbedPipeline } from "../../edcons/src/lib/embedWidgetConfiguration";

const repository: EmbedAutomationRepository = {
  async bot(id) { return id === 1 || id === 2 ? { id, isActive: id === 1 } : undefined; },
  async pipeline(id) {
    return id === 10 ? { id, aiBotId: 1, isActive: true }
      : id === 20 ? { id, aiBotId: 2, isActive: false } : undefined;
  },
};
const none = { aiBotId: null, communicationPipelineId: null };

test("inactive imported widget retains its inactive bot and matching pipeline", async () => {
  assert.deepEqual(await resolveEmbedAutomationSelection(undefined, undefined,
    { aiBotId: 2, communicationPipelineId: 20 }, false, repository),
  { aiBotId: 2, communicationPipelineId: 20 });
});
test("activation revalidates retained references even without a binding change", async () => {
  await assert.rejects(resolveEmbedAutomationSelection(undefined, undefined,
    { aiBotId: 2, communicationPipelineId: 20 }, true, repository), /Active communication pipeline/);
  await assert.rejects(resolveEmbedAutomationSelection(undefined, undefined,
    { aiBotId: 2, communicationPipelineId: null }, true, repository), /Active AI bot/);
});
test("drafts cannot accept missing IDs or a pipeline owned by another bot", async () => {
  await assert.rejects(resolveEmbedAutomationSelection(999, null, none, false, repository), /AI bot/);
  await assert.rejects(resolveEmbedAutomationSelection(1, 999, none, false, repository), /pipeline/);
  await assert.rejects(resolveEmbedAutomationSelection(1, 20, none, false, repository), /different AI bot/);
});
test("active widget accepts only an existing active matching pair", async () => {
  assert.deepEqual(await resolveEmbedAutomationSelection(1, 10, none, true, repository),
    { aiBotId: 1, communicationPipelineId: 10 });
  await assert.rejects(resolveEmbedAutomationSelection(2, 10, none, true, repository), /Active AI bot/);
});
test("AI can be explicitly disabled without restoring an old pipeline", async () => {
  assert.deepEqual(await resolveEmbedAutomationSelection(null, null,
    { aiBotId: 2, communicationPipelineId: 20 }, true, repository), none);
});
test("metadata edits preserve the hidden pipeline; changing or clearing the bot releases it", () => {
  const current = { aiBotId: 2, communicationPipelineId: 20 };
  assert.equal(preserveEmbedPipeline(current, 2), 20);
  assert.equal(preserveEmbedPipeline(current, 1), null);
  assert.equal(preserveEmbedPipeline(current, null), null);
  assert.equal(preserveEmbedPipeline(null, 1), null);
});
test("an explicit inactive creation stays inactive; coercion cannot bypass activation guards", () => {
  assert.equal(resolveWidgetActive(false), false);
  assert.equal(resolveWidgetActive(undefined), true);
  assert.equal(resolveWidgetActive(undefined, false), false);
  for (const value of ["true", "false", 0, 1, null, {}]) assert.throws(() => resolveWidgetActive(value), /boolean/);
  for (const value of [true, {}, [], -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => normalizeOptionalPositiveId(value, "AI bot"), /Invalid/);
  }
});
