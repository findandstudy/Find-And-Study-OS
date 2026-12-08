import { useState } from "react";
import { Copy, Sparkles } from "lucide-react";
import { partnerIntakeFields, type PartnerAudienceDrafts } from "@workspace/api-zod/university-partner-intake";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { partnerIntakeFieldTitle } from "./PartnerDocumentIntake";

type Props = {
  draft?: PartnerAudienceDrafts["en"];
  locale: "tr" | "en";
  setLocale: (locale: "tr" | "en") => void;
  tr: boolean;
  universityName: string;
  busy: boolean;
  preparing: boolean;
  canGenerate: boolean;
  generate: () => void;
};

export function PartnerAudiencePreview({ draft, locale, setLocale, tr, universityName, busy, preparing, canGenerate, generate }: Props) {
  const [copyStatus, setCopyStatus] = useState("");
  const short = (en: string, turkish: string) => tr ? turkish : en;
  const title = (field: typeof partnerIntakeFields[number]) => partnerIntakeFieldTitle(field, locale === "tr");

  async function copy(audience: "student" | "agent") {
    if (!draft) return;
    const sections = partnerIntakeFields.flatMap(field => {
      const items = draft[audience][field];
      return items?.length ? [`${title(field)}\n${items.map((item, index) => (field === "process" ? `${index + 1}. ` : "- ") + item).join("\n")}`] : [];
    });
    try {
      await navigator.clipboard.writeText([universityName, ...sections].join("\n\n"));
      setCopyStatus(short("Text copied", "Metin kopyalandı"));
    } catch { setCopyStatus(short("Could not copy the text", "Metin kopyalanamadı")); }
  }

  return <section aria-labelledby="partner-audience-title" className="space-y-3 rounded-lg border bg-muted/30 p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h4 id="partner-audience-title" className="font-semibold">{short("Student and agent drafts", "Öğrenci ve acente metinleri")}</h4>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          {short("Draft language", "Metin dili")}
          <select className="h-8 rounded-md border bg-background px-2" value={locale} disabled={busy}
            onChange={event => { setCopyStatus(""); setLocale(event.target.value === "tr" ? "tr" : "en"); }}>
            <option value="en" lang="en">English</option>
            <option value="tr" lang="tr">Türkçe</option>
          </select>
        </label>
        {canGenerate && <Button size="sm" variant={draft ? "outline" : "default"} disabled={busy} onClick={generate}>
          <Sparkles className="size-4" />{draft ? short("Regenerate drafts", "Metinleri yeniden hazırla") : short("Prepare drafts with AI", "AI ile metinleri hazırla")}
        </Button>}
      </div>
    </div>
    {preparing && <p role="status" className="text-sm text-muted-foreground">{short("Preparing the two drafts…", "Öğrenci ve acente metinleri hazırlanıyor…")}</p>}
    {draft && <>
      <Tabs defaultValue="student" onValueChange={() => setCopyStatus("")}>
        <TabsList aria-label={short("Draft audience", "Hedef kitle")}>
          <TabsTrigger value="student">{short("Student", "Öğrenci")}</TabsTrigger>
          <TabsTrigger value="agent">{short("Agent", "Acente")}</TabsTrigger>
        </TabsList>
        {(["student", "agent"] as const).map(audience => <TabsContent key={audience} value={audience} className="space-y-3">
          <Button size="sm" variant="outline" onClick={() => void copy(audience)}><Copy className="size-4" />{short("Copy draft", "Metni kopyala")}</Button>
          <div lang={locale} className="grid gap-3 lg:grid-cols-2">{partnerIntakeFields.map(field => {
            const items = draft[audience][field];
            if (!items?.length) return null;
            const List = field === "process" ? "ol" : "ul";
            return <div key={field} className="min-w-0 rounded-lg border bg-card p-3 text-sm">
              <p className="font-semibold">{title(field)}</p>
              <List className={"mt-1 space-y-1.5 ps-5 " + (field === "process" ? "list-decimal" : "list-disc")}>
                {items.map((item, index) => <li key={index} className="whitespace-pre-line break-words">{item}</li>)}
              </List>
            </div>;
          })}</div>
        </TabsContent>)}
      </Tabs>
      {copyStatus && <p role="status" className="text-sm">{copyStatus}</p>}
      {draft.needsConfirmation.length > 0 && <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
        <strong>{short("Needs confirmation", "Teyit gerekiyor")}</strong>
        <span className="ms-1">{draft.needsConfirmation.map(field => partnerIntakeFieldTitle(field, tr)).join(" · ")}</span>
      </p>}
    </>}
  </section>;
}
