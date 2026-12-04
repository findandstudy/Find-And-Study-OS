import { execFileSync } from "node:child_process";
import { readFileSync, lstatSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Git's clean-worktree check permits CRLF conversion. Drizzle hashes the actual
// bytes, so a Windows build context can otherwise create a different ledger
// from the same commit. Reject that context; never rewrite an applied ledger.
export function verifyMigrationSourceBytes(root) {
  const started = Date.now();
  const git = (args) => {
    const remaining = 30_000 - (Date.now() - started);
    if (remaining <= 0) throw new Error("Migration source verification time budget exceeded");
    return execFileSync("git", args, { cwd: root, timeout: Math.min(10_000, remaining), maxBuffer: 4 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  };
  const files = git(["ls-tree", "-r", "--name-only", "HEAD", "--", "lib/db/drizzle"]).toString("utf8").trim().split("\n")
    .filter(file => /^lib\/db\/drizzle\/\d{4}_[a-zA-Z0-9_-]+\.sql$/.test(file));
  if (!files.length || files.length > 1000) throw new Error("Invalid migration source denominator");
  let bytes = 0;
  for (const file of files) {
    const expected = git(["cat-file", "blob", `HEAD:${file}`]);
    bytes += expected.length;
    if (bytes > 64 * 1024 * 1024) throw new Error("Migration source byte budget exceeded");
    const actualPath = path.join(root, file);
    const info = lstatSync(actualPath);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 4 * 1024 * 1024) throw new Error("Invalid migration source file");
    const actual = readFileSync(actualPath);
    if (!actual.equals(expected)) throw new Error(`Migration source bytes differ from reviewed Git blob: ${file}`);
  }
  return { files: files.length, bytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  console.log(JSON.stringify({ migrationSourceBytes: "PASS", ...verifyMigrationSourceBytes(root) }));
}
