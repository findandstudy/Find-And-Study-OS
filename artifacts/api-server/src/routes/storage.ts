import { crmAction } from "../lib/auth";
import { Router, type IRouter, type Request, type Response } from "express";
import { z } from "zod";
import * as nodePath from "node:path";
import { ObjectStorageService, ObjectNotFoundError } from "../lib/objectStorage";
import { requireAuth } from "../lib/auth";
import { lockWriteActor, WriteAuthorityChanged } from "../lib/writeAuthority";
import { logOperationalError } from "../lib/operationalLog";
import {
  callerOwnsObject,
  canAccessGenericObject,
  canonicalizeKey,
  recordObjectOwner,
} from "../lib/objectAuthz";
import { checkAndIncrementRateLimit } from "../lib/pgRateLimiter";
import { validateApplicationDocumentFile, validateUploadedFile } from "../lib/fileUploadValidation";
import { processUpload, UploadProcessingBusyError, UploadTooLargeError } from "../lib/uploads/processUpload";
import {
  isValidLocalUploadPath,
  LocalUploadBusyError,
  LocalUploadConflictError,
  publishLocalUpload,
  UnsafeLocalUploadPathError,
} from "../lib/localUploadPublication";
import {
  socialMediaSyntheticFileName,
  validateSocialMediaBuffer,
} from "../lib/socialMediaAssets";
import { managedPopup, visiblePopup } from "../lib/popupScope";
import { getEffectivePermissionSet } from "../lib/permissions";
import { agentsTable, db, popupsTable } from "@workspace/db";
import { eq, and } from "drizzle-orm";
import { finalizeUploadGrant, issueUploadGrant } from "../lib/uploadGrant";
import { detectUploadedFileType } from "@workspace/file-upload-validation";
import { isAdminRole } from "@workspace/roles";

const RequestUploadUrlBody = z.object({
  name: z.string(),
  size: z.number(),
  contentType: z.string(),
  prefix: z.string().regex(/^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)*\/?$/).max(120).optional(),
});

const RequestUploadUrlResponse = z.object({
  uploadURL: z.string(),
  objectPath: z.string(),
  metadata: z.object({
    name: z.string(),
    size: z.number(),
    contentType: z.string(),
  }),
});

const FinalizeUploadBody = z.object({
  objectPath: z.string().min(1).max(1200),
});

const router: IRouter = Router();
const objectStorageService = new ObjectStorageService();

const UPLOAD_LIMIT = 30;
const UPLOAD_WINDOW_MS = 15 * 60 * 1000;
const LOCAL_UPLOAD_ABSOLUTE_MAX_BYTES = 25 * 1024 * 1024;

const INBOX_MEDIA_RULES: Record<string, { extensions: Set<string>; maxBytes: number }> = {
  "image/jpeg": { extensions: new Set(["jpg", "jpeg"]), maxBytes: 5 * 1024 * 1024 },
  "image/png": { extensions: new Set(["png"]), maxBytes: 5 * 1024 * 1024 },
  "video/mp4": { extensions: new Set(["mp4"]), maxBytes: 16 * 1024 * 1024 },
  "video/3gpp": { extensions: new Set(["3gp", "3gpp"]), maxBytes: 16 * 1024 * 1024 },
  "audio/mpeg": { extensions: new Set(["mp3"]), maxBytes: 16 * 1024 * 1024 },
  "audio/ogg": { extensions: new Set(["ogg", "opus"]), maxBytes: 16 * 1024 * 1024 },
  "audio/webm": { extensions: new Set(["webm"]), maxBytes: 16 * 1024 * 1024 },
  "audio/amr": { extensions: new Set(["amr"]), maxBytes: 16 * 1024 * 1024 },
  "audio/aac": { extensions: new Set(["aac"]), maxBytes: 16 * 1024 * 1024 },
  "audio/mp4": { extensions: new Set(["m4a"]), maxBytes: 16 * 1024 * 1024 },
};

