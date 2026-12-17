import test from "node:test";
import assert from "node:assert/strict";
import { classifyHeyGenReply, heyGenCreatePlan, heyGenPollPlan, heyGenStatus, planHeyGen } from "../src/lib/socialVideoPlan";

const input = { avatarId: "look_1", voiceId: "voice_A", script: "Example", aspectRatio: "9:16" };
const id = "01234567-89ab-7abc-8def-012345678901";
const create = { operation: "create", elapsedMs: 0 } as const;
const poll = { operation: "poll", videoId: "v_demo" } as const;
const reply = (data: unknown) => ({ http: 200, body: { data } });

test("offline plan preserves the brief format and uses one key per request", () => {
  const a = heyGenCreatePlan(input, id);
  assert.equal(a.state, "PLAN_ONLY");
  assert.equal(a.method, "POST");
  assert.equal(a.endpoint, "https://api.heygen.com/v3/videos");
  assert.deepEqual(a.body, {type:"avatar",avatar_id:"look_1",voice_id:"voice_A",script:"Example",aspect_ratio:"9:16"});
  assert.deepEqual(a.body, planHeyGen(input).body);
  assert.equal(Object.isFrozen(a.body), true);
  assert.deepEqual(a.headers, {"Content-Type":"application/json","Idempotency-Key":id+":create"});
  assert.deepEqual(heyGenCreatePlan(input,id), a);
  assert.notEqual(heyGenCreatePlan(input,id.slice(0,-1)+"2").headers["Idempotency-Key"],a.headers["Idempotency-Key"]);
  assert.throws(() => heyGenCreatePlan(input,""));
  for (const extra of [{script:" "},{avatarId:""},{voiceId:""},{aspectRatio:"auto"},{unknown:1}])
    assert.throws(() => planHeyGen({...input,...extra}));
});

test("synthetic provider lifecycle never grants a verified asset or invents cost", () => {
  const accepted = classifyHeyGenReply(create,reply({video_id:"v_demo",status:"waiting"}));
  assert.equal(accepted.action,"POLL");
  const get = heyGenPollPlan(accepted.videoId);
  assert.equal(get.method,"GET");
  assert.equal(get.endpoint,"https://api.heygen.com/v3/videos/v_demo");
  for (const status of ["waiting","pending","processing"])
    assert.deepEqual(classifyHeyGenReply(poll,reply({id:"v_demo",status})),accepted);
  const done = {id:"v_demo",status:"completed",video_url:"https://example.invalid/demo.mp4?temporary=example"};
  assert.equal(heyGenStatus("v_demo",reply(done).body).assetVerified,false);
  assert.deepEqual(classifyHeyGenReply(poll,reply(done)),{
    action:"AWAIT_MEDIA_AND_COST_VERIFICATION",assetVerified:false,cost:null,
  });
});
test("failures keep only a bounded code", () => {
  assert.deepEqual(classifyHeyGenReply(poll,reply({
    id:"v_demo",status:"failed",failure_code:"rendering_failed",failure_message:"omitted",
  })),{action:"FAILED",code:"rendering_failed"});
});
test("ambiguous creates cannot be resubmitted automatically", () => {
  for (const http of [202,204,408,409,500,503])
    assert.equal(classifyHeyGenReply(create,{http,body:{error:{code:"request_in_progress"}}}).action,"RECONCILE");
  assert.equal(classifyHeyGenReply(create,{networkFailure:true}).action,"RECONCILE");
  for (const data of [null,{id:"v_demo",status:"waiting"},{video_id:"v_demo",status:"unknown"}])
    assert.equal(classifyHeyGenReply(create,reply(data)).action,"RECONCILE");
});
test("authentication, permissions and rejection remain distinct", () => {
  for (const attempt of [create,poll]) {
    assert.equal(classifyHeyGenReply(attempt,{http:401,body:null}).action,"AUTHENTICATION_FAILED");
    assert.equal(classifyHeyGenReply(attempt,{http:403,body:null}).action,"ACCESS_DENIED");
    assert.equal(classifyHeyGenReply(attempt,{http:400,body:null}).action,"REQUEST_REJECTED");
  }
});
test("rate limits cannot open a fresh 24h window", () => {
  const limited = {http:429,body:null};
  for (const elapsedMs of [-1,86400000,NaN,Infinity])
    assert.equal(classifyHeyGenReply({...create,elapsedMs},limited).action,"RECONCILE");
  assert.equal(classifyHeyGenReply({...create,elapsedMs:86399999},limited).action,"RATE_LIMITED_SAME_KEY");
});
test("poll interruptions do not request regeneration", () => {
  for (const http of [429,503,408])
    assert.equal(classifyHeyGenReply(poll,{http,body:null}).action,"RECHECK_STATUS");
  assert.equal(classifyHeyGenReply(poll,{networkFailure:true}).action,"RECHECK_STATUS");
  assert.equal(classifyHeyGenReply(poll,{http:404,body:null}).action,"RECONCILE");
});
test("wrong id, ambiguous result or invalid media remains unverified", () => {
  const completed = {id:"v_demo",status:"completed"};
  for (const data of [completed,{id:"other",status:"pending"},{id:"v_demo",status:"unknown"},
    {...completed,video_url:"http://example.invalid/file"},
    {...completed,video_url:"https://example.invalid/file",failure_code:"failed"}])
    assert.equal(classifyHeyGenReply(poll,reply(data)).action,"RECONCILE");
  assert.throws(()=>heyGenPollPlan("../other"));
  assert.equal(classifyHeyGenReply(create,{http:200,body:{data:{video_id:"v_demo",status:"waiting"},error:{}}}).action,"RECONCILE");
});
