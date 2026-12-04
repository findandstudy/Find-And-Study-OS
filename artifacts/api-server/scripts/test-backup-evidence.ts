import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBackupEvidence } from "../src/lib/backupEvidence";

const now = Date.parse("2026-12-04T18:00:00Z");
const valid = {
  schemaVersion: 1,
  observedAt: new Date(now).toISOString(),
  count: 1,
  latestAt: new Date(now - 1000).toISOString(),
  latestSizeBytes: 100,
  latestSha256: "a".repeat(64),
};
async function fixture(row: unknown, run: (file: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "fas-backup-evidence-"));
  try {
    const file = join(dir, "evidence.json");
    await writeFile(file, typeof row === "string" ? row : JSON.stringify(row));
    await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
test("bounded aggregate exposes no file names, hashes, secrets or restore claim", async () => {
  await fixture(valid, async (file) => {
    assert.deepEqual(await readBackupEvidence(file, now), {
      available: true,
      count: 1,
      latestAt: valid.latestAt,
      latestSizeBytes: 100,
      latestAgeHours: 0,
    });
  });
});
for (const [name, value] of Object.entries({
  stale: { ...valid, observedAt: new Date(now - 31 * 3600000).toISOString() },
  future: { ...valid, observedAt: new Date(now + 120000).toISOString() },
  empty: { ...valid, latestSizeBytes: 0 },
  fractional: { ...valid, count: 1.5 },
  overBudget: { ...valid, count: 2001 },
  extraField: { ...valid, privatePath: "/private/dump" },
  invalidHash: { ...valid, latestSha256: "unverified" },
  latestInFuture: { ...valid, latestAt: new Date(now + 1).toISOString() },
  invalidJson: "{",
  oversized: " ".repeat(4097),
}))
  test(`rejects ${name} evidence without pretending backup health`, async () => {
    await fixture(value, async (file) => {
      await assert.rejects(readBackupEvidence(file, now));
    });
  });
test(
  "Linux refuses symlink evidence",
  { skip: process.platform !== "linux" },
  async () => {
    await fixture(valid, async (file) => {
      const link = file + ".link";
      await symlink(file, link);
      await assert.rejects(readBackupEvidence(link, now));
    });
  },
);
