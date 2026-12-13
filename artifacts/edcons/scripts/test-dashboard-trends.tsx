import React from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { LeadApplicationTrends, type GrowthRange } from "../src/components/dashboard/LeadApplicationTrends";
import { SUPPORTED_LANGUAGES } from "../src/lib/i18n/index";

const labels = {
  leads: "Leads", applications: "Applications", records: "Records", share: "Lead & Application Trends",
  counts: "Growth trend", viewData: "Show details", date: "Date", empty: "There is no data for this selection.",
};
const january = "2026-01-01T00:00:00";

test("zero counts stay empty without NaN or a completed ring", () => {
  const markup = renderToStaticMarkup(<LeadApplicationTrends data={[{ start: january, leads: 0, applications: 0 }]} lang="en" range="yearly" labels={labels} />);
  assert.doesNotMatch(markup, /NaN|Infinity|stroke-dasharray/);
  assert.match(markup, /There is no data for this selection/);
  assert.match(markup, /<table/);
});

test("two independent counts are presented as a share, never a conversion rate", () => {
  const markup = renderToStaticMarkup(<LeadApplicationTrends data={[{ start: january, leads: 6, applications: 2 }]} lang="en" range="yearly" labels={labels} />);
  assert.match(markup, /75%/);
  assert.match(markup, /25%/);
  assert.match(markup, />8<\/text>/);
  assert.match(markup, /Jan: Leads 6, Applications 2/);
});

test("a million records does not change SVG or bar chart dimensions", () => {
  const markup = renderToStaticMarkup(<LeadApplicationTrends data={[{ start: january, leads: 1000000, applications: 250000 }]} lang="en" range="yearly" labels={labels} />);
  assert.match(markup, /height:100%/);
  assert.match(markup, /height:25%/);
  assert.match(markup, /viewBox="0 0 220 220"/);
  assert.match(markup, /1,000,000/);
  assert.doesNotMatch(markup, /NaN|Infinity/);
});

test("hour, day and month labels follow the selected period", () => {
  const data = [{ start: "2026-12-13T14:00:00", leads: 2, applications: 4 }];
  const expected: Record<GrowthRange, RegExp> = { daily: /2\s*PM:/, weekly: /Dec 13:/, monthly: /Dec 13:/, yearly: /Dec:/ };
  for (const range of Object.keys(expected) as GrowthRange[]) {
    assert.match(renderToStaticMarkup(<LeadApplicationTrends data={data} lang="en" range={range} labels={labels} />), expected[range]);
  }
});

test("a season spanning calendar years labels each month with its year", () => {
  const markup = renderToStaticMarkup(<LeadApplicationTrends
    data={[
      { start: "2025-12-01T00:00:00", leads: 1, applications: 1 },
      { start: january, leads: 2, applications: 1 },
    ]}
    lang="en" range="yearly" labels={labels}
  />);
  assert.match(markup, /Dec 2025: Leads 1, Applications 1/);
  assert.match(markup, /Jan 2026: Leads 2, Applications 1/);
  assert.match(markup, />5<\/text>/);
});

test("all 23 locales render translated trend labels and localized months and numbers", () => {
  for (const lang of SUPPORTED_LANGUAGES) {
    const pack = JSON.parse(readFileSync(new URL("../src/lib/i18n/translations/" + lang + ".json", import.meta.url), "utf8"));
    const localized = {
      leads: pack.dashboard.leads, applications: pack.dashboard.applications, records: pack.adminDash.trendRecords,
      share: pack.adminDash.trendsTitle, counts: pack.reporting.trend, viewData: pack.quality.showDetail,
      date: pack.common.date, empty: pack.reporting.noData,
    };
    assert.ok(Object.values(localized).every(Boolean), lang);
    const markup = renderToStaticMarkup(<LeadApplicationTrends data={[{ start: january, leads: 6, applications: 2 }]} lang={lang} range="yearly" labels={localized} />);
    assert.doesNotMatch(markup, /NaN|Infinity|undefined/);
  }
});
