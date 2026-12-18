import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { channels, formatIssue, captionIdeas, collisions, researchOnly,displaySpend } from "../src/pages/admin/socialChannelPlan";
import { deliveryChannel } from "../../api-server/src/lib/socialDispatch";
const shapes=["POST","VIDEO","STORY","REEL","ARTICLE","AD_CREATIVE"];
const media:("image"|"video")[][]=[[],["image"],["video"],["image","video"],Array(5).fill("image"),Array(11).fill("image")];
function accepts(channel:string,kind:string,assets:("image"|"video")[]){
 const root="/objects/social-media/assets/"+("0".repeat(36)+"/").repeat(2)+"1".repeat(64);
 return deliveryChannel({provider:channel,account_kind:channel==="youtube"?"CHANNEL":"PAGE",channels:[channel],
  content_kind:kind,media_refs:assets.map(type=>({kind:type,ref:root+(type==="video"?".mp4":".jpg")}))});
}
for(const channel of channels) for(const kind of shapes) test(channel+" "+kind+" parity across six media combinations",()=>{
 for(const files of media){
   const send=()=>accepts(channel,kind,files);
   if(formatIssue(channel,kind,files))assert.throws(send,/SOCIAL_/);
   else assert.equal(send(),channel);
 }
});
for(const name of researchOnly)test(name+" is never passed to a mock publisher",()=>{
 const key=name.toLowerCase().replaceAll(" ","_");
 let calls=0;
 const mock=()=>calls++;
 assert.equal(formatIssue(key,"POST",[]),"unknown");
 assert.throws(()=>{accepts(key,"POST",[]);mock()},/SOCIAL_CHANNEL_MEDIA_CONFLICT/);
 assert.equal(calls,0);
});
test("calendar detects same instant in different zones, ignores unrelated accounts and canceled plans",()=>{
 const a={id:"1",scheduled_for:"2030-05-01T12:00:00+03:00",account_id:"one",status:"DRAFT"};
 const rows=Array.from({length:101},(_,i)=>({...a,id:String(i),account_id:"other"+i}));
 assert.deepEqual([...collisions([...rows,a,{...a,id:"b",scheduled_for:"2030-05-01T09:00:00Z"},{...a,id:"c",status:"CANCELED"}])],["1","b"]);
});
test("language alternatives are scoped to the named program",()=>{
 for(const locale of ["en","tr-TR","ar"]){
  const variants=captionIdeas(locale,"Test School · Film");
  assert.equal(new Set(variants).size,2);
  assert.ok(variants.every(t=>t.startsWith("Test School · Film")));
 }
 assert.deepEqual(captionIdeas("unlisted","Test School"),[]);
});
test("missing, zero and denominated costs remain different",()=>{
 for(const missing of [""," ","unknown","NaN"])assert.equal(displaySpend("USD",missing),"—");
 assert.match(displaySpend("USD","0","en"),/0\.00/);
 assert.match(displaySpend("JPY","125","en"),/125/);
 assert.match(displaySpend("KWD","125","en"),/0\.125/);
});
test("job projection uses per-publication tracking and the selected channel",()=>{
 const source=readFileSync(new URL("../../api-server/src/lib/socialPublicationQueue.ts",import.meta.url),"utf8");
 const expr=source.match(/utm: (\{ \.\.\.row.utm, [^}]+\})/);
 assert.ok(expr);
 const results=["facebook","instagram","facebook"].map((channel,i)=>runInNewContext("("+expr[1]+")",{channel,row:{utm:{source:"social",campaign:"one"},tracking_key:"demo"+i}}));
 assert.deepEqual(results.map(r=>r.source),["facebook","instagram","facebook"]);
 assert.equal(new Set(results.map(r=>r.content)).size,3);
 assert.ok(results.every(r=>r.campaign==="one"));
});
