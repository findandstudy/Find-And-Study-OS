import { type File } from "@google-cloud/storage";
import { Readable } from "stream";
import { pipeline } from "node:stream/promises";
import { createHash, randomUUID } from "crypto";
import * as fsPromises from "node:fs/promises";
import { close, constants, createReadStream as fsCreateReadStream, fstat, open, read, type Stats } from "node:fs";
import { isValidLocalUploadPath, localUploadLockPath, LocalUploadBusyError, publishLocalUpload } from "./localUploadPublication";
import * as nodePath from "node:path";
import type { Request, Response as ExpressResponse } from "express";
import {
  createGcsClient,
  ObjectUploadTimeoutError,
} from "@workspace/object-storage";
import {
  type ObjectAclPolicy,
  ObjectPermission,
  canAccessObject,
  getObjectAclPolicy,
  setObjectAclPolicy,
} from "./objectAcl";

export { ObjectUploadTimeoutError };

// ── Common file handle interface ──────────────────────────────────────────────
// Both the GCS File (replit driver) and LocalStorageFile (local driver) satisfy
// this interface.  All callers of getObjectEntityFile() use this type so they
// don't need to know which driver is active, and don't trigger TypeScript union
// overload incompatibility errors from the different stream implementations.

export interface ObjectFileHandle {
  createReadStream(opts?: { start?: number; end?: number }): Readable;
  download(opts?: { start?: number; end?: number }): Promise<[Buffer]>;
  delete(opts?: { ignoreNotFound?: boolean }): Promise<void>;
  getMetadata(): Promise<[{ contentType?: string; size?: number | string }]>;
  exists(): Promise<[boolean]>;
}

// Replit sidecar endpoint — used by signObjectURL for pre-signed URL generation.
const REPLIT_SIDECAR_ENDPOINT = "http://127.0.0.1:1106";

const UPLOAD_TIMEOUT_MS = 30_000;

// Lazily create GCS client only when the replit storage driver is actually used.
let _gcsClient: ReturnType<typeof createGcsClient> | null = null;
function getGcsClient() {
  if (!_gcsClient) _gcsClient = createGcsClient();
  return _gcsClient;
}

// ── Driver selection ──────────────────────────────────────────────────────────
// Set STORAGE_DRIVER=local on VPS to use local-disk storage instead of Replit
// Object Storage (GCS). Default is "replit" so existing behaviour is unchanged.

function isLocalDriver(): boolean {
  return (process.env.STORAGE_DRIVER ?? "replit") === "local";
}

function getLocalStorageDir(): string {
  const dir = process.env.STORAGE_LOCAL_DIR ?? "";
  if (!dir) {
    throw new Error(
      "STORAGE_LOCAL_DIR is not set. Set it to the absolute path where files " +
        "should be stored (e.g. /var/www/apply.findandstudy.com/storage)."
    );
  }
  return dir;
}

function isWithinRoot(root: string, candidate: string): boolean {
  const relative = nodePath.relative(root, candidate);
  return relative === "" || (!relative.startsWith(`..${nodePath.sep}`) && relative !== ".." && !nodePath.isAbsolute(relative));
}

type FileIdentity = Pick<Stats, "dev" | "ino" | "birthtimeMs">;
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
function matchesFile(stat: Stats, expected?: FileIdentity) {
  return stat.isFile() && stat.nlink === 1 && (!expected ||
    (expected.dev === stat.dev && expected.ino === stat.ino && expected.birthtimeMs === stat.birthtimeMs));
}

function checkLocalKey(key: string) {
  if (!isValidLocalUploadPath(key) || key.toLowerCase().endsWith(".ct")) throw new ObjectNotFoundError();
}

async function localPublish(key: string, buffer: Buffer, contentType: string) {
  checkLocalKey(key);
  if (/[\r\n\0]/.test(contentType)) throw new Error("Invalid local object type");
  if (!buffer.length || buffer.length > 25 * 1024 * 1024) throw new Error("Invalid local object size");
  // Own the bytes across awaits. The caller can reuse or modify the original
  // buffer without changing an immutable or content-addressed object.
  await publishLocalUpload({
    root: getLocalStorageDir(), relativePath: key, body: Buffer.from(buffer),
    contentType: contentType.split(";")[0]!.trim().toLowerCase(),
  });
}

