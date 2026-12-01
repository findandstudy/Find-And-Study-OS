import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCourseFinderCurrency } from "../src/lib/courseFinderCurrency";
import { getProposalFeeAdjustmentContext } from "../src/lib/proposalFeeAdjustment";
import { formatMoney } from "../src/lib/currency";
test("legacy currencies cannot crash Course Finder fee display",()=>{
 for(const value of [undefined,null,"","  ","not-a-currency","US","ABCD",42,{},[]]){
  const currency=normalizeCourseFinderCurrency(value);assert.equal(currency,"USD");
  assert.equal(formatMoney(15500,currency,{maximumFractionDigits:0}),"$15,500");
 }
 for(const [input,expected] of [[" usd ","USD"],["eur","EUR"],["CAD","CAD"],["TRY","TRY"]])assert.equal(normalizeCourseFinderCurrency(input),expected);
});
test("PDF fee context uses the same safe currency without weakening mixed-currency rules",()=>{
 assert.deepEqual(getProposalFeeAdjustmentContext([{currency:"not-a-currency",serviceFeeAmount:25},{currency:"",serviceFeeAmount:30}]),{currency:"USD",currencies:["USD"],hasMultipleCurrencies:false,sampleFee:25});
 assert.equal(getProposalFeeAdjustmentContext([{currency:"eur"},{currency:"usd"}]).hasMultipleCurrencies,true);
});
