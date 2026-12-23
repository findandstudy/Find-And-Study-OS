import assert from "node:assert/strict";
import test from "node:test";
import { navigationHref, navigationLocalizations, projectHeaderNavigation } from "../src/lib/websiteHeaderNavigation";

test("keeps public internal, first-party and HTTPS links with query and fragment", () => {
  assert.equal(navigationHref("/tr/blog?type=new#posts"), "/tr/blog?type=new#posts");
  assert.equal(navigationHref("https://staging.findandstudy.com/en/blog"), "/en/blog");
  assert.equal(navigationHref("https://partner.example/about"), "https://partner.example/about");
});

test("rejects retired directory addresses and unsafe links before rendering or saving", () => {
  for (const link of [
    "/en/study-resources/", "/tr/%73tudy-resources", "/en//study-resources/", "/study-resources",
    "https://staging.findandstudy.com/en/study-resources/?utm_source=test", "/tr/%2573tudy-resources",
    "javascript:alert(1)", "https://user@partner.example/", "//partner.example/", "/\\partner.example", "/%00wrong",
  ]) assert.equal(navigationHref(link), null, link);
});

test("normalizes independently managed translations and rejects invalid overrides", () => {
  assert.deepEqual(navigationLocalizations({ tr: { label: " Rehber ", url: "/tr/yos/" }, en: { label: "Guide" } }),
    { tr: { label: "Rehber", url: "/tr/yos/" }, en: { label: "Guide" } });
  assert.deepEqual(navigationLocalizations({ fr: { label: " " } }), {});
  assert.equal(navigationLocalizations({ fr: { url: "/fr/study-resources/" } }), null);
  assert.equal(navigationLocalizations({ "en-GB": { label: "Guide" } }), null);
});

test("projects three levels in menu order and leaves service details to the service page", () => {
  const row = (id: number, parentId: number | null, label: string, url: string) =>
    ({ active: true, id, parentId, label, url, pageId: null, pageSlug: null, target: "_self", localizations: {} });
  const items = projectHeaderNavigation([
    row(4, 3, "TR-YÖS", "/tr/yos/"),
    row(2, 1, "Countries", "/countries"),
    row(6, 5, "Airport Transfer", "/airport-transfer"),
    row(5, 3, "Services", "/services"),
    row(3, 1, "Study in Turkey", "/en/countries/turkey"),
    row(1, null, "Study Abroad", "/en/countries"),
    row(7, 3, "New Pages", "/study-resources"),
    row(8, 7, "Retired child", "/blog"),
    { ...row(9, 3, "Draft", "/draft"), pageId: 1 },
    row(10, 12, "Inaccessible item", "/blog"),
    row(12, 10, "Cycle", "/blog"),
  ]);
  assert.deepEqual(items.map(item => item.label), ["Study Abroad"]);
  assert.deepEqual(items[0]!.children.map(item => item.label), ["Countries", "Study in Turkey"]);
  const turkey = items[0]!.children[1]!;
  assert.deepEqual(turkey.children.map(item => item.label), ["TR-YÖS", "Services"]);
  assert.deepEqual(turkey.children[1]!.children, []);
});
