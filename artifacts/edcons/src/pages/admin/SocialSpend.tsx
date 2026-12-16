import {useState} from "react";
import {useMutation,useQuery,useQueryClient} from "@tanstack/react-query";
import {customFetch} from "@workspace/api-client-react";
import {Button} from "@/components/ui/button";
import {Input} from "@/components/ui/input";
import {Pager} from "./SocialCalendar";
import {spendAmount} from "./SocialOutcomes";

type Statement={id:string;day:string;amount_minor:string;currency_code:string;evidence_sha256:string;decision:"APPROVE"|"REJECT"|null;created_by:number};
type Props={scope:string;id:string;tr:boolean;currency:string;userId:number;canManage:boolean;canApprove:boolean;reported:string|null};
async function digest(file:File){
 if(!file.size||file.size>10*1024*1024)throw new Error("FILE_SIZE");
 const hash=await crypto.subtle.digest("SHA-256",await file.arrayBuffer());
 return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,"0")).join("");
}
export function SocialSpend({scope,id,tr,currency,userId,canManage,canApprove,reported}:Props){
 const client=useQueryClient(),[open,setOpen]=useState(false),[page,set]=useState(0);
 const [file,select]=useState<File|null>(null);
 const path="/api/social/ad-campaigns/"+id+"/statements";
 const data=useQuery<{data:Statement[];more:boolean}>({queryKey:["social-operations","spend",scope,id,page],
  queryFn:()=>customFetch(path+"?limit=12&offset="+page*12),enabled:open,retry:false});
 const action=useMutation({mutationFn:async(input:{entry:FormData}|{row:Statement;decision:string})=>{
  const requestKey=crypto.randomUUID();
  if("entry" in input){
    if(!file)throw new Error("FILE_REQUIRED");
    return customFetch(path,{method:"POST",body:JSON.stringify({requestKey,currency,day:input.entry.get("day"),
     amountMinor:Number(input.entry.get("amount")),campaignReference:input.entry.get("ref"),evidence:await digest(file)})});
  }
  const {row,decision}=input;
  const evidence=decision==="APPROVE"&&file?await digest(file):row.evidence_sha256;
  if(decision==="APPROVE"&&(!file||evidence!==row.evidence_sha256))throw new Error("EVIDENCE_MISMATCH");
  return customFetch("/api/social/ad-statements/"+row.id+"/review",{method:"POST",body:JSON.stringify({requestKey,decision,evidence})});
 },onSuccess:async()=>{set(0);await client.invalidateQueries({queryKey:["social-operations"]})}});
 return <details onToggle={e=>setOpen(e.currentTarget.open)} className="space-y-3 rounded-xl border p-3 text-xs">
  <summary className="cursor-pointer font-medium">{tr?"Onaylı harcama":"Reviewed spend"} · {reported==null?"—":spendAmount(currency,reported)}</summary>
  <p>{tr?"Yalnızca kapanmış UTC günleri. Sağlayıcı raporunu seçin ve tutarı kontrol edin. Dosya tarayıcıda kalır. Sistem raporun parmak izini ve kampanya kimliğini karşılaştırır.":"Closed UTC days only. Check the reported amount against the provider file. The file stays in your browser. The system compares the file digest and campaign ID."}</p>
  {(canManage||canApprove)&&<label className="block">{tr?"Rapor dosyası":"Report file"} · 10 MB
    <Input type="file" onChange={e=>select(e.target.files?.[0]??null)}/></label>}
  {canManage&&<form className="grid gap-2" onSubmit={e=>{e.preventDefault();action.mutate({entry:new FormData(e.currentTarget)})}}>
    <label>{tr?"Sağlayıcı kampanya kimliği":"Provider campaign ID"}<Input name="ref" required maxLength={512}/></label>
    <label>{tr?"Harcama günü":"Spend day"} · UTC<Input type="date" name="day" required/></label>
    <label>{currency} · {tr?"En küçük para birimi":"Minor units"}<Input name="amount" required type="number" min={0} step={1}/></label>
    <Button size="sm" disabled={action.isPending||!file}>{tr?"İncelemeye gönder":"Submit for review"}</Button>
  </form>}
  {action.isError&&<p role="alert" className="text-destructive">{tr?"Kayıt işlenemedi. Dosyayı, kampanyayı ve tarihi kontrol edin.":"Could not record this statement. Check the file, campaign and date."}</p>}
  {action.isSuccess&&<p role="status">{tr?"Kaydedildi":"Saved"}</p>}
  {data.isError?<Button onClick={()=>void data.refetch()}>{tr?"Tekrar dene":"Retry"}</Button>:data.isPending?"…":data.data.data.map(row=>
   <article key={row.id} className="space-y-2 border-t pt-2">
    <p>{row.day} · {spendAmount(row.currency_code,row.amount_minor)} · {row.decision??(tr?"Bekliyor":"Pending")}</p>
    <code className="break-all">SHA-256 · {row.evidence_sha256}</code>
    {canApprove&&!row.decision&&row.created_by!==userId&&<div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={!file||action.isPending} onClick={()=>action.mutate({row,decision:"APPROVE"})}>{tr?"Raporla eşleştir ve onayla":"Match report and approve"}</Button>
      <Button size="sm" variant="outline" disabled={action.isPending} onClick={()=>action.mutate({row,decision:"REJECT"})}>{tr?"Reddet":"Reject"}</Button>
    </div>}
   </article>)}
  <Pager page={page} more={data.data?.more} tr={tr} set={set}/>
 </details>
}
