// Local product rules. Availability and delivery are still checked by the server.
export const formats = {
  instagram: ["POST","STORY","REEL","VIDEO"],
  facebook: ["POST","STORY","REEL","VIDEO"],
  linkedin: ["POST","ARTICLE","VIDEO"],
  youtube: ["VIDEO","REEL"],
  tiktok: ["VIDEO","REEL"],
  x: ["POST","VIDEO"],
  blog: ["ARTICLE"],
} as const;
export type Channel = keyof typeof formats;
export const channels = Object.keys(formats) as Channel[];
export const names: Record<Channel,string> = {
  instagram:"Instagram", facebook:"Facebook", linkedin:"LinkedIn",
  youtube:"YouTube", tiktok:"TikTok", x:"X", blog:"Blog",
};
export const researchOnly = ["Threads","Pinterest","Google Business Profile","Telegram Channels",
  "WhatsApp Channels","Snapchat","VK","Reddit","Bluesky","Mastodon","Medium","Dailymotion"] as const;
export function formatIssue(channel:string,kind:string,media:readonly string[]) {
  if (!Object.hasOwn(formats,channel)) return "unknown";
  if (kind==="AD_CREATIVE") return "ad";
  if (!(formats[channel as Channel] as readonly string[]).includes(kind)) return "format";
  const video=media.filter(m=>m==="video").length;
  if(media.some(m=>m!=="image"&&m!=="video") || (video && media.length!==1) ||
    media.length>(channel==="x"?4:10)) return "mix";
  if (["REEL","VIDEO"].includes(kind) && video!==1) return "video";
  if ((channel==="instagram" || kind==="STORY") && !media.length) return "media";
  return null;
}
type Slot={id:string;account_id:string;status:string;scheduled_for:string};
export function collisions(rows:Slot[]){
  const slots=new Map<string,string>(), overlapping=new Set<string>();
  for(const r of rows){
    if(!r.account_id || ["CANCELED","REJECTED","PUBLISHED"].includes(r.status)) continue;
    const time=Date.parse(r.scheduled_for);
    if(!Number.isFinite(time)) continue;
    const key=JSON.stringify([r.account_id,time]);
    const other=slots.get(key);
    if(other){overlapping.add(other);overlapping.add(r.id)}
    slots.set(key,r.id);
  }
  return overlapping;
}
export function captionIdeas(locale:string,context:string){
  const text={
    en:["Explore the curriculum and the language of instruction.","Ask us about application dates and required documents."],
    tr:["Dersleri ve eğitim dilini inceleyin.","Başvuru tarihleri ve gerekli belgeler için bize yazın."],
    ar:["تعرّف على المنهج ولغة الدراسة.","تواصل معنا لمعرفة مواعيد التقديم والمستندات المطلوبة."]
  }[locale.split("-")[0].toLowerCase()];
  return text?.map(line=>[context.trim(),line].filter(Boolean).join("\n")) ?? [];
}
export function displaySpend(code:string,minor:string,language?:string){
  if(!/^[A-Z]{3}$/.test(code)||!/^\d+$/.test(minor)||!Number.isSafeInteger(Number(minor)))return "—";
  try{
    const fmt=new Intl.NumberFormat(language,{style:"currency",currency:code,currencyDisplay:"code"});
    return fmt.format(Number(minor)/10**(fmt.resolvedOptions().maximumFractionDigits??2));
  }catch{return "—"}
}
