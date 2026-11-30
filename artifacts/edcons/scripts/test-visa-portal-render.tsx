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
    renewal.includes('type="file"') && !renewal.includes("<details"),
    lang + " required replacement must have a direct upload",
  );
  client.clear();
}
console.log(
  "Visa portal UI render PASS: 23 languages, missing upload, recorded consent, agent boundary, source block",
);
