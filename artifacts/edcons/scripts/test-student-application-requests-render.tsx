import React from "react";
import assert from "node:assert/strict";
import {renderToStaticMarkup} from "react-dom/server";
import {QueryClient,QueryClientProvider} from "@tanstack/react-query";
import {I18nContext} from "../src/lib/i18n/use-i18n-context";
import {SUPPORTED_LANGUAGES,RTL_LANGUAGES,getTranslation,loadLanguage} from "../src/lib/i18n/index";
import {StudentApplicationCard} from "../src/components/StudentApplicationCard";
import {StudentApplicationRequests,applicationRequests} from "../src/components/StudentApplicationRequests";
const rows=[{id:1,applicationId:6,fileName:"passport",isCustom:false,note:"TEST request"},{id:2,applicationId:6,fileName:"TEST custom evidence",isCustom:true,respondedAt:"2026-11-30"},{id:3,applicationId:7,fileName:"OTHER APPLICATION",isCustom:true},{id:4,applicationId:6,fileName:"CLOSED REQUEST",isCustom:true,fulfilledAt:"2026-11-30"}];
assert.equal(applicationRequests(rows,6).length,2);
for(const lang of SUPPORTED_LANGUAGES){
 await loadLanguage(lang);const t=(k:string,p?:Record<string,any>)=>getTranslation(lang,k,p),isRTL=RTL_LANGUAGES.includes(lang),client=new QueryClient();
 const render=(open:boolean,error=false)=>renderToStaticMarkup(<QueryClientProvider client={client}><I18nContext.Provider value={{lang,t,isRTL,dir:isRTL?"rtl":"ltr",setLang:async()=>true,localePath:p=>p}}><StudentApplicationCard applicationId={6} defaultOpen={open} requestCount={2} header={<h2>TEST APPLICATION</h2>}><StudentApplicationRequests applicationId={6} rows={applicationRequests(rows,6)} loading={false} error={error} retry={()=>{}}/></StudentApplicationCard></I18nContext.Provider></QueryClientProvider>);
 const open=render(true),closed=render(false);assert.match(open,/aria-expanded="true"/);assert.match(closed,/aria-expanded="false"/);assert.ok(!closed.includes('type="file"'));assert.equal((open.match(/type="file"/g)||[]).length,1);assert.ok(open.includes(t("account.badgeUploadedAwaiting")));assert.ok(!open.includes("OTHER APPLICATION")&&!open.includes("CLOSED REQUEST"));assert.ok(!/account\.(pendingRequests|uploadActionUpload)/.test(open));assert.ok(render(true,true).includes('role="alert"'));client.clear();
}
console.log("Student application cards/requests: 23 locale SSR PASS, collapse, scoped requests, upload/awaiting/error states");
