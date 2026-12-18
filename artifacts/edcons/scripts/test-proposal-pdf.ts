import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { test } from "node:test";
import {
  buildProposalPdf,
  getProposalDateTime,
  getProposalFirstYearTotal,
  getProposalFeePeriod,
  getProposalFeeType,
  getProposalServiceFee,
  normalizeProposalLogoUrl,
  proposalPdfText,
  type ProposalProgramData,
} from "../src/lib/generateProposalPdf";
import {
  collectProposalStudyLevels,
  loadProposalDocumentRequirements,
} from "../src/lib/proposalDocumentRequirements";
import { formatProposalMoney, getProposalFeeAdjustmentContext, parseProposalAdjustment, prepareProposalFees } from "../src/lib/proposalFeeAdjustment";

const sampleProgram: ProposalProgramData = {
  id: 1,
  name: "Bachelor of Business Administration (English)",
  degree: "Bachelor",
  language: "English",
  duration: "48 Months",
  tuitionFee: 6000,
  discountedFee: 5100,
  currency: "USD",
  applicationFee: 100,
  enrollmentFee: 200,
  serviceFeeAmount: 250,
  intakes: "Sep",
  universityName: "Altinbas University",
  universityCity: "Istanbul",
  universityCountry: "Turkey",
  universityType: "Private",
  universityStatus: "Open",
};

test("catalog programs reuse the proposal PDF flow for selected and filtered results", async () => {
  const [catalogSource, courseFinderSource] = await Promise.all([
    readFile(new URL("../src/pages/admin/Catalog.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/staff/CourseFinder.tsx", import.meta.url), "utf8"),
  ]);

  assert.match(catalogSource, /import \{ generateProposalPdf, type ProposalProgramData \} from "@\/lib\/generateProposalPdf"/);
  assert.doesNotMatch(catalogSource, /import\("@\/lib\/generateProposalPdf"\)/);
  assert.match(courseFinderSource, /import \{ generateProposalPdf \} from "@\/lib\/generateProposalPdf"/);
  assert.doesNotMatch(courseFinderSource, /import\("@\/lib\/generateProposalPdf"\)/);
  assert.match(catalogSource, /fetchAllRows<Program>\(sourceUrl\)/);
  assert.match(catalogSource, /api\(`\/api\/programs\/\$\{programId\}`\)/);
  assert.match(catalogSource, /MAX_PROPOSAL_PDF_PROGRAMS/);
  assert.match(catalogSource, /runProposalPdf\(true\)/);
  assert.match(catalogSource, /runProposalPdf\(false\)/);
  assert.match(catalogSource, /loadProposalDocumentRequirements/);
});