async function resolveExistingLocalFile(relativePath: string): Promise<LocalStorageFile> {
  checkLocalKey(relativePath);
  const configured = getLocalStorageDir();
  if (!nodePath.isAbsolute(configured)) throw new ObjectNotFoundError();
  try {
    const root = await fsPromises.realpath(configured);
    if (!(await fsPromises.lstat(configured)).isDirectory()) throw new ObjectNotFoundError();
    const candidate = nodePath.resolve(root, relativePath);
    if (!isWithinRoot(root, candidate) || await fsPromises.realpath(candidate) !== candidate) {
      throw new ObjectNotFoundError();
    }
    const stat = await fsPromises.lstat(candidate);
    if (!matchesFile(stat)) throw new ObjectNotFoundError();
    return new LocalStorageFile(candidate, relativePath, stat);
  } catch (error) {
    if (["ENOENT","ELOOP","ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw new ObjectNotFoundError();
    throw error;
  }
}

// ── LocalStorageFile ──────────────────────────────────────────────────────────
// Duck-typed local equivalent of @google-cloud/storage File.
// Implements exactly the methods used by ObjectStorageService so the rest of the
// codebase can treat it the same way.

export class LocalStorageFile {
  constructor(
    public readonly localPath: string,
    public readonly relPath: string,
    private readonly identity?: FileIdentity,
  ) {}

  private async current() {
    const stat = await fsPromises.lstat(this.localPath);
    if (!matchesFile(stat, this.identity) || await fsPromises.realpath(this.localPath) !== this.localPath) {
      throw new ObjectNotFoundError();
    }
    return stat;
  }

  async getMetadata(): Promise<[{ contentType?: string; size?: number | string }]> {
    const stats = await this.current();
    const ctFile = `${this.localPath}.ct`;
    let contentType = "application/octet-stream";
    try {
      const typeFile = await fsPromises.open(ctFile, readFlags);
      try {
        const info = await typeFile.stat();
        if (!matchesFile(info) || info.size > 255) throw new ObjectNotFoundError();
        const bytes = Buffer.alloc(256);
        const { bytesRead } = await typeFile.read(bytes, 0, bytes.length, 0);
        contentType = bytes.toString("utf8", 0, bytesRead).split(";")[0]!.trim();
        if (bytesRead !== info.size || !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(contentType)) throw new ObjectNotFoundError();
      } finally { await typeFile.close(); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new ObjectNotFoundError();
      const ext = nodePath.extname(this.localPath).toLowerCase();
      const MIME: Record<string, string> = {
        ".pdf": "application/pdf",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".doc": "application/msword",
        ".docx":
          "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".xls": "application/vnd.ms-excel",
        ".xlsx":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        ".zip": "application/zip",
        ".json": "application/json",
        ".txt": "text/plain",
        ".csv": "text/csv",
      };
      contentType = MIME[ext] ?? "application/octet-stream";
    }
    return [{ contentType, size: stats.size }];
  }

  // Returns a proper Node.js Readable so callers can chain .on() the same way
  // they do with GCS File.createReadStream(). Uses fs.createReadStream so a real
  // stream is returned synchronously — Readable.from() cannot take a Promise and
  // throws ERR_INVALID_ARG_TYPE, which previously broke every local-driver serve
  // (e.g. quick-link logos returned HTTP 500 → broken image). fs.createReadStream
  // treats `end` as inclusive, matching the GCS File.download({start,end})
  // contract callers rely on.
  createReadStream(opts?: { start?: number; end?: number }): Readable {
    const streamOpts: { start?: number; end?: number } = {};
    if (opts?.start !== undefined) streamOpts.start = opts.start;
    if (opts?.end !== undefined) streamOpts.end = opts.end;
    // Preserve the regular cancellable ReadStream and inclusive range API.
    // Check the actual descriptor, including on a delayed stream open.
    return fsCreateReadStream(this.localPath, {
      ...streamOpts, fs: {
        read, close,
        open: (_path, _flags, _mode, done) => {
          open(this.localPath, readFlags, (error, fd) => {
            if (error) return done(error);
            fstat(fd, (statError, stat) => {
              if (!statError && matchesFile(stat, this.identity)) return done(null, fd);
              close(fd, () => done(new ObjectNotFoundError()));
            });
          });
        },
      },
    });
  }

  // GCS File.download() compatibility — downloads the whole file (or a range)
  // into a Buffer and returns it as a one-element tuple, just like the GCS SDK.
  async download(opts?: { start?: number; end?: number }): Promise<[Buffer]> {
    const handle = await fsPromises.open(this.localPath, readFlags);
    try {
      const stat = await handle.stat();
      if (!matchesFile(stat, this.identity)) throw new ObjectNotFoundError();
      if (opts?.start === undefined && opts?.end === undefined) return [await handle.readFile()];
      const start = opts.start ?? 0;
      const end = opts.end ?? stat.size - 1;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
          start < 0 || start >= stat.size || end < start) throw new InvalidObjectRangeError(stat.size);
      const buffer = Buffer.alloc(Math.min(stat.size - 1, end) - start + 1);
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, start + offset);
        if (!bytesRead) throw new ObjectNotFoundError();
        offset += bytesRead;
      }
      return [buffer];
    } finally { await handle.close(); }
  }

  // GCS File.delete() compatibility — removes the file and its sidecar.
  async delete(opts?: { ignoreNotFound?: boolean }): Promise<void> {
    checkLocalKey(this.relPath);
    const configured = getLocalStorageDir();
    if (!this.identity || !nodePath.isAbsolute(configured) ||
        !(await fsPromises.lstat(configured)).isDirectory() ||
        nodePath.resolve(await fsPromises.realpath(configured), this.relPath) !== this.localPath)
      throw new ObjectNotFoundError();
    const lock = localUploadLockPath(nodePath.dirname(this.localPath), this.relPath);
    try {
      await this.current();
      await fsPromises.mkdir(lock, { mode: 0o700 });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") throw new LocalUploadBusyError();
      if (opts?.ignoreNotFound && code === "ENOENT") return;
      throw err;
    }
    const owned = await fsPromises.lstat(lock);
    const assertLock = async () => {
      const current = await fsPromises.lstat(lock);
      if (!current.isDirectory() || current.dev !== owned.dev || current.ino !== owned.ino ||
          await fsPromises.realpath(lock) !== lock) throw new ObjectNotFoundError();
    };
    try {
      await assertLock();
      const ctPath = this.localPath + ".ct";
      const ct = await fsPromises.lstat(ctPath).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") throw err;
        return null;
      });
      if (ct && !matchesFile(ct)) throw new ObjectNotFoundError();
      // A queued delete cannot unlink a newer publication at the same location.
      await this.current();
      await fsPromises.unlink(this.localPath);
      if (ct) {
        await assertLock();
        if (!matchesFile(await fsPromises.lstat(ctPath), ct)) throw new ObjectNotFoundError();
        await fsPromises.unlink(ctPath);
      }
    } finally {
      await assertLock();
      await fsPromises.rmdir(lock);
    }
  }

  async exists(): Promise<[boolean]> {
    try {
      await this.current();
      return [true];
    } catch {
      return [false];
    }
  }
}

