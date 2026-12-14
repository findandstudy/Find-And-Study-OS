import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import test from "node:test";

test("renderer jobs isolate configuration, concurrent inputs and unsafe or stale outputs", {
  skip: process.platform !== "linux",
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "staging-renderer-"));
  const before = { ...process.env };
  try {
    await writeFile(join(dir, "gs"), `#!/usr/bin/env node
const fs = require("fs");
if (process.env.STAGING_CANARY || process.env.GS_OPTIONS || process.env.DATABASE_URL) process.exit(7);
if (process.argv.includes("--version")) process.exit(0);
const input = process.argv.at(-1);
const out = process.argv.find(arg => arg.startsWith("-sOutputFile=")).split("=")[1];
if (process.env.HOME !== process.cwd() || process.env.TMPDIR !== process.cwd() ||
    (fs.statSync(input).mode & 0o077) || (fs.statSync(process.cwd()).mode & 0o077)) process.exit(8);
const value = fs.readFileSync(input, "utf8").split("\\n")[1];
const pdf = "%PDF-1.4\\n" + value + "\\n%%EOF\\n";
if (value === "link") {
  fs.writeFileSync("other", pdf);
  fs.symlinkSync("other", out);
} else if (value === "large") {
  fs.writeFileSync(out, "%PDF-1.4\\n" + "X".repeat(800) + "\\n%%EOF");
} else if (value === "stale") {
  if (out.endsWith("ebook.pdf")) { fs.writeFileSync(out, pdf); process.exit(1); }
} else fs.writeFileSync(out, value === "bad" ? "%PDF-1.4 truncated" : pdf);
`, { mode: 0o700, flag: "wx" });
    Object.assign(process.env, {
      TMPDIR: dir, TARGET_MAX_BYTES: "60", STAGING_CANARY: "synthetic", GS_OPTIONS: "synthetic",
      PATH: dir + delimiter + before.PATH,
    });
    const { processUpload } = await import("../src/lib/uploads/processUpload");
    await Promise.all(["first", "second", "link", "large", "bad", "stale"].map(async name => {
      const input = Buffer.from("%PDF-1.4\n" + name + "\n" + "x".repeat(210) + "\n%%EOF\n");
      const result = await processUpload(input, "synthetic.pdf", "application/pdf");
      const allowed = name === "first" || name === "second";
      assert.equal(result.meta.compressed, allowed, name);
      assert.deepEqual(result.buffer, allowed ? Buffer.from("%PDF-1.4\n" + name + "\n%%EOF\n") : input);
    }));
    assert.deepEqual((await readdir(dir)).filter(name => name.startsWith("pdf-compress-")), []);
  } finally {
    for (const key of ["TMPDIR", "TARGET_MAX_BYTES", "STAGING_CANARY", "GS_OPTIONS", "PATH"]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
    await rm(dir, { recursive: true, force: true });
  }
});
