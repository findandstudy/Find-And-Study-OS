import { createHash } from "node:crypto";
import sharp from "sharp";
import type { PoolClient } from "pg";
import type { VisaCase, VisaReportBranding } from "@workspace/api-zod";
import { ObjectStorageService } from "../objectStorage";
import { readBoundedDocumentStream } from "../documentByteLimits";
import { captureContractLogoSnapshot } from "../contractPdfAssets";
import { VisaPreparationError } from "./catalog";

export function reportColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : fallback;
}

/** Reads only the server-selected owner's configured logo, never a request URL.
 * No HTTP request or remote storage SDK is permitted in this staging slice. */
export async function snapshotVisaLogo(raw: string | null | undefined) {
  if (!raw) return undefined;
  if (raw.length > 1500000)
    throw new VisaPreparationError(422, "branding_logo_limit");
  const origin = new URL(
    process.env.APP_BASE_URL || "https://staging.findandstudy.com",
  ).origin;
  let bytes: Buffer;
  if (raw.startsWith("data:image/")) {
    const match =
      /^data:image\/(?:png|jpeg|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(raw);
    if (!match) throw new VisaPreparationError(422, "branding_logo_invalid");
    bytes = Buffer.from(match[1], "base64");
  } else {
    const url = new URL(raw, origin);
    if (url.origin !== origin || url.search || url.hash)
      throw new VisaPreparationError(422, "branding_logo_local_required");
    if (
      url.pathname.startsWith(
        "/api/storage/public-branding/embed-widget/contract-logo-",
      )
    ) {
      const snapshot = await captureContractLogoSnapshot(url.href, {
        localOnly: true,
        trustedLogoUrls: [url.href],
      });
      if (!snapshot)
        throw new VisaPreparationError(422, "branding_logo_invalid");
      return snapshot;
    }
    if (process.env.STORAGE_DRIVER !== "local")
      throw new VisaPreparationError(422, "branding_logo_local_required");
    const storage = new ObjectStorageService();
    const path = url.pathname.startsWith("/api/storage/objects/")
      ? "/objects/" + url.pathname.slice("/api/storage/objects/".length)
      : storage.normalizeObjectEntityPath(url.pathname);
    if (!path.startsWith("/objects/") || /[\\%]|\.\./.test(path))
      throw new VisaPreparationError(422, "branding_logo_invalid");
    const file = await storage.getObjectEntityFile(path, {
      requireCancellableRead: true,
    });
    bytes = Buffer.from(
      await readBoundedDocumentStream(file.createReadStream(), {
        maxBytes: 1024 * 1024,
        readTimeoutMs: 5000,
      }),
    );
  }
  const image = sharp(bytes, {
    animated: false,
    failOn: "warning",
    limitInputPixels: 16000000,
  });
  const metadata = await image.metadata();
  if (!["png", "jpeg", "webp"].includes(metadata.format || ""))
    throw new VisaPreparationError(422, "branding_logo_invalid");
  const png = await image
    .rotate()
    .resize({
      width: 1024,
      height: 1024,
      fit: "inside",
      withoutEnlargement: true,
    })
    .png()
    .toBuffer();
  if (png.length > 256 * 1024)
    throw new VisaPreparationError(422, "branding_logo_limit");
  return {
    sourceUrl: origin + "/visa-report-branding.png",
    dataUrl: "data:image/png;base64," + png.toString("base64"),
    sha256: createHash("sha256").update(png).digest("hex"),
  };
}

export async function resolveVisaReportBranding(
  client: PoolClient,
  item: VisaCase,
): Promise<VisaReportBranding> {
  // NEW reports use current, mutually consistent ownership, never the viewing
  // actor or a revoked frozen agency. Existing report snapshots/PDFs are intact.
  const agentActorId = item.application.agentActorId;
  const binding = item.application.recordBinding;
  let agentRecordId = binding?.agentId;
  if (binding) {
    const { rows } = await client.query<{ agentId: number | null }>(
      `SELECT CASE WHEN a.agent_id=s.agent_id THEN g.id ELSE NULL END AS "agentId"
       FROM applications a JOIN students s ON s.id=a.student_id
       LEFT JOIN agents g ON g.id=a.agent_id AND g.status='active' AND g.deleted_at IS NULL
       WHERE a.id=$1 AND s.id=$2 AND a.deleted_at IS NULL AND s.deleted_at IS NULL
       FOR SHARE OF a,s`,
      [binding.applicationId, binding.studentId],
    );
    if (rows.length !== 1)
      throw new VisaPreparationError(409, "branding_owner_unavailable");
    agentRecordId = rows[0].agentId ?? undefined;
  }
  const agency =
    (binding ? !agentRecordId : agentActorId === null)
      ? null
      : (
          await client.query(
            `SELECT id, company_name AS name, business_name AS business, logo_url AS logo,
      primary_brand_color AS primary, secondary_brand_color AS accent
     FROM agents WHERE ${agentRecordId ? "id" : "user_id"}=$1 AND deleted_at IS NULL AND status='active'`,
            [agentRecordId ?? agentActorId],
          )
        ).rows;
  if (agency && agency.length !== 1)
    throw new VisaPreparationError(409, "branding_owner_unavailable");
  const row = agency
    ? agency[0]
    : (
        await client.query(
          `SELECT COALESCE(public_brand_name,company_name) AS name,
      COALESCE(pdf_logo_url,logo_url) AS logo,
      COALESCE(pdf_primary_color,theme_primary) AS primary,
      COALESCE(pdf_accent_color,theme_accent) AS accent FROM settings ORDER BY id LIMIT 1`,
        )
      ).rows[0] || {};
  const logo = await snapshotVisaLogo(row.logo);
  return {
    owner: agency ? "agency" : "platform",
    ownerId: agency ? row.id : null,
    name: String(row.business || row.name || "Find And Study").slice(0, 160),
    primaryColor: reportColor(row.primary, "#153c78"),
    accentColor: reportColor(row.accent, "#2563eb"),
    ...(logo ? { logo } : {}),
  };
}
