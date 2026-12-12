import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, ArrowUpRight, Check, FileText, Loader2, Sparkles } from "lucide-react";
import { customFetch } from "@workspace/api-client-react";
import { useDocumentAiDisclosure } from "@/components/DocumentAiDisclosure";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useI18n } from "@/hooks/use-i18n";
import { fetchBoundedBytes, MAX_PDF_PREVIEW_BYTES, runBoundedPdfPreview } from "@/lib/pdfPreviewRuntime";
import { useDocumentTypeCatalog } from "@/lib/programDocTypes";
import { translateUi } from "@/lib/ui-localization";
import { cn } from "@/lib/utils";
import { inboxAttachmentMediaUrl } from "./attachmentMediaUrl";
import { inboxDocumentLabel } from "./documentPresentation";
import { buildReviewCandidates, documentReviewFields, reviewAttachmentKey, suggestReviewDocumentType } from "./inboxDocumentReview";
import type { ReviewEvidence, ReviewField, ReviewValues } from "./inboxDocumentReview";
import type { ChatAttachment } from "./InboxStudentTab";

const PrivatePdfPreview = lazy(() => import("@/components/PrivatePdfPreview"));
const MAX_READ_BATCH = 12;

type Preview = { data: ArrayBuffer } | { image: string };

function AttachmentPreview({ attachment, page }: { attachment: ChatAttachment; page?: number }) {
  const { lang, t } = useI18n();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let imageUrl: string | undefined;
    setPreview(null);
    setFailed(false);
    void runBoundedPdfPreview(null, controller.signal, async signal => {
      const source = new URL(inboxAttachmentMediaUrl(attachment.url, attachment.msgId, attachment.attachIdx), window.location.origin);
      if (source.origin !== window.location.origin || !source.pathname.startsWith("/api/")) throw new Error("Preview unavailable");
      const { data, contentType } = await fetchBoundedBytes(source.toString(), signal, MAX_PDF_PREVIEW_BYTES);
      if (signal.aborted) return;
      const mime = contentType.split(";")[0].trim().toLowerCase();
      if (mime === "application/pdf" || attachment.previewKind === "pdf") {
        setPreview({ data });
      } else if (/^image\/(jpeg|png|webp|gif)$/.test(mime)) {
        imageUrl = URL.createObjectURL(new Blob([data], { type: mime }));
        setPreview({ image: imageUrl });
      } else {
        throw new Error("Preview unavailable");
      }
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      if (imageUrl) URL.revokeObjectURL(imageUrl);
    };
  }, [attachment.url, attachment.msgId, attachment.attachIdx, attachment.previewKind, retry]);

  const loading = <p role="status" className="p-4 text-sm text-muted-foreground">{t("common.loading")}</p>;
  if (failed) return (
    <div role="alert" className="space-y-3 p-4 text-sm">
      <p>{translateUi(lang, "The document preview could not load.")}</p>
      <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}>{t("common.retry")}</Button>
    </div>
  );
  if (!preview) return loading;
  return "image" in preview ? (
    <div className="h-full overflow-auto p-3"><img src={preview.image} alt={attachment.name} className="mx-auto max-h-full object-contain" /></div>
  ) : (
    <Suspense fallback={loading}>
      <PrivatePdfPreview data={preview.data} name={attachment.name} targetPage={page} />
    </Suspense>
  );
}

interface InboxDocumentReviewDialogProps {
  attachments: ChatAttachment[];
  requirements: { type: string; label: string }[];
  saved: ReadonlyMap<string, string>;
  stagedTypes: ReadonlyMap<string, string>;
  conversationId: number;
  sandbox: boolean;
  owner: { type: "lead" | "student"; id: number } | null;
  canPrepareDraft: boolean;
  onClose: () => void;
  onConflictCount: (count: number) => void;
  onDocumentsSaved: () => Promise<void>;
  onPrepareDraft: (values: ReviewValues) => Promise<void>;
  onOpenStudent: () => void;
}

