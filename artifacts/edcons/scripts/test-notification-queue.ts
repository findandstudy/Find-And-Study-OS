import { test } from "node:test";
import assert from "node:assert/strict";
import { NotificationToastQueue } from "../src/lib/notificationToastQueue";
import { localizeNotification } from "../src/lib/notificationLocalization";
import { SUPPORTED_LANGUAGES } from "../src/lib/i18n";
import { installPartialTranslations } from "../src/lib/i18n/index";
import { readFileSync } from "node:fs";

test("attention events remain FIFO and duplicate SSE frames do not repeat", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: number[] = [],
    overflow: number[] = [];
  const q = new NotificationToastQueue<{ id: number }>(
    (item) => shown.push(item.id),
    (n) => overflow.push(n),
    10,
    2,
  );
  q.enqueue({ id: 1 });
  q.enqueue({ id: 1 });
  q.enqueue({ id: 2 });
  q.enqueue({ id: 3 });
  q.enqueue({ id: 4 });
  assert.deepEqual(shown, [1]);
  t.mock.timers.tick(10);
  assert.deepEqual(shown, [1, 2]);
  t.mock.timers.tick(10);
  assert.deepEqual(shown, [1, 2, 3]);
  t.mock.timers.tick(10);
  assert.deepEqual(overflow, [1]);
  q.clear();
});
test("account reset cancels pending popups and forgets the previous account", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: number[] = [];
  const q = new NotificationToastQueue<{ id: number }>(
    (item) => shown.push(item.id),
    () => {},
    10,
  );
  q.enqueue({ id: 1 });
  q.enqueue({ id: 2 });
  q.clear();
  t.mock.timers.tick(100);
  assert.deepEqual(shown, [1]);
  q.enqueue({ id: 1 });
  assert.deepEqual(shown, [1, 1]);
  q.clear();
});
test("new workflow events have localized titles and actions in all supported locales", () => {
  for (const lang of SUPPORTED_LANGUAGES)
    for (const type of [
      "document.requested",
      "visa.report_ready",
      "visa.review_required",
      "visa.documents_reviewed",
    ]) {
      installPartialTranslations(lang,JSON.parse(readFileSync(new URL("../src/lib/i18n/translations/"+lang+".json",import.meta.url),"utf8")));
      const copy = localizeNotification(
        { type, title: "SERVER_FALLBACK", body: "SERVER_BODY" },
        lang,
      );
      assert.notEqual(copy.title, "SERVER_FALLBACK", lang + type);
      assert.notEqual(copy.body, "SERVER_BODY");
      assert.ok(copy.title);
      assert.ok(
        ![
          "visaPortal.latest",
          "visaWorkflow.evidenceChanged",
          "visaWorkflow.checklist",
          "stageDocs.missingTitle",
        ].includes(copy.title),
        lang + type,
      );
    }
});
