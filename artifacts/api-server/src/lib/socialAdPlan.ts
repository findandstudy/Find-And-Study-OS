import {socialHash,socialTrackingKey,normalizeSocialAdDestinationUrl} from "./socialOperationsContract";
import {assertSocialContentMedia,type SocialMediaRef} from "./socialMediaAssets";
import {validateSocialZone} from "./socialDispatch";

// Internal approval model only. No provider IDs are issued by this builder.
// Ad set and creative must both be confirmed by the provider before creating the ad.
type AdDefinition={
 accountId:string;briefId:string;provider:string;name:string;objective:string;destinationUrl:string;
 countryCodes:string[];languageCodes:string[];ageMin:number;ageMax:number;currencyCode:string;
 dailyBudgetMinor:number;lifetimeBudgetMinor:number;startsAt:string;endsAt:string;
};
type CreativeSource={
 status:string;content_kind:string;caption:string|null;channels:string[];channel_copy:Record<string,string>;
 version:string;media_refs:SocialMediaRef[];matched_assets:number;
};
export function approvedAdPlan(id:string,scope:{tenantId:string;organizationId:string},definition:AdDefinition,
 source:CreativeSource,target:string|null,timeZone:string){
 const invalid=()=>new Error("SOCIAL_AD_CREATIVE_INVALID");
 if(source.status!=="APPROVED"||source.content_kind!=="AD_CREATIVE"||!target||!/^[a-f0-9]{64}$/.test(target))throw invalid();
 assertSocialContentMedia("AD_CREATIVE",source.media_refs);
 const media=source.media_refs;
 const multiple=new Set(media.map(asset=>asset.ref));
 if(multiple.size!==media.length||source.matched_assets!==media.length||
    media.some(asset=>!asset.ref.startsWith("/objects/social-media/assets/"+scope.tenantId+"/"+scope.organizationId+"/"))||
    (media.some(asset=>asset.kind==="video")&&media.length>1)||
    (definition.objective==="VIDEO_VIEWS"&&media[0]?.kind!=="video"))throw invalid();
 const placements=[...new Set(source.channels.filter(c=>definition.provider==="meta"?["instagram","facebook"].includes(c):c===definition.provider))];
 if(!placements.length)throw invalid();
 const tracking=socialTrackingKey(id);
 const destination=new URL(normalizeSocialAdDestinationUrl(definition.destinationUrl));
 destination.searchParams.set("utm_content",tracking);
 destination.searchParams.set("utm_source",definition.provider);
 destination.searchParams.set("utm_medium","paid_social");
 const creative=placements.map(channel=>{
  const text=(source.channel_copy?.[channel]??source.caption)?.trim();
  if(!text)throw invalid();
  return {channel,text,media:media.map(asset=>({kind:asset.kind,sha256:asset.ref.split("/").pop()!.split(".")[0]}))};
 });
 const plan={
  schemaVersion:1,status:"PAUSED",accountFingerprint:target,briefVersion:source.version,briefId:definition.briefId,
  campaign:{name:definition.name,objective:definition.objective,accountId:definition.accountId,provider:definition.provider},
  adSet:{countryCodes:definition.countryCodes,languageCodes:definition.languageCodes,ageMin:definition.ageMin,ageMax:definition.ageMax,
    startsAt:definition.startsAt,endsAt:definition.endsAt,timeZone:validateSocialZone(timeZone),
    dailyBudgetMinor:definition.dailyBudgetMinor,lifetimeBudgetMinor:definition.lifetimeBudgetMinor,currencyCode:definition.currencyCode},
  creative,ad:{status:"PAUSED",destination:destination.toString(),tracking},
 };
 return {plan,tracking,hash:socialHash(plan)};
}