// ── Errors ────────────────────────────────────────────────────────────────────

export class ObjectNotFoundError extends Error {
  constructor() {
    super("Object not found");
    this.name = "ObjectNotFoundError";
    Object.setPrototypeOf(this, ObjectNotFoundError.prototype);
  }
}

export class ObjectReadCancellationUnavailableError extends Error {
  constructor() {
    super("Bounded object reads are not supported by this storage driver");
    this.name = "ObjectReadCancellationUnavailableError";
  }
}

/** A local object can disappear between path resolution and stream opening.
 * Never reinterpret permission/provider failures as an absent object. */
export function normalizeObjectReadError(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 404 || code === "ENOENT" ? new ObjectNotFoundError() : error;
}

export class InvalidObjectRangeError extends Error {
  constructor(public readonly size: number) {
    super("Requested range is not satisfiable");
    this.name = "InvalidObjectRangeError";
  }
}

type ByteRange = { start: number; end: number };

export function parseObjectRange(rangeHeader: string | undefined, size: number): ByteRange | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
  if (!match || size === 0) throw new InvalidObjectRangeError(size);
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) throw new InvalidObjectRangeError(size);

  let start: number;
  let end: number;
  if (!rawStart) {
    const suffixLength = Number(rawEnd);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) throw new InvalidObjectRangeError(size);
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd ? Number(rawEnd) : size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || start >= size) {
      throw new InvalidObjectRangeError(size);
    }
    end = Math.min(end, size - 1);
  }
  return { start, end };
}