test("public detail templates expose result and selected-program proposal PDFs", async () => {
  const [actions, browser, relatedCards, card] = await Promise.all([
    readFile(new URL("../src/pages/public/PublicProgramProposalActions.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/public/UniversityProgramBrowser.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/public/CityProgramCards.tsx", import.meta.url), "utf8"),
    readFile(new URL("../src/pages/public/PublicProgramCard.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(actions, /import\("@\/lib\/generateProposalPdf"\)/);
  assert.match(actions, /downloadResultsProposalPdf/);
  assert.match(actions, /downloadSelectedProposalPdf/);
  assert.match(actions, /showCommission: false/);
  assert.match(browser, /<PublicProgramProposalActions/);
  assert.match(relatedCards, /<PublicProgramProposalActions/);
  assert.match(actions, /\/api\/settings\/branding/);
  assert.doesNotMatch(actions, /\/api\/settings\/client/);
  assert.match(card, /onToggleProposalSelection/);
});

test("service fee adjustment is PDF-only arithmetic and clamps below zero", () => {
  assert.equal(getProposalServiceFee(sampleProgram, 125, false), 375);
  assert.equal(getProposalServiceFee(sampleProgram, -500, false), null);
});

test("hide service fee always wins over an adjustment", () => {
  assert.equal(getProposalServiceFee(sampleProgram, 10_000, true), null);
});

test("flat PDF fee adjustment is blocked for mixed-currency selections", () => {
  const context = getProposalFeeAdjustmentContext([
    { currency: "gbp", serviceFeeAmount: null },
    { currency: "CAD", serviceFeeAmount: 250 },
    { currency: " cad ", serviceFeeAmount: 500 },
  ]);

  assert.deepEqual(context.currencies, ["GBP", "CAD"]);
  assert.equal(context.hasMultipleCurrencies, true);
  assert.equal(context.sampleFee, 250);
});

test("single-currency PDF fee adjustment uses the normalized selected currency", () => {
  const context = getProposalFeeAdjustmentContext([
    { currency: "usd", serviceFeeAmount: null },
    { currency: " USD ", serviceFeeAmount: 300 },
  ]);

  assert.deepEqual(context.currencies, ["USD"]);
  assert.equal(context.currency, "USD");
  assert.equal(context.hasMultipleCurrencies, false);
  assert.equal(context.sampleFee, 300);
});

test("hidden service fees cannot be inferred from a first-year total", () => {
  assert.equal(getProposalFirstYearTotal(sampleProgram, 100, true), null);
  assert.equal(getProposalFirstYearTotal(sampleProgram, 100, false), 5_750);
});

test("rendered PDF shows the adjusted fee and hide removes it plus the derived total", async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  async function extractText(hideServiceFee: boolean): Promise<string> {
    const document = await buildProposalPdf({
      programs: [sampleProgram],
      serviceFeeMarkup: 125,
      hideServiceFee,
      generatedAt: new Date("2026-09-08T08:00:00.000Z"),
    });
    const pdf = await getDocument({
      data: new Uint8Array(document.output("arraybuffer")),
      disableWorker: true,
    }).promise;
    const page = await pdf.getPage(1);
    const content = await page.getTextContent();
    return content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ");
  }

  const visibleText = await extractText(false);
  assert.match(visibleText, /Service fee \$375/);
  assert.match(visibleText, /\$5,775 including visible fees/);

  const hiddenText = await extractText(true);
  assert.doesNotMatch(hiddenText, /Service fee/);
  assert.doesNotMatch(hiddenText, /including visible fees/);
});

test("proposal date and time are rendered in Europe/Istanbul", () => {
  const value = getProposalDateTime(new Date("2026-07-28T00:15:00.000Z"));
  assert.deepEqual(value, { date: "28.07.2026", time: "03:15" });
});

test("unsupported PDF glyphs are normalised without changing ASCII data", () => {
  assert.equal(proposalPdfText("İŞ GÜÇ — 2026"), "Is Guc - 2026");
  assert.equal(proposalPdfText("info@example.com"), "info@example.com");
});

test("proposal fee period follows the program instead of defaulting every row to year", () => {
  assert.equal(getProposalFeeType({ feeType: "Per Program" }), "Per Program");
  assert.equal(getProposalFeePeriod({ feeType: "Per Program" }), "/ program");
  assert.equal(getProposalFeePeriod({ feeType: "Per Semester" }), "/ semester");
  assert.equal(getProposalFeePeriod({ feeType: null }), "/ year");
});

test("generated proposal preserves mixed program fee periods in its visible text", async () => {
  const document = await buildProposalPdf({
    programs: [
      {
        ...sampleProgram,
        id: 101,
        universityName: "Istanbul Kent University",
        tuitionFee: 5_000,
        discountedFee: 2_500,
        feeType: "Per Program",
      },
      {
        ...sampleProgram,
        id: 102,
        universityName: "Annual Fee University",
        tuitionFee: 6_000,
        discountedFee: null,
        feeType: "Per Year",
      },
    ],
    generatedAt: new Date("2026-08-11T18:16:00.000Z"),
  });
  const bytes = new Uint8Array(document.output("arraybuffer"));
  const visualBytes = bytes.slice();
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const pdf = await getDocument({ data: bytes, disableWorker: true }).promise;
  const page = await pdf.getPage(1);
  const content = await page.getTextContent();
  const text = content.items
    .map((item) => ("str" in item ? item.str : ""))
    .join(" ");

  assert.match(text, /Tuition range \(mixed fee periods\)/);
  assert.match(text, /P R O G R A M S\s+S O R T E D\s+B Y\s+L I S T E D\s+T U I T I O N/);
  assert.match(text, /\$2,500\s+\/ program/);
  assert.match(text, /\$6,000\s+\/ year/);

  const visualPath = process.env.PROPOSAL_FEE_TYPE_VISUAL_PATH;
  if (visualPath) {
    await mkdir(dirname(visualPath), { recursive: true });
    await writeFile(visualPath, visualBytes);
  }
});

test("storage logo paths are normalised without changing data URLs", () => {
  assert.equal(
    normalizeProposalLogoUrl("/api/storage/objects/objects/branding/logo-id"),
    "/api/storage/objects/branding/logo-id",
  );
  assert.equal(
    normalizeProposalLogoUrl("data:image/png;base64,AAAA"),
    "data:image/png;base64,AAAA",
  );
  assert.equal(normalizeProposalLogoUrl("  "), null);
});

test("mixed proposals use only the distinct study levels present in selected programs", () => {
  assert.deepEqual(
    collectProposalStudyLevels([
      { degree: "Bachelor" },
      { degree: "Master" },
      { degree: "master" },
      { degree: "PhD" },
    ], ["Associate"]),
    ["Bachelor", "Master", "PhD"],
  );
});

test("an unconfigured selected level does not block a mixed-level proposal", async () => {
  const requirementsByLevel: Record<string, Array<{ documentType: string; mandatory: boolean }>> = {
    Bachelor: [{ documentType: "passport", mandatory: true }],
    Master: [{ documentType: "diploma_transcript", mandatory: true }],
    PhD: [],
  };
  const result = await loadProposalDocumentRequirements({
    studyLevels: ["Bachelor", "Master", "PhD"],
    fetchRequirements: async (studyLevel) => requirementsByLevel[studyLevel] ?? [],
    resolveLabel: (documentType) => documentType.replaceAll("_", " "),
  });

  assert.deepEqual(result.missingStudyLevels, ["PhD"]);
  assert.deepEqual(
    result.documentRequirements.map((item) => item.studyLevel),
    ["Bachelor", "Master"],
  );
});

test("seven-program visual proposal stays on one page and remains lightweight", async () => {
  const programs = Array.from({ length: 7 }, (_, index) => ({
    ...sampleProgram,
    id: index + 1,
    name: `${sampleProgram.name} ${index + 1}`,
  }));
  const document = await buildProposalPdf({
    programs,
    companyName: "Find And Study",
    companyEmail: "info@findandstudy.com",
    companyPhone: "+90 212 000 00 00",
    companyWebsite: "https://findandstudy.com",
    primaryColor: "#102E66",
    secondaryColor: "#2563EB",
    accentColor: "#7C3AED",
    successColor: "#16A34A",
    generatedAt: new Date("2026-07-28T00:15:00.000Z"),
  });
  const bytes = new Uint8Array(document.output("arraybuffer"));
  assert.equal(document.getNumberOfPages(), 1);
  assert.ok(bytes.byteLength > 2_500);
  assert.ok(bytes.byteLength < 300_000, `fixture PDF is unexpectedly large: ${bytes.byteLength} bytes`);

  const visualPath = process.env.PROPOSAL_VISUAL_PATH;
  if (visualPath) {
    await mkdir(dirname(visualPath), { recursive: true });
    await writeFile(visualPath, bytes);
  }
});

test("long comparison repeats cleanly across pages without inflating the file", async () => {
  const universities = [
    ["Altinbas University", "Istanbul", "Turkey"],
    ["Ankara Bilim University", "Ankara", "Turkey"],
    ["Riga Technical University", "Riga", "Latvia"],
  ] as const;
  const programs = Array.from({ length: 24 }, (_, index) => {
    const university = universities[index % universities.length];
    return {
      ...sampleProgram,
      id: index + 1,
      name:
        index % 3 === 0
          ? `Bachelor of International Business Administration and Digital Management ${index + 1}`
          : `${sampleProgram.name} ${index + 1}`,
      degree: index % 5 === 0 ? "Associate" : "Bachelor",
      language: index % 4 === 0 ? "Turkish" : "English",
      intakes: index % 2 === 0 ? "February, September" : "September",
      universityName: university[0],
      universityCity: university[1],
      universityCountry: university[2],
      serviceFeeAmount: index % 4 === 0 ? 0 : 250,
    };
  });
  const document = await buildProposalPdf({
    programs,
    companyName: "Find And Study",
    companyEmail: "info@findandstudy.com",
    companyPhone: "+90 212 000 00 00",
    companyWebsite: "https://findandstudy.com",
    generatedAt: new Date("2026-07-30T09:15:00.000Z"),
  });
  const bytes = new Uint8Array(document.output("arraybuffer"));
  assert.ok(document.getNumberOfPages() >= 3);
  assert.ok(bytes.byteLength < 450_000, `comparison PDF is unexpectedly large: ${bytes.byteLength} bytes`);

  const previewPath = process.env.PROPOSAL_PREVIEW_PATH;
  if (previewPath) {
    await mkdir(dirname(previewPath), { recursive: true });
    await writeFile(previewPath, bytes);
  }
});

test("eleven selected programs use the adaptive one-page comparison layout", async () => {
  const programs = Array.from({ length: 11 }, (_, index) => ({
    ...sampleProgram,
    id: index + 1,
    name: `${sampleProgram.name} ${index + 1}`,
    universityName: `University ${index + 1}`,
    applicationFee: index % 3 === 0 ? 100 : 0,
    serviceFeeAmount: index % 4 === 0 ? 250 : 0,
  }));
  const document = await buildProposalPdf({
    programs,
    companyName: "Find And Study",
    companyPhone: "+90 552 689 85 15",
    companyWebsite: "https://findandstudy.com",
    primaryColor: "#143591",
    secondaryColor: "#143591",
    generatedAt: new Date("2026-07-30T04:24:00.000Z"),
  });
  assert.equal(document.getNumberOfPages(), 1);

  const visualPath = process.env.PROPOSAL_ELEVEN_VISUAL_PATH;
  if (visualPath) {
    await mkdir(dirname(visualPath), { recursive: true });
    await writeFile(visualPath, new Uint8Array(document.output("arraybuffer")));
  }
});

test("selected-level documents are appended after every program page", async () => {
  const programs = Array.from({ length: 7 }, (_, index) => ({
    ...sampleProgram,
    id: index + 1,
    name: `${sampleProgram.name} ${index + 1}`,
  }));
  const document = await buildProposalPdf({
    programs,
    documentRequirements: [{
      studyLevel: "Bachelor",
      requirements: [
        { documentType: "diploma_certificate", label: "Diploma Certificate", mandatory: true },
        { documentType: "diploma_transcript", label: "Diploma Transcript", mandatory: true },
        { documentType: "passport", label: "Passport", mandatory: true },
        { documentType: "photo", label: "Photograph", mandatory: true },
        { documentType: "language_proof", label: "Language/Test Score", mandatory: false },
      ],
    }],
    companyName: "Find And Study",
    companyPhone: "+90 552 689 85 15",
    generatedAt: new Date("2026-08-08T00:15:00.000Z"),
  });

  assert.equal(document.getNumberOfPages(), 2);

  const visualPath = process.env.PROPOSAL_DOCUMENTS_VISUAL_PATH;
  if (visualPath) {
    await mkdir(dirname(visualPath), { recursive: true });
    await writeFile(visualPath, new Uint8Array(document.output("arraybuffer")));
  }
});

test("long document checklists paginate without changing program-page capacity", async () => {
  const requirements = Array.from({ length: 29 }, (_, index) => ({
    documentType: `document_${index + 1}`,
    label: `Document ${index + 1}`,
    mandatory: index < 17,
  }));
  const document = await buildProposalPdf({
    programs: [sampleProgram],
    documentRequirements: [{ studyLevel: "Master", requirements }],
    generatedAt: new Date("2026-08-08T00:15:00.000Z"),
  });

  assert.equal(document.getNumberOfPages(), 3);
});

test("rendered proposal PDF survives blank and malformed legacy currencies", async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  for (const currency of ["", "not-a-currency", "usd"]) {
    const document = await buildProposalPdf({ programs: [{ ...sampleProgram, currency }], generatedAt: new Date("2026-12-01T08:00:00.000Z") });
    const pdf = await getDocument({ data: new Uint8Array(document.output("arraybuffer")), disableWorker: true }).promise;
    const page = await pdf.getPage(1), content = await page.getTextContent();
    const text = content.items.map(item => "str" in item ? item.str : "").join(" ");
    if (currency === "usd") assert.match(text, /\$5,100/);
    else assert.doesNotMatch(text, /\$[\d,]+|USD\s*[\d,]+/);
    assert.doesNotMatch(text, /not-a-currency|NaN|undefined/);
  }
});

test("unknown currencies never become USD in the generated proposal", async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await buildProposalPdf({ programs: [{ ...sampleProgram, currency: null }], generatedAt: new Date("2026-12-04T10:00:00Z") });
  const pdf = await getDocument({ data: new Uint8Array(doc.output("arraybuffer")), disableWorker: true }).promise;
  const texts: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) { const page = await pdf.getPage(n); const content = await page.getTextContent(); texts.push(content.items.map((item: any) => item.str || "").join(" ")); }
  assert.doesNotMatch(texts.join(" "), /\$[\d,]+|USD\s*[\d,]+/);

});

