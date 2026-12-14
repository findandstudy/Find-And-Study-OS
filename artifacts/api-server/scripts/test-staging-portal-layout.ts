// Runs against a compiled portal and an empty, disposable PostgreSQL clone on staging.
// This test never accepts a remote origin or existing credentials.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import express from "express";
import bcrypt from "bcryptjs";
import { chromium, type Page } from "playwright-core";

const screens = [[390, 844], [768, 1024], [1024, 768], [1366, 870]] as const;
async function measure(page: Page, target: "main" | "dialog", label: string) {
  const selector = target === "main" ? "main" : '[role="dialog"]';
  const element = page.locator(selector).filter({ visible: true }).first();
  await element.waitFor({ timeout: 6000 });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  const failures: string[] = [];
  for (const [width, height] of screens) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    // Measure after Radix entrance and responsive transitions, including at the first width.
    await element.evaluate(async node => {
      const finite = node.getAnimations().filter(animation => Number.isFinite(animation.effect?.getComputedTiming().endTime));
      await Promise.allSettled(finite.map(animation => animation.finished));
    });
    const result = await element.evaluate(node => {
      const rect = node.getBoundingClientRect();
      const overflow = Math.ceil(Math.max(0, document.documentElement.scrollWidth - innerWidth, node.scrollWidth - node.clientWidth, -rect.left, rect.right - innerWidth));
      const error = /something went wrong|page not found|access denied|unexpected error/i.test((node as HTMLElement).innerText);
      return { overflow, error, blank: (node as HTMLElement).innerText.trim().length < 3 };
    });
    if (result.overflow > 1 || result.error || result.blank) {
      failures.push(label + " " + target + " " + width + " " + JSON.stringify(result));
    }
  }
  return failures;
}

