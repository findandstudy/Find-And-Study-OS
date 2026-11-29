import { useMemo } from "react";
import { useAuth } from "@/hooks/use-auth";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";

const BASE_URL = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";

export type StageActionType = "upload" | "download" | "missing_docs";
export interface StageAction {
  type: StageActionType;
  label?: string | null;
  documentName?: string | null;
  color?: string | null;
  // Empty / null = "Don't change" — no stage transition after action.
  targetStageKey?: string | null;
  requiredDocTypes?: string[];
}

export interface StageAutomaticMessage {
  policyVersion?: 2;
  recipientType?: "auto" | "contact" | "agent" | "assignee";
  configuredById?: number;
  enabled: boolean;
  templateId: number | null;
  channelAccountId: number | null;
  originTypes: Array<"direct" | "agent" | "sub_agent">;
}

export interface StageAutomaticEmail {
  policyVersion?: 2;
  recipientType?: "auto" | "contact" | "agent" | "assignee";
  configuredById?: number;
  enabled: boolean;
  templateVersionId: number | null;
  senderAccountId: number | null;
  originTypes: Array<"direct" | "agent" | "sub_agent">;
}

export interface PipelineStage {
  id?: number;
  entityType: string;
  key: string;
  label: string;
  sortOrder: number;
  variant?: string | null;
  icon?: string | null;
  color?: string | null;
  isNotesMandatory?: boolean;
  canAttachFile?: boolean;
  maxFiles?: number;
  isFileUploadMandatory?: boolean;
  canGoBack?: boolean;
  isCaseClose?: boolean;
  countries?: string | null;
  mappedStudentStageKey?: string | null;
  // Task #134 — dynamic stage behaviors:
  uploadPermissionLevel?: string;
  tracksOfferExpiry?: boolean;
  requiresValidUntil?: boolean;
  commissionFinanceStatus?: string | null;
  serviceFeeFinanceStatus?: string | null;
  autoCancelSiblingsOnWon?: boolean;
  automaticMessage?: StageAutomaticMessage | null;
  automaticEmail?: StageAutomaticEmail | null;
  visibleToRoles?: string[];
  transitionAllowedRoles?: string[];
  // Task #167 — up to 2 admin-defined action buttons (application only).
  actions?: StageAction[];
  // Stage-level target used after a configured action is completed.
  completionTargetStageId?: number | null;
  completionTargetStageKey?: string | null;
  // Legacy aliases retained while every environment still stores the value
  // in `missing_docs_fulfilled_target_stage_id`.
  missingDocsFulfilledTargetStageId?: number | null;
  missingDocsFulfilledTargetStageKey?: string | null;
}

async function fetchStages(entityType: string, includeHidden: boolean): Promise<PipelineStage[]> {
  const suffix = includeHidden ? "?includeHidden=1" : "";
  const r = await fetch(`${BASE_URL}/api/pipeline-stages/${entityType}${suffix}`, { credentials: "include" });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function deduplicateStages(stages: PipelineStage[]): PipelineStage[] {
  const seen = new Set<string>();
  return stages.filter(s => {
    if (seen.has(s.key)) return false;
    seen.add(s.key);
    return true;
  });
}

export interface SaveStagesResult {
  stages: PipelineStage[];
  warnings: string[];
}

async function saveStages(entityType: string, stages: PipelineStage[], expectedStageIds: number[]): Promise<SaveStagesResult> {
  const r = await fetch(`${BASE_URL}/api/pipeline-stages/${entityType}`, {
    method: "PUT",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ stages, expectedStageIds }),
  });
  if (r.status === 409) throw new Error("PIPELINE_STAGES_CHANGED");
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const body = await r.json();
  // Backwards-compat: server may return either an array of stages
  // (legacy) or `{ stages, warnings }` (Task #134).
  if (Array.isArray(body)) return { stages: body, warnings: [] };
  return { stages: body.stages || [], warnings: Array.isArray(body.warnings) ? body.warnings : [] };
}

export function usePipelineStages(entityType: string, includeHidden = false) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const student = user?.role === "student";

  const query = useQuery<PipelineStage[]>({
    queryKey: ["pipeline-stages", entityType, includeHidden, user?.id, user?.role],
    queryFn: async () => {
      if (!student) return fetchStages(entityType, includeHidden);
      if (entityType !== "application") return [];
      const response = await fetch(`${BASE_URL}/api/students/me/application-stages`, {credentials:"include"});
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    },
    enabled: !!user,
    staleTime: 30_000,
    refetchOnWindowFocus: true,
  });

  const uniqueStages = useMemo(
    () => deduplicateStages(query.data ?? []),
    [query.data]
  );

  const mutation = useMutation({
    mutationFn: ({ stages, expectedStageIds }: { stages: PipelineStage[]; expectedStageIds: number[] }) =>
      saveStages(entityType, stages, expectedStageIds),
    onSuccess: (data) => {
      queryClient.setQueryData(["pipeline-stages", entityType, includeHidden, user?.id, user?.role], data.stages);
    },
  });

  return {
    stages: uniqueStages,
    isLoading: query.isLoading,
    saveStages: mutation.mutateAsync,
    isSaving: mutation.isPending,
  };
}