const EMBED_LOGO_RULES: Record<string, Set<string>> = {
  "image/jpeg": new Set(["jpg", "jpeg"]),
  "image/png": new Set(["png"]),
  "image/webp": new Set(["webp"]),
};
const EMBED_LOGO_MAX_BYTES = 5 * 1024 * 1024;
const POPUP_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

function isPopupImagePath(path: string): boolean {
  const normalized = nodePath.posix.normalize(path).replace(/\/$/, "");
  return normalized === "branding/popups" || normalized.startsWith("branding/popups/");
}

async function isProvisionalAgentUser(userId: number): Promise<boolean> {
  const [agent] = await db
    .select({ accessTier: agentsTable.accessTier })
    .from(agentsTable)
    .where(eq(agentsTable.userId, userId))
    .limit(1);
  return !!agent && agent.accessTier !== "full";
}

class UploadBindingFailed extends Error {}

function uploadDenied(error: unknown, res: Response) {
  if (!(error instanceof WriteAuthorityChanged)) return false;
  res.status(403).json({ error: "Upload authorization changed" });
  return true;
}

router.post("/storage/uploads/request-url", crmAction("documents.upload", "catalog.edit", "settings.edit", "social.manage", "contract_templates.manage"), requireAuth, async (req: Request, res: Response) => {
  const userId = req.user!.id;
  const allowed = await checkAndIncrementRateLimit(`upload:${userId}`, UPLOAD_LIMIT, UPLOAD_WINDOW_MS);
  if (!allowed) {
    res.status(429).json({ error: "Too many upload requests. Try again later." });
    return;
  }

  const parsed = RequestUploadUrlBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Missing or invalid required fields" });
    return;
  }

  try {
    const { name, size, contentType, prefix } = parsed.data;

    // Refuse local aliases/reserved staging paths before issuing an ownership
    // grant for a URL that the local PUT handler would necessarily reject.
    if (process.env.STORAGE_DRIVER === "local" && prefix
      && !isValidLocalUploadPath(prefix.replace(/\/$/, ""))) {
      res.status(400).json({ error: "Invalid upload prefix" });
      return;
    }

    // Provisional applicants only need storage for the contract/onboarding
    // evidence shown in their limited portal. Do not let the generic upload
    // endpoint become a bypass around the provisional API gate.
    if (await isProvisionalAgentUser(userId)) {
      const isAgentOnboardingUpload = prefix === "agent-onboarding"
        || prefix?.startsWith("agent-onboarding/");
      if (!isAgentOnboardingUpload) {
        res.status(403).json({ error: "Only agency onboarding uploads are available before approval" });
        return;
      }
    }

    // Staff document uploads use STAFF_DOC_RULES (PDF/DOC/DOCX/JPG/PNG, up
    // to 25MB) — admin-only, gated by prefix `staff-documents/{userId}/`.
    // Generic uploads still go through the global validateUploadedFile policy.
    const isStaffDoc = !!prefix && /^staff-documents\/\d+\/?$/.test(prefix);
    const isStudentDocument = prefix === "student-documents" || prefix?.startsWith("student-documents/");
    const isInboxUpload = prefix === "inbox" || prefix?.startsWith("inbox/");
    const isEmbedLogo = prefix === "branding/embed-widget";
    const isPopupImage = prefix !== undefined && isPopupImagePath(prefix);
    if (isStudentDocument) {
      const validationError = validateApplicationDocumentFile(name, contentType, size);
      if (validationError) {
        res.status(validationError.type === "size_exceeded" ? 413 : 400).json({ error: validationError.message });
        return;
      }
    } else if (isStaffDoc) {
      const role = (req.user as { role?: string } | undefined)?.role;
      if (role !== "super_admin" && role !== "admin") {
        res.status(403).json({ error: "Staff document uploads are admin-only" });
        return;
      }
      const STAFF_DOC_MIMES = new Set([
        "application/pdf",
        "application/msword",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "image/jpeg",
        "image/png",
      ]);
      const STAFF_DOC_MAX = 25 * 1024 * 1024;
      if (!STAFF_DOC_MIMES.has(contentType)) {
        res.status(400).json({ error: "Unsupported file type for staff documents" });
        return;
      }
      if (size > STAFF_DOC_MAX) {
        res.status(413).json({ error: "Dosya boyutu 25MB sınırını aşıyor." });
        return;
      }
    } else if (isEmbedLogo) {
      const role = (req.user as { role?: string } | undefined)?.role;
      if (role !== "super_admin" && role !== "admin") {
        res.status(403).json({ error: "Embed branding uploads are admin-only" });
        return;
      }
      const normalizedContentType = contentType.toLowerCase();
      const extensions = EMBED_LOGO_RULES[normalizedContentType];
      const extension = nodePath.extname(name).slice(1).toLowerCase();
      if (!extensions || !extension || !extensions.has(extension)) {
        res.status(400).json({ error: "Logo must be a PNG, JPG or WebP image" });
        return;
      }
      if (size <= 0 || size > EMBED_LOGO_MAX_BYTES) {
        res.status(413).json({ error: "Logo must be smaller than 5 MB" });
        return;
      }
    } else if (isPopupImage) {
      if (!isAdminRole(req.user!.role)) {
        res.status(403).json({ error: "Popup image uploads are admin-only" });
        return;
      }
      const extension = nodePath.extname(name).slice(1).toLowerCase();
      const mime = contentType.toLowerCase();
      if (!Object.hasOwn(EMBED_LOGO_RULES, mime) || !EMBED_LOGO_RULES[mime].has(extension)) {
        res.status(415).json({ error: "Choose a JPG, PNG or WebP image" });
        return;
      }
      if (!Number.isSafeInteger(size) || size < 1 || size > POPUP_IMAGE_MAX_BYTES) {
        res.status(413).json({ error: "Popup image exceeds the 5 MB limit or is empty" });
        return;
      }
    } else if (isInboxUpload && INBOX_MEDIA_RULES[contentType.toLowerCase()]) {
      const normalizedContentType = contentType.toLowerCase();
      const rule = INBOX_MEDIA_RULES[normalizedContentType];
      const extension = nodePath.extname(name).slice(1).toLowerCase();
      if (!extension || !rule.extensions.has(extension)) {
        res.status(400).json({ error: "File extension does not match the selected inbox media type" });
        return;
      }
      if (size <= 0 || size > rule.maxBytes) {
        res.status(413).json({
          error: `Inbox media exceeds the ${Math.round(rule.maxBytes / (1024 * 1024))}MB limit`,
        });
        return;
      }
    } else {
      const validationError = validateUploadedFile(name, contentType, size);
      if (validationError) {
        const httpStatus = validationError.type === "size_exceeded" ? 413 : 400;
        res.status(httpStatus).json({ error: validationError.message });
        return;
      }
    }

    const uploadURL = await objectStorageService.getObjectEntityUploadURL(prefix);
    const objectPath = objectStorageService.normalizeObjectEntityPath(uploadURL);

    // Bind the object to its uploader so the generic download endpoint can
    // authorize access without trusting self-writable reference fields.
    await db.transaction(async tx => {
      await lockWriteActor(tx, req, isPopupImage ? ["settings.edit"] : []);
      const ownerRecorded = await recordObjectOwner(objectPath, userId, tx);
      if (!ownerRecorded) throw new UploadBindingFailed();
      if (!await issueUploadGrant({
        objectPath, uploadedBy: userId, expectedSize: size, expectedContentType: contentType,
      }, tx)) throw new UploadBindingFailed();
    });

    res.setHeader("Cache-Control", "private, no-store");
    res.json(
      RequestUploadUrlResponse.parse({
        uploadURL,
        objectPath,
        metadata: { name, size, contentType },
      }),
    );
  } catch (error) {
    if (uploadDenied(error, res)) return;
    if (error instanceof UploadBindingFailed) {
      res.status(503).json({ error: "Upload authorization could not be established" });
      return;
    }
    logOperationalError("documents.upload_failed", error);
    res.status(500).json({ error: "Failed to generate upload URL" });
  }
});

