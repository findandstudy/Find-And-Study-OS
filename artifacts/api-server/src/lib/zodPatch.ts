import { z } from "zod";

/** PATCH is not CREATE: an omitted field must not receive its create default.
 * Zod 4 applies defaults within optional fields. Validate the original partial
 * schema first, then retain only supplied keys; never substitute raw values for
 * parsed/normalized ones. Explicit null, false, zero and empty strings survive.
 * Defaults inside a supplied nested object keep their existing semantics.
 */
export function sparsePartial<S extends z.ZodObject<any, any>>(schema: S) {
  const partial = schema.partial();
  return z.unknown().transform<Partial<z.output<S>>>((input, context) => {
    const parsed = partial.safeParse(input);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) context.addIssue({ ...issue });
      return z.NEVER;
    }
    const supplied = input as Record<string, unknown>;
    const output = parsed.data as Record<string, unknown>;
    for (const key of Object.keys(output)) {
      if (!Object.prototype.hasOwnProperty.call(supplied, key)) delete output[key];
      else if (supplied[key] === undefined) output[key] = undefined;
    }
    return output as Partial<z.output<S>>;
  });
}