// ── ObjectStorageService ──────────────────────────────────────────────────────

export class ObjectStorageService {
  constructor() {}

  // ── Replit-driver config helpers ──────────────────────────────────────────

  getPublicObjectSearchPaths(): Array<string> {
    const pathsStr = process.env.PUBLIC_OBJECT_SEARCH_PATHS ?? "";
    const paths = Array.from(
      new Set(
        pathsStr
          .split(",")
          .map((p) => p.trim())
          .filter((p) => p.length > 0)
      )
    );
    if (paths.length === 0) {
      throw new Error(
        "PUBLIC_OBJECT_SEARCH_PATHS not set. Create a bucket in 'Object Storage' " +
          "tool and set PUBLIC_OBJECT_SEARCH_PATHS env var (comma-separated paths)."
      );
    }
    return paths;
  }

  getPrivateObjectDir(): string {
    const dir = process.env.PRIVATE_OBJECT_DIR ?? "";
    if (!dir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }
    return dir;
  }

  // ── searchPublicObject ────────────────────────────────────────────────────

  async searchPublicObject(filePath: string): Promise<ObjectFileHandle | null> {
    // Compatibility lookup for an already authorized inbox attachment only.
    // An arbitrary private path must never be a public lookup candidate.
    if (!filePath.startsWith("inbox/") || !isValidLocalUploadPath(filePath) || /\.ct$/i.test(filePath)) return null;
    if (isLocalDriver()) {
      // Local-driver uploads (getObjectEntityUploadURL / local-upload route)
      // are written flat under `${STORAGE_LOCAL_DIR}/${prefix}/${objectId}` —
      // there is no separate "public" subdirectory anywhere in this app's
      // upload flows (checked: no caller ever passes a "public/..." prefix).
      // Try the bare path first since that's how every local-driver upload is
      // actually stored; keep the legacy "public/" join as a fallback in case
      // some deployment did place files there.
      try {
        return await resolveExistingLocalFile(filePath);
      } catch {
        // fall through to legacy "public/" location below
      }
      try {
        checkLocalKey(filePath);
        return await resolveExistingLocalFile("public/" + filePath);
      } catch {
        return null;
      }
    }

    for (const searchPath of this.getPublicObjectSearchPaths()) {
      const fullPath = `${searchPath}/${filePath}`;
      const { bucketName, objectName } = parseObjectPath(fullPath);
      const bucket = getGcsClient().bucket(bucketName);
      const file = bucket.file(objectName);
      const [exists] = await file.exists();
      if (exists) return file as unknown as ObjectFileHandle;
    }
    return null;
  }

  // ── downloadObject ────────────────────────────────────────────────────────