test("frozen alternatives retain reviewed order and never compare mixed currencies or fee periods", async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const hash = "a123456789abcdef".repeat(4);
  const document = await buildProposalPdf({
    programs: [
      {...sampleProgram,id:101,name:"TEST Reviewed First",tuitionFee:12000,discountedFee:null,currency:"USD",feeType:"Per Year",applicationFee:null,enrollmentFee:null},
      {...sampleProgram,id:102,name:"TEST Reviewed Second",tuitionFee:10,discountedFee:null,currency:"EUR",feeType:"Per Semester",applicationFee:null,enrollmentFee:null},
    ],
    hideServiceFee:true,showCommission:false,
    alternativeOffer:{receiptId:123,contentHash:hash,expiresAt:"2026-12-06T12:00:00.000Z"},
    generatedAt:new Date("2026-12-05T12:00:00.000Z"),
  });
  const bytes=new Uint8Array(document.output("arraybuffer"));
  const pdf=await getDocument({data:bytes.slice(),disableWorker:true}).promise;
  let text="";
  for(let n=1;n<=pdf.numPages;n++){
    const page=await pdf.getPage(n),content=await page.getTextContent();
    for(const item of content.items){if("str" in item){text+=" "+item.str;assert.ok(item.transform.every(Number.isFinite));assert.ok(item.transform[4]>=0 && item.transform[4]+item.width<=596,"text stays inside A4 width");}}
  }
  assert.ok(text.indexOf("TEST Reviewed First")<text.indexOf("TEST Reviewed Second"));
  assert.match(text,/See individual fees/);assert.match(text,/Not an admission decision/);assert.match(text,/Offer #123/);assert.match(text,new RegExp(hash));
  assert.doesNotMatch(text,/Lowest listed tuition|Lowest first-year|LOWEST TOTAL|Programs sorted by listed tuition/);
  assert.match(text,/USD 12,000/);assert.match(text,/EUR 10/);
  const path=process.env.ALTERNATIVE_PROPOSAL_VISUAL_PATH;
  if(path){await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);}
});

