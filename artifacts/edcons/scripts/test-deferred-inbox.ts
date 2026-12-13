import assert from "node:assert/strict";
import test from "node:test";
import { subscribeInboxEvents } from "../src/lib/inboxEvents";
import { whilePageVisible, pollWhileVisible } from "../src/lib/visibleSubscription";
import { bulkFileToCsv } from "../src/lib/bulkSpreadsheet";
import { loadPdfRenderer } from "../src/lib/loadPdfRenderer";

test("one stream per active account, no history replay, retry retains other subscribers", () => {
  const sources: Fake[] = [];
  class Fake extends EventTarget {
    static OPEN = 1;
    static CLOSED = 2;
    readyState = 0;
    onopen?: () => void;
    onerror?: () => void;
    constructor() { super(); sources.push(this); }
    close() { this.readyState = 2; }
    open() { this.readyState = 1; this.onopen?.(); }
    emit() { this.dispatchEvent(new MessageEvent("inbox_message", { data: "{}" })); }
  }
  const saved = globalThis.EventSource;
  Object.assign(globalThis, { EventSource: Fake });
  try {
    let sidebar = 0, inbox = 0, opens = 0, offline = false;
    const a = subscribeInboxEvents(1, { inbox_message: () => sidebar++ });
    sources[0].open();
    sources[0].emit();
    const b = subscribeInboxEvents(1, { inbox_message: () => inbox++, open: () => opens++, error: status => offline = status });
    assert.equal(sources.length, 1);
    assert.deepEqual([sidebar, inbox, opens], [1, 0, 1]);
    const c = subscribeInboxEvents(2, { inbox_message: () => assert.fail("wrong account") });
    sources[0].emit();
    assert.deepEqual([sidebar, inbox], [2, 1]);
    for (let i = 0; i < 4; i++) sources[0].onerror?.();
    assert.equal(offline, true);
    b();
    const retry = subscribeInboxEvents(1, { inbox_message: () => inbox++ });
    sources[2].open();
    sources[0].emit();
    sources[2].emit();
    assert.deepEqual([sidebar, inbox], [3, 2]);
    retry();
    assert.equal(sources[2].readyState, 1);
    a(); b(); c();
    assert.ok(sources.every(s => s.readyState === 2));
  } finally { Object.assign(globalThis, { EventSource: saved }); }
});

test("offline and hidden periods stop subscriptions and pending polls, one refresh on return", async () => {
  const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
  const browser = Object.assign(new EventTarget(), { navigator: { onLine: true } });
  const oldWindow = globalThis.window, oldPage = globalThis.document;
  Object.assign(globalThis, { window: browser, document: page });
  let starts = 0, stops = 0;
  const signals: AbortSignal[] = [];
  const release = Promise.withResolvers<void>();
  const dispose = whilePageVisible(() => { starts++; return () => { stops++; }; });
  const stopPolling = pollWhileVisible(async signal => {
    signals.push(signal);
    await release.promise;
  }, 1);
  try {
    await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(signals.length, 1);
    browser.navigator.onLine = false;
    browser.dispatchEvent(new Event("offline"));
    assert.ok(signals[0].aborted);
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    browser.navigator.onLine = true;
    browser.dispatchEvent(new Event("online"));
    assert.deepEqual([starts, stops], [1, 1]);
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    browser.dispatchEvent(new Event("online"));
    assert.deepEqual([starts, stops, signals.length], [2, 1, 2]);
  } finally {
    dispose(); stopPolling(); release.resolve();
    Object.assign(globalThis, { window: oldWindow, document: oldPage });
  }
  assert.ok(signals.every(signal => signal.aborted));
});

test("CSV uses native text, spreadsheets read the first sheet with Unicode and quoting intact", async () => {
  const csv = 'Name,City\n"Test, Öğrenci",İzmir';
  const file = new File([csv], "import.csv");
  file.arrayBuffer = async () => { throw new Error("spreadsheet path called for CSV"); };
  file.text = async () => csv;
  assert.equal(await bulkFileToCsv(file, "empty"), csv);
  const xlsx = await import("xlsx");
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["Name","City"],["Test, Öğrenci","İzmir"]]), "first");
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["Other"]]), "ignored");
  for (const bookType of ["xls", "xlsx"] as const) {
    const bytes = xlsx.write(book, { type: "array", bookType });
    assert.equal(await bulkFileToCsv(new File([bytes], "Test." + bookType.toUpperCase()), "empty"), csv);
  }
});

test("cancelled PDF requests stop before importing a renderer or allocating a worker", async () => {
  await assert.rejects(loadPdfRenderer(AbortSignal.abort()), { name: "AbortError" });
});
