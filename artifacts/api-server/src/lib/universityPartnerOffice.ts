import { inflateRawSync } from "node:zlib";
import XLSX from "xlsx";

const expandedLimit = 16 * 1024 * 1024;
const textLimit = 32_000;

function invalid(): never {
  throw new Error("INVALID_PARTNER_OFFICE_DOCUMENT");
}

// Open only the fixed OOXML parts needed for text. Validate the central and
// local records before any parser can expand archives or process XML.
function officeParts(file: Buffer, needed: (name: string) => boolean, inspectAll: boolean) {
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (file.length < 22 || file.readUInt32LE(0) !== 0x04034b50 || end < 0 || end + 22 > file.length ||
      file.readUInt32LE(end + 4) !== 0 || end + 22 + file.readUInt16LE(end + 20) !== file.length) invalid();
  const count = file.readUInt16LE(end + 10);
  const directory = file.readUInt32LE(end + 16);
  if (!count || count > 256 || file.readUInt16LE(end + 8) !== count || directory + file.readUInt32LE(end + 12) !== end) invalid();
  const parts = new Map<string, string>();
  const names = new Set<string>();
  let offset = directory, total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || file.readUInt32LE(offset) !== 0x02014b50) invalid();
    const flags = file.readUInt16LE(offset + 8), method = file.readUInt16LE(offset + 10);
    const compressed = file.readUInt32LE(offset + 20), expanded = file.readUInt32LE(offset + 24);
    const nameSize = file.readUInt16LE(offset + 28), local = file.readUInt32LE(offset + 42);
    const next = offset + 46 + nameSize + file.readUInt16LE(offset + 30) + file.readUInt16LE(offset + 32);
    if (flags & 1 || (method !== 0 && method !== 8) || next > end || local + 30 > directory ||
        file.readUInt32LE(local) !== 0x04034b50 || expanded > expandedLimit - total) invalid();
    total += expanded;
    const name = file.subarray(offset + 46, offset + 46 + nameSize).toString("utf8");
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    if (!name || names.has(name) || /[\u0000\\]/.test(name) || name.startsWith("/") || name.split("/").includes("..") ||
        start + compressed > directory || file.readUInt16LE(local + 26) !== nameSize ||
        file.readUInt16LE(local + 6) !== flags || file.readUInt16LE(local + 8) !== method ||
        !file.subarray(offset + 46, offset + 46 + nameSize).equals(file.subarray(local + 30, local + 30 + nameSize)) ||
        (!(flags & 8) && (file.readUInt32LE(local + 18) !== compressed || file.readUInt32LE(local + 22) !== expanded))) invalid();
    names.add(name);
    if (inspectAll || needed(name)) {
      const input = file.subarray(start, start + compressed);
      const bytes = method === 0 ? input : inflateRawSync(input, { maxOutputLength: Math.max(expanded, 1) });
      if (bytes.length !== expanded) invalid();
      if (needed(name)) parts.set(name, bytes.toString("utf8"));
    }
    offset = next;
  }
  if (offset !== end || !names.has("[Content_Types].xml")) invalid();
  return { parts, names };
}

function xmlText(xml: string) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) invalid();
  return xml.replace(/<\/(?:w|a):p>/g, "\n")
    .replace(/<\/w:tc>/g, "\t").replace(/<w:(?:tab|br)\b[^>]*\/>/g, " ")
    .replace(/<[^<>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|apos);/g, (_whole, name: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[name] ?? "");
}

export function readPartnerWorkbook(bytes: Buffer, maxRows: number) {
  const { names } = officeParts(bytes, () => false, true);
  if (!names.has("xl/workbook.xml") || [...names].some(name => /(?:vbaProject|externalLinks|embeddings)/i.test(name))) invalid();
  return XLSX.read(bytes, { type: "buffer", sheetRows: maxRows, cellFormula: false, cellHTML: false, cellStyles: false });
}

export function extractPartnerOfficeText(bytes: Buffer, ext: "docx" | "xlsx" | "pptx", programmeSheets: ReadonlySet<number> = new Set()) {
  if (ext === "docx") {
    const { parts } = officeParts(bytes, name => name === "word/document.xml", false);
    const main = parts.get("word/document.xml");
    if (!main) return invalid();
    return xmlText(main).trim().slice(0, textLimit);
  }
  if (ext === "pptx") {
    const { parts, names } = officeParts(bytes, name => /^ppt\/slides\/slide[1-9]\d{0,2}\.xml$/.test(name), false);
    if (!names.has("ppt/presentation.xml") || !parts.size) return invalid();
    return [...parts].sort(([first], [second]) => first.localeCompare(second, "en", { numeric: true }))
      .map(([name, xml]) => "Slide " + name.match(/(\d+)\.xml$/)?.[1] + "\n" + xmlText(xml).trim().slice(0, textLimit))
      .join("\n\n").trim().slice(0, textLimit);
  }
  const workbook = readPartnerWorkbook(bytes, 120);
  const sections: string[] = [];
  let length = 0;
  for (const [index, name] of workbook.SheetNames.slice(0, 12).entries()) {
    if (programmeSheets.has(index) || workbook.Workbook?.Sheets?.[index]?.Hidden) continue;
    const sheet = workbook.Sheets[name];
    if (!sheet?.["!ref"]) continue;
    const range = XLSX.utils.decode_range(sheet["!ref"]);
    range.e.r = Math.min(range.e.r, range.s.r + 119);
    range.e.c = Math.min(range.e.c, range.s.c + 31);
    const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, range, blankrows: true });
    const section = "Sheet: " + name + "\n" + grid.map((row, idx) => (range.s.r + idx + 1) + ": " +
      row.map(value => String(value ?? "").slice(0, 600)).join(" | ")).join("\n");
    sections.push(section.slice(0, textLimit - length));
    length += section.length + 2;
    if (length >= textLimit) break;
  }
  return sections.join("\n\n").trim().slice(0, textLimit);
}
