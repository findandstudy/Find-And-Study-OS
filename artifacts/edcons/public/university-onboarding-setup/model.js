(() => {
  const fields = {
    university: [
      "key", "name", "country", "city", "address", "universityType", "website", "logoUrl", "description",
      "contactPersonName", "contactPersonEmail", "contactPersonPhone", "documentsLink", "currentFeeListLink",
      "onlinePaymentUrl", "initialDepositOptions", "admissionProcess", "cricosLink", "ranking", "qsRanking",
      "timesRanking", "shanghaiRanking", "cwtsLeidenRanking", "taxType", "taxPercent", "status", "isActive",
      "nationalityPolicy", "acceptedNationalityCodes", "excludedNationalityCodes", "defaultRequiredEducationLevel",
      "defaultMinGradeValue", "defaultGradeScale", "defaultConditionalAdmission", "admissionSourceUrl",
      "admissionVerifiedAt", "admissionValidUntil", "academicExamPolicy", "academicExamCombination",
    ],
    program: [
      "key", "universityKey", "name", "description", "degree", "field", "language", "duration", "isActive",
      "tuitionFee", "discountedFee", "scholarship", "currency", "feeType", "priceValidFrom", "priceValidUntil",
      "applicationFee", "enrollmentFee", "depositFee", "adaptationFee", "advancedFee", "serviceFeeAmount", "languageFee",
      "refundProcess", "requirements", "quota", "requiredEducationLevel", "minGradeValue", "gradeScale",
      "conditionalAdmission", "admissionSourceUrl", "admissionVerifiedAt", "admissionValidUntil",
      "academicExamPolicy", "academicExamCombination", "intakeOverrideKey", "applicationsOpenOverrideAt",
      "applicationDeadlineOverrideAt", "classesStartOverrideOn", "classesEndOverrideOn",
    ],
    intake: ["key", "universityKey", "termName", "academicYear", "campusName", "applicationsOpenAt",
      "applicationDeadlineAt", "classesStartOn", "classesEndOn", "sourceTimezone", "sourceUrl", "verifiedAt"],
    exam: ["scope", "kind", "exam", "minimumScore", "scoreScale", "reportRequirement", "sourceUrl"],
    document: ["programKey", "documentType", "requirement"],
  };
  const tabs = [
    { name: "Universities", key: "university", columns: fields.university },
    { name: "Programs", key: "programs", columns: fields.program },
    { name: "Intakes", key: "intakes", columns: fields.intake },
    { name: "Exams", key: "exams", columns: fields.exam },
    { name: "Program Documents", key: "documents", columns: fields.document },
  ];
  const academicExams = [
    { code: "SAT", label: "SAT", report: "sat_score_report" },
    { code: "ACT", label: "ACT", report: "act_score_report" },
    { code: "GRE", label: "GRE", report: "gre_score_report" },
    { code: "GMAT", label: "GMAT", report: "gmat_score_report" },
    { code: "TR-YOS", label: "TR-YÖS", report: "yos_score_report" },
    { code: "OTHER", label: "Other exam" },
  ];
  const financialFields = ["tuitionFee", "discountedFee", "scholarship", "applicationFee", "enrollmentFee", "depositFee",
    "adaptationFee", "advancedFee", "serviceFeeAmount", "languageFee"];
  const example = {
    university: { key: "UNI-01", name: "Northbridge University", country: "PL", city: "Warsaw", universityType: "Private",
      website: "https://northbridge.example", contactPersonName: "Alex Morgan", contactPersonEmail: "admissions@northbridge.example",
      description: "An example university with undergraduate and postgraduate programmes.",
      status: "open", isActive: "yes", nationalityPolicy: "restricted", acceptedNationalityCodes: "DE, FR", excludedNationalityCodes: "MX",
      defaultRequiredEducationLevel: "high_school", defaultMinGradeValue: 70, defaultGradeScale: "100-point", defaultConditionalAdmission: "no",
      admissionSourceUrl: "https://northbridge.example/admissions", admissionVerifiedAt: "2026-12-06", admissionValidUntil: "2027-12-31",
      academicExamPolicy: "none", academicExamCombination: "" },
    programs: [
      { key: "PR-01", universityKey: "UNI-01", name: "Computer Engineering", degree: "Bachelor", language: "English",
        duration: "48 months", field: "Engineering", tuitionFee: 6200, discountedFee: 4960, currency: "EUR", feeType: "Per Year",
        applicationFee: 50, depositFee: 1000, isActive: "yes", academicExamPolicy: "required", academicExamCombination: "any",
        refundProcess: "The deposit is refundable on application refusal, subject to the published policy." },
      { key: "PR-02", universityKey: "UNI-01", name: "Business Administration", degree: "Master", language: "English",
        duration: "24 months", field: "Business", tuitionFee: 5400, currency: "EUR", feeType: "Per Year", isActive: "yes",
        requiredEducationLevel: "bachelor", minGradeValue: 3, gradeScale: "4-point", academicExamPolicy: "required", academicExamCombination: "any" },
    ],
    intakes: [
      { key: "TERM-01", universityKey: "UNI-01", termName: "Autumn", academicYear: 2027, applicationsOpenAt: "2027-03-01",
        applicationDeadlineAt: "2027-07-31", classesStartOn: "2027-09-20", sourceTimezone: "Europe/Warsaw",
        sourceUrl: "https://northbridge.example/calendar", verifiedAt: "2026-12-06" },
      { key: "TERM-02", universityKey: "UNI-01", termName: "Spring", academicYear: 2028, applicationsOpenAt: "2027-09-01",
        applicationDeadlineAt: "2027-12-10", classesStartOn: "2028-02-15", sourceTimezone: "Europe/Warsaw",
        sourceUrl: "https://northbridge.example/calendar", verifiedAt: "2026-12-06" },
    ],
    exams: [
      { scope: "UNI-01", kind: "language", exam: "IELTS_ACADEMIC", minimumScore: 6, scoreScale: "", reportRequirement: "mandatory" },
      { scope: "PR-01", kind: "academic", exam: "SAT", minimumScore: 1200, scoreScale: "Total score", reportRequirement: "mandatory" },
      { scope: "PR-02", kind: "academic", exam: "GRE", minimumScore: 305, scoreScale: "Total score", reportRequirement: "mandatory" },
      { scope: "PR-02", kind: "academic", exam: "GMAT", minimumScore: 555, scoreScale: "Total score", reportRequirement: "mandatory" },
    ],
    documents: [{ programKey: "PR-01", documentType: "passport", requirement: "mandatory" },
      { programKey: "PR-02", documentType: "bachelors_transcript", requirement: "mandatory" }],
  };
  const instructions = [
    ["Section", "How to complete it"],
    ["Universities", "One university per workbook. Enter ISO two-letter country codes. Separate nationality codes with commas."],
    ["Nationality policy", "Use unknown, open or restricted. Restricted requires at least one accepted nationality. Keep accepted and excluded codes distinct."],
    ["Programs", "Use a unique program key and the same university key. Supply a three-letter currency when a fee is entered."],
    ["Intakes", "Add the common university terms here. Use YYYY-MM-DD dates. Programs inherit the common calendar unless an exception is entered."],
    ["Exams", "Use the university or program key as scope. Kind is language or academic. Use one row for each exam and report requirement."],
    ["Academic exam policy", "Use none, required or unknown. Programs can also use inherit. When several exams are listed, use any or all."],
    ["Score report", "Use mandatory, optional or none. The example includes SAT, GRE and GMAT."],
    ["Program Documents", "One document per row. Use mandatory or optional. Use catalogue document codes."],
    ["Import", "In the Onboarding preview, open Review, select this workbook and check the changes before applying them to the draft."],
  ];
  const numbers = new Set([...financialFields, "ranking", "qsRanking", "timesRanking", "shanghaiRanking", "cwtsLeidenRanking",
    "taxPercent", "quota", "academicYear", "defaultMinGradeValue", "minGradeValue", "minimumScore"]);
  const codesFrom = value => [...new Set(String(value ?? "").toUpperCase().split(/[\s,]+/).filter(Boolean))];
  const rowsFor = (data, tab) => tab.key === "university" ? [data.university] : data[tab.key];
  const rowsAsValues = (data, tab) => [tab.columns, ...rowsFor(data, tab).map(row => tab.columns.map(key => {
    const value = row[key];
    return numbers.has(key) && value !== undefined && value !== "" && Number.isFinite(Number(value)) ? Number(value) : value ?? "";
  }))];
  function importRows(book, xlsx) {
    const result = {};
    for (const tab of tabs) {
      const sheet = book.Sheets[tab.name];
      if (!sheet?.["!ref"]) throw Error(`Missing worksheet: ${tab.name}.`);
      const range = xlsx.utils.decode_range(sheet["!ref"]);
      if (range.e.r > 2500 || range.e.c > 80) throw Error(`${tab.name} exceeds this preview’s import limits.`);
      if (Object.values(sheet).some(cell => cell?.f)) throw Error(`${tab.name} contains formulas. Copy those cells as values first.`);
      const input = xlsx.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: true });
      const columns = input.shift()?.map(value => String(value).trim()) ?? [];
      if (new Set(columns).size !== columns.length || tab.columns.some(key => !columns.includes(key))) {
        throw Error(`${tab.name} is missing columns or has duplicate headers. Use the Onboarding workbook.`);
      }
      const positions = new Map(columns.map((key, index) => [key, index]));
      const rows = input.filter(cells => cells.some(value => String(value).trim())).map(cells =>
        Object.fromEntries(tab.columns.map(key => {
          const value = cells[positions.get(key)];
          return [key, value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? "").trim()];
        })));
      if (tab.key === "university" && rows.length !== 1) throw Error("Enter exactly one university row.");
      result[tab.key] = tab.key === "university" ? rows[0] : rows;
    }
    return result;
  }
  function problems(data, catalog) {
    const u = data.university;
    const notices = [];
    const countries = new Set(catalog.countries.map(entry => entry.code));
    if (!u.name || !countries.has(u.country)) notices.push("Enter the university name and select its country.");
    const accepted = codesFrom(u.acceptedNationalityCodes);
    const excluded = codesFrom(u.excludedNationalityCodes);
    if (![...accepted, ...excluded].every(code => countries.has(code))) notices.push("Use active catalogue country codes for nationalities.");
    if (!["unknown", "open", "restricted"].includes(u.nationalityPolicy)) notices.push("Choose a nationality policy.");
    if (u.nationalityPolicy === "restricted" && !accepted.length) notices.push("Select the nationalities accepted under the restricted policy.");
    if (u.nationalityPolicy !== "restricted" && accepted.length) notices.push("Accepted nationality lists can only be used with the restricted policy.");
    if (accepted.some(code => excluded.includes(code))) notices.push("Remove nationalities listed as both accepted and excluded.");
    if (!/^[\w-]+$/.test(u.key || "")) notices.push("Enter a valid university key.");
    if (!data.programs.length) notices.push("Add at least one programme.");
    const programKeys = new Set();
    const intakeKeys = new Set();
    for (const item of data.intakes) {
      if (!item.key || item.universityKey !== u.key || intakeKeys.has(item.key)) notices.push("Check intake keys and university links.");
      intakeKeys.add(item.key);
      if (!item.termName || Number(item.academicYear) < 2000 || Number(item.academicYear) > 2200 ||
        !item.sourceTimezone || !isHttps(item.sourceUrl) || !item.verifiedAt) notices.push("Complete each intake’s name, year, time zone, official source and verification date.");
      if (item.applicationsOpenAt && item.applicationDeadlineAt && item.applicationsOpenAt > item.applicationDeadlineAt)
        notices.push("An intake deadline is earlier than its application opening.");
      if (item.classesStartOn && item.classesEndOn && item.classesStartOn > item.classesEndOn)
        notices.push("An intake’s teaching end date is earlier than its start date.");
    }
    for (const program of data.programs) {
      const title = program.name || program.key || "Programme";
      if (!program.key || programKeys.has(program.key) || program.universityKey !== u.key || program.key === u.key)
        notices.push(`${title}: check its programme key and university link.`);
      programKeys.add(program.key);
      if (!program.name || !program.degree || !program.language || !program.duration)
        notices.push(`${title}: enter the name, degree, teaching language and duration.`);
      const fees = financialFields.filter(key => program[key] !== "" && program[key] != null);
      if (fees.length && !/^[A-Z]{3}$/.test(program.currency ?? "")) notices.push(`${title}: enter a currency for the fees.`);
      if (fees.some(key => !Number.isFinite(Number(program[key])) || Number(program[key]) < 0)) notices.push(`${title}: check the fee amounts.`);
      if (program.intakeOverrideKey && !intakeKeys.has(program.intakeOverrideKey)) notices.push(`${title}: select a term from the university calendar.`);
    }
    for (const owner of [u, ...data.programs]) {
      const ownExams = data.exams.filter(item => item.scope === owner.key && item.kind === "academic");
      const mode = owner.academicExamPolicy ?? (owner === u ? "unknown" : "inherit");
      const validModes = owner === u ? ["unknown", "none", "required"] : ["inherit", "unknown", "none", "required"];
      if (!validModes.includes(mode)) notices.push(`${owner.name}: select an academic exam policy.`);
      if (mode === "required" && !ownExams.length) notices.push(`${owner.name}: add the required academic exams.`);
      if (mode === "required" && ownExams.length > 1 && !["any", "all"].includes(owner.academicExamCombination))
        notices.push(`${owner.name}: choose whether one exam is enough or all are required.`);
      if (mode !== "required" && ownExams.length) notices.push(`${owner.name}: review the exam policy and listed exams.`);
    }
    const languageCodes = new Map(catalog.languageExams.map(row => [row.code, row]));
    const validScopes = new Set([u.key, ...programKeys]);
    const examKeys = new Set();
    for (const item of data.exams) {
      const key = [item.scope, item.kind, item.exam].join("/");
      if (!validScopes.has(item.scope) || !item.exam || !["language", "academic"].includes(item.kind) || examKeys.has(key))
        notices.push("Check exam names, scope and duplicate rows.");
      examKeys.add(key);
      const language = languageCodes.get(item.exam);
      const value = Number(item.minimumScore);
      if (item.kind === "language" && (!language || item.minimumScore === "" || item.minimumScore == null || !Number.isFinite(value) ||
        value < language.min || value > language.max)) notices.push("Use a catalogue language exam and a score in its scale.");
      if (item.kind === "academic" && item.minimumScore !== "" && item.minimumScore != null &&
        (!Number.isFinite(value) || value < 0 || !item.scoreScale)) notices.push("Enter the scale for each academic minimum score provided.");
      if (!["", "none", "mandatory", "optional"].includes(item.reportRequirement ?? "")) notices.push("Choose a valid score report requirement.");
    }
    const documentCodes = new Set(catalog.documents.map(row => row.code));
    const docKeys = new Set();
    for (const item of data.documents) {
      const key = [item.programKey, item.documentType].join("/");
      if (!programKeys.has(item.programKey) || !documentCodes.has(item.documentType) ||
        !["mandatory", "optional"].includes(item.requirement) || docKeys.has(key)) notices.push("Check programme document types, requirements and duplicate rows.");
      docKeys.add(key);
    }
    return [...new Set(notices)];
  }
  function isHttps(value) {
    try { const url = new URL(String(value)); return url.protocol === "https:" && !url.username && !url.password; }
    catch { return false; }
  }
  globalThis.onboardingModel = { fields, tabs, academicExams, example, instructions, rowsAsValues, importRows, problems, codesFrom, isHttps };
})();
