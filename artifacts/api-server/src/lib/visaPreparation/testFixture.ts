import type { VisaTestApplication } from "@workspace/api-zod";
/** No arbitrary name, email, phone, passport, bank or document bytes can enter
 * this fixture factory. It never reads real applications/students/documents. */
export function visaApplicationFixture(
  index: number,
  stageKey: string,
  agency = false,
): VisaTestApplication {
  const contact = { verified: true, permission: true, suppressed: false };
  return {
    code: `TEST-APP-${index}`,
    studentCode: `TEST-STUDENT-${index}`,
    studentActorId: 980100 + index,
    agentActorId: agency ? 980200 + index : null,
    name: `TEST Student ${index}`,
    institution: "TEST Institution",
    program: "TEST Programme",
    nationality: "PK",
    residence: "PK",
    applicationCountry: "PK",
    destination: "TR",
    visaType: "TEST-STUDY",
    consularRegion: "",
    stageKey,
    finalAcceptanceVerified: true,
    separatePaymentVerified: false,
    contacts: {
      student: { email: { ...contact }, whatsapp: { ...contact } },
      agent: { email: { ...contact }, whatsapp: { ...contact } },
    },
  };
}
