import { useEffect, useState } from "react";
import { customFetch } from "@workspace/api-client-react";
import { Loader2 } from "lucide-react";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";

/** No send on mount. The same control works after submit and on a later login. */
export function RegistrationVerificationLink({email,receipt,initialSent}:{
  email:string; receipt:string; initialSent?:boolean;
}) {
  const {t}=useI18n();
  const [busy,setBusy]=useState(false);
  const [unconfirmed,setUnconfirmed]=useState(initialSent===false);
  const [cooldown,setCooldown]=useState(initialSent===true?60:0);
  useEffect(()=>{
    if (cooldown<=0) return;
    const timer=window.setTimeout(()=>setCooldown(n=>Math.max(0,n-1)),1000);
    return ()=>window.clearTimeout(timer);
  },[cooldown]);

  async function resend(){
    if (busy || cooldown || !receipt) return;
    setBusy(true);
    try {
      const result=await customFetch<{verificationSent?:boolean}>("/api/auth/resend-verification-email",{
        method:"POST",credentials:"include",headers:{"Content-Type":"application/json","X-Registration-Intent":receipt},
        body:JSON.stringify({email})});
      setUnconfirmed(result.verificationSent!==true);
      setCooldown(60);
    } catch {
      setUnconfirmed(true);
    } finally {setBusy(false);}
  }

  return <div className="space-y-3">
    <div className="rounded-xl border bg-muted/40 p-4 text-sm [overflow-wrap:anywhere]">
      <p className="font-medium">{email}</p>
      <p role="status" className="mt-1">{t(unconfirmed?"studentIntake.mailUnconfirmed":"studentIntake.checkLink")}</p>
    </div>
    <Button className="w-full h-auto min-h-11 whitespace-normal" disabled={busy || cooldown>0} variant="outline" type="button" onClick={()=>void resend()}>
      {busy&&<Loader2 className="size-4 animate-spin me-2"/>}
      {t("studentIntake.resendLink")}
      {cooldown>0&&<span aria-live="off" className="ms-2 tabular-nums" dir="ltr">0{cooldown===60?1:0}:{String(cooldown%60).padStart(2,"0")}</span>}
    </Button>
  </div>;
}
