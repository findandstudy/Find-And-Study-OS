import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { Download, Eye, FilePlus2, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDebouncedValue } from "@/hooks/use-countries";
import { useI18n } from "@/hooks/use-i18n";
import { useToast } from "@/hooks/use-toast";
import { useDocumentTypeCatalog } from "@/lib/programDocTypes";
import { inboxDocumentLabel } from "./documentPresentation";

export type SandboxAttachment = {
  id: string;
  name: string | null;
  mimeType: string | null;
  kind: "file" | "image";
};

export function SandboxDocumentCard({ attachment, busy, onRead, onAdd }: {
  attachment: SandboxAttachment;
  busy: boolean;
  onRead: (attachment: SandboxAttachment, preview: boolean) => void;
  onAdd: (attachment: SandboxAttachment) => void;
}) {
  const { t } = useI18n();
  const name = attachment.name || t(attachment.kind === "image" ? "inbox.attachment.photo" : "inbox.attachment.document");
  return (
    <div data-testid="sandbox-document-card" className="min-w-0 space-y-1.5 rounded-md border bg-card px-2.5 py-2 text-card-foreground">
      <div className="flex items-center gap-2 text-sm">
        <FileText aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="truncate font-medium" title={name}>{name}</span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 px-2 text-xs"
          disabled={busy} onClick={() => onRead(attachment, true)}>
          <Eye aria-hidden="true" className="h-3.5 w-3.5" /> {t("inbox.addAsDoc.preview")}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 px-2 text-xs"
          disabled={busy} onClick={() => onRead(attachment, false)}>
          <Download aria-hidden="true" className="h-3.5 w-3.5" /> {t("inbox.addAsDoc.download")}
        </Button>
        <Button type="button" size="sm" variant="outline" className="h-7 gap-1.5 px-2 text-xs"
          onClick={() => onAdd(attachment)}>
          <FilePlus2 aria-hidden="true" className="h-3.5 w-3.5" /> {t("inbox.addAsDoc.button")}
        </Button>
      </div>
    </div>
  );
}

type RecordType = "student" | "lead";
type RecordSummary = { id: number; firstName: string | null; lastName: string | null };
type DocumentOwner = { type: RecordType; id: number; name: string };

export function SandboxAddDocumentDialog({ attachment, setupId, attachmentPath, onClose }: {
  attachment: SandboxAttachment;
  setupId: string;
  attachmentPath: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [owner, setOwner] = useState<DocumentOwner>();
  const [documentType, setDocumentType] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const query = useDebouncedValue(search.trim());
  const { data: types = {}, isPending: typesPending } = useDocumentTypeCatalog();
  const results = useQuery({
    queryKey: ["sandbox-document-owner-search", query],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ search: query, limit: "6" });
      const [students, leads] = await Promise.all([
        customFetch<{ data: RecordSummary[] }>("/api/students?" + params, { signal }),
        customFetch<{ data: RecordSummary[] }>("/api/leads?" + params, { signal }),
      ]);
      const toOwner = (type: RecordType) => ({ id, firstName, lastName }: RecordSummary): DocumentOwner =>
        ({ type, id, name: [firstName, lastName].filter(Boolean).join(" ") || "#" + id });
      return [...students.data.map(toOwner("student")), ...leads.data.map(toOwner("lead"))];
    },
    enabled: query.length >= 2 && !owner,
    retry: false,
  });

  const typeLabel = (type: string) => inboxDocumentLabel(t, type, types[type]?.label);
  const recordLabel = (type: RecordType) => t(type === "student" ? "inbox.sidebar.typeStudent" : "inbox.sidebar.typeLead");

  async function save() {
    if (!owner || !documentType || saving) return;
    setSaving(true);
    setError(false);
    try {
      await customFetch(attachmentPath + "/save-as-document", {
        method: "POST",
        body: JSON.stringify({ setupId, ownerType: owner.type, ownerId: owner.id, documentType }),
      });
      void queryClient.invalidateQueries({ queryKey: ["inbox-staging-docs", owner.type + ":" + owner.id] });
      void queryClient.invalidateQueries({ queryKey: ["existing-doc-types-assign", owner.type, owner.id] });
      toast({ title: t("inbox.addAsDoc.added", { type: typeLabel(documentType), name: owner.name }) });
      onClose();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <DialogContent className="max-h-[85dvh] max-w-md overflow-y-auto">
        <DialogHeader><DialogTitle>{t("inbox.addAsDoc.title")}</DialogTitle></DialogHeader>
        {attachment.name && <p className="break-words text-sm text-muted-foreground">{attachment.name}</p>}
        <div className="space-y-2">
          {owner ? (
            <div className="flex items-center justify-between gap-2 rounded-md border p-2.5">
              <div className="min-w-0">
                <p className="break-words text-sm font-medium">{owner.name}</p>
                <p className="text-xs text-muted-foreground">{recordLabel(owner.type)} #{owner.id}</p>
              </div>
              <Button size="sm" variant="ghost" disabled={saving} onClick={() => setOwner(undefined)}>{t("common.edit")}</Button>
            </div>
          ) : (
            <>
              <Label htmlFor="sandbox-document-owner">{t("inbox.sidebar.matchButton")}</Label>
              <Input id="sandbox-document-owner" value={search} maxLength={120} autoComplete="off"
                placeholder={t("messagesPage.newConvSearchPlaceholder")} onChange={event => setSearch(event.target.value)} />
              {query.length >= 2 && (
                results.isFetching ? <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p> :
                results.isError ? <p role="alert" className="text-sm text-destructive">{t("common.error")}</p> :
                <ul className="max-h-44 space-y-1 overflow-y-auto">
                  {(results.data ?? []).map(record => (
                    <li key={record.type + ":" + record.id}>
                      <Button type="button" size="sm" variant="ghost" className="h-auto w-full justify-between gap-2" onClick={() => setOwner(record)}>
                        <span className="break-words text-start">{record.name}</span>
                        <span className="shrink-0 text-xs text-muted-foreground">{recordLabel(record.type)} #{record.id}</span>
                      </Button>
                    </li>
                  ))}
                  {!results.data?.length && <li className="text-sm text-muted-foreground">{t("common.noResults")}</li>}
                </ul>
              )}
            </>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="sandbox-document-type">{t("inbox.addAsDoc.selectType")}</Label>
          <Select value={documentType} onValueChange={setDocumentType} disabled={typesPending || saving}>
            <SelectTrigger id="sandbox-document-type"><SelectValue placeholder={t("common.select")} /></SelectTrigger>
            <SelectContent>
              {Object.keys(types).map(type => <SelectItem key={type} value={type}>{typeLabel(type)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{t("inbox.addAsDoc.failed")}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>{t("common.cancel")}</Button>
          <Button disabled={!owner || !documentType || saving} onClick={() => void save()}>
            {t(saving ? "inbox.addAsDoc.adding" : "inbox.addAsDoc.button")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