  async downloadObject(
    file: ObjectFileHandle,
    cacheTtlSec: number = 3600
  ): Promise<Response> {
    if (file instanceof LocalStorageFile) {
      const [metadata] = await file.getMetadata();
      const headers: Record<string, string> = {
        "Content-Type": metadata.contentType ?? "application/octet-stream",
        "Cache-Control": `private, max-age=${cacheTtlSec}`,
      };
      if (metadata.size !== undefined) {
        headers["Content-Length"] = String(metadata.size);
      }
      const nodeStream = file.createReadStream();
      const webStream = Readable.toWeb(nodeStream) as ReadableStream;
      return new Response(webStream, { headers });
    }

    // GCS path
    const gcsFile = file as unknown as File;
    const [metadata] = await gcsFile.getMetadata();
    const aclPolicy = await getObjectAclPolicy(gcsFile);
    const isPublic = aclPolicy?.visibility === "public";
    const nodeStream = gcsFile.createReadStream();
    const webStream = Readable.toWeb(nodeStream) as ReadableStream;
    const headers: Record<string, string> = {
      "Content-Type": (metadata.contentType as string) ?? "application/octet-stream",
      "Cache-Control": `${isPublic ? "public" : "private"}, max-age=${cacheTtlSec}`,
    };
    if (metadata.size) headers["Content-Length"] = String(metadata.size);
    return new Response(webStream, { headers });
  }

  async streamObjectToResponse(
    req: Request,
    res: ExpressResponse,
    file: ObjectFileHandle,
    options: {
      cacheTtlSec?: number;
      contentType?: string;
      cacheControl?: string;
    } = {},
  ): Promise<void> {
    const [metadata] = await file.getMetadata();
    const size = Number(metadata.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error("Object metadata has an invalid size");
    }

    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Type", options.contentType ?? metadata.contentType ?? "application/octet-stream");
    res.setHeader("Cache-Control", options.cacheControl ?? `private, max-age=${options.cacheTtlSec ?? 3600}`);

    let range: ByteRange | null;
    try {
      range = parseObjectRange(req.headers.range, size);
    } catch (error) {
      if (error instanceof InvalidObjectRangeError) {
        res.status(416);
        res.setHeader("Content-Range", `bytes */${size}`);
        res.setHeader("Content-Length", "0");
        res.end();
        return;
      }
      throw error;
    }

    if (range) {
      res.status(206);
      res.setHeader("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
      res.setHeader("Content-Length", String(range.end - range.start + 1));
    } else {
      res.status(200);
      res.setHeader("Content-Length", String(size));
    }
    if (size === 0) {
      res.end();
      return;
    }

    const stream = file.createReadStream(range ?? undefined);
    let disconnected = false;
    const closeStream = () => {
      if (!res.writableEnded) {
        disconnected = true;
        stream.destroy();
      }
    };
    req.once("aborted", closeStream);
    try {
      await pipeline(stream, res);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!disconnected || (code !== "ERR_STREAM_PREMATURE_CLOSE" && code !== "ECONNRESET")) {
        throw error;
      }
    } finally {
      req.off("aborted", closeStream);
      if (!stream.destroyed) stream.destroy();
    }
  }

  // ── uploadBuffer ──────────────────────────────────────────────────────────

