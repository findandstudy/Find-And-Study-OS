import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nContext } from "../src/lib/i18n/use-i18n-context";
import {
  SUPPORTED_LANGUAGES,
  RTL_LANGUAGES,
  getTranslation,
  loadLanguage,
} from "../src/lib/i18n/index";
import { VisaPortalCase } from "../src/components/visa-preparation/VisaPortalCase";
import type { PortalVisaCase } from "../src/components/visa-preparation/visaPortalView";
import type { VisaBridgeResponse } from "../src/components/visa-preparation/VisaApplicationBridge";

const check = {
  code: "TEST-REQ",
  name: "TEST required document",
  requirement: "required",
  sourceCode: "TEST-SOURCE",
  critical: true,
  state: "missing",
};
const item = {
  id: "TEST-CASE",
  application: {
    code: "TEST-CASE",
    name: "TEST student",
    institution: "TEST university",
    program: "TEST program",
    recordBinding: { applicationId: 6 },
  },
  documents: [],
  checklist: [check],
  reports: [],
  conditions: {},
  consent: { actorId: 15, recordedAt: "2026-11-29" },
  submission: { actorId: 15, recordedAt: "2026-11-29" },
} as unknown as PortalVisaCase;
const bridge = {
  applicationId: 6,
  existingDocuments: [{ id: 7, name: "TEST existing document", type: "TEST" }],
} as unknown as VisaBridgeResponse;
const noop = () => {};
const asyncNoop = async () => {};
for (const lang of SUPPORTED_LANGUAGES) {
  await loadLanguage(lang);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const t = (key: string) => getTranslation(lang, key),
    isRTL = RTL_LANGUAGES.includes(lang),
    dir = isRTL ? ("rtl" as const) : ("ltr" as const);
  const render = (value: PortalVisaCase, canConsent = true) =>
    renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <I18nContext.Provider
          value={{
            lang,
            t,
            isRTL,
            dir,
            setLang: async () => true,
            localePath: (p) => p,
          }}
        >
          <VisaPortalCase
            item={value}
            bridge={bridge}
            busy={false}
            documentsPending={false}
            documentsError={false}
            retryDocuments={noop}
            accepted={false}
            setAccepted={noop}
            ownConsent={canConsent}
            canConsent={canConsent}
            canEvaluate={canConsent}
            stateLabel={(s) => s}
            action={noop}
            run={asyncNoop}
            upload={asyncNoop}
            help={noop}
            download={asyncNoop}
          />
        </I18nContext.Provider>
      </QueryClientProvider>,
    );
  const reportHtml = render({
    ...item,
    reports: [
      {
        id: "TEST-REPORT",
        version: 11,
        presentationVersion: 8,
        kind: "completed",
        createdAt: "2026-11-30",
        reference: "TEST-REF",
        current: true,
        assessment: {
          policy: "TEST-SCORE-3-AREAS95-MEAN",
          total: 35.75,
          areas: {
            completeness: 71,
            currency: 24,
            consistency: 24,
            requirements: 24,
          },
          checks: [],
        },
      },
    ],
  } as unknown as PortalVisaCase);
  assert.ok(
    reportHtml.includes(t("visaWorkflow.scoreMethod")),
    lang + " scoring explanation",
  );
  for (const color of ["#eab308", "#ed1c24", "#16a34a", "#2563eb", "#7c3aed"])
    assert.ok(reportHtml.includes(color), lang + " score palette");
  const topicKeys = ["identityApplication", "educationPurpose", "financeSponsorship", "travelStayInsurance"] as const;
  const topicReport = render({ ...item, reports: [{ id:"TEST-TOPIC-REPORT",version:13,presentationVersion:9,kind:"completed",createdAt:"2026-12-01",reference:"TEST-TOPICS",current:true,
    assessment:{policy:"TEST-SCORE-4-TOPICS95-MEAN",total:95,areas:{completeness:95,currency:95,consistency:95,requirements:95},checks:[],topics:topicKeys.map(key=>({key,score:95,applicableCount:1,controls:{completeness:95,currency:95,consistency:95,requirements:95}}))},
  }] } as unknown as PortalVisaCase);
  for(const key of topicKeys) assert.ok(topicReport.includes(t("visaWorkflow."+key)),lang+" topic "+key);
  assert.ok(topicReport.includes(t("visaWorkflow.topicMethod")),lang+" topic mean");
  for (const color of ["#eab308", "#ed1c24", "#16a34a", "#2563eb", "#7c3aed"])
    assert.ok(topicReport.includes(color),lang+" topic palette");
  const html = render(item);
  assert.ok(html.includes('type="file"'), lang + " missing upload");
  assert.ok(
    /type="checkbox"[^>]*checked=""/.test(html),
    lang + " recorded consent checked",
  );
  assert.ok(!/visaPortal\.[a-zA-Z]+/.test(html), lang + " untranslated copy");
  assert.ok(
    !render(item, false).includes('type="checkbox"'),
    lang + " agent must not acquire student consent controls",
  );
  const blocked = render({ ...item, sourceBlocked: true });
  assert.ok(
    /type="file"[^>]*disabled=""/.test(blocked),
    lang + " blocked source must retain disabled uploads",
  );
  const renewal = render({
    ...item,
    documents: [
      {
        requirementCode: check.code,
        version: 1,
        sourceDocumentId: 7,
        deleted: false,
        receivedAt: "2026-11-29",
      },
    ] as PortalVisaCase["documents"],
    checklist: [{ ...check, state: "expired" }] as PortalVisaCase["checklist"],
  });
  assert.ok(
    renewal.includes("expired"),
    lang + " replacement reason must remain visible",
  );
  assert.ok(
    renewal.includes('type="file"') && renewal.indexOf('type="file"') < renewal.indexOf("<details"),
    lang + " required replacement must have a direct upload",
  );
  const complete = render({...item,documents:[{requirementCode:check.code,version:1,sourceDocumentId:7,deleted:false,receivedAt:'2026-11-30'}],checklist:[{...check,state:'verified'}],evaluationComplete:true} as unknown as PortalVisaCase);
  assert.ok(complete.includes(t('visaPortal.noMissing')),lang+' clear zero missing state');
  assert.match(complete,/<details[^>]*data-visa-documents="existing"/);
  assert.ok(!/<details[^>]*open[^>]*data-visa-documents="existing"/.test(complete));
  const attentionStart=html.indexOf('data-visa-documents="attention"');
  assert.ok(attentionStart>=0,lang+' visible missing section');
  assert.ok(reportHtml.indexOf(t('visaPortal.latest')) < reportHtml.indexOf('data-visa-documents="attention"'),lang+' latest report remains above paginated missing documents');
  const mixed=render({...item,checklist:[check,{...check,code:'TEST-PROVIDED',name:'TEST provided compact',state:'verified'},{...check,code:'TEST-OPTIONAL',name:'TEST optional compact',requirement:'optional'}],documents:[{requirementCode:'TEST-PROVIDED',version:1,sourceDocumentId:7,receivedAt:'2026-11-30'}]} as unknown as PortalVisaCase);
  assert.ok(mixed.indexOf('TEST provided compact')>mixed.indexOf('data-visa-documents="existing"'),lang+' provided documents stay in compact disclosure');
  assert.ok(mixed.indexOf('TEST optional compact')>mixed.indexOf('data-visa-documents="existing"'),lang+' optional upload is not required attention');
  const stale=render({...item,sourceBlocked:true,documents:[{requirementCode:check.code,version:1,sourceDocumentId:7,receivedAt:'2026-11-30'}]} as unknown as PortalVisaCase);
  assert.ok(!stale.includes(t('visaPortal.noMissing')),lang+' stale checklist cannot claim no missing documents');
  const large=render({...item,checklist:Array.from({length:16},(_,i)=>({...check,code:'TEST-'+i,name:'TEST missing '+i}))} as unknown as PortalVisaCase);
  assert.equal((large.match(/type="file"/g)??[]).length,6,lang+' first page has six direct uploads');
  assert.ok(large.includes('1 / 3'),lang+' all missing documents stay reachable via pagination');
  const conditional=render({...item,checklist:[{...check,requirement:'conditional',state:'unresolved'}]} as unknown as PortalVisaCase);
  assert.ok(conditional.includes('unresolved'),lang+' conditional uncertainty is not relabeled missing');
  const completedButton=(markup:string)=>(markup.match(/<button[\s\S]*?<\/button>/g)??[]).find(button=>button.includes(t('visaWorkflow.completed')))!;
  assert.ok(/ disabled(?:=|[ >])/.test(completedButton(html)),lang+' critical missing blocks completed report before click');
  assert.ok(completedButton(html).includes('aria-describedby'),lang+' completion blocker has visible accessible explanation');
  assert.ok(!/ disabled(?:=|[ >])/.test(completedButton(complete)),lang+' current verified complete case may produce final report');
  client.clear();
}
console.log(
  "Visa portal UI render PASS: 23 languages, missing upload, recorded consent, agent boundary, source block",
);
