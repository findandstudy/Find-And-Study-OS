import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// Orval's v3 emitter chains uuid() on a coerced string. Zod 4.6 no longer
// exposes that method. Keep string coercion, then validate the UUID: do not
// replace this with a non-coercing UUID schema or change unrelated output.
export function normalizeCoercedUuidSchemas(source) {
  return source.replaceAll(
    "zod.coerce.string().uuid()",
    "zod.coerce.string().pipe(zod.string().uuid())",
  );
}

export async function normalizeGeneratedZodApi() {
  const file = new URL("../../api-zod/src/generated/api.ts", import.meta.url);
  const source = await readFile(file, "utf8");
  const normalized = normalizeCoercedUuidSchemas(source);
  if (normalized !== source) await writeFile(file, normalized, "utf8");
  console.log(`[api-zod] coerced UUID compatibility: ${source.split("zod.coerce.string().uuid()").length - 1} replacements`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await normalizeGeneratedZodApi();
}
