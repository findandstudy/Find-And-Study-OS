import {assertSocialContentMedia,type SocialMediaRef} from "./socialMediaAssets";

const providers: Record<string,readonly string[]> = {
  meta:["facebook","instagram"],instagram:["instagram"],facebook:["facebook"],
  linkedin:["linkedin"],youtube:["youtube"],tiktok:["tiktok"],x:["x"],twitter:["x"],blog:["blog"]
};

export function deliveryChannel(input:{
  provider:string;account_kind:string;channels:string[];channel?:string|null;
  content_kind:string;media_refs:SocialMediaRef[];
}){
 const choices=[...new Set(input.channels.filter(c=>Object.hasOwn(providers,input.provider)&&providers[input.provider].includes(c)))];
 const target=input.channel??(choices.length===1?choices[0]:undefined);
 const fail=()=>new Error("SOCIAL_CHANNEL_MEDIA_CONFLICT");
 if(!target||!choices.includes(target)||!["CHANNEL","PROFILE","PAGE"].includes(input.account_kind)
    ||input.content_kind==="AD_CREATIVE")throw fail();
 const {content_kind:kind,media_refs:refs}=input;
 assertSocialContentMedia(kind,refs);
 if((["instagram","tiktok","youtube"].includes(target)&&refs.length===0)
    || (["youtube","tiktok"].includes(target)&&!["REEL","VIDEO"].includes(kind))
    || (target==="youtube"&&input.account_kind!=="CHANNEL")
    || (kind==="ARTICLE"&&!["blog","linkedin"].includes(target))
    || (target==="blog"&&kind!=="ARTICLE")
    || (kind==="STORY"&&!["facebook","instagram"].includes(target))
    || (kind==="REEL"&&!["facebook","instagram","youtube","tiktok"].includes(target))
    || (target==="x" && refs.length>4)
    || (refs.some(r=>r.kind==="video")&&refs.length!==1))throw fail();
 return target;
}

export function validateSocialZone(zone:string){
 if(zone!=="UTC"&&!/^[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+){1,2}$/.test(zone))throw new Error("SOCIAL_TIME_ZONE_CONFLICT");
 try{new Intl.DateTimeFormat("en",{timeZone:zone}).format(0)}catch{throw new Error("SOCIAL_TIME_ZONE_CONFLICT")}
 return zone;
}

// A provider timeout, an ambiguous 2xx or a lost lease may follow a successful write.
// Retry only an explicit refusal before execution. Never infer delivery from a retry count.
export function dispatchFailure(failure:{retryable:boolean;errorCode:string}){
 const retryable=failure.retryable && failure.errorCode==="PROVIDER_HTTP_429";
 const uncertain=/^(PROVIDER_(NETWORK|EXECUTION|RESPONSE|HTTP_(408|409|5\d\d))|SOCIAL_AD_PROVIDER_|WORKER_LEASE_EXPIRED)/.test(failure.errorCode);
 return {retryable,errorCode:uncertain?"RECONCILE_"+failure.errorCode.slice(0,80):failure.errorCode};
}