export function InboxDocumentReviewDialog({
  attachments, requirements, saved, stagedTypes, conversationId, sandbox, owner, canPrepareDraft,
  onClose, onConflictCount, onDocumentsSaved, onPrepareDraft, onOpenStudent,
}: InboxDocumentReviewDialogProps) {
  const { lang, t } = useI18n();
  const { data: documentTypes } = useDocumentTypeCatalog();
  const catalog = new Map(requirements.map(item => [item.type, item.label]));
  for (const option of Object.values(documentTypes ?? {})) {
    if (!catalog.has(option.key)) catalog.set(option.key, inboxDocumentLabel(t, option.key, option.label));
  }
  const copy = (text: string, params?: Record<string, string | number>) => translateUi(lang, text, undefined, params);
  const [target, setTarget] = useState({ key: reviewAttachmentKey(attachments[0]), page: undefined as number | undefined });
  const [evidence, setEvidence] = useState<ReviewEvidence[]>([]);
  const [failedReads, setFailedReads] = useState<Record<string, string>>({});
  const [chosenTypes, setChosenTypes] = useState<Record<string, string>>({});
  const [selectedDocuments, setSelectedDocuments] = useState<Set<string>>(new Set());
  const [selectedFields, setSelectedFields] = useState<ReviewValues>({});
  const [savedInReview, setSavedInReview] = useState<Record<string, string>>({});
  const [writeErrors, setWriteErrors] = useState<Record<string, string>>({});
  const [analyzing, setAnalyzing] = useState(false);
  const [approving, setApproving] = useState(false);
  const busy = useRef(false);
  const readAbort = useRef<AbortController | null>(null);
  const disclosure = useDocumentAiDisclosure(sandbox, attachments);
  const fields = useMemo(() => buildReviewCandidates(evidence), [evidence]);
  const active = attachments.find(item => reviewAttachmentKey(item) === target.key) ?? attachments[0];
  const activeKey = reviewAttachmentKey(active);
  const readAll = attachments.length <= MAX_READ_BATCH;
  const savedType = (key: string) => saved.get(key) ?? savedInReview[key];
  const selectedType = (key: string) => savedType(key) ?? chosenTypes[key] ?? stagedTypes.get(key) ?? "";
  const reviewedCount = attachments.filter(attachment => savedType(reviewAttachmentKey(attachment))).length;
  const selectedCount = selectedDocuments.size + Object.keys(selectedFields).length;
  const sourceByKey = new Map(attachments.map(attachment => [reviewAttachmentKey(attachment), attachment]));

  useEffect(() => () => readAbort.current?.abort(), []);

  useEffect(() => {
    const unresolved = (Object.keys(fields) as ReviewField[])
      .filter(field => (fields[field]?.length ?? 0) > 1 && !selectedFields[field]).length;
    onConflictCount(unresolved);
  }, [fields, selectedFields, onConflictCount]);

  async function analyze() {
    if (busy.current || (sandbox && !disclosure.consent)) return;
    busy.current = true;
    const controller = new AbortController();
    readAbort.current = controller;
    setAnalyzing(true);
    const batch = readAll ? attachments : [active];
    const readingKeys = new Set(batch.map(reviewAttachmentKey));
    setSelectedFields({});
    setEvidence(previous => previous.filter(entry => !readingKeys.has(reviewAttachmentKey(entry.attachment))));
    const failures: Record<string, string> = {};
    try {
      // Keep extraction bounded and retain each result with its source.
      for (const attachment of batch) {
        if (controller.signal.aborted) break;
        const key = reviewAttachmentKey(attachment);
        try {
          const result = await customFetch<{ extracted?: Record<string, unknown> }>(
            ["/api/inbox/conversations", conversationId, "messages", attachment.msgId, "attachments", attachment.attachIdx, "extract-for-student"].join("/"),
            { method: "POST", signal: controller.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(disclosure.consent ?? {}) },
          );
          if (controller.signal.aborted) break;
          if (!result.extracted || !Object.keys(result.extracted).length) {
            failures[key] = attachment.name;
            continue;
          }
          const extracted = result.extracted;
          setEvidence(previous => [...previous, { attachment, extracted }]);
          const requirementTypes = requirements.map(item => item.type);
          const suggestion = suggestReviewDocumentType(extracted, requirementTypes)
            || suggestReviewDocumentType(extracted, [...catalog.keys()]);
          if (suggestion && !stagedTypes.has(key)) setChosenTypes(previous => key in previous ? previous : { ...previous, [key]: suggestion });
        } catch {
          if (!controller.signal.aborted) failures[key] = attachment.name;
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        setFailedReads(previous => ({ ...Object.fromEntries(Object.entries(previous).filter(([key]) => !readingKeys.has(key))), ...failures }));
        setAnalyzing(false);
        busy.current = false;
      }
    }
  }

  function pickField(field: ReviewField, value: string) {
    setSelectedFields(previous => {
      const next = { ...previous };
      if (next[field] === value) delete next[field];
      else next[field] = value;
      return next;
    });
  }

  async function approve() {
    if (!owner || busy.current || !selectedCount) return;
    busy.current = true;
    setApproving(true);
    const succeeded: Record<string, string> = {};
    const failed: Record<string, string> = {};
    try {
      for (const key of selectedDocuments) {
        const attachment = sourceByKey.get(key);
        const documentType = selectedType(key);
        if (!attachment || !catalog.has(documentType)) {
          failed[key] = copy("Choose an available document type before adding this file.");
          continue;
        }
        try {
          const result = await customFetch<{ id?: number; conflict?: boolean }>(
            ["/api/inbox/conversations", conversationId, "messages", attachment.msgId, "attachments", attachment.attachIdx, "save-as-document"].join("/"),
            {
              method: "POST", headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ ownerType: owner.type, ownerId: owner.id, documentType, setAsPhoto: false, inboxReview: true }),
            },
          );
          if (result.conflict) failed[key] = copy("This type is already on file. Review it in the Documents tab before adding another version.");
          else if (result.id) succeeded[key] = documentType;
          else failed[key] = copy("The file could not be added. Try again.");
        } catch (error) {
          const body = (error as { data?: { alreadySaved?: boolean; existingDocumentType?: string } }).data;
          if (body?.alreadySaved && body.existingDocumentType === documentType) succeeded[key] = documentType;
          else failed[key] = body?.alreadySaved
            ? copy("This file is already saved under a different document type.")
            : copy("The file could not be added. Try again.");
        }
      }
      setSavedInReview(previous => ({ ...previous, ...succeeded }));
      setSelectedDocuments(previous => new Set([...previous].filter(key => !succeeded[key])));
      setWriteErrors(failed);
      if (Object.keys(succeeded).length) await onDocumentsSaved();
      if (!Object.keys(failed).length && canPrepareDraft && Object.keys(selectedFields).length) {
        // The existing Student form is the final write boundary.
        await onPrepareDraft(selectedFields);
      }
    } finally {
      busy.current = false;
      setApproving(false);
    }
  }

  const type = selectedType(activeKey);
  const activeSaved = savedType(activeKey);
  const readFailures = Object.values(failedReads);
  const analysisComplete = !analyzing && (evidence.length > 0 || readFailures.length > 0);
  const typeLabel = (key: string) => catalog.get(key) ?? inboxDocumentLabel(t, key);
  const blocked = analyzing || approving;

  return (
    <Dialog open onOpenChange={open => { if (!open && !approving) onClose(); }}>
      <DialogContent className="flex h-[min(880px,calc(100dvh-1.5rem))] w-[calc(100%-1.5rem)] max-w-6xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-5 py-4 pe-12">
          <DialogTitle>{copy("Document and AI review")}</DialogTitle>
          <DialogDescription>{copy("Check each suggested value against its source before approving.")}</DialogDescription>
        </DialogHeader>
        <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b px-4 py-2" aria-label={copy("Documents to review")}>
          {attachments.map(attachment => {
            const key = reviewAttachmentKey(attachment);
            return (
              <Button key={key} type="button" variant={key === activeKey ? "secondary" : "outline"} size="sm"
                className="max-w-56 shrink-0" aria-pressed={key === activeKey} title={attachment.name} onClick={() => setTarget({ key, page: undefined })}>
                {savedType(key) ? <Check className="size-4 text-emerald-700" /> : <FileText className="size-4" />}
                <span className="truncate">{attachment.name}</span>
              </Button>
            );
          })}
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-1 overflow-y-auto md:grid-cols-[minmax(0,1fr)_minmax(20rem,0.85fr)] md:overflow-hidden">
          <section className="flex h-[48vh] min-w-0 flex-col overflow-hidden bg-muted/35 md:h-auto md:border-e" aria-label={copy("Document preview")}>
            <div className="shrink-0 border-b bg-background px-4 py-2 text-sm font-medium break-all">{active.name}</div>
            <AttachmentPreview key={activeKey} attachment={active} page={target.key === activeKey ? target.page : undefined} />
          </section>
          <section className="min-w-0 space-y-4 p-4 md:overflow-y-auto" aria-label={copy("AI suggestions")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-semibold"><Sparkles className="size-4 text-primary" />{copy("AI suggestions")}</h3>
              <Button type="button" variant="outline" size="sm" onClick={() => void analyze()} disabled={blocked || (sandbox && !disclosure.accepted)}>
                {analyzing && <Loader2 className="size-4 animate-spin" />}
                {copy(analyzing ? "Reading documents…" : !readAll ? "Read this file with AI" : analysisComplete ? "Read again" : "Read documents with AI")}
              </Button>
            </div>
            {sandbox && !analysisComplete && disclosure.disclosure}
            {readFailures.length > 0 && <div role="status" className="rounded-md border border-amber-400/45 bg-amber-50 p-2 text-xs text-amber-950">
              {copy("Could not read {count} files. You can still review and classify them manually.", { count: readFailures.length })}
              <ul className="mt-1 list-disc space-y-1 ps-4">{readFailures.map((name, index) => <li key={index} className="break-all">{name}</li>)}</ul>
              {sandbox && disclosure.disclosure}
            </div>}
            <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
              <label className="block text-sm font-medium" htmlFor="inbox-review-document-type">{copy("Document type")}</label>
              {activeSaved ? <p className="text-sm">{typeLabel(activeSaved)} · {copy("On file")}</p> : (
                <div className="flex flex-wrap items-center gap-3">
                  <select id="inbox-review-document-type" className="min-w-0 flex-1 rounded-md border bg-background p-2 text-sm" value={type} disabled={blocked}
                    onChange={event => {
                      const value = event.target.value;
                      setChosenTypes(previous => ({ ...previous, [activeKey]: value }));
                      if (!value) setSelectedDocuments(previous => new Set([...previous].filter(key => key !== activeKey)));
                    }}>
                    <option value="">{copy("Choose a document type")}</option>
                    {[...catalog].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={selectedDocuments.has(activeKey)} disabled={!type || !owner || blocked}
                      onChange={event => setSelectedDocuments(previous => {
                        const next = new Set(previous);
                        if (event.target.checked) next.add(activeKey);
                        else next.delete(activeKey);
                        return next;
                      })} />
                    {copy("Select file")}
                  </label>
                </div>
              )}
              {writeErrors[activeKey] && <p role="alert" className="text-xs text-destructive">{writeErrors[activeKey]}</p>}
            </div>
            {!owner && <p className="text-sm text-muted-foreground">{copy("Link this conversation to a lead or student before adding files to their record.")}</p>}
            {owner?.type === "student" && <div className="flex items-center justify-between gap-2 rounded-md border p-2 text-xs text-muted-foreground">
              <span>{copy("Review these suggestions before editing the linked student record.")}</span>
              <Button variant="outline" size="sm" onClick={onOpenStudent} disabled={blocked}>{copy("Open student")} <ArrowUpRight className="size-3" /></Button>
            </div>}
            {(Object.entries(fields) as [ReviewField, NonNullable<typeof fields[ReviewField]>][]).map(([field, candidates]) => {
              const conflicting = candidates.length > 1;
              return (
                <fieldset key={field} className={cn("space-y-2 rounded-lg border p-3", conflicting && "border-amber-400/60 bg-amber-50/60 dark:bg-amber-900/15")}>
                  <legend className="px-1 text-sm font-medium">{copy(documentReviewFields[field])}</legend>
                  {conflicting && <p className="flex items-center gap-1 text-xs font-medium"><AlertTriangle className="size-3.5 text-amber-700" />{copy("Different values in the source documents")}</p>}
                  <div className={cn("grid gap-2", conflicting && "grid-cols-2")}>
                    {candidates.map(candidate => (
                      <div className="min-w-0 rounded-md border bg-background p-2" key={candidate.value}>
                        <label className="flex items-start gap-2 break-all text-sm">
                          {canPrepareDraft && <input className="mt-1" type={conflicting ? "radio" : "checkbox"} name={field}
                            checked={selectedFields[field] === candidate.value} disabled={blocked}
                            onChange={() => pickField(field, candidate.value)} />}
                          <span>{candidate.value}</span>
                        </label>
                        {candidate.lowConfidence && <p className="text-xs text-amber-700 dark:text-amber-300">{copy("Low confidence")}</p>}
                        {candidate.sources.map(source => (
                          <button type="button" key={reviewAttachmentKey(source.attachment)} title={source.attachment.name}
                            className="mt-1 block w-full truncate text-start text-xs text-primary underline-offset-2 hover:underline focus-visible:underline"
                            onClick={() => setTarget({ key: reviewAttachmentKey(source.attachment), page: source.page })}>
                            {source.attachment.name}{source.page ? " · " + copy("Page {page}", { page: source.page }) : ""}
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                </fieldset>
              );
            })}
            {analysisComplete && !Object.keys(fields).length && <p className="text-sm text-muted-foreground">{copy("No profile values could be suggested from these files.")}</p>}
          </section>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t bg-background px-4 py-3">
          <div className="text-xs text-muted-foreground" aria-live="polite">
            {copy("{added} of {total} files on record", { added: reviewedCount, total: attachments.length })}
            {Object.keys(writeErrors).length > 0 && <span className="ms-2 text-destructive">{copy("{count} files still need attention", { count: Object.keys(writeErrors).length })}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canPrepareDraft && Object.values(fields).some(candidates => candidates?.length === 1 && !candidates[0].lowConfidence) && (
              <Button variant="outline" size="sm" disabled={blocked} onClick={() => setSelectedFields(previous => {
                const next = { ...previous };
                for (const field of Object.keys(fields) as ReviewField[]) {
                  const candidates = fields[field];
                  if (candidates?.length === 1 && !candidates[0].lowConfidence) next[field] = candidates[0].value;
                }
                return next;
              })}>{copy("Select values without conflicts")}</Button>
            )}
            <Button size="sm" disabled={!selectedCount || blocked || !owner} onClick={() => void approve()}>
              {approving ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />}
              {selectedCount ? copy("Approve {count} selected", { count: selectedCount }) : copy("Approve selected")}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
