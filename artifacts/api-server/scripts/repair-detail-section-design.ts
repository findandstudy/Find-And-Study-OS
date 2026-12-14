import { stdin } from "node:process";
import {
  parseDetailContent,
  preserveDetailSectionDesign,
  type DetailContent,
} from "../src/lib/websiteDetailContentContract";
import {
  readDetailContentDraft,
} from "../src/lib/websiteDetailContent";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

async function main() {
  if (process.env.ALLOW_DETAIL_DESIGN_REPAIR !== "1") throw new Error("DETAIL_DESIGN_REPAIR_DISABLED");

  const reference = parseDetailContent(JSON.parse(await readStdin()));
  if (!reference) throw new Error("INVALID_REFERENCE_CONTENT");
  const current = await readDetailContentDraft(reference.kind, reference.entityId, reference.locale);
  if (!current.pageId) throw new Error("TARGET_PAGE_NOT_FOUND");

  const referenceByKey = new Map(reference.sections.map(section => [section.key, section] as const));
  const merged: DetailContent = {
    ...current.content,
    sections: current.content.sections.map(section => preserveDetailSectionDesign(section, referenceByKey.get(section.key))),
  };
  const valid = parseDetailContent(merged);
  if (!valid) throw new Error("INVALID_MERGED_CONTENT");

  // A numeric actor ID cannot stand in for a signed review. Produce a
  // proposal that can be submitted through the authenticated draft editor.
  process.stdout.write(JSON.stringify({
    status: "review_required",
    pageId: current.pageId,
    draft: { content: valid, expectedUpdatedAt: current.updatedAt },
    kind: reference.kind,
    entityId: reference.entityId,
    locale: reference.locale,
    structuredSections: valid.sections.filter(section => section.cards?.length || section.steps?.length || section.table || section.questions?.length || section.images?.length).map(section => section.key),
  }));
}

main().catch(error => {
  const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
  process.stderr.write(`${message}\n`);
  process.exit(1);
});
