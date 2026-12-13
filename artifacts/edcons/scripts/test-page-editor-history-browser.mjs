import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import ts from "typescript";

const requireApi = createRequire(new URL("../../api-server/package.json", import.meta.url));
const { chromium } = requireApi("playwright-core");
const source = await readFile(new URL("../src/pages/admin/website/pageEditorNavigationGuard.ts", import.meta.url), "utf8");
const guard = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const origin = "http://127.0.0.1:49111";
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
  : { channel: "chrome" });

try {
  const page = await browser.newPage();
  await page.route("**/*", route => new URL(route.request().url()).origin === origin
    ? route.fulfill({ contentType: "text/html", body: '<a href="/library">Page list</a>' })
    : route.abort());
  await page.goto(origin + "/editor");
  await page.addScriptTag({ content: `
    (() => {
      const exports = {};
      ${guard}
      window.editorTest = { pending: null, saving: false, clicks: 0, approvals: 0 };
      exports.installPageEditorNavigationGuard(window, () => true, () => {
        editorTest.approvals++;
        return new Promise(resolve => { editorTest.pending = resolve; });
      }, () => editorTest.saving);
      document.querySelector("a").addEventListener("click", event => {
        event.preventDefault();
        editorTest.clicks++;
        history.pushState(null, "", event.currentTarget.href);
      });
    })();
  ` });

  const answer = async (value) => {
    await page.waitForFunction(() => window.editorTest.pending !== null);
    await page.evaluate((approved) => {
      const reply = window.editorTest.pending;
      window.editorTest.pending = null;
      reply(approved);
    }, value);
  };

  await page.evaluate(() => history.pushState({ draft: true }, "", "/other"));
  assert.equal(page.url(), origin + "/editor");
  await answer(false);
  assert.equal(page.url(), origin + "/editor");

  await page.getByRole("link", { name: "Page list" }).click();
  assert.equal(await page.evaluate(() => window.editorTest.clicks), 0);
  await answer(true);
  await page.waitForURL(origin + "/library");
  assert.equal(await page.evaluate(() => window.editorTest.clicks), 1);

  await page.evaluate(() => history.back());
  await answer(false);
  assert.equal(page.url(), origin + "/library");
  await page.evaluate(() => history.back());
  await answer(true);
  await page.waitForURL(origin + "/editor");

  await page.evaluate(() => {
    window.editorTest.saving = true;
    history.replaceState({ draft: true }, "", "/other");
  });
  assert.equal(page.url(), origin + "/editor");
  assert.equal(await page.evaluate(() => window.editorTest.approvals), 4);
  console.log("Page editor history waits for in-app decisions and keeps saving drafts protected.");
} finally {
  await browser.close();
}