// Cloud drivers cannot call back into the API when a signed PUT completes.
// The client explicitly finalizes the object; the server reads authoritative
// provider metadata and exact bytes, then seals their digest in the durable
// grant. Local PUTs finalize inside their authenticated handler below.
router.post("/storage/uploads/finalize", crmAction("documents.upload", "catalog.edit", "settings.edit", "social.manage", "contract_templates.manage"), requireAuth, async (req: Request, res: Response) => {
  const parsed = FinalizeUploadBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid upload finalization request" });
    return;
  }
  const objectPath = parsed.data.objectPath;
  if (!(await callerOwnsObject(req.user!.id, objectPath))) {
    res.status(403).json({ error: "Upload target is not owned by the current user" });
    return;
  }
  try {
    const file = await objectStorageService.getObjectEntityFile(objectPath);
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size);
    const contentType = String(metadata.contentType ?? "").split(";", 1)[0].trim().toLowerCase();
    if (!Number.isSafeInteger(size) || size <= 0 || size > LOCAL_UPLOAD_ABSOLUTE_MAX_BYTES || !contentType) {
      res.status(400).json({ error: "Uploaded object metadata is invalid" });
      return;
    }
    const [bytes] = await file.download();
    if (bytes.length !== size) {
      res.status(409).json({ error: "Uploaded object changed during finalization" });
      return;
    }
    const finalized = await db.transaction(async tx => {
      await lockWriteActor(tx, req, isPopupImagePath(canonicalizeKey(objectPath)) ? ["settings.edit"] : []);
      return finalizeUploadGrant({
        objectPath, uploadedBy: req.user!.id, declaredSize: size, declaredContentType: contentType, bytes, contentType,
      }, tx);
    });
    if (!finalized.ok) {
      const status = finalized.reason === "expired" ? 410
        : finalized.reason === "not_found" ? 404
          : 409;
      res.status(status).json({ error: "Upload grant could not be finalized", code: finalized.reason });
      return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ ok: true, replayed: finalized.replayed, sha256: finalized.sha256 });
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "Uploaded object was not found" });
      return;
    }
    if (uploadDenied(error, res)) return;
    logOperationalError("documents.upload_failed", error);
    res.status(500).json({ error: "Upload finalization failed" });
  }
});

