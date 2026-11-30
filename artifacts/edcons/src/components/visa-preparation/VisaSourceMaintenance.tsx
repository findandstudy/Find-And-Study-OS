import { useState } from "react";
import type { VisaCatalogResponse } from "@workspace/api-zod";
import { useI18n } from "@/hooks/use-i18n";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { visaSourceMaintenance } from "./visaAdminSummary";
export function VisaSourceMaintenance({current,onSource}:{current:VisaCatalogResponse;onSource:(code:string)=>void}){
 const {t}=useI18n(),[page,setPage]=useState(0),rows=visaSourceMaintenance(current,new Date().toISOString().slice(0,10));
 const currentPage=Math.min(page,Math.max(0,Math.ceil(rows.length/10)-1));
 return <Card><details><summary className="cursor-pointer p-4 text-sm font-semibold">{t('visaAdmin.maintenance')} <Badge variant="secondary">{rows.length}</Badge></summary>
 <CardContent className="space-y-3">{!rows.length?<p className="text-sm text-muted-foreground">{t('common.noResults')}</p>:rows.slice(currentPage*10,currentPage*10+10).map(row=><div key={row.code} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3">
 <div className="min-w-0 flex-1 space-y-1"><p className="break-words text-sm font-medium">{row.institution}</p><p className="break-all text-xs text-muted-foreground">{row.code}</p>
 <div className="flex flex-wrap gap-1">{row.reasons.map(reason=><Badge key={reason} variant="outline">{t(reason)}</Badge>)}</div>
 <p className="text-xs text-muted-foreground">{t('visaPreparation.checkedOn')}: {row.checkedOn} · {t('visaPreparation.reviewOn')}: {row.reviewOn}</p>
 <details className="text-xs"><summary className="cursor-pointer">{t('visaPreparation.routes')} · {row.routes.length}</summary><ul className="mt-1 space-y-1">{row.routes.map(code=><li key={code} className="break-all">{code}{row.changedPins.includes(code)?' · '+t('visaPreparation.sourceIssue'):''}</li>)}</ul></details></div>
 <Button variant="outline" size="sm" onClick={()=>onSource(row.code)}>{t('common.view')}</Button></div>)}
 {rows.length>10&&<div className="flex items-center justify-end gap-2 text-xs"><Button variant="outline" size="sm" disabled={!currentPage} onClick={()=>setPage(currentPage-1)}>{t('common.previous')}</Button><span>{currentPage+1}/{Math.ceil(rows.length/10)}</span><Button variant="outline" size="sm" disabled={(currentPage+1)*10>=rows.length} onClick={()=>setPage(currentPage+1)}>{t('common.next')}</Button></div>}
 </CardContent></details></Card>;
}
