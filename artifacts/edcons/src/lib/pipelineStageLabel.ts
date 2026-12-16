export function humanizePipelineStageKey(value?: string | null): string {
  if (!value) return "";

  return value
    .trim()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

const generatedStage = /^stage[_\s-]+\d+$/i;

/** Only use the name returned for this viewer. Never display a generated ID,
 * including while stages load or after a stage has been removed. */
export function applicationStageTitle(
  t: (key: string) => string,
  key: string | null | undefined,
  configuredLabel?: string | null,
  kind: "stage" | "document" | "student" = "stage",
): string {
  const id = key?.trim();
  const label = configuredLabel?.trim() || "";
  const name = generatedStage.test(label) || /^apply\.appDocLabel_/i.test(label) ||
    (label === id && label.includes("_")) ? "" : label;
  // A stage and its document can have different titles (e.g. a fee receipt).
  if (kind === "stage" && name) return name;
  if (id && !generatedStage.test(id)) {
    const path = `apply.appDocLabel_${id}`;
    const translated = t(path)?.trim();
    if (translated && translated !== path) return translated;
  }
  if (name) return name;
  if (kind === "document") return t("stageDocs.title");
  return id && !generatedStage.test(id) ? humanizePipelineStageKey(id) : t("common.stage");
}