// ── Local-driver upload handler ───────────────────────────────────────────────
// Only active when STORAGE_DRIVER=local. The client PUTs file bytes directly
// to this endpoint (same contract as a GCS signed-URL PUT). The :encoded
// segment is the base64url of the relative path inside STORAGE_LOCAL_DIR.

router.put("/storage/local-upload/:encoded", crmAction("documents.upload", "catalog.edit", "settings.edit", "social.manage", "contract_templates.manage"), requireAuth, async (req: Request, res: Response) => {
  if ((process.env.STORAGE_DRIVER ?? "replit") !== "local") {
    res.status(404).json({ error: "Not found" });
    return;
  }

  const rawEncoded = req.params["encoded"];
  const encoded = Array.isArray(rawEncoded) ? rawEncoded[0] : rawEncoded;
  let relPath: string;
  try {
    relPath = Buffer.from(encoded, "base64url").toString();
  } catch {
    res.status(400).json({ error: "Invalid upload token" });
    return;
  }

  if (!isValidLocalUploadPath(relPath)) {
    res.status(400).json({ error: "Invalid path" });
    return;
  }

  const popupImage = isPopupImagePath(relPath);
  if (popupImage && !isAdminRole(req.user!.role)) {
    res.status(403).json({ error: "Popup image uploads are admin-only" });
    return;
  }

  if (await isProvisionalAgentUser(req.user!.id) && !relPath.startsWith("agent-onboarding/")) {
    res.status(403).json({ error: "Only agency onboarding uploads are available before approval" });
    return;
  }

  const localDir = process.env.STORAGE_LOCAL_DIR ?? "";
  if (!localDir) {
    res.status(500).json({ error: "STORAGE_LOCAL_DIR not configured" });
    return;
  }

  // The upload URL is only an encoded storage path, not a secret. Require the
  // authenticated caller to be the user who requested that path so leaked or
  // guessed URLs cannot overwrite another user's private object.
  const userId = req.user!.id;
  if (!(await callerOwnsObject(userId, relPath))) {
    res.status(403).json({ error: "Upload target is not owned by the current user" });
    return;
  }

  const contentLengthHeader = req.headers["content-length"];
  const contentLength = typeof contentLengthHeader === "string" ? Number(contentLengthHeader) : Number.NaN;
  const maxBytes = popupImage ? POPUP_IMAGE_MAX_BYTES : LOCAL_UPLOAD_ABSOLUTE_MAX_BYTES;
  const sizeError = popupImage ? "Popup image exceeds the 5 MB limit" : "Upload exceeds the 25MB absolute limit";
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    res.status(413).json({ error: sizeError });
    return;
  }

  try {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    for await (const chunk of req) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      receivedBytes += buffer.length;
      if (receivedBytes > maxBytes) {
        res.status(413).json({ error: sizeError });
        return;
      }
      chunks.push(buffer);
    }
    const rawBody = Buffer.concat(chunks);
    const contentType = (req.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim();
    if (popupImage) {
      const mime = contentType.toLowerCase();
      const detected = Object.hasOwn(EMBED_LOGO_RULES, mime)
        ? await detectUploadedFileType(rawBody).catch(() => undefined)
        : undefined;
      if (!detected || detected.mime !== mime) {
        res.status(415).json({ error: "The uploaded file is not a supported popup image" });
        return;
      }
    }

    // Single chokepoint: any file above the portal-ready target is
    // compressed here before it ever touches disk, so everything downstream
    // (portal adapters, /api/documents/:id/file) sees an already-small file.
    let body: Buffer = rawBody;
    let finalContentType = contentType;
    const localInboxMediaRule = INBOX_MEDIA_RULES[contentType.toLowerCase()];
    const isSocialMediaUpload = relPath.startsWith("social-media/staging/");
    const isAudioOrVideo = contentType.startsWith("audio/") || contentType.startsWith("video/");
    if (isAudioOrVideo && !localInboxMediaRule && !isSocialMediaUpload) {
      res.status(400).json({ error: "Unsupported inbox media type" });
      return;
    }
    if (!isSocialMediaUpload && localInboxMediaRule && rawBody.length > localInboxMediaRule.maxBytes) {
      res.status(413).json({
        error: `Inbox media exceeds the ${Math.round(localInboxMediaRule.maxBytes / (1024 * 1024))}MB limit`,
      });
      return;
    }

    // Inbox audio/video is already constrained by the exact MIME allowlist
    // above. Passing it through the document compressor would apply the
    // unrelated 15MB document cap and reject otherwise valid WhatsApp media.
    if (isSocialMediaUpload) {
      try {
        await validateSocialMediaBuffer({
          fileName: socialMediaSyntheticFileName(contentType),
          mimeType: contentType,
          buffer: rawBody,
        });
      } catch {
        res.status(400).json({ error: "Social media file content is invalid" });
        return;
      }
    } else if (!isAudioOrVideo) {
      try {
        const processed = await processUpload(rawBody, nodePath.basename(relPath), contentType);
        body = Buffer.from(processed.buffer);
        finalContentType = processed.mime;
      } catch (err) {
        if (err instanceof UploadTooLargeError) {
          res.status(413).json({ error: err.message });
          return;
        }
        if (err instanceof UploadProcessingBusyError) {
          res.setHeader("Retry-After", "1");
          res.status(503).json({ error: "Upload processing is busy" });
          return;
        }
        logOperationalError("documents.upload_failed", err);
        res.status(400).json({ error: "Uploaded file could not be processed" });
        return;
      }
    }

    // The expensive decode happens before opening a transaction. Keep the
    // actor, exact owner and grant locked across immutable file publication.
    // A failed publication rolls the claim back. A lost COMMIT response can
    // be retried with the same bytes without replacing a different object.
    const finalized = await db.transaction(async tx => {
      await lockWriteActor(tx, req, popupImage ? ["settings.edit"] : []);
      const grant = await finalizeUploadGrant({
        objectPath: relPath, uploadedBy: userId, declaredSize: rawBody.length,
        declaredContentType: contentType, bytes: body, contentType: finalContentType,
      }, tx);
      if (!grant.ok) return grant;
      await publishLocalUpload({ root: localDir, relativePath: relPath, body, contentType: finalContentType });
      return grant;
    });
    if (!finalized.ok) {
      console.error(`[local-upload] durable grant finalization failed: ${finalized.reason}`);
      res.status(finalized.reason === "expired" ? 410 : 409).json({ error: "Upload grant could not be finalized" });
      return;
    }

    res.status(200).json({ ok: true, replayed: finalized.replayed });
  } catch (error) {
    if (error instanceof LocalUploadBusyError) {
      res.setHeader("Retry-After", "1");
      res.status(503).json({ error: "Upload is in progress; retry shortly" });
      return;
    }
    if (error instanceof LocalUploadConflictError) {
      res.status(409).json({ error: "Upload target already exists; request a new upload URL" });
      return;
    }
    if (error instanceof UnsafeLocalUploadPathError) {
      res.status(400).json({ error: "Invalid upload target" });
      return;
    }
    if (uploadDenied(error, res)) return;
    logOperationalError("documents.upload_failed", error);
    res.status(500).json({ error: "Failed to store file" });
  }
});

