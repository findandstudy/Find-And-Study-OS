import { createHmac, timingSafeEqual } from "node:crypto";

const MEASUREMENT_TTL_MS = 60 * 60_000;
const MEASUREMENT_PURPOSE = "embed-measurement:v1:";

function webUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** The widget's display/CORS policy may allow subdomains or any site.
 * Measurement uses only explicitly registered origins.
 */
export function registeredEmbedMeasurementOrigin(page: unknown, domains: unknown): string | null {
  const url = webUrl(page);
  if (!url || !Array.isArray(domains)) return null;
  for (const domain of domains) {
    if (typeof domain !== "string" || !domain.trim()) continue;
    const value = domain.trim();
    const registered = webUrl(value.includes("://") ? value : `https://${value}`);
    if (registered?.origin === url.origin && registered.pathname === "/" && !registered.search && !registered.hash) {
      return url.origin;
    }
  }
  return null;
}

export type EmbedMeasurementContext = { origin: string; token: string };

export function signEmbedMeasurementContext(
  secret: string,
  slug: string,
  origin: string,
  now = Date.now(),
): EmbedMeasurementContext {
  const payload = Buffer.from(JSON.stringify({ slug, origin, expiresAt: now + MEASUREMENT_TTL_MS })).toString("base64url");
  const mac = createHmac("sha256", secret).update(MEASUREMENT_PURPOSE + payload).digest("base64url");
  return { origin, token: `${payload}.${mac}` };
}

export function verifyEmbedMeasurementOrigin(
  secret: string,
  token: unknown,
  slug: string,
  domains: unknown,
  now = Date.now(),
): string | null {
  if (typeof token !== "string" || token.length > 1024) return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const supplied = Buffer.from(signature, "utf8");
  const expected = Buffer.from(createHmac("sha256", secret).update(MEASUREMENT_PURPOSE + payload).digest("base64url"), "utf8");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const { slug: boundSlug, origin, expiresAt } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (boundSlug !== slug || !Number.isSafeInteger(expiresAt) || now >= expiresAt) return null;
    return registeredEmbedMeasurementOrigin(origin, domains);
  } catch {
    return null;
  }
}

/** A parent can report a path on its registered origin, never on a different site. */
export function embedMeasurementPage(origin: string, address: unknown): string | null {
  if (address == null || address === "") return origin;
  const url = webUrl(address);
  return url?.origin === origin ? (url.origin + url.pathname).slice(0, 500) : null;
}
