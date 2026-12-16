import test from "node:test";
import assert from "node:assert/strict";
import {deliveryChannel,validateSocialZone,dispatchFailure} from "../src/lib/socialDispatch";
const source={provider:"meta",account_kind:"PAGE",channels:["facebook","linkedin"],media_refs:[],content_kind:"POST"};
test("one eligible source per account",()=>{
 assert.equal(deliveryChannel(source),"facebook");
 assert.equal(deliveryChannel({...source,provider:"linkedin"}),"linkedin");
 for(const extra of [{account_kind:"AD_ACCOUNT"},{channels:["facebook","instagram"]},{content_kind:"AD_CREATIVE"},{channel:"youtube"},{content_kind:"REEL"},{channels:["instagram"]},{provider:"constructor"}])
   assert.throws(()=>deliveryChannel({...source,...extra}));
});
test("IANA time zones only",()=>{
 assert.equal(validateSocialZone("Europe/Istanbul"),"Europe/Istanbul");
 for(const bad of ["+03","IST","", "XX/Invalid"])assert.throws(()=>validateSocialZone(bad));
});
test("lost ACKs cannot be retried",()=>{
 for(const errorCode of ["WORKER_LEASE_EXPIRED","PROVIDER_NETWORK_ERROR","PROVIDER_HTTP_408","PROVIDER_HTTP_500","PROVIDER_RESPONSE_JSON_INVALID"]){
   const failure=dispatchFailure({retryable:true,errorCode});
   assert.equal(failure.retryable,false);assert.match(failure.errorCode,/^RECONCILE_/)
 }
 assert.equal(dispatchFailure({retryable:true,errorCode:"PROVIDER_HTTP_429"}).retryable,true);
});