test("fee drafts reject invalid amounts instead of rounding or clipping them", () => {
  for (const input of ["1.1", "100001", "-100001", "1e2", "--2", "NaN", "1,2", "+"]) {
    assert.equal(parseProposalAdjustment(input, true), null);
  }
  assert.equal(parseProposalAdjustment("", false), 0);
  assert.equal(parseProposalAdjustment("−۱۲۰", true), -120);
  assert.equal(parseProposalAdjustment("+١٢٥", false), 125);
  assert.equal(parseProposalAdjustment("-100000", true), -100000);
  assert.equal(parseProposalAdjustment("-1", false), null);
  assert.equal(parseProposalAdjustment("100000", false), 100000);
});

test("proposal adjustments stay within the exact currency and never mutate catalogue data", () => {
  const data = [sampleProgram, { ...sampleProgram, currency: " eur " }, { ...sampleProgram, currency: null }];
  const snapshot = structuredClone(data);
  const options = { hidden: false, canAdjust: true, allowNegative: true };
  const changes = { USD: -100, EUR: 50 };
  assert.deepEqual(prepareProposalFees(data, changes, options)?.map(p => p.serviceFeeAmount), [150, 300, 250]);
  assert.deepEqual(prepareProposalFees(data, changes, { ...options, hidden: true })?.map(p => p.serviceFeeAmount), [null, null, null]);
  assert.equal(prepareProposalFees(data, changes, { ...options, canAdjust: false }), null);
  assert.equal(prepareProposalFees(data, changes, { ...options, allowNegative: false }), null);
  assert.equal(prepareProposalFees(data, { GBP: 10 }, options), null);
  assert.equal(prepareProposalFees(data, { USD: 100001 }, options), null);
  assert.equal(prepareProposalFees(data, { USD: 0.5 }, options), null);
  assert.deepEqual(data, snapshot);
});

