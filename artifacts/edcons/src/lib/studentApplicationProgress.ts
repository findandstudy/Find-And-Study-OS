export const studentProgressSteps = [
  { key: "applied", label: "aiAssistant.applied" },
  { key: "documents", label: "studentDash.documents" },
  { key: "offer", label: "apply.appDocLabel_offer_received" },
  { key: "payment", label: "messagesPage.catPayment" },
  { key: "final", label: "apply.appDocLabel_final_acceptance" },
  { key: "visa", label: "messagesPage.catVisa" },
  { key: "enrolled", label: "studentDash.stageEnrolled" },
] as const;

// Student-facing journey position, not a verification score or visa forecast.
// Unknown custom stages stay explicit rather than acquiring a guessed position.
const positions: Record<string, number> = {
  inquiry: 0,
  applied: 0,
  application_created: 0,
  app_fee_paid: 0,
  documents_collected: 1,
  submitted: 1,
  missing_docs: 1,
  offer_received: 2,
  acceptance_letter: 2,
  deposit_paid: 3,
  upload_payment: 3,
  payment_received: 3,
  final_acceptance: 4,
  final_acceptance_letter: 4,
  visa_applied: 5,
  visa_approved: 5,
  visa_reject: 5,
  visa_rejected: 5,
  enrolled: 6,
};
export function studentProgressPosition(stage: string) {
  const index = Object.hasOwn(positions, stage) ? positions[stage] : undefined;
  return {
    index: index ?? null,
    negative: /^(rejected|visa_reject|visa_rejected|cancelled|lost)$/.test(
      stage,
    ),
  };
}
