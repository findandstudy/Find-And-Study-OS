// Built UI; synthetic APIs and loopback static files only. Never contacts a provider.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
const { chromium } = createRequire(
  new URL("../../api-server/package.json", import.meta.url),
)("playwright-core");
const root = fileURLToPath(new URL("../dist/public/", import.meta.url));
const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    const target = path.resolve(
      root,
      path.extname(pathname) ? pathname.slice(1) : "index.html",
    );
    if (!target.startsWith(root)) throw Error("path");
    res.setHeader(
      "Content-Type",
      {
        ".js": "text/javascript",
        ".css": "text/css",
        ".svg": "image/svg+xml",
        ".png": "image/png",
        ".woff2": "font/woff2",
      }[path.extname(target)] || "text/html",
    );
    res.end(await readFile(target));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ?? "/usr/bin/chromium",
  headless: true,
  args: ["--no-sandbox"],
});
const screenshots = path.join(tmpdir(), "pipeline-template-browser");
await mkdir(screenshots, { recursive: true });
const boardId = "00000000-0000-4000-8000-000000000001",
  stageId = "00000000-0000-4000-8000-000000000002",
  otherStage = "00000000-0000-4000-8000-000000000003";
const board = {
  id: boardId,
  name: "SYNTHETIC Pipeline",
  description: "",
  createdBy: 987654,
  memberIds: [],
  stages: [
    { id: stageId, name: "SYNTHETIC New", color: "#2563eb", result: "open" },
    { id: otherStage, name: "SYNTHETIC Done", color: "#00aa00", result: "won" },
  ],
  sources: [],
  archived: false,
  history: [],
};
const cards = [0, 1].map((i) => ({
  revision: 1,
  document: {
    id: `00000000-0000-4000-8000-00000000001${i}`,
    title: "SYNTHETIC Card " + i,
    stageId: i ? otherStage : stageId,
    assigneeId: null,
    contactName: "SYNTHETIC",
    email: "synthetic@findandstudy.com",
    phone: "+12025550123",
    description: "",
    priority: "normal",
    status: "active",
    tasks: [],
    history: [],
    notes: [],
    followUps: [],
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
  },
}));
const emailTemplates = Array.from({ length: 31 }, (_, i) => ({
  id: i + 1,
  name: `SYNTHETIC Email ${String(i).padStart(2, "0")}`,
  channel: "email",
  category: i % 2 ? "general" : "applications",
  language: i % 2 ? "tr" : "en",
  isActive: true,
  versions: [
    {
      id: 100 + i,
      version: 1,
      templateId: i + 1,
      status: i % 2 ? "draft" : "approved",
      language: i % 2 ? "tr" : "en",
      subject: "SYNTHETIC Subject " + i,
      content: "<p>Safe</p>",
      variables: [],
      createdById: 10,
    },
  ],
}));
const localTemplates = Array.from({ length: 31 }, (_, i) => ({
  id: 200 + i,
  name: `SYNTHETIC Quick ${String(i).padStart(2, "0")}`,
  content: "Safe reply",
  category: i % 2 ? "general" : "applications",
  channel: "internal",
  language: "en",
  isActive: true,
}));
const waTemplates = Array.from({ length: 31 }, (_, i) => ({
  id: 300 + i,
  name: `SYNTHETIC WA ${String(i).padStart(2, "0")}`,
  externalTemplateName: "synthetic_wa_" + i,
  approvalStatus: "approved",
  content: "Safe WhatsApp {{1}}",
  category: "utility",
  channel: "whatsapp",
  language: "en",
  isActive: true,
}));
let passed = 0;
try {
  for (const [lang, width] of [
    ["en", 1440],
    ["tr", 390],
    ["ar", 390],
  ]) {
    const dict=JSON.parse(await readFile(new URL(`../src/lib/i18n/translations/${lang}.json`,import.meta.url),"utf8"));
    const ui=(en,tr)=>{let h=2166136261;for(let i=0;i<en.length;i++)h=Math.imul(h^en.charCodeAt(i),16777619);return dict.uiText?.[`s${(h>>>0).toString(16)}`] ?? (lang==="tr"&&tr?tr:en);};
    const page = await browser.newPage({ viewport: { width, height: 1000 } });
    page.setDefaultTimeout(12000);
    const channels = [
      { id: "whatsapp", label: "WhatsApp", form: "whatsapp-template", deliveryEnabled: false },
      { id: "email", label: "Email", form: "email-template", deliveryEnabled: false },
    ];
    const exposedChannels = lang === "tr" ? channels.slice(1) : lang === "ar" ? [...channels].reverse() : channels;
    const errors = [],
      writes = [],
      providerReads = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.addInitScript(
      (l) => localStorage.setItem("edcons_lang", l),
      lang,
    );
    await page.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== base) {
        await route.abort();
        return;
      }
      if (!url.pathname.startsWith("/api/")) {
        await route.continue();
        return;
      }
      let body = {},
        status = 200;
      const p = url.pathname,
        m = req.method();
      if (p === "/api/auth/me")
        body = {
          id: 987654,
          firstName: "SYNTHETIC",
          lastName: "Admin",
          role: "super_admin",
          email: "synthetic@findandstudy.com",
          language: lang,
          isActive: true,
          emailVerified: true,
          permissions: [],
        };
      else if (p === "/api/work-pipelines/feature") body = { enabled: true };
      else if (p === "/api/work-pipelines/options")
        body = {
          people: [
            { id: 987654, name: "SYNTHETIC Admin", role: "super_admin" },
          ],
          sources: [],
          bindings: [],
          canManage: true,
        };
      else if (p === "/api/work-pipelines")
        body = { items: [{ document: board, revision: 1 }], nextOffset: null };
      else if (p === `/api/work-pipelines/${boardId}/cards`)
        body = {
          board: { document: board, revision: 1 },
          items: cards,
          nextOffset: null,
        };
      else if (p === `/api/work-pipelines/${boardId}/campaign-channels`)
        body = { channels: exposedChannels };
      else if (p === `/api/work-pipelines/${boardId}/email-campaign-options`)
        body = {
          templates: [
            {
              id: 101,
              name: "SYNTHETIC approved Email",
              version: 1,
              subject: "Hello {{firstName}}",
              language: "en",
            },
          ],
          accounts: [
            {
              id: 901,
              revision: 3,
              displayName: "SYNTHETIC verified sender",
              fromEmail: "sender@example.test",
            },
          ],
          deliveryEnabled: false,
        };
      else if (
        p === `/api/work-pipelines/${boardId}/email-campaigns` &&
        m === "POST"
      ) {
        writes.push({ p, body: req.postDataJSON() });
        body = {
          data: { id: 2, name: "SYNTHETIC Email" },
          summary: { total: 2, queued: 1, skipped: 1 },
          deliveryEnabled: false,
        };
      } else if (
        p === `/api/work-pipelines/${boardId}/message-campaigns` &&
        m === "POST"
      ) {
        writes.push({ p, body: req.postDataJSON() });
        body = {
          data: { id: 1, name: "SYNTHETIC campaign" },
          summary: { total: 2, queued: 1, skipped: 1 },
        };
      } else if (p === "/api/message-templates")
        body = { data: [...localTemplates, ...waTemplates] };
      else if (p === "/api/inbox/whatsapp-accounts")
        body = {
          accounts: [{ id: 1, displayName: "SYNTHETIC line", isDefault: true }],
        };
      else if (p === "/api/inbox/whatsapp-templates") {
        providerReads.push(p);
        body = { data: waTemplates };
      } else if (
        p.match(/^\/api\/notification-email\/versions\/\d+\/submit$/) &&
        m === "POST"
      ) {
        const id = Number(p.split("/")[4]);
        writes.push({ p, body: req.postDataJSON() });
        for (const t of emailTemplates)
          for (const v of t.versions) if (v.id === id) v.status = "review";
        body = { ok: true };
      } else if (p.match(/^\/api\/message-templates\/\d+$/) && m === "PATCH") {
        writes.push({ p, body: req.postDataJSON() });
        body = {
          id: Number(p.split("/")[3]),
          isActive: req.postDataJSON().isActive,
        };
      } else if (p === "/api/notification-email/templates")
        body = { templates: emailTemplates };
      else if (p === "/api/notification-email/senders") body = { senders: [] };
      else if (p === "/api/notification-email/capabilities")
        body = {
          canManage: true,
          enabled: false,
          variables: [],
          languages: ["en", "tr"],
          categories: ["applications", "general"],
        };
      else if (p === "/api/notification-preferences")
        body = { preferences: { popup: false } };
      else if (p === "/api/settings/available-years") body = { years: [2026] };
      else if (p === "/api/notification-rules") body = { data: [] };
      else if (p.endsWith("/events")) {
        await route.fulfill({
          status: 200,
          contentType: "text/event-stream",
          body: ": synthetic\n\n",
        });
        return;
      } else if (m !== "GET" && !p.startsWith("/api/activity/")) {
        writes.push({ p, body: req.postDataJSON() });
        status = 405;
      }
      await route.fulfill({
        status,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });
    await page.goto(base + `/staff/pipelines?pipeline=${boardId}`);
    await page
      .getByText("SYNTHETIC Card 0", { exact: true })
      .waitFor()
      .catch(async (error) => {
        await page
          .getByText("Technical details", { exact: true })
          .click()
          .catch(() => {});
        console.log(
          JSON.stringify({
            errors,
            body: (await page.locator("body").innerText()).slice(0, 3500),
          }),
        );
        await page.screenshot({
          path: path.join(screenshots, "failure.png"),
        });
        throw error;
      });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `${lang} pipeline overflow`,
    );
    const selectBothCards = async () => {
      await page.getByRole("checkbox", { name: /SYNTHETIC Card 0/ }).check();
      await page.getByRole("checkbox", { name: /SYNTHETIC Card 1/ }).check();
    };
    if (lang === "en") {
      await selectBothCards();
      await page
        .getByRole("button", { name: "Send Template", exact: true })
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /synthetic_wa_0 / }).click();
      assert.doesNotMatch(await dialog.innerText(), /\{2\}|\{records\}/);
      await dialog
        .getByRole("button", { name: "Queue 2 recipients", exact: true })
        .click();
      assert.equal(writes.length, 1);
      assert.equal(writes[0].body.cards.length, 2);
      assert.equal(writes[0].body.entityIds, undefined);
      assert.match(writes[0].body.requestId, /^[0-9a-f-]{36}$/);
      await dialog.getByText("Campaign queued", { exact: true }).waitFor();
      await dialog
        .getByRole("button", { name: "Close", exact: true })
        .first()
        .click();

      await page
        .getByRole("button", { name: "Filters", exact: true })
        .click()
        .catch(async (error) => {
          console.log(
            JSON.stringify({
              dialogs: await page
                .locator("[role=dialog]")
                .evaluateAll((items) =>
                  items.map((e) => ({
                    state: e.getAttribute("data-state"),
                    hidden: e.getAttribute("aria-hidden"),
                  })),
                ),
              filters: await page
                .locator("button[aria-label]")
                .evaluateAll((items) =>
                  items
                    .map((e) => ({
                      label: e.getAttribute("aria-label"),
                      hidden: e.closest("[aria-hidden=true]") !== null,
                    }))
                    .filter((x) => x.label?.includes("Filter")),
                ),
            }),
          );
          await page.screenshot({
            path: path.join(screenshots, "failure.png"),
          });
          throw error;
        });
      await page
        .getByRole("button", { name: "All stages", exact: true })
        .click();
      await page
        .getByRole("checkbox", { name: "SYNTHETIC New", exact: true })
        .check();
      await page
        .getByRole("checkbox", { name: "SYNTHETIC Done", exact: true })
        .check();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      assert.equal(
        await page.getByText("SYNTHETIC Card 0", { exact: true }).count(),
        1,
      );
      assert.equal(
        await page.getByText("SYNTHETIC Card 1", { exact: true }).count(),
        1,
      );
    }
    await page.screenshot({
      path: path.join(screenshots, `pipeline-${lang}-${width}.png`),
    });
    {
      await selectBothCards();
      await page.getByRole("button",{name:ui("Send Template"),exact:true}).click();
      const channelGroup = page.getByRole("dialog").getByRole("group", { name: ui("Message channel", "Mesaj kanalı"), exact: true });
      await channelGroup.waitFor();
      const emailLabel = ui("Email", "E-posta");
      assert.deepEqual(await channelGroup.getByRole("button").allTextContents(),
        exposedChannels.map(channel => channel.id === "email" ? emailLabel : channel.label));
      assert.equal(await channelGroup.getByRole("button").first().getAttribute("aria-pressed"), "true");
      await channelGroup.getByRole("button",{name:emailLabel,exact:true}).click();
      const emailDialog=page.getByRole("dialog");
      await emailDialog.locator("#work-email-sender").selectOption("901");
      await emailDialog.locator("#work-email-version").selectOption("101");
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`${lang} email overflow`);
      await page.screenshot({path:path.join(screenshots, `email-${lang}-${width}.png`)});
      await emailDialog.getByRole("button",{name:ui("Queue Email campaign","E-posta kampanyasını kuyruğa al"),exact:true}).click();
      const emailWrite=writes.find(x=>x.p.endsWith("/email-campaigns"));assert.equal(emailWrite.body.senderRevision,3);assert.equal(emailWrite.body.templateVersionId,101);assert.equal(emailWrite.body.cards.length,2);assert.equal(emailWrite.body.entityIds,undefined);
      await emailDialog.getByRole("button",{name:ui("Close","Kapat"),exact:true}).first().click();await emailDialog.waitFor({state:"hidden"});
    }
    await page.goto(base + "/staff/messages?tab=templates");
    const library = page.getByTestId("email-template-library");
    await library.waitFor();
    assert.equal(await library.locator("article").count(), 12);
    assert.equal(
      await page
        .getByRole("navigation", {
          name: lang === "tr" ? "Şablon kütüphaneleri" : "Template libraries",
        })
        .count(),
      1,
    );
    const search = page
      .getByTestId("template-library-tools")
      .getByRole("textbox");
    await search.fill("Email 30");
    await page.getByText("SYNTHETIC Email 30", { exact: true }).waitFor();
    assert.equal(await library.locator("article").count(), 1);
    await search.fill("");
    await library.locator("article").nth(11).waitFor();
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth + 1,
      ),
      `${lang} email overflow`,
    );
    await page.screenshot({
      path: path.join(screenshots, `templates-${lang}-${width}.png`),
    });
    if (lang === "en") {
      await search.fill("Email 01");
      await library
        .getByRole("checkbox", { name: "SYNTHETIC Email 01", exact: true })
        .check();
      await library
        .getByRole("button", { name: "Submit selected drafts", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Submit for review", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.equal(writes.filter((w) => w.p.endsWith("/submit")).length, 1);
      assert.equal(
        emailTemplates[1].versions[0].content,
        "<p>Safe</p>",
        "bulk submit never overwrites approved or draft contents",
      );
    }
    await page.getByRole("button", { name: "WhatsApp", exact: true }).click();
    await page.getByText("SYNTHETIC WA 00", { exact: true }).waitFor();
    assert.equal(
      providerReads.length,
      0,
      "opening library must not sync with provider automatically",
    );
    assert.equal(await page.getByRole("checkbox").count(), 12);
    assert.equal(
      await page.getByText("SYNTHETIC WA 12", { exact: true }).count(),
      0,
    );
    assert.equal(
      await page.getByTestId("email-automation-manager").count(),
      0,
      "email pane unmounted outside its submenu",
    );
    if (lang === "en") {
      await page
        .getByRole("checkbox", { name: "SYNTHETIC WA 00", exact: true })
        .check();
      await page
        .getByRole("button", { name: "Deactivate", exact: true })
        .click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Confirm", exact: true })
        .click();
      await page.getByRole("dialog").waitFor({ state: "hidden" });
      assert.deepEqual(writes.at(-1), {
        p: "/api/message-templates/300",
        body: { isActive: false },
      });
      assert.equal(
        providerReads.length,
        0,
        "local bulk availability does not update or delete provider templates",
      );
    }
    assert.deepEqual(errors, []);
    assert.equal(
      writes.length,
      lang === "en" ? 4 : 1,
      "no unintended mutations",
    );
    passed++;
    console.log(
      `PASS ${lang}/${width}: pipeline, isolated campaign, bounded template catalogue, search, submenus, no provider sync, no overflow`,
    );
    await page.close();
  }
  console.log(JSON.stringify({ cases: passed, externalRequests: 0 }));
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