test("compact catalogue proposals print adjusted service fees and do not rank different currencies", async () => {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const rows = Array.from({ length: 11 }, (_, index) => ({
    ...sampleProgram, id: index + 1, currency: index % 2 ? "CAD" : "USD",
  }));
  const programs = prepareProposalFees(rows, { USD: -25, CAD: 50 }, { canAdjust: true, allowNegative: true, hidden: false });
  assert.ok(programs);
  const doc = await buildProposalPdf({ programs, generalCatalogue: true });
  const bytes = new Uint8Array(doc.output("arraybuffer"));
  if (process.env.PROPOSAL_COMPACT_VISUAL_PATH) await writeFile(process.env.PROPOSAL_COMPACT_VISUAL_PATH, bytes);
  const pdf = await getDocument({ data: bytes, disableWorker: true }).promise;
  const content = await (await pdf.getPage(1)).getTextContent();
  const text = content.items.map(item => "str" in item ? item.str : "").join(" ");
  assert.equal((text.match(/Service fee \$225/g) ?? []).length, 6);
  assert.equal((text.match(/Service fee CA\$300/g) ?? []).length, 5);
  assert.match(text, /applicant eligibility has not been checked/);
  assert.doesNotMatch(text, /Lowest listed tuition|Lowest first-year|LOWEST TOTAL|LOWEST TUITION/);
});

