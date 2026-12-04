import { constants } from "node:fs";
import { open } from "node:fs/promises";

/** Operator-generated aggregate only. Raw dumps never enter the API runtime.
 * This proves observation of a backup, not offsite availability or a restore. */
export async function readBackupEvidence(file: string, now = Date.now()) {
  const handle = await open(
    file,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 4096)
      throw new Error("Invalid backup evidence");
    const buffer = Buffer.alloc(4097);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead > 4096) throw new Error("Oversize backup evidence");
    const row = JSON.parse(buffer.subarray(0, bytesRead).toString("utf8"));
    const expected = [
      "schemaVersion",
      "observedAt",
      "count",
      "latestAt",
      "latestSizeBytes",
      "latestSha256",
    ].sort();
    const observedAt = Date.parse(row?.observedAt);
    const latestAt = Date.parse(row?.latestAt);
    if (
      !row ||
      typeof row !== "object" ||
      Array.isArray(row) ||
      Object.keys(row).sort().join() !== expected.join() ||
      row.schemaVersion !== 1 ||
      typeof row.observedAt !== "string" ||
      typeof row.latestAt !== "string" ||
      !Number.isFinite(observedAt) ||
      !Number.isFinite(latestAt) ||
      observedAt > now + 60_000 ||
      now - observedAt > 30 * 60 * 60 * 1000 ||
      latestAt > observedAt ||
      !Number.isSafeInteger(row.count) ||
      row.count < 1 ||
      row.count > 2000 ||
      !Number.isSafeInteger(row.latestSizeBytes) ||
      row.latestSizeBytes < 1 ||
      typeof row.latestSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(row.latestSha256)
    ) {
      throw new Error("Invalid or stale backup evidence");
    }
    return {
      available: true,
      count: row.count as number,
      latestAt: new Date(latestAt).toISOString(),
      latestSizeBytes: row.latestSizeBytes as number,
      latestAgeHours: Math.max(0, Math.round((now - latestAt) / 360_000) / 10),
    };
  } finally {
    await handle.close();
  }
}
