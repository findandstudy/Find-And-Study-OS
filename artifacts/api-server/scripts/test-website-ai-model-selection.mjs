import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  mergeWebsiteAiSettings, parseWebsiteAiSettings, readWebsiteAiSettings,
  websiteAiModelOverride, websiteQueuedTranslationModelOverride,
} from "../src/lib/websiteAiContentPolicy.ts";

const stored = (raw) => readWebsiteAiSettings({ aiContentTranslation: raw });
const queue = (settings, model = null, bucket = 100, fallback = false) =>
  websiteQueuedTranslationModelOverride(settings, model, bucket, fallback);

test("default and legacy settings retain model precedence for both operations", () => {
  for (const policy of [stored({}), stored({ provider: "openai" }), stored({ modelOverride: "fixture-legacy" })]) {
    assert.equal(websiteAiModelOverride(policy, "writing"), policy.modelOverride);
    assert.equal(websiteAiModelOverride(policy, "translation"), policy.modelOverride);
    assert.equal(queue(policy), policy.modelOverride);
  }
});

test("each operation can select and change its model independently", () => {
  const base = { provider: "openai", modelOverride: "fixture-legacy" };
  const writingOnly = stored({ ...base, writingModelOverride: "fixture-writer" });
  assert.equal(websiteAiModelOverride(writingOnly, "writing"), "fixture-writer");
  assert.equal(websiteAiModelOverride(writingOnly, "translation"), "fixture-legacy");
  const translationOnly = stored({ ...base, translationModelOverride: "fixture-translator" });
  assert.equal(websiteAiModelOverride(translationOnly, "writing"), "fixture-legacy");
  assert.equal(websiteAiModelOverride(translationOnly, "translation"), "fixture-translator");
  const both = stored({ ...base, writingModelOverride: "fixture-editor", translationModelOverride: "fixture-translator" });
  assert.equal(websiteAiModelOverride(both, "writing"), "fixture-editor");
  assert.equal(websiteAiModelOverride(both, "translation"), "fixture-translator");
  assert.equal(queue(both), "fixture-translator");
});

test("auto mode retains its existing shared default", () => {
  const policy = stored({ provider: "auto", modelOverride: "fixture-legacy", writingModelOverride: "fixture-writer", translationModelOverride: "fixture-translator" });
  assert.equal(websiteAiModelOverride(policy, "writing"), "fixture-legacy");
  assert.equal(websiteAiModelOverride(policy, "translation"), "fixture-legacy");
});

test("queue preserves pinned jobs, candidate selection, and explicit fallback", () => {
  const policy = stored({ provider: "claude", writingModelOverride: "fixture-writer", translationModelOverride: "fixture-translator", candidateModel: "fixture-candidate", candidateTrafficPercent: 20, fallbackModel: "fixture-fallback" });
  assert.equal(websiteAiModelOverride(policy, "translation"), "fixture-translator");
  assert.equal(queue(policy, null, 19), "fixture-candidate");
  assert.equal(queue(policy, null, 20), "fixture-translator");
  assert.equal(queue(policy, "fixture-pinned", 0), "fixture-pinned");
  assert.equal(queue(policy, "fixture-pinned", 0, true), "fixture-fallback");
  assert.equal(queue({ ...policy, fallbackModel: "" }, "fixture-pinned", 0, true), "fixture-pinned");
  assert.equal(websiteAiModelOverride(policy, "writing"), "fixture-writer");
});

test("both selections survive settings validation and storage without relaxing policy", () => {
  const settings = parseWebsiteAiSettings({ provider: "claude", writingModelOverride: "fixture-writer", translationModelOverride: "fixture-translator", dailyRequestLimit: 12 });
  assert.ok(settings);
  const flags = mergeWebsiteAiSettings({ unrelated: true }, settings);
  assert.equal(flags.unrelated, true);
  assert.deepEqual(readWebsiteAiSettings(flags), settings);
  assert.equal(settings.reviewRequired, true);
  assert.equal(settings.publicationPolicy, "draft_only");
  assert.equal(settings.dailyRequestLimit, 12);
  assert.equal(parseWebsiteAiSettings({ automaticTranslationEnabled: true }), null);
  assert.equal(stored({ writingModelOverride: "<bad>", translationModelOverride: "x".repeat(121) }).translationModelOverride, "");
  assert.equal(stored({ writingModelOverride: "<bad>" }).writingModelOverride, "");
});

test("public website endpoints and queue use the correct operation selectors", () => {
  const route = readFileSync(new URL("../src/routes/website.ts", import.meta.url), "utf8");
  for (const [name, operation] of [["generate", "writing"], ["write", "writing"], ["generate-blog-post", "writing"], ["translate", "translation"]]) {
    const segment = route.split('router.post("/website/ai/' + name + '",')[1]?.split(/\nrouter\./)[0];
    assert.ok(segment?.includes('inspectAiIntegration(policy, "' + operation + '")'), name);
  }
  assert.match(route, /ai: locale === "en" \? writingAi : translationAi/);
  const worker = readFileSync(new URL("../src/lib/websiteTranslationQueue.ts", import.meta.url), "utf8");
  assert.match(worker, /websiteQueuedTranslationModelOverride\(settings, job\?\.model, canaryBucket, forceFallback\)/);
  const ui = readFileSync(new URL("../../edcons/src/components/AiContentTranslationSettings.tsx", import.meta.url), "utf8");
  assert.match(ui, /onChange=\{writingModelOverride => patch\(\{ writingModelOverride \}\)\}/);
  assert.match(ui, /onChange=\{translationModelOverride => patch\(\{ translationModelOverride \}\)\}/);
});
