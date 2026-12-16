import {z} from "zod";
// https://developers.heygen.com/docs/reference/create-video and /get-video
// Offline v3 request construction only. No token lookup, network or automatic download.
const key=z.string().trim().regex(/^[A-Za-z0-9_-]{1,160}$/);
export const avatarPlan=z.object({
  avatarId:key,voiceId:key,script:z.string().trim().min(1).max(5000),
  aspectRatio:z.enum(["16:9","9:16"]),
}).strict();
export function planHeyGen(input:unknown){
 const plan=avatarPlan.parse(input);
 return {provider:"heygen",state:"PLAN_ONLY",method:"POST",endpoint:"https://api.heygen.com/v3/videos",
    body:{type:"avatar",avatar_id:plan.avatarId,voice_id:plan.voiceId,script:plan.script,aspect_ratio:plan.aspectRatio}};
}
export function heyGenStatus(id:string, response:unknown){
 const video=key.parse(id);
 const data=z.object({data:z.object({id:z.literal(video),status:z.enum(["pending","processing","completed","failed"]),
   video_url:z.string().url().nullish()})}).parse(response).data;
 if(data.status==="completed"&&(!data.video_url||!data.video_url.startsWith("https://")))throw new Error("HEYGEN_RESULT_UNVERIFIED");
 return {endpoint:"https://api.heygen.com/v3/videos/"+video,status:data.status,assetVerified:false};
}
