type Translate = (key: string) => string;

// Display only. Keep the catalogue key intact for matching, uploads and AI.
export function applicationDocumentLabel(
  t: Translate,
  type: string,
  catalogueLabel?: string,
  labelKey?: string,
): string {
  const key = type.trim().toLowerCase();
  const keys = [
    ...(labelKey?.startsWith("docTypes.") ? [labelKey] : []),
    `docTypes.${key}`,
    `programDocTypes.${key}`,
    labelKey ?? `apply.docLabel_${key}`,
  ];
  for (const candidate of keys) {
    const translated = t(candidate)?.trim();
    if (translated && translated !== candidate) return translated;
  }

  const label = catalogueLabel?.trim();
  if (label && label !== type && !/^(?:apply\.docLabel_|(?:programDocTypes|docTypes)\.)/i.test(label)) {
    return label;
  }
  return key.replace(/^(?:apply\.doclabel_|(?:programdoctypes|doctypes)\.)/, "")
    .replace(/[_-]+/g, " ").replace(/\b[a-z]/g, char => char.toUpperCase()) || t("docTypes.other");
}