test("proposal prices preserve cents and use printable currency labels", () => {
  assert.equal(formatProposalMoney(215.75, "USD"), "$215.75");
  assert.equal(formatProposalMoney(125, "EUR"), "EUR 125");
  assert.equal(formatProposalMoney(125, "TRY"), "TRY 125");
  assert.equal(formatProposalMoney(100, null), "—");
});


test("full program fee amounts appear separately from current tuition with zero preserved", async () => {
  const { fullProgramFeeWorkbook } = await import("../src/lib/programFullFees");
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const program = { ...sampleProgram, feeType: "Per Year", fullProgramTuitionFee: 19200, fullProgramLanguageFee: 0, fullProgramServiceFee: 750 };
  const xlsx = await import("xlsx");
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.json_to_sheet([fullProgramFeeWorkbook(program, true)]), "Programs");
  const restored = xlsx.read(xlsx.write(workbook, { bookType: "xlsx", type: "buffer" }));
  const [cells] = xlsx.utils.sheet_to_json<Record<string, unknown>>(restored.Sheets.Programs!, { defval: "" });
  assert.ok(cells);
  assert.equal(cells["Full Program Language Fee"], 0);
  assert.equal(cells["Full Program Adaptation Fee"], "");
  assert.equal(cells["Full Service Fee"], 750);
  assert.equal("Full Service Fee" in fullProgramFeeWorkbook(program, false), false);
  const doc = await buildProposalPdf({ programs: [program] });
  const pdf = await getDocument({ data: new Uint8Array(doc.output("arraybuffer")), disableWorker: true }).promise;
  const pages = await Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
    const page = await pdf.getPage(index + 1);
    return (await page.getTextContent()).items.map(item => "str" in item ? item.str : "").join(" ");
  }));
  assert.match(pages[0]!, /\$5,100/);
  const text = pages.join(" ");
  assert.match(text, /Full Program Tuition Fee\s+\$19,200/);
  assert.match(text, /Full Program Language Fee\s+\$0\b/);
  assert.match(text, /Full Service Fee\s+\$750\b/);
  assert.doesNotMatch(text, /Full Program (?:Deposit|Adaptation) Fee/);

  const hidden = await buildProposalPdf({ programs: [program], hideServiceFee: true });
  const hiddenPdf = await getDocument({ data: new Uint8Array(hidden.output("arraybuffer")), disableWorker: true }).promise;
  for (let index = 1; index <= hiddenPdf.numPages; index++) {
    const page = await hiddenPdf.getPage(index);
    const pageText = (await page.getTextContent()).items.map(item => "str" in item ? item.str : "").join(" ");
    assert.doesNotMatch(pageText, /Full Service Fee|\$750\b/);
  }

  const options = { canAdjust: true, allowNegative: false };
  assert.equal(prepareProposalFees([program], { USD: 50 }, { ...options, hidden: false })?.[0]?.fullProgramServiceFee, 750);
  assert.equal(prepareProposalFees([program], {}, { ...options, hidden: true })?.[0]?.fullProgramServiceFee, null);
});