  async uploadBuffer(opts: {
    subdir: string;
    filename: string;
    buffer: Buffer;
    contentType: string;
  }): Promise<string> {
    const objectId = randomUUID();
    const subdir = opts.subdir.replace(/^\/+|\/+$/g, "");
    const filename = opts.filename.replace(/[^A-Za-z0-9._-]/g, "_");
    checkLocalKey(`${subdir}/${objectId}-${filename}`);

    if (isLocalDriver()) {
      const relPath = `${subdir}/${objectId}-${filename}`;
      await localPublish(relPath, opts.buffer, opts.contentType);
      return `/objects/${relPath}`;
    }

    const privateObjectDir = this.getPrivateObjectDir();
    const fullPath = `${privateObjectDir}/${subdir}/${objectId}-${filename}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    const bucket = getGcsClient().bucket(bucketName);
    const file = bucket.file(objectName);

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new ObjectUploadTimeoutError(UPLOAD_TIMEOUT_MS)),
        UPLOAD_TIMEOUT_MS
      );
    });
    try {
      await Promise.race([
        file.save(Buffer.from(opts.buffer), {
          preconditionOpts: { ifGenerationMatch: 0 },
          metadata: { contentType: opts.contentType },
          resumable: false,
          timeout: UPLOAD_TIMEOUT_MS,
        }),
        timeout,
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }

    let entityDir = privateObjectDir;
    if (entityDir.endsWith("/")) entityDir = entityDir.slice(0, -1);
    const relPath = fullPath.slice(entityDir.length + 1);
    return `/objects/${relPath}`;
  }

  /**
   * Writes an immutable, content-addressed private object. Retrying the same
   * application artifact reuses the same key, so a DB retry or concurrent
   * poll cannot create an unbounded chain of duplicate objects.
   */
  async uploadContentAddressedBuffer(opts: {
    subdir: string;
    contentSha256: string;
    buffer: Buffer;
    contentType: string;
    extension: ".pdf" | ".jpg" | ".png" | ".webp" | ".mp4";
  }): Promise<string> {
    const subdir = opts.subdir.replace(/^\/+|\/+$/g, "");
    if (
      !/^[A-Za-z0-9][A-Za-z0-9/_-]{0,199}$/.test(subdir) ||
      subdir.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      throw new Error("content_addressed_subdir_invalid");
    }
    if (!/^[0-9a-f]{64}$/.test(opts.contentSha256)) {
      throw new Error("content_addressed_hash_invalid");
    }
    if (![".pdf", ".jpg", ".png", ".webp", ".mp4"].includes(opts.extension)) {
      throw new Error("content_addressed_extension_invalid");
    }
    const payload = Buffer.from(opts.buffer);
    const actualHash = createHash("sha256").update(payload).digest("hex");
    if (actualHash !== opts.contentSha256) {
      throw new Error("content_addressed_hash_mismatch");
    }
    const relPath = `${subdir}/${opts.contentSha256}${opts.extension}`;

    if (isLocalDriver()) {
      await localPublish(relPath, payload, opts.contentType);
      return `/objects/${relPath}`;
    }

    const privateObjectDir = this.getPrivateObjectDir().replace(/\/$/, "");
    const fullPath = `${privateObjectDir}/${relPath}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    const file = getGcsClient().bucket(bucketName).file(objectName);
    const [exists] = await file.exists();
    if (exists) {
      const [existing] = await file.download();
      const existingHash = createHash("sha256").update(existing).digest("hex");
      const [metadata] = await file.getMetadata();
      if (
        existingHash !== opts.contentSha256 ||
        String(metadata.contentType ?? "") !== opts.contentType
      ) {
        throw new Error("content_addressed_existing_object_mismatch");
      }
      return `/objects/${relPath}`;
    }
    await file.save(payload, {
      preconditionOpts: { ifGenerationMatch: 0 },
      metadata: { contentType: opts.contentType },
      resumable: false,
      timeout: UPLOAD_TIMEOUT_MS,
    });
    return `/objects/${relPath}`;
  }

  // ── getObjectEntityUploadURL ──────────────────────────────────────────────

  async getObjectEntityUploadURL(prefix?: string): Promise<string> {
    const objectId = randomUUID();
    const cleanPrefix = (prefix ?? "uploads").replace(/^\/+|\/+$/g, "");
    checkLocalKey(cleanPrefix);
    checkLocalKey(`${cleanPrefix}/${objectId}`);

    if (isLocalDriver()) {
      // Return a relative URL handled by PUT /api/storage/local-upload/:encoded.
      // The encoded segment is the base64url of the file's relative path inside
      // STORAGE_LOCAL_DIR, which lets normalizeObjectEntityPath recover it.
      const relPath = `${cleanPrefix}/${objectId}`;
      const encoded = Buffer.from(relPath).toString("base64url");
      return `/api/storage/local-upload/${encoded}`;
    }

    const privateObjectDir = this.getPrivateObjectDir();
    if (!privateObjectDir) {
      throw new Error(
        "PRIVATE_OBJECT_DIR not set. Create a bucket in 'Object Storage' " +
          "tool and set PRIVATE_OBJECT_DIR env var."
      );
    }
    const fullPath = `${privateObjectDir}/${cleanPrefix}/${objectId}`;
    const { bucketName, objectName } = parseObjectPath(fullPath);
    return signObjectURL({ bucketName, objectName, method: "PUT", ttlSec: 900 });
  }