test("authenticated portal screens and student creation dialogs fit narrow and wide viewports", { timeout: 210_000 }, async () => {
  assert.equal(process.env.STAGING_AUDIT_DISPOSABLE, "1");
  assert.equal(process.env.BACKGROUND_JOBS_ENABLED, "false");
  assert.equal(process.env.ALLOW_LIVE_INTEGRATIONS, "false");
  assert.equal(process.env.EMAIL_DELIVERY_DISABLED, "true");
  assert.equal(process.env.DATABASE_URL, "postgresql://fas_migrator@127.0.0.1:5433/fasos_apply_local");
  const dist = resolve("../edcons/dist/public");
  assert.ok(existsSync(resolve(dist, "index.html")));
  const { db, pool, agentsTable, agentBranchesTable, branchesTable, studentsTable, usersTable, universitiesTable } = await import("@workspace/db");
  assert.deepEqual((await pool.query("SELECT current_database() AS name, current_user AS role, inet_server_port() AS port")).rows[0],
    { name: "fasos_apply_local", role: "fas_migrator", port: 5433 });
  const { default: app } = await import("../src/app");
  const { createSession } = await import("../src/lib/replitAuth");
  const server = express().use(app).use(express.static(dist)).use((_req, res) => res.sendFile(resolve(dist, "index.html"))).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const origin = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  const errors: string[] = [];
  let views = 0;
  let dialogs = 0;
  try {
    const [branch] = await db.insert(branchesTable).values({ name: "TEST layout " + randomUUID() }).returning();
    const [university] = await db.insert(universitiesTable).values({
      name: "Synthetic University", country: "Türkiye", city: "Istanbul", universityType: "Private", isActive: true, status: "open",
    }).returning();
    async function visit(role: string, paths: string[], parent?: number) {
      const staff = role === "agent_staff";
      const email = "test-" + randomUUID() + "@example.invalid";
      const [user] = await db.insert(usersTable).values({
        email, role, passwordHash: await bcrypt.hash(randomUUID(), 10), firstName: "Synthetic", lastName: "Reviewer", emailVerified: true, isActive: true, language: "en",
        branchId: role === "staff" || role === "admin" ? branch.id : null,
        managingAgentId: staff ? parent : null, agentStaffPermissions: staff ? ["students", "applications", "documents"] : null,
      }).returning();
      let agentId: number | undefined;
      if (role === "agent" || role === "sub_agent") {
        const [agent] = await db.insert(agentsTable).values({
          userId: user.id, parentAgentId: parent, firstName: "Synthetic", lastName: "Agency", country: "Türkiye", status: "active",
        }).returning();
        await db.insert(agentBranchesTable).values({ agentId: agent.id, branchId: branch.id });
        agentId = agent.id;
      }
      if (role === "student") {
        await db.insert(studentsTable).values({ userId: user.id, branchId: branch.id, firstName: "Synthetic", lastName: "Student", email });
      }
      const sid = await createSession({ access_token: "synthetic", user: { ...user, replitId: "synthetic-" + user.id, language: "en" } }, user.id);
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 870 }, serviceWorkers: "block", reducedMotion: "reduce" });
      try {
        await ctx.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        await ctx.addCookies([{ name: "sid", value: sid, url: origin }, { name: "csrf_token", value: randomUUID(), url: origin }]);
        for (const path of paths) {
          const page = await ctx.newPage();
          const label = role + " " + path;
          console.log("CHECK", label);
          page.on("pageerror", error => errors.push(label + " script " + error.name));
          page.setDefaultTimeout(6000);
          const policies: number[] = [];
          page.on("response", response => {
            if (path.endsWith("/students") && new URL(response.url()).pathname === "/api/ai/document-provider-policy") {
              policies.push(response.status());
              if (response.status() === 503) return; // Expected only for the disabled provider. Verify the response and consent state below.
            }
            if (response.status() >= 500) errors.push(label + " HTTP " + response.status() + " " + new URL(response.url()).pathname);
          });
          try {
            await page.goto(origin + path, { waitUntil: "domcontentloaded", timeout: 12000 });
            await page.waitForFunction(() => (document.querySelector("main")?.innerText.trim().length ?? 0) > 5, undefined, { timeout: 6500 });
            await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
            assert.equal(new URL(page.url()).pathname, path);
            if (path === "/student/visa-preparation") {
              await page.getByTestId("visa-preparation-unavailable").waitFor({ timeout: 4000 });
            }
            errors.push(...await measure(page, "main", label));
            views++;
            if (path.endsWith("/students")) {
              await page.getByRole("button", { name: "Add Student", exact: true }).first().click({ timeout: 3000 });
              await page.locator('[role="dialog"] input').first().waitFor({ timeout: 4000 });
              errors.push(...await measure(page, "dialog", label));
              const disclosure = page.getByTestId("document-ai-disclosure");
              await disclosure.getByRole("alert").waitFor({ timeout: 5000 });
              assert.ok(policies.length && policies.every(status => status === 503), `unexpected document provider responses ${JSON.stringify(policies)}`);
              // The UI discards non-OK response bodies. Check the same session's
              // JSON contract explicitly instead of awaiting a discarded body.
              const policy = await ctx.request.get(origin + "/api/ai/document-provider-policy", {
                timeout: 5000, maxRedirects: 0,
              });
              assert.equal(policy.status(), 503);
              assert.equal((await policy.json()).error, "AI_DOCUMENT_UNAVAILABLE");
              await policy.dispose();
              const consent = disclosure.getByRole("checkbox");
              assert.ok(await consent.isDisabled());
              assert.equal(await consent.isChecked(), false);
              dialogs++;
            }
          } catch (e) {
            errors.push(label + " " + (e as Error).name + " " + new URL(page.url()).pathname + " " + (e as Error).message.split("\n")[0].slice(0, 85));
          } finally {
            await page.close();
          }
        }
      } finally {
        await ctx.close();
      }
      return agentId;
    }
    await visit("super_admin", ["/admin/reports", "/admin/social", "/admin/agent-team-preview", "/admin/ai-agent", "/admin/portal-automation", "/admin/contracts", "/staff/finance", "/staff/university-onboarding/" + university.id + "/2026"]);
    await visit("admin", ["/staff/students", "/staff/agents"]);
    await visit("staff", ["/staff/students", "/staff/messages", "/staff/pipelines", "/staff/applications"]);
    await visit("student", ["/student/profile", "/student/documents", "/student/applications", "/student/visa-preparation", "/student/messages"]);
    const owner = await visit("agent", ["/agent/students", "/agent/team", "/agent/sub-agents", "/agent/commissions"]);
    assert.ok(owner);
    await visit("agent_staff", ["/agent/students"], owner);
    const child = await visit("sub_agent", ["/agent/students", "/agent/team"], owner);
    assert.ok(child);
    await visit("agent_staff", ["/agent/students"], child);
    console.log({ views, dialogs, screens: screens.length, failures: errors.length });
    for (const issue of errors) console.log("LAYOUT", issue);
    assert.deepEqual(errors, []);
    assert.equal(views, 27);
    assert.equal(dialogs, 6);
  } finally {
    await browser.close();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
    await pool.end();
  }
});
