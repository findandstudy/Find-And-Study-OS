import { useI18n } from "@/hooks/use-i18n";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { detailKeys, type Details } from "./registrationDraft";

export function RegistrationDetails({value, onChange}:{value:Details;onChange:(details:Details)=>void}) {
  const {t} = useI18n();
  return <details className="rounded-xl border p-4" open>
    <summary className="cursor-pointer text-sm font-semibold">{t("apply.additionalInfoSection")}</summary>
    <div className="mt-4 grid min-w-0 gap-3 sm:grid-cols-2">
      {detailKeys.map(key => {
        const id = "registration-"+key;
        const type = key === "dateOfBirth" || key.startsWith("passport") && key !== "passportNumber" ? "date"
          : key === "graduationYear" ? "number" : "text";
        const update = (text:string) => onChange({...value,[key]:text});
        return <div key={id} className="min-w-0 space-y-1.5">
          <Label htmlFor={id}>{t("apply."+(key === "passportExpiry" ? "passportExpiryDate" : key))}</Label>
          {key === "gender" ?
            <select className="h-11 w-full rounded-xl border bg-background px-3 text-sm" id={id}
              value={value[key] ?? ""} onChange={e=>update(e.target.value)}>
              <option value="">—</option><option value="female">{t("apply.genderFemale")}</option>
              <option value="male">{t("apply.genderMale")}</option>
            </select> :
            <Input type={type} id={id} value={value[key] ?? ""} onChange={e=>update(e.target.value)}
              autoComplete="off" className="h-11 min-w-0" maxLength={key==="address"?300:key==="highSchool"?200:key==="passportNumber"?50:100}
              {...(type==="number"?{min:1900,max:2100}:{})} />}
        </div>;
      })}
    </div>
  </details>;
}