  // ── getObjectEntityFile ───────────────────────────────────────────────────

  async getObjectEntityFile(
    objectPath: string,
    options?: { requireCancellableRead?: boolean },
  ): Promise<ObjectFileHandle> {
    if (!objectPath.startsWith("/objects/")) {
      throw new ObjectNotFoundError();
    }

    if (isLocalDriver()) {
      const relPath = objectPath.slice("/objects/".length);
      return resolveExistingLocalFile(relPath);
    }

    // The installed GCS SDK can close its returned stream while a pre-response
    // auth/request remains live. Bounded consumers must fail BEFORE any SDK or
    // metadata request, rather than release their admission slot prematurely.
    // Restore this capability only with a verified cancellation adapter. Default
    // document/download callers deliberately retain their existing GCS contract.
    if (options?.requireCancellableRead) throw new ObjectReadCancellationUnavailableError();

    checkLocalKey(objectPath.slice("/objects/".length));
    const parts = objectPath.slice(1).split("/");
    if (parts.length < 2) throw new ObjectNotFoundError();
    const entityId = parts.slice(1).join("/");
    let entityDir = this.getPrivateObjectDir();
    if (!entityDir.endsWith("/")) entityDir = `${entityDir}/`;
    const objectEntityPath = `${entityDir}${entityId}`;
    const { bucketName, objectName } = parseObjectPath(objectEntityPath);
    const bucket = getGcsClient().bucket(bucketName);
    const objectFile = bucket.file(objectName);
    const [exists] = await objectFile.exists();
    if (!exists) throw new ObjectNotFoundError();
    return objectFile as unknown as ObjectFileHandle;
  }

