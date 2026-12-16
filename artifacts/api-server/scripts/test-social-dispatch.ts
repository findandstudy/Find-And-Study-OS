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

import {planHeyGen,heyGenStatus} from "../src/lib/socialVideoPlan";
test("HeyGen v3 plan is offline, result needs verified media",()=>{
 const plan=planHeyGen({avatarId:"avatar_a",voiceId:"voice_1",script:"Hello",aspectRatio:"9:16"});
 assert.equal(plan.body.avatar_id,"avatar_a");assert.equal(plan.state,"PLAN_ONLY");assert.throws(()=>planHeyGen({}));
 assert.throws(()=>heyGenStatus("v_1",{data:{id:"v_2",status:"completed"}}));
 assert.throws(()=>heyGenStatus("v_1",{data:{id:"v_1",status:"completed"}}));
 assert.equal(heyGenStatus("v_1",{data:{id:"v_1",status:"completed",video_url:"https://test.invalid/example.mp4"}}).assetVerified,false);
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