// Historical inbox rows still reference /storage/public-objects/* even though
// the underlying objects were never public. Keep the route as a compatibility
// alias, but enforce the exact same session and object-level authorization as
// /storage/objects/*. Truly public branding has its own narrow route below.
router.get("/storage/public-objects/*filePath", crmAction("session.self"), requireAuth, async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;

    if (filePath.includes("..") || filePath.includes("\\")) {
      res.status(400).json({ error: "Invalid path" });
      return;
    }

    const objectKey = canonicalizeKey(filePath);
    if (!objectKey) {
      res.status(400).json({ error: "Invalid path" });
      return;
    }

    if (isPopupImagePath(objectKey)) {
      res.status(403).json({ error: "Use the scoped notification image URL" }); return;
    }
    const allowed = await canAccessGenericObject(
      { ...req.user!, indirect: !!(req.apiTokenAuth || req.impersonatedSession) },
      objectKey,
    );
    if (!allowed) {
      res.status(403).json({ error: "Access denied" });
      return;
    }

    const objectFile = await objectStorageService.getObjectEntityFile(`/objects/${objectKey}`);
    await objectStorageService.streamObjectToResponse(req, res, objectFile, { cacheControl: "private, no-store" });
  } catch (error) {
    logOperationalError("documents.operation_failed", error);
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "Object not found" });
      return;
    }
    res.status(500).json({ error: "Failed to serve object" });
  }
});

