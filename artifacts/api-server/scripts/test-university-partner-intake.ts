import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import archiver from "archiver";
import XLSX from "xlsx";
import { buildPartnerIntakeBlocks, parsePartnerIntakeResult, sameIntakeFinding } from "../src/lib/universityPartnerIntake";
import { extractPartnerOfficeText } from "../src/lib/universityPartnerOffice";

async function archive(parts: Record<string, string>) {
  const zip = archiver("zip");
  const buffers: Buffer[] = [];
  zip.on("data", bytes => buffers.push(bytes));
  const end = once(zip, "end");
  zip.append("<Types/>", { name: "[Content_Types].xml" });
  for (const [name, text] of Object.entries(parts)) zip.append(text, { name });
  await zip.finalize();
  await end;
  return Buffer.concat(buffers);
}

test("Word and PowerPoint text carry explicit paragraph and slide boundaries", async () => {
  const word = await archive({ "word/document.xml": '<w:document><w:p><w:t>Minimum 70 &amp; IELTS 6.5</w:t></w:p></w:document>' });
  assert.match(extractPartnerOfficeText(word, "docx"), /Minimum 70 & IELTS 6\.5/);
  const slides = await archive({ "ppt/presentation.xml": "<p:presentation/>",
    "ppt/slides/slide10.xml": "<a:p><a:t>Spring deadline</a:t></a:p>",
    "ppt/slides/slide2.xml": "<a:p><a:t>Refund policy</a:t></a:p>" });
  assert.match(extractPartnerOfficeText(slides, "pptx"), /Slide 2\nRefund policy[\s\S]+Slide 10\nSpring deadline/);
  assert.throws(() => extractPartnerOfficeText(word, "pptx"));
  const withEntity = await archive({ "word/document.xml": "<!DOCTYPE x [<!ENTITY probe 'bad'>]><w:t>&probe;</w:t>" });
  assert.throws(() => extractPartnerOfficeText(withEntity, "docx"));
});

test("Excel reads visible values and keeps sheet and row provenance", () => {
  const sheet = XLSX.utils.aoa_to_sheet([["Fee", "EUR"], ["Deposit", 500]]);
  sheet.C2 = { t: "n", f: "2+2", v: 4 };
  sheet["!ref"] = "A1:C2";
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Charges");
  const bytes = XLSX.write(workbook, { type: "buffer", bookType: "xlsx", compression: true });
  const text = extractPartnerOfficeText(bytes, "xlsx");
  assert.match(text, /Sheet: Charges\n1: Fee \| EUR\n2: Deposit \| 500 \| 4/);
  assert.doesNotMatch(text, /2\+2/);
});

test("AI cannot submit programme rows, unsupported fields or nonexistent PDF evidence", () => {
  const field = { field: "refunds", value: "Full refund after visa refusal", location: "Page 2" };
  assert.deepEqual(parsePartnerIntakeResult(JSON.stringify({ findings: [field] }), 2), [field]);
  assert.throws(() => parsePartnerIntakeResult(JSON.stringify({ findings: [field] }), 1));
  assert.throws(() => parsePartnerIntakeResult(JSON.stringify({ findings: [{ ...field, field: "programs" }] }), 2));
  assert.equal(sameIntakeFinding("EUR  500", "eur 500"), true);
  assert.equal(sameIntakeFinding("EUR 500", "USD 500"), false);
  assert.equal(buildPartnerIntakeBlocks("image/jpeg", Buffer.from("image"))[1].type, "image");
  assert.equal(buildPartnerIntakeBlocks("application/pdf", Buffer.from("pdf"))[1].type, "document");
});

test("PDF page prefixes and repeated calendar entries do not discard other document findings", () => {
  const autumn = { field: "calendar", value: "Autumn 2029: 12 July 2029", location: "PDF page 1" };
  const spring = { field: "calendar", value: "Spring 2030: 5 January 2030", location: "Page 1" };
  const fee = { field: "applicationFee", value: "EUR 50", location: "PDF page 2" };
  const findings = [autumn, { ...autumn, location: "Page 1" }, spring, fee];
  assert.deepEqual(parsePartnerIntakeResult(JSON.stringify({ findings }), 2), [
    { ...autumn, location: "Page 1" }, spring, { ...fee, location: "Page 2" },
  ]);
  assert.throws(() => parsePartnerIntakeResult(JSON.stringify({ findings }), 1));
});
