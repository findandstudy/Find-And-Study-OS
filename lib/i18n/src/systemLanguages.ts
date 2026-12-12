export const SUPPORTED_LANGUAGES = [
  "en", "tr", "ar", "fr", "ru", "fa", "zh", "hi", "es", "id",
  "ur", "tk", "ky", "kk", "uz", "tg", "bn", "pt", "ne", "vi",
  "ko", "uk", "it",
] as const;

export type Language = (typeof SUPPORTED_LANGUAGES)[number];

export const DEFAULT_LANGUAGE: Language = "en";

export const RTL_LANGUAGES: Language[] = ["ar", "fa", "ur"];

export interface LanguageMeta {
  code: Language;
  name: string;
  nativeName: string;
  dir: "ltr" | "rtl";
  flag: string;
}

export const LANGUAGE_META: Record<Language, LanguageMeta> = {
  en: { code: "en", name: "English", nativeName: "English", dir: "ltr", flag: "🇬🇧" },
  tr: { code: "tr", name: "Turkish", nativeName: "Türkçe", dir: "ltr", flag: "🇹🇷" },
  ar: { code: "ar", name: "Arabic", nativeName: "العربية", dir: "rtl", flag: "🇸🇦" },
  fr: { code: "fr", name: "French", nativeName: "Français", dir: "ltr", flag: "🇫🇷" },
  ru: { code: "ru", name: "Russian", nativeName: "Русский", dir: "ltr", flag: "🇷🇺" },
  fa: { code: "fa", name: "Persian", nativeName: "فارسی", dir: "rtl", flag: "🇮🇷" },
  zh: { code: "zh", name: "Chinese", nativeName: "中文", dir: "ltr", flag: "🇨🇳" },
  hi: { code: "hi", name: "Hindi", nativeName: "हिन्दी", dir: "ltr", flag: "🇮🇳" },
  es: { code: "es", name: "Spanish", nativeName: "Español", dir: "ltr", flag: "🇪🇸" },
  id: { code: "id", name: "Indonesian", nativeName: "Bahasa Indonesia", dir: "ltr", flag: "🇮🇩" },
  ur: { code: "ur", name: "Urdu", nativeName: "اردو", dir: "rtl", flag: "🇵🇰" },
  tk: { code: "tk", name: "Turkmen", nativeName: "Türkmençe", dir: "ltr", flag: "🇹🇲" },
  ky: { code: "ky", name: "Kyrgyz", nativeName: "Кыргызча", dir: "ltr", flag: "🇰🇬" },
  kk: { code: "kk", name: "Kazakh", nativeName: "Қазақша", dir: "ltr", flag: "🇰🇿" },
  uz: { code: "uz", name: "Uzbek", nativeName: "Oʻzbekcha", dir: "ltr", flag: "🇺🇿" },
  tg: { code: "tg", name: "Tajik", nativeName: "Тоҷикӣ", dir: "ltr", flag: "🇹🇯" },
  bn: { code: "bn", name: "Bengali", nativeName: "বাংলা", dir: "ltr", flag: "🇧🇩" },
  pt: { code: "pt", name: "Portuguese", nativeName: "Português", dir: "ltr", flag: "🇵🇹" },
  ne: { code: "ne", name: "Nepali", nativeName: "नेपाली", dir: "ltr", flag: "🇳🇵" },
  vi: { code: "vi", name: "Vietnamese", nativeName: "Tiếng Việt", dir: "ltr", flag: "🇻🇳" },
  ko: { code: "ko", name: "Korean", nativeName: "한국어", dir: "ltr", flag: "🇰🇷" },
  uk: { code: "uk", name: "Ukrainian", nativeName: "Українська", dir: "ltr", flag: "🇺🇦" },
  it: { code: "it", name: "Italian", nativeName: "Italiano", dir: "ltr", flag: "🇮🇹" },
};

export const LANGUAGE_COUNTRY_CODES: Record<Language, string> = {
  en: "GB", tr: "TR", ar: "SA", fr: "FR", ru: "RU", fa: "IR",
  zh: "CN", hi: "IN", es: "ES", id: "ID", ur: "PK", tk: "TM",
  ky: "KG", kk: "KZ", uz: "UZ", tg: "TJ", bn: "BD", pt: "PT",
  ne: "NP", vi: "VN", ko: "KR", uk: "UA", it: "IT",
};

/** Canonical options for every system-language selector. */
export const SYSTEM_LANGUAGE_OPTIONS = SUPPORTED_LANGUAGES.map((code) => ({
  code,
  label: LANGUAGE_META[code].nativeName,
  country: LANGUAGE_COUNTRY_CODES[code],
}));

export const SYSTEM_LANGUAGE_LABELS: Record<string, string> = Object.fromEntries(
  SYSTEM_LANGUAGE_OPTIONS.map(({ code, label }) => [code, label]),
);

export function isValidLanguage(lang: unknown): lang is Language {
  return typeof lang === "string" && SUPPORTED_LANGUAGES.includes(lang as Language);
}
