import assert from "node:assert/strict";
import test from "node:test";
import { navigationHref, navigationLocalizations } from "../src/lib/websiteHeaderNavigation";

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
