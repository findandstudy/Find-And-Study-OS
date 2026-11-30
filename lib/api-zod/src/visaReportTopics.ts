import type { VisaCaseAssessment, VisaCaseCheck } from "./visaWorkflow";

export const VISA_REPORT_TOPICS = ["identityApplication", "educationPurpose", "financeSponsorship", "travelStayInsurance"] as const;
export type VisaReportTopic = typeof VISA_REPORT_TOPICS[number];
export const VISA_CONTROL_KEYS = ["completeness", "currency", "consistency", "requirements"] as const;
export type VisaControl = typeof VISA_CONTROL_KEYS[number];
export const VISA_TOPIC_COLORS = { identityApplication: "#eab308", educationPurpose: "#ed1c24", financeSponsorship: "#16a34a", travelStayInsurance: "#2563eb" } as const;

/** Legacy catalogs have no presentation grouping. Explicit catalog assignment
 * wins; stable document codes precede names. This never creates a requirement,
 * decides applicability or modifies evidence. Unknown items stay in application. */
export function visaRequirementTopic(item: { topic?: VisaReportTopic; code: string; name: string }): VisaReportTopic {
  if (item.topic && VISA_REPORT_TOPICS.includes(item.topic)) return item.topic;
  const classify = (text: string): VisaReportTopic | undefined => {
    if (/BANK|FINANC|SPONSOR|INCOME|TAX|FUNDS|PAYSLIP|SCHOLARSHIP|TUITION|AFFIDAVIT/.test(text)) return "financeSponsorship";
    if (/FLIGHT|HOUSING|ACCOMMODATION|INSURANCE|ITINERARY|TRAVEL.PLAN|HOTEL|TICKET|SEYAHAT|KONAKLAMA|SIGORTA/.test(text)) return "travelStayInsurance";
    if (/ADMISSION|ACCEPTANCE|EDUCATION|STUDY|COVER|PROGRAM|LANGUAGE|IELTS|TOEFL|DIPLOMA|TRANSCRIPT|ENROL|KABUL|EĞİTİM|DİL.BELGE/.test(text)) return "educationPurpose";
    if (/PASSPORT|IDENTITY|PHOTO|HISTORY|FAMILY|PARENT.CONSENT|RESIDEN|APPLICATION|JURISDICTION|FORM|KİMLİK|PASAPORT|İKAMET/.test(text)) return "identityApplication";
    return undefined;
  };
  return classify(item.code.toUpperCase()) ?? classify(item.name.toUpperCase()) ?? "identityApplication";
}

export type VisaTopicAssessment = {
  key: VisaReportTopic;
  score: number;
  applicableCount: number;
  controls: Record<VisaControl, number>;
};

/** Four equal topic scores, rounded once, then their exact arithmetic mean.
 * An empty/non-applicable topic receives the rounded mean of assessed topics,
 * rather than invented verified credit or a missing-document penalty.
 * Unknown conditional items remain applicable and cannot earn unproven credit. */
export function buildVisaTopicScores(checks: VisaCaseCheck[]): VisaTopicAssessment[] {
  const topics = VISA_REPORT_TOPICS.map(key => {
    const applicable = checks.filter(row => row.topic === key && row.critical);
    const controls = Object.fromEntries(VISA_CONTROL_KEYS.map(control => [control,
      applicable.length ? Math.round(95 * applicable.filter(row => row.controls?.[control] === true).length / applicable.length) : 0,
    ])) as Record<VisaControl, number>;
    return { key, applicableCount: applicable.length, controls,
      score: Math.round(VISA_CONTROL_KEYS.reduce((sum, control) => sum + controls[control], 0) / 4) };
  });
  const assessed = topics.filter(topic => topic.applicableCount > 0);
  const neutral = assessed.length ? Math.round(assessed.reduce((sum, topic) => sum + topic.score, 0) / assessed.length) : 0;
  return topics.map(topic => topic.applicableCount ? topic : { ...topic, score: neutral });
}

export function visaAssessmentSections(assessment: VisaCaseAssessment): Array<[string, number]> {
  return assessment.topics ? assessment.topics.map(row => [row.key, row.score]) : Object.entries(assessment.areas);
}