  // ── overwriteObjectBuffer ─────────────────────────────────────────────────
  // The remote PUT flow can compress before registration. Local uploads
  // are already processed at publication. New local onboarding keys can
  // be created or replayed, never replaced in place.
  async overwriteObjectBuffer(objectPath: string, buffer: Buffer, contentType: string): Promise<void> {
    if (!objectPath.startsWith("/objects/")) {
      throw new ObjectNotFoundError();
    }

    if (isLocalDriver()) {
      const relPath = objectPath.slice("/objects/".length);
      await localPublish(relPath, buffer, contentType);
      return;
    }

    const entityId = objectPath.slice("/objects/".length);
    checkLocalKey(entityId);
    const payload = Buffer.from(buffer);
    const entityDir = this.getPrivateObjectDir().replace(/\/$/, "");
    const { bucketName, objectName } = parseObjectPath(`${entityDir}/${entityId}`);
    const file = getGcsClient().bucket(bucketName).file(objectName);
    const [exists] = await file.exists();
    const generation = exists ? (await file.getMetadata())[0].generation : 0;
    if (exists && !/^[1-9][0-9]*$/.test(String(generation))) throw new ObjectNotFoundError();
    await file.save(payload, {
      preconditionOpts: { ifGenerationMatch: generation }, metadata: { contentType },
      resumable: false, timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  // ── normalizeObjectEntityPath ─────────────────────────────────────────────

  normalizeObjectEntityPath(rawPath: string): string {
    if (isLocalDriver()) {
      // Handle both relative (/api/storage/local-upload/{encoded}) and absolute
      // (https://host/api/storage/local-upload/{encoded}) forms.
      const LOCAL_UPLOAD_SEGMENT = "/api/storage/local-upload/";
      let encoded: string | null = null;

      if (rawPath.startsWith(LOCAL_UPLOAD_SEGMENT)) {
        encoded = rawPath.slice(LOCAL_UPLOAD_SEGMENT.length);
      } else if (rawPath.includes(LOCAL_UPLOAD_SEGMENT)) {
        try {
          const url = new URL(rawPath);
          const idx = url.pathname.indexOf(LOCAL_UPLOAD_SEGMENT);
          if (idx !== -1) {
            encoded = url.pathname.slice(idx + LOCAL_UPLOAD_SEGMENT.length);
          }
        } catch {
          // not a full URL
        }
      }

      if (encoded) {
        try {
          const relPath = Buffer.from(encoded, "base64url").toString();
          if (!relPath.includes("..") && !relPath.includes("\\")) {
            return `/objects/${relPath}`;
          }
        } catch {
          // bad encoding — fall through and return rawPath unchanged
        }
      }
      return rawPath;
    }

    if (!rawPath.startsWith("https://storage.googleapis.com/")) {
      return rawPath;
    }
    const url = new URL(rawPath);
    const rawObjectPath = url.pathname;
    let objectEntityDir = this.getPrivateObjectDir();
    if (!objectEntityDir.endsWith("/")) objectEntityDir = `${objectEntityDir}/`;
    if (!rawObjectPath.startsWith(objectEntityDir)) return rawObjectPath;
    const entityId = rawObjectPath.slice(objectEntityDir.length);
    return `/objects/${entityId}`;
  }

  // ── trySetObjectEntityAclPolicy ───────────────────────────────────────────

  async trySetObjectEntityAclPolicy(
    rawPath: string,
    aclPolicy: ObjectAclPolicy
  ): Promise<string> {
    if (isLocalDriver()) {
      throw new Error("Local storage does not support object ACL changes");
    }
    const normalizedPath = this.normalizeObjectEntityPath(rawPath);
    if (!normalizedPath.startsWith("/")) return normalizedPath;
    const objectFile = await this.getObjectEntityFile(normalizedPath);
    await setObjectAclPolicy(objectFile as unknown as File, aclPolicy);
    return normalizedPath;
  }

  // ── canAccessObjectEntity ─────────────────────────────────────────────────

  async canAccessObjectEntity({
    userId,
    objectFile,
    requestedPermission,
  }: {
    userId?: string;
    objectFile: ObjectFileHandle;
    requestedPermission?: ObjectPermission;
  }): Promise<boolean> {
    if (objectFile instanceof LocalStorageFile) {
      // Local grants are established by the owning route, never by this handle.
      return false;
    }
    return canAccessObject({
      userId,
      objectFile: objectFile as unknown as File,
      requestedPermission: requestedPermission ?? ObjectPermission.READ,
    });
  }
}

// ── Private helpers ───────────────────────────────────────────────────────────

function parseObjectPath(path: string): {
  bucketName: string;
  objectName: string;
} {
  if (!path.startsWith("/")) path = `/${path}`;
  const pathParts = path.split("/");
  if (pathParts.length < 3) {
    throw new Error("Invalid path: must contain at least a bucket name");
  }
  return { bucketName: pathParts[1], objectName: pathParts.slice(2).join("/") };
}

async function signObjectURL({
  bucketName,
  objectName,
  method,
  ttlSec,
}: {
  bucketName: string;
  objectName: string;
  method: "GET" | "PUT" | "DELETE" | "HEAD";
  ttlSec: number;
}): Promise<string> {
  const request = {
    bucket_name: bucketName,
    object_name: objectName,
    method,
    expires_at: new Date(Date.now() + ttlSec * 1000).toISOString(),
  };
  const response = await fetch(
    `${REPLIT_SIDECAR_ENDPOINT}/object-storage/signed-object-url`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(30_000),
    }
  );
  if (!response.ok) {
    throw new Error(
      `Failed to sign object URL, errorcode: ${response.status}, ` +
        `make sure you're running on Replit`
    );
  }
  const { signed_url: signedURL } = (await response.json()) as {
    signed_url: string;
  };
  return signedURL;
}
