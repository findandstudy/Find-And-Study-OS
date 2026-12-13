/**
 * Integration test for PARÇA 1: ai_default_configs CRUD routes
 * and PARÇA 2: 4 example persona seeds.
 *
 * Run: pnpm --filter @workspace/api-server exec ts-node --esm scripts/test-ai-defaults.ts
 */
import assert from "node:assert/strict";
import http from "node:http";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { db, usersTable } from "@workspace/db";
import { disposableHttpApi } from "./disposableHttpApi";
const BASE = await disposableHttpApi();
const ADMIN_EMAIL = `ai-defaults-${randomUUID()}@example.invalid`;
const ADMIN_PASS = randomUUID();

let authCookie = "";
let csrfToken = "";

async function req<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; data: T }> {
  const url = new URL(BASE + path);

  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : undefined;
    const options: http.RequestOptions = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        "Content-Type": "application/json",
        ...(authCookie ? { Cookie: authCookie } : {}),
        ...(csrfToken ? { "x-csrf-token": csrfToken } : {}),
        ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
      },
    };
    const r = http.request(options, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => {
        if (res.headers["set-cookie"]) {
          const jar = new Map<string, string>();
          for (const c of [authCookie, ...res.headers["set-cookie"].map(c => c.split(";")[0])].join("; ").split("; ")) {
            const i = c.indexOf("=");
            if (i > 0) jar.set(c.slice(0, i), c.slice(i + 1));
          }
          authCookie = Array.from(jar, ([name, value]) => name + "=" + value).join("; ");
          const csrf = (res.headers["set-cookie"] as string[])
            .find((c) => c.startsWith("csrf_token="));
          if (csrf) csrfToken = csrf.split("=")[1]?.split(";")[0] ?? "";
        }
        try {
          resolve({ status: res.statusCode ?? 0, data: JSON.parse(raw) });
        } catch {
          resolve({ status: res.statusCode ?? 0, data: raw as any });
        }
      });
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

let passed = 0;
let failed = 0;

function ok(label: string, cond: boolean) {
  if (cond) {
    console.log(`  ✓ ${label}`);
    passed++;
  } else {
    console.error(`  ✗ ${label}`);
    failed++;
  }
}

