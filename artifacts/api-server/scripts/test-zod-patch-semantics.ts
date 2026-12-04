import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { sparsePartial } from "../src/lib/zodPatch";

const create = z.object({
  title: z.string().trim().min(1),
  tools: z.array(z.string()).default([]),
  enabled: z.boolean().default(true),
  rate: z.number().min(0).default(0.7),
  notes: z.string().default("initial"),
  nullable: z.string().nullable().default("initial"),
  nested: z.object({ mode: z.string().default("manual") }).default({ mode: "manual" }),
}).strict();
const patch = sparsePartial(create);

test("partial update never manufactures defaults for omitted keys", () => {
  assert.deepEqual(patch.parse({ title: "  updated  " }), { title: "updated" });
  assert.deepEqual(patch.parse({}), {});
  assert.deepEqual(create.parse({ title: "created" }), { title: "created", tools: [], enabled: true, rate: 0.7, notes: "initial", nullable: "initial", nested: { mode: "manual" } });
});

test("explicit null false zero empty array and empty string remain distinguishable", () => {
  const supplied = { tools: [], enabled: false, rate: 0, notes: "", nullable: null };
  assert.deepEqual(patch.parse(supplied), supplied);
});

test("explicit undefined retains v3 optional semantics without introducing defaults", () => {
  assert.deepEqual(patch.parse({ enabled: undefined }), { enabled: undefined });
});

test("defaults within a supplied nested object remain unchanged", () => {
  assert.deepEqual(patch.parse({ nested: {} }), { nested: { mode: "manual" } });
});

test("strict unknown keys and invalid values fail with original issue paths", () => {
  for (const body of [null, [], "invalid", { enabled: "true" }, { unexpected: 1 }]) assert.equal(patch.safeParse(body).success, false);
  const failed = patch.safeParse({ rate: -1 });
  assert.equal(failed.success, false);
  if (!failed.success) assert.deepEqual(failed.error.issues[0]!.path, ["rate"]);
});

test("nonempty PATCH refinement runs after absent defaults have been removed", () => {
  const nonempty = patch.refine(value => Object.keys(value).length > 0, "At least one field is required");
  assert.equal(nonempty.safeParse({}).success, false);
  assert.deepEqual(nonempty.parse({ rate: 0 }), { rate: 0 });
});