// Logos uploaded for public embed widgets must be readable by visitors who do
// not have a CRM session. Keep this route deliberately narrow: it can expose
// only objects written under branding/embed-widget/.
router.get("/storage/public-branding/*filePath", async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;

    if (
      !filePath.startsWith("embed-widget/") ||
      filePath.includes("..") ||
      filePath.includes("\\")
    ) {
      res.status(400).json({ error: "Invalid branding path" });
      return;
    }

    const objectFile = await objectStorageService.getObjectEntityFile(
      `/objects/branding/${filePath}`,
    );
    const [metadata] = await objectFile.getMetadata();
    const contentType = metadata.contentType ?? "";
    if (!EMBED_LOGO_RULES[contentType.toLowerCase()]) {
      res.status(415).json({ error: "Branding asset is not a supported image" });
      return;
    }

    res.setHeader("X-Content-Type-Options", "nosniff");
    await objectStorageService.streamObjectToResponse(req, res, objectFile, {
      cacheControl: "public, max-age=86400, immutable",
    });
  } catch (error) {
    logOperationalError("documents.operation_failed", error);
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "File not found" });
      return;
    }
    res.status(500).json({ error: "Failed to serve branding asset" });
  }
});

// Public detail pages may reference only immutable AI-generated WebP files
// written under the dedicated website-ai namespace. This deliberately does
// not expose the general private object tree.
router.get("/storage/public-website-assets/*filePath", async (req: Request, res: Response) => {
  try {
    const raw = req.params.filePath;
    const filePath = Array.isArray(raw) ? raw.join("/") : raw;
    if (!/^detail-pages\/(?:destination|city|university|program)\/\d+\/(?:hero|gallery)-\d+\/[0-9a-f]{64}\.webp$/.test(filePath)) {
      res.status(400).json({ error: "Invalid website asset path" });
      return;
    }
    const objectFile = await objectStorageService.getObjectEntityFile(`/objects/website-ai/${filePath}`);
    const [metadata] = await objectFile.getMetadata();
    if (String(metadata.contentType ?? "").toLowerCase() !== "image/webp") {
      res.status(415).json({ error: "Website asset is not a supported image" });
      return;
    }
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    await objectStorageService.streamObjectToResponse(req, res, objectFile, {
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
    });
  } catch (error) {
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "File not found" });
      return;
    }
    logOperationalError("documents.operation_failed", error);
    res.status(500).json({ error: "Failed to serve website asset" });
  }
});

