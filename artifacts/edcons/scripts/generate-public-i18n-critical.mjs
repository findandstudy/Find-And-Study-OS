import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "src", "lib", "i18n", "translations");
const outputDir = path.join(root, "dist", "public", "i18n-critical");
const maxCriticalDictionaryBytes = 128 * 1024;
const publicUiTextKeys = JSON.parse(fs.readFileSync(path.join(root, 'scripts/public-ui-text-keys.json'), 'utf8'));
const namespaces = [
  "a11y", "nav", "footer", "cookie", "hero", "stats", "features",
  "countries", "countryDetail", "catalogDetail", "programs",
  "courseFinderPage", "applicantSearch", "applicationEligibility", "studentJourney", "common", "seo", "apply", "about", "blog", "contact", "phone",
];
// Public pages render before the full portal dictionary is loaded. Include
// their literal translation keys automatically as new controls are added.
const publicSourceDir = path.join(root, "src", "pages", "public");
function publicTranslationKeys(directory) {
  const keys = new Set();
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      for (const key of publicTranslationKeys(filename)) keys.add(key);
    } else if (/\.tsx?$/.test(entry.name)) {
      const text = fs.readFileSync(filename, "utf8");
      for (const match of text.matchAll(/\bt\(\s*["']([A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+)["']/g)) keys.add(match[1]);
    }
  }
  return keys;
}
const publicKeys = [...publicTranslationKeys(publicSourceDir)].sort();
const publicCatalogDetailKeys = [
  "advancedFee",
  "applicationFee",
  "discountedFee",
  "enrollmentFee",
  "languageFee",
  "refundProcess",
  "serviceFee",
];

fs.mkdirSync(outputDir, { recursive: true });
const files = fs.readdirSync(sourceDir).filter((name) => /^[a-z]{2}\.json$/.test(name)).sort();
if (files.length !== 23) throw new Error(`expected 23 translation files, found ${files.length}`);

for (const file of files) {
  const source = JSON.parse(fs.readFileSync(path.join(sourceDir, file), "utf8"));
  const critical = Object.fromEntries(namespaces.map((key) => {
    if (!source[key] || typeof source[key] !== "object" || Array.isArray(source[key])) {
      throw new Error(`${file} is missing public namespace ${key}`);
    }
    if (key === "catalogDetail") {
      const publicLabels = Object.fromEntries(publicCatalogDetailKeys.map((labelKey) => {
        const label = source.catalogPage?.[labelKey];
        if (typeof label !== "string" || !label.trim()) {
          throw new Error(`${file} is missing public catalogue label ${labelKey}`);
        }
        return [labelKey, label];
      }));
      return [key, { ...source[key], ...publicLabels }];
    }
    return [key, source[key]];
  }));
  for (const key of publicKeys) {
    const parts = key.split(".");
    const value = parts.reduce((object, part) => object?.[part], source);
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`${file} is missing initial public translation ${key}`);
    }
    let target = critical;
    for (const part of parts.slice(0, -1)) target = target[part] ??= {};
    target[parts.at(-1)] = value;
  }
  critical.uiText = Object.fromEntries(publicUiTextKeys.map(key => {
    if (typeof source.uiText?.[key] !== 'string') throw new Error(`${file} missing public UI text ${key}`);
    return [key, source.uiText[key]];
  }));
  const output = `${JSON.stringify(critical)}\n`;
  if (Buffer.byteLength(output, "utf8") > maxCriticalDictionaryBytes) {
    throw new Error(`${file} exceeds the public renderer's critical dictionary budget`);
  }
  fs.writeFileSync(path.join(outputDir, file), output, "utf8");
}

console.log(`[public-i18n] emitted ${files.length} bounded critical dictionaries`);
