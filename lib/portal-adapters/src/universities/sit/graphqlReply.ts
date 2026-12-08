import { z } from "zod";

type SitReadFailure = {
  code: "auth_failed" | "portal_changed" | "portal_unavailable";
  reason: string;
  retryTransport?: boolean;
};

export type SitGraphqlReply<T> =
  | { ok: true; data: T }
  | { ok: false; failure: SitReadFailure };

const graphqlEnvelope = z.object({
  data: z.unknown().optional(),
  errors: z.array(z.object({
    message: z.string().optional(),
    extensions: z.object({ code: z.string().optional() }).optional(),
  })).optional(),
});

const authErrorCodes = new Set(["UNAUTHENTICATED", "UNAUTHORIZED", "FORBIDDEN", "PGRST301", "PGRST303"]);
const authErrorMessage = /^(unauthenticated|unauthorized|invalid (jwt|token)|jwt expired|permission denied)\b/i;

/** Classify data without copying request values, body text or parser errors into diagnostics. */
export function classifySitGraphqlReply<S extends z.ZodTypeAny>(
  response: { status: number; bodyText: string; threw: string },
  schema: S,
): SitGraphqlReply<z.infer<S>> {
  const { status, bodyText, threw } = response;
  if (threw || status === 0 || status === 408 || status >= 500) {
    return { ok: false, failure: { code: "portal_unavailable", reason: "transport", retryTransport: true } };
  }
  if (status === 429) {
    return { ok: false, failure: { code: "portal_unavailable", reason: "rate_limited" } };
  }
  if (status === 401 || status === 403 || status === 419 || (status >= 300 && status < 400)) {
    return { ok: false, failure: { code: "auth_failed", reason: "session_rejected" } };
  }
  if (/^\s*(?:<!doctype\s+html|<html|<head|<body|<form)\b/i.test(bodyText)) {
    return { ok: false, failure: { code: "auth_failed", reason: "unexpected_html" } };
  }
  if (status < 200 || status >= 300) {
    return { ok: false, failure: { code: "portal_changed", reason: "unexpected_status" } };
  }

  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return { ok: false, failure: { code: "portal_changed", reason: "non_json" } };
  }
  const envelope = graphqlEnvelope.safeParse(body);
  if (!envelope.success) {
    return { ok: false, failure: { code: "portal_changed", reason: "invalid_envelope" } };
  }
  if (envelope.data.errors?.length) {
    const rejected = envelope.data.errors.some((error) =>
      authErrorCodes.has(error.extensions?.code ?? "") || authErrorMessage.test(error.message?.trim() ?? ""),
    );
    return rejected
      ? { ok: false, failure: { code: "auth_failed", reason: "graphql_auth" } }
      : { ok: false, failure: { code: "portal_changed", reason: "graphql_error" } };
  }
  if (envelope.data.data == null) {
    return { ok: false, failure: { code: "portal_changed", reason: "missing_data", retryTransport: true } };
  }
  const parsed = schema.safeParse(envelope.data.data);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: { code: "portal_changed", reason: "invalid_data_shape" } };
}
