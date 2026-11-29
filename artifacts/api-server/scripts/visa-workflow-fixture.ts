import {
  emptyVisaWorkflow,
  type VisaTestApplication,
} from "@workspace/api-zod";
import {
  emptyVisaCatalog,
  publishVisaRecord,
  saveVisaDraft,
} from "../src/lib/visaPreparation/catalog";
import { setVisaStageRules } from "../src/lib/visaPreparation/workflow";
const now = "2026-11-29T12:00:00.000Z",
  admin = { id: 980001, role: "admin", synthetic: false },
  student = { id: 980101 };
export function workflowFixture() {
  const catalog = emptyVisaCatalog();
  const route = {
    code: "TEST-EDUCATION",
    name: "TEST route",
    nationality: "PK",
    residence: "PK",
    applicationCountry: "PK",
    destination: "TR",
    visaType: "TEST-STUDY",
    consularRegion: "",
    reviewOn: "2026-12-15",
    requirements: [
      {
        code: "TEST-IDENTITY",
        name: "TEST identity",
        requirement: "required" as const,
        condition: "",
        sourceCode: "TEST-SOURCE",
      },
      {
        code: "TEST-EXTRA",
        name: "TEST optional",
        requirement: "optional" as const,
        condition: "",
        sourceCode: "TEST-SOURCE",
      },
    ],
    steps: [
      {
        position: 1,
        name: "TEST preparation",
        description: "TEST source-bound preparation step",
        sourceCode: "TEST-SOURCE",
      },
    ],
  };
  saveVisaDraft(catalog.routes, route, 1, now);
  saveVisaDraft(
    catalog.sources,
    {
      code: "TEST-SOURCE",
      routeCode: route.code,
      institution: "TEST official authority",
      url: "https://authority.example.invalid/education",
      text: "TEST source fixture. No real visa rule.",
      checkedOn: "2026-11-29",
      validThrough: "2026-12-15",
      conflict: false,
    },
    1,
    now,
  );
  publishVisaRecord(catalog, "sources", "TEST-SOURCE", 2, now);
  publishVisaRecord(catalog, "routes", route.code, 2, now);
  saveVisaDraft(
    catalog.instructions,
    {
      code: "TEST-INSTRUCTIONS" as const,
      language: "en",
      tone: "TEST clear",
      format: "report" as const,
      directions: "TEST synthetic guidance only",
    },
    1,
    now,
  );
  publishVisaRecord(catalog, "instructions", "TEST-INSTRUCTIONS", 2, now);
  const contact = { verified: true, permission: true, suppressed: false };
  const application: VisaTestApplication = {
    code: "TEST-APP-1",
    studentCode: "TEST-STUDENT-1",
    studentActorId: student.id,
    agentActorId: null,
    name: "TEST Student",
    institution: "TEST Institution",
    program: "TEST Programme",
    nationality: "PK",
    residence: "PK",
    applicationCountry: "PK",
    destination: "TR",
    visaType: "TEST-STUDY",
    consularRegion: "",
    stageKey: "final_acceptance",
    finalAcceptanceVerified: true,
    separatePaymentVerified: false,
    contacts: {
      student: { email: { ...contact }, whatsapp: { ...contact } },
      agent: { email: { ...contact }, whatsapp: { ...contact } },
    },
  };
  const state = emptyVisaWorkflow();
  setVisaStageRules(
    state,
    [
      {
        stageKey: "final_acceptance",
        routeCode: route.code,
        enabled: true,
        audience: "both",
        channels: [
          { channel: "email", senderId: 1, templateId: 2 },
          { channel: "whatsapp", senderId: 3, templateId: 4 },
        ],
      },
      {
        stageKey: "visa_ready",
        routeCode: route.code,
        enabled: true,
        audience: "both",
        channels: [],
      },
    ],
    admin,
    now,
  );
  return { state, catalog, application };
}
