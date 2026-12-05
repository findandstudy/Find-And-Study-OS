import assert from "node:assert/strict";
import {test} from "node:test";
import {applicationReviewPending} from "../src/lib/applicationEligibilityOutcome";
test("review pending survives public, self-portal, staff and frozen retry response shapes",()=>{
  for (const response of [{status:"eligibility_review"},{application:{stage:"eligibility_review"}},{stage:"eligibility_review"},{eligibility:{decision:"review_required"}},{eligibilityReceipt:{decision:"review_required"}}]) assert.equal(applicationReviewPending(response),true);
});
test("unknown, lead and ordinary stage replies do not invent an academic assessment",()=>{
  for (const response of [null,undefined,[],"eligible",{}, {status:"lead"},{stage:"inquiry"},{eligibility:{decision:"compatible"}}])assert.equal(applicationReviewPending(response),false);
});
test("review receipt takes conservative precedence over an inconsistent stage",()=>assert.equal(applicationReviewPending({stage:"inquiry",eligibility:{decision:"review_required"}}),true));
