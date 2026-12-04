import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, unlinkSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { verifyMigrationSourceBytes } from "./verify-migration-source-bytes.mjs";

test("exact Git SQL bytes pass; CRLF and changed SQL bytes fail closed", () => {
  const root = mkdtempSync(path.join(tmpdir(), "fas-migration-bytes-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] }).toString();
  try {
    git("init"); git("config", "user.name", "Synthetic fixture"); git("config", "user.email", "fixture@example.test");
    git("config", "core.autocrlf", "false");
    writeFileSync(path.join(root, ".gitattributes"), "*.sql text eol=crlf\n");
    mkdirSync(path.join(root, "lib/db/drizzle"), { recursive: true });
    const file = path.join(root, "lib/db/drizzle/0000_fixture.sql");
    writeFileSync(file, "SELECT 1;\nSELECT 2;\n");
    git("add", ".gitattributes", "lib/db/drizzle"); git("commit", "-m", "synthetic fixture");
    assert.equal(verifyMigrationSourceBytes(root).files, 1);
    git("config", "core.autocrlf", "true");
    unlinkSync(file);
    git("checkout-index", "--force", "--all");
    assert.ok(readFileSync(file, "utf8").includes("\r\n"));
    assert.throws(() => verifyMigrationSourceBytes(root), /bytes differ/);
    writeFileSync(file, "SELECT 3;\n");
    assert.throws(() => verifyMigrationSourceBytes(root), /bytes differ/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
