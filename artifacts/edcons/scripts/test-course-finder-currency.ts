import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCourseFinderCurrency, formatCourseFinderCurrency } from "../src/lib/courseFinderCurrency";
import { getProposalFeeAdjustmentContext } from "../src/lib/proposalFeeAdjustment";
test("unknown currency hides prices without inventing USD",()=>{
 for(const value of [undefined,null,"","  ","not-a-currency","US","ABCD",42,{},[]]) {
  assert.equal(normalizeCourseFinderCurrency(value),null);
  assert.equal(formatCourseFinderCurrency(15500,value),"—");
 }
 for(const [input,expected] of [[" usd ","USD"],["eur","EUR"],["CAD","CAD"],["TRY","TRY"]])assert.equal(normalizeCourseFinderCurrency(input),expected);
 assert.equal(formatCourseFinderCurrency(0,"EUR"),"€0");
 for(const amount of [null,NaN,Infinity])assert.equal(formatCourseFinderCurrency(amount,"EUR"),"—");
});
test("unknown and mixed currencies cannot authorize flat PDF fee adjustments",()=>{
 const unknown=getProposalFeeAdjustmentContext([{currency:"invalid",serviceFeeAmount:25},{currency:"",serviceFeeAmount:30}]);
 assert.equal(unknown.hasUnknownCurrency,true); assert.deepEqual(unknown.currencies,[]);
 assert.equal(getProposalFeeAdjustmentContext([{currency:"eur"},{currency:"usd"}]).hasMultipleCurrencies,true);
 const mixed=getProposalFeeAdjustmentContext([{currency:"EUR"},{currency:null}]);
 assert.equal(mixed.hasUnknownCurrency,true); assert.deepEqual(mixed.currencies,["EUR"]);
});
