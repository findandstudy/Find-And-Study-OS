const fullServiceFeeLabels = ["Full Service Fee", "Tüm Program Hizmet Ücreti"] as const;

export function fullServiceFeeLabel(locale: string) {
  return locale.toLowerCase().split("-")[0] === "tr" ? fullServiceFeeLabels[1] : fullServiceFeeLabels[0];
}

export const fullProgramFeeFields = [
  ["fullProgramTuitionFee","Full Program Tuition Fee","Tüm Program Öğrenim Ücreti"],
  ["fullProgramDiscountedFee","Full Program Discounted Fee","Tüm Program İndirimli Ücreti"],
  ["fullProgramLanguageFee","Full Program Language Fee","Tüm Program Dil Eğitimi Ücreti"],
  ["fullProgramApplicationFee","Full Program Application Fee","Tüm Program Başvuru Ücreti"],
  ["fullProgramEnrollmentFee","Full Program Enrollment Fee","Tüm Program Kayıt Ücreti"],
  ["fullProgramAdaptationFee","Full Program Adaptation Fee","Tüm Program Uyum Ücreti"],
  ["fullProgramAdvancedFee","Full Program Advance Fee","Tüm Program Ön Ödemesi"],
  ["fullProgramServiceFee", ...fullServiceFeeLabels],
] as const;
export type FullProgramFees = Partial<Record<typeof fullProgramFeeFields[number][0], number | null>>;

export function fullProgramFeeRows(program: FullProgramFees, locale = "en", showApplicationFee = true, showServiceFee = false) {
  return fullProgramFeeFields.flatMap(([key, english, turkish]) => {
    const amount = program[key];
    if (amount == null || !Number.isFinite(amount) || amount < 0) return [];
    if (!showApplicationFee && key === "fullProgramApplicationFee") return [];
    if (!showServiceFee && key === "fullProgramServiceFee") return [];
    return [{ key, amount, label: locale.toLowerCase().split("-")[0] === "tr" ? turkish : english }];
  });
}

export function fullProgramFeeWorkbook(program: FullProgramFees, showServiceFee = false) {
  return Object.fromEntries(fullProgramFeeFields
    .filter(([key]) => showServiceFee || key !== "fullProgramServiceFee")
    .map(([key, label]) => [label, program[key] ?? ""]));
}

export function fullProgramFeePayload(program: FullProgramFees): FullProgramFees {
  return Object.fromEntries(fullProgramFeeFields.map(([key]) => [key, program[key]]));
}
