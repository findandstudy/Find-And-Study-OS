import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { normalizeCoercedUuidSchemas } from "./normalize-zod-coercion.mjs";

const { z } = createRequire(new URL("../../api-zod/package.json", import.meta.url))("zod");

test("postprocessing changes only UUID chaining and is idempotent", () => {
  const input = 'const Id = zod.coerce.string().uuid(); const Other = zod.coerce.string().min(1);';
  const expected = 'const Id = zod.coerce.string().pipe(zod.string().uuid()); const Other = zod.coerce.string().min(1);';
  assert.equal(normalizeCoercedUuidSchemas(input), expected);
  assert.equal(normalizeCoercedUuidSchemas(expected), expected);
});

test("piped UUID preserves coercion and rejects invalid values", () => {
  const schema = z.coerce.string().pipe(z.string().uuid());
  const uuid = "550e8400-e29b-41d4-a716-446655440000";
  assert.equal(schema.parse(uuid), uuid);
  assert.equal(schema.parse({ toString: () => uuid }), uuid);
  for (const invalid of [undefined, null, 19, "not-a-uuid", " " + uuid, uuid + " "]) {
    assert.equal(schema.safeParse(invalid).success, false);
  }
});

test("checked-in generated API contains exactly fourteen compatible UUID coercions", async () => {
  const generated = await readFile(new URL("../../api-zod/src/generated/api.ts", import.meta.url), "utf8");
  assert.equal(generated.split("zod.coerce.string().uuid()").length - 1, 0);
  assert.equal(generated.split("zod.coerce.string().pipe(zod.string().uuid())").length - 1, 14);
});
