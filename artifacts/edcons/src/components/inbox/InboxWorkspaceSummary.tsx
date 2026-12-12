import { ArrowRight, ClipboardCheck } from "lucide-react";
import type { InboxConversationDetailResponse } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/hooks/use-i18n";
import { usePipelineStages } from "@/hooks/use-pipeline-stages";
import { translateUi } from "@/lib/ui-localization";
import { extractChatAttachments, useInboxProfileDocuments } from "./InboxStudentTab";
import { reviewableAttachment, savedReviewDocuments } from "./inboxDocumentReview";
import { useInboxStudentApplications } from "./InboxApplicationTab";

export function InboxWorkspaceSummary({
  detail, conflictCount, hasStudentDraft, onReviewDocuments, onOpenDraft, onOpenApplications, onOpenDocuments,
}: {
  detail: InboxConversationDetailResponse;
  conflictCount: number;
  hasStudentDraft: boolean;
  onReviewDocuments: () => void;
  onOpenDraft: () => void;
  onOpenApplications: () => void;
  onOpenDocuments: () => void;
}) {
  const { lang, t } = useI18n();
  const copy = (text: string, params?: Record<string, string | number>) => translateUi(lang, text, undefined, params);
  const { data: profileDocuments, isLoading: documentsLoading } = useInboxProfileDocuments(detail);
  const { data: applicationsData, isLoading: applicationsLoading, isError: applicationsError } = useInboxStudentApplications(detail.student?.id);
  const { stages } = usePipelineStages("application");
  const documents = extractChatAttachments(detail.messages, t).filter(reviewableAttachment);
  const saved = savedReviewDocuments(documents, profileDocuments ?? []);
  const applications = applicationsData?.data ?? [];
  const currentApplication = applications.length === 1 ? applications[0] : undefined;
  const assignee = detail.conversation.assignedTo;
  const assignedName = [assignee?.firstName, assignee?.lastName].filter(Boolean).join(" ");
  const student = detail.student;
  const studentName = [student?.firstName, student?.lastName].filter(Boolean).join(" ");
  const stage = currentApplication?.stage;
  const applicationStage = applicationsLoading ? t("common.loading")
    : applicationsError ? copy("Unavailable")
      : stage ? stages.find(item => item.key === stage)?.label ?? stage
        : applications.length > 1 ? copy("{count} applications", { count: applications.length })
          : copy("No application yet");
  const unfiled = documents.length - saved.size;
  const hasDocumentsToReview = documents.length > 0 && (unfiled > 0 || conflictCount > 0);
  const nextWork = hasDocumentsToReview ? {
    label: copy("Review documents"), action: onReviewDocuments,
    detail: [
      copy("{count} files received", { count: documents.length }),
      !documentsLoading && unfiled > 0 && copy("{count} to review", { count: unfiled }),
      conflictCount === 1 && copy("1 field to compare"),
      conflictCount > 1 && copy("{count} fields to compare", { count: conflictCount }),
    ].filter(Boolean).join(" · "),
  } : hasStudentDraft ? {
    label: copy("Finish student profile"), action: onOpenDraft,
    detail: copy("Approved values are ready in the student draft."),
  } : student ? {
    label: applications.length > 0 ? copy("View applications") : copy("Open application tab"),
    action: onOpenApplications,
    detail: applications.length > 0 ? applicationStage : copy("The student is linked to this conversation."),
  } : {
    label: copy("Open documents tab"), action: onOpenDocuments,
    detail: documents.length > 0
      ? copy("Continue with the files on record.")
      : copy("No reviewable files in this conversation yet."),
  };

  return (
    <section aria-label={copy("Conversation workspace")} className="shrink-0 space-y-2.5 border-b bg-muted/25 px-3 py-3" data-testid="inbox-workspace-summary">
      <div className="flex items-start justify-between gap-2">
        <h2 className="font-semibold text-sm">{copy("Conversation workspace")}</h2>
        {currentApplication?.programName && <span className="max-w-[55%] break-words text-end text-xs text-muted-foreground">{currentApplication.programName}</span>}
      </div>
      <dl className="space-y-1.5 text-xs">
        {[
          [copy("Assigned to"), assignedName || copy("Unassigned")],
          [copy("Linked student"), studentName || copy("No student linked")],
          [copy("Application stage"), applicationStage],
        ].map(([label, value]) => (
          <div key={label} className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="break-words text-end font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="rounded-lg bg-primary p-2.5 text-primary-foreground">
        <div className="flex items-center gap-2">
          <ClipboardCheck className="size-4 shrink-0" aria-hidden="true" />
          <h3 className="text-xs font-semibold">{copy("Next action")}</h3>
        </div>
        <p className="my-1.5 text-xs opacity-90" aria-live="polite">{nextWork.detail}</p>
        <Button className="h-auto w-full justify-between py-1.5 text-start text-xs" variant="secondary" size="sm" onClick={nextWork.action}>
          <span className="whitespace-normal">{nextWork.label}</span><ArrowRight className="size-3.5 shrink-0 rtl:rotate-180" />
        </Button>
      </div>
    </section>
  );
}