async function main() {
  console.log("=== AI Defaults + Persona Seeds Integration Test ===\n");

  await db.insert(usersTable).values({
    role: "admin", email: ADMIN_EMAIL, emailVerified: true, isActive: true,
    firstName: "Defaults", lastName: "Test", passwordHash: await bcrypt.hash(ADMIN_PASS, 10),
  });
  console.log("Step 1: Login as admin");
  const init = await req<any>("GET", "/api/health");
  if (init.status === 200 && init.data?.ok) console.log("  server is up");

  const loginRes = await req<any>("POST", "/api/auth/login", {
    email: ADMIN_EMAIL,
    password: ADMIN_PASS,
  });
  ok("login 200", loginRes.status === 200);
  ok("login has user", Boolean(loginRes.data?.user));

  // ── GET /api/ai-defaults (list) ───────────────────────────────────────────
  console.log("\nStep 2: List all defaults");
  const listRes = await req<any>("GET", "/api/ai-defaults");
  ok("list 200", listRes.status === 200);
  ok("list has defaults array", Array.isArray(listRes.data?.defaults));
  const defaults: any[] = listRes.data?.defaults ?? [];
  ok("list has 5 keys", defaults.length === 5);
  const keys = defaults.map((d: any) => d.key);
  ok("has extractor.builtin.systemPrompt", keys.includes("extractor.builtin.systemPrompt"));
  ok("has extractor.builtin.fields", keys.includes("extractor.builtin.fields"));
  ok("has extractor.builtin.rules", keys.includes("extractor.builtin.rules"));
  ok("has persona.builtin.systemPrompt", keys.includes("persona.builtin.systemPrompt"));
  ok("has persona.builtin.guidelines", keys.includes("persona.builtin.guidelines"));
  ok("all start as built-in (not custom)", defaults.every((d: any) => !d.isCustom));

  // ── GET /api/ai-defaults/:key ─────────────────────────────────────────────
  console.log("\nStep 3: Get a single default");
  const getRes = await req<any>("GET", "/api/ai-defaults/extractor.builtin.rules");
  ok("get 200", getRes.status === 200);
  ok("get has value", getRes.data?.value != null);
  ok("get has hardcoded", getRes.data?.hardcoded != null);
  ok("get isCustom=false initially", !getRes.data?.isCustom);

  const getUnknown = await req<any>("GET", "/api/ai-defaults/nonexistent.key");
  ok("unknown key → 404", getUnknown.status === 404);

  // ── PUT /api/ai-defaults/:key ─────────────────────────────────────────────
  console.log("\nStep 4: Update a default (extractor.builtin.systemPrompt)");
  const customPrompt = "You are a specialized document AI for a Turkish education consultancy.";
  const putRes = await req<any>("PUT", "/api/ai-defaults/extractor.builtin.systemPrompt", {
    value: { text: customPrompt },
  });
  ok("put 200", putRes.status === 200);
  ok("put isCustom=true", putRes.data?.isCustom === true);
  ok("put value matches", (putRes.data?.value as any)?.text === customPrompt);

  // Verify it persists via GET
  const getAfterPut = await req<any>("GET", "/api/ai-defaults/extractor.builtin.systemPrompt");
  ok("persisted value matches", (getAfterPut.data?.value as any)?.text === customPrompt);
  ok("persisted isCustom=true", getAfterPut.data?.isCustom === true);

  // ── PUT validation ────────────────────────────────────────────────────────
  console.log("\nStep 5: Validation — wrong payload shape");
  const badPut = await req<any>("PUT", "/api/ai-defaults/extractor.builtin.rules", {
    value: "not-an-object",
  });
  ok("non-object value → 400", badPut.status === 400);

  // ── DELETE /api/ai-defaults/:key (reset) ──────────────────────────────────
  console.log("\nStep 6: Reset (DELETE) extractor.builtin.systemPrompt");
  const delRes = await req<any>("DELETE", "/api/ai-defaults/extractor.builtin.systemPrompt");
  ok("delete 200", delRes.status === 200);
  ok("delete returns hardcoded", (delRes.data as any)?.hardcoded != null);

  const getAfterDel = await req<any>("GET", "/api/ai-defaults/extractor.builtin.systemPrompt");
  ok("isCustom=false after reset", !getAfterDel.data?.isCustom);
  ok("value reverts to hardcoded", JSON.stringify(getAfterDel.data?.value) === JSON.stringify(getAfterDel.data?.hardcoded));

  // ── Unknown key DELETE → 404 ──────────────────────────────────────────────
  const delUnknown = await req<any>("DELETE", "/api/ai-defaults/bad.key");
  ok("delete unknown key → 404", delUnknown.status === 404);

  // Legacy examples lack ownership. Even the administrator must not see them.
  const personasRes = await req<any>("GET", "/api/ai-personas");
  assert.equal(personasRes.status, 409);
  assert.deepEqual(personasRes.data, { error: "PERSONA_OWNERSHIP_ADOPTION_REQUIRED", executed: false });
  const source = await readFile(new URL("../src/index.ts", import.meta.url), "utf8");
  const seed = source.match(/INSERT INTO ai_personas\s+\(name, slug, persona_type,[\s\S]*?ON CONFLICT \(slug\) DO NOTHING/);
  assert.ok(seed);
  for (const [slug, role, trigger] of [
    ["system-audit", "advisor", "manual"],
    ["blog-yazar-zeynep", "advisor", "manual"],
    ["lead-summarizer", "advisor", "manual"],
    ["followup-reminder", "operator", "scheduled"],
  ]) {
    const blocks = seed[0].split(/\n\s*\(\s*\n/).filter(row => row.includes("'" + slug + "'"));
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0].includes("'" + role + "'") && blocks[0].includes("'" + trigger + "'"));
    assert.match(blocks[0], /::jsonb, false\s*\)/);
    if (trigger === "scheduled") assert.ok(blocks[0].includes("0 9 * * MON"));
  }

  // ── Summary ───────────────────────────────────────────────────────────────
  console.log(`\n${"─".repeat(50)}`);
  console.log(`Passed: ${passed}  Failed: ${failed}`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error("FATAL:", e);
  process.exit(1);
});