router.get("/storage/objects/*path", crmAction("session.self"), requireAuth, async (req: Request, res: Response) => {
  try {
    const raw = req.params.path;
    const wildcardPath = Array.isArray(raw) ? raw.join("/") : raw;

    if (wildcardPath.includes("..") || wildcardPath.includes("\\")) {
      res.status(400).json({ error: "Invalid path" });
      return;
    }

    // Targeted announcements share a storage prefix with branding but have
    // a narrower audience. Resolve it again for every private image read.
    const isBrandingAsset = wildcardPath.startsWith("branding/") || wildcardPath.startsWith("logo/");
    const key = nodePath.posix.normalize(canonicalizeKey(wildcardPath));
    if (isPopupImagePath(key)) {
      const user = req.user!;
      if (key !== wildcardPath || req.apiTokenAuth || req.impersonatedSession) {
        res.status(403).json({ error: "Access denied" }); return;
      }
      const admin = isAdminRole(user.role);
      const grants = admin ? await getEffectivePermissionSet(user) : null;
      const canPreview = grants?.has("settings.edit") && await callerOwnsObject(user.id, key);
      if (!canPreview) {
        const [allowed] = !admin || grants?.has("settings.view") ?
          await db.select({ id: popupsTable.id }).from(popupsTable).where(and(
            eq(popupsTable.imageUrl, "/api/storage/objects/" + key),
            admin ? managedPopup(user) : visiblePopup(user),
          )).limit(1) : [];
        if (!allowed) { res.status(403).json({ error: "Access denied" }); return; }
      }
    } else if (!isBrandingAsset) {
      const allowed = await canAccessGenericObject(
        { ...req.user!, indirect: !!(req.apiTokenAuth || req.impersonatedSession) },
        wildcardPath,
      );
      if (!allowed) {
        res.status(403).json({ error: "Access denied" });
        return;
      }
    }

    const objectPath = `/objects/${wildcardPath}`;
    const objectFile = await objectStorageService.getObjectEntityFile(objectPath);

    const downloadName = req.query.download as string | undefined;
    if (downloadName) {
      res.setHeader("Content-Disposition", `attachment; filename="${encodeURIComponent(downloadName)}"`);
    }

    await objectStorageService.streamObjectToResponse(req, res, objectFile, { cacheControl: "private, no-store" });
  } catch (error) {
    logOperationalError("documents.operation_failed", error);
    if (error instanceof ObjectNotFoundError) {
      res.status(404).json({ error: "Object not found" });
      return;
    }
    res.status(500).json({ error: "Failed to serve object" });
  }
});

export default router;
