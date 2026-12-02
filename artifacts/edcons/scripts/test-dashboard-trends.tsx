import React from "react";
import test from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { LeadApplicationTrends } from "../src/components/dashboard/LeadApplicationTrends";
import { SUPPORTED_LANGUAGES } from "../src/lib/i18n/index";
const labels={leads:"Leads",applications:"Applications",records:"Records",share:"Share of seasonal records",monthly:"Monthly counts",viewData:"View monthly data",month:"Month",empty:"No records for this season."};
test("zero counts stay empty without NaN or a completed ring",()=>{
 const markup=renderToStaticMarkup(<LeadApplicationTrends data={[{name:"Jan",leads:0,applications:0}]} lang="en" labels={labels}/>);
 assert.doesNotMatch(markup,/NaN|Infinity|stroke-dasharray/);assert.match(markup,/No records for this season/);assert.match(markup,/<table/);
});
test("two independent counts are presented as a share, never a conversion rate",()=>{
 const markup=renderToStaticMarkup(<LeadApplicationTrends data={[{name:"Jan",leads:6,applications:2}]} lang="en" labels={labels}/>);
 assert.match(markup,/75%/);assert.match(markup,/25%/);assert.match(markup,/>8<\/text>/);assert.match(markup,/Share of seasonal records/);assert.match(markup,/Jan: Leads 6, Applications 2/);
});
test("a million records does not change SVG or bar chart dimensions",()=>{
 const markup=renderToStaticMarkup(<LeadApplicationTrends data={[{name:"Dec",leads:1000000,applications:250000}]} lang="en" labels={labels}/>);
 assert.match(markup,/height:100%/);assert.match(markup,/height:25%/);assert.match(markup,/viewBox="0 0 220 220"/);assert.match(markup,/1,000,000/);assert.doesNotMatch(markup,/NaN|Infinity/);
});
test("all 23 locales have translated trend labels and render localized months/numbers",()=>{
 for(const lang of SUPPORTED_LANGUAGES){
  const pack=JSON.parse(readFileSync(new URL(`../src/lib/i18n/translations/${lang}.json`,import.meta.url),"utf8"));const a=pack.adminDash;
  for(const key of ["trendRecords","trendShare","trendMonthly","trendViewData","trendMonth","trendEmpty"])assert.ok(a[key],`${lang}:${key}`);
  const markup=renderToStaticMarkup(<LeadApplicationTrends data={[{name:"Jan",leads:6,applications:2}]} lang={lang} labels={{...labels,records:a.trendRecords,share:a.trendShare,monthly:a.trendMonthly,viewData:a.trendViewData,month:a.trendMonth,empty:a.trendEmpty}}/>);
  assert.doesNotMatch(markup,/NaN|Infinity|undefined/);
 }
});
