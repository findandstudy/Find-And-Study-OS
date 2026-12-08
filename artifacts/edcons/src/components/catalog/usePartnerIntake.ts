import { useCallback, useEffect, useRef, useState } from "react";
import { initialPartnerIntakeProgress, partnerDetailsComplete, partnerIntakeAccept, partnerIntakeDetails, partnerIntakeFields, partnerIntakeFileLimit, partnerIntakeMaxFiles,
  type PartnerCatalogue, type PartnerDocumentKind, type PartnerIntakeDetails, type PartnerIntakeDocument, type PartnerIntakeField, type PartnerIntakeProgress, type PartnerIntakeView } from "@workspace/api-zod/university-partner-intake";
import type { ExamRule } from "@workspace/api-zod/exams";

export type Intake = PartnerIntakeView & { university: string; academicYear: number; revision: number; aiEnabled: boolean; countries?: { code: string; name: string }[];
  catalogue?: PartnerCatalogue; languageExamOptions?: { value: string; rule: ExamRule }[] };
export type Answers = Intake["answers"];
const path = "/api/public/university-onboarding/partner-intake";
export const acceptByKind = { admissions: partnerIntakeAccept, programs: ".xlsx,.csv", logo: ".jpg,.jpeg,.png", gallery: ".jpg,.jpeg,.png", brochure: ".pdf" };
const admissionsFile = (file: PartnerIntakeDocument) => !file.kind || file.kind === "admissions" || file.kind === "programs";
const readable = (files: PartnerIntakeDocument[], retry = false) => files.filter(file => admissionsFile(file) &&
  (file.state === "uploaded" || retry && (file.state === "failed" || file.needsRefresh)));
export const comparable = (value: string) => value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
export function incompleteProcess(data: Intake | undefined, value: string) {
  const matches = data?.findings.process?.filter(item => comparable(item.value) === comparable(value)) ?? [];
  return matches.length > 0 && matches.every(item => Boolean(item.missing?.length));
}

export function usePartnerIntake(t: (en: string, tr: string) => string) {
  const [token] = useState(() => window.location.hash.slice(1));
  const [data, setData] = useState<Intake>();
  const [answers, setAnswers] = useState<Answers>({});
  const [edits, setEdits] = useState<Answers>({});
  const [progress, setProgress] = useState<PartnerIntakeProgress>(initialPartnerIntakeProgress);
  const [details, setDetails] = useState<PartnerIntakeDetails>({});
  const [busy, setBusy] = useState("");
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [readError, setReadError] = useState(false);
  const [message, setMessage] = useState("");
  const liveData = useRef<Intake | undefined>(undefined);
  const working = useRef(false);
  const reader = useRef<AbortController | null>(null);
  const hasResumed = useRef(false);

  const request = useCallback(async <T,>(suffix = "", init: RequestInit = {}): Promise<T> => {
    const headers = new Headers(init.headers);
    headers.set("X-University-Onboarding-Token", token);
    const response = await fetch(path + suffix, { ...init, headers, credentials: "omit", cache: "no-store" });
    if (!response.ok) {
      const problem = await response.json().catch(() => null) as { code?: string } | null;
      throw new Error(problem?.code ?? String(response.status));
    }
    return response.json() as Promise<T>;
  }, [token]);

  const loadMedia = useCallback(async (id: string, signal: AbortSignal) => {
    const response = await fetch(path + "/media/" + encodeURIComponent(id), {
      signal, cache: "no-store", credentials: "omit", headers: { "X-University-Onboarding-Token": token },
    });
    if (!response.ok) throw new Error("ONBOARDING_DOCUMENT_UNAVAILABLE");
    return response.blob();
  }, [token]);

  const applyData = useCallback((snapshot: Intake) => {
    if (liveData.current && liveData.current.revision > snapshot.revision) return;
    liveData.current = snapshot;
    setData(snapshot);
  }, []);

  useEffect(() => {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) { setError("ONBOARDING_LINK_UNAVAILABLE"); return; }
    const controller = new AbortController();
    void request<Intake>("", { signal: controller.signal }).then(response => {
      if (controller.signal.aborted) return;
      applyData(response); setProgress(response.progress ?? initialPartnerIntakeProgress); setAnswers(response.answers); setDetails(response.details ?? {});
    }).catch((reason: Error) => {
      if (!controller.signal.aborted) setError(reason.message);
    });
    return () => { controller.abort(); reader.current?.abort(); };
  }, [token, request, applyData]);

  const startReading = useCallback(async (retry = false) => {
    const files = readable(liveData.current?.documents ?? [], retry);
    if (reader.current || !files.length) return;
    const controller = new AbortController();
    reader.current = controller;
    setReading(true); setReadError(false);
    try {
      const policy = await request<{ hash: string }>("/ai/disclosure", { signal: controller.signal });
      for (const file of files) {
        try {
          const result = await request<{ state: PartnerIntakeDocument["state"] }>("/documents/" + encodeURIComponent(file.id) + "/read", {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
            body: JSON.stringify({ policyHash: policy.hash }),
          });
          if (result.state === "failed") setReadError(true);
        } catch (reason) {
          if (controller.signal.aborted || (reason instanceof Error && ["429", "ONBOARDING_ALREADY_SUBMITTED"].includes(reason.message))) throw reason;
          setReadError(true);
        }
      }
      const response = await request<Intake>("", { signal: controller.signal });
      if (!response.progress?.programsReviewed && response.programs?.length) {
        setProgress(previous => ({ ...previous, programsReviewed: false }));
      }
      applyData(response);
    } catch {
      if (!controller.signal.aborted) setReadError(true);
    } finally {
      if (reader.current === controller) reader.current = null;
      if (!controller.signal.aborted) setReading(false);
    }
  }, [request, applyData]);

  useEffect(() => {
    if (!data || hasResumed.current) return;
    hasResumed.current = true;
    if (!data.submittedAt && data.aiEnabled && data.progress?.documentsReady) void startReading();
  }, [data, startReading]);

  async function run(label: string, action: () => Promise<void>) {
    if (working.current || liveData.current?.submittedAt) return;
    working.current = true;
    setBusy(label); setMessage(""); setError("");
    try { await action(); }
    catch (reason) {
      const code = reason instanceof Error ? reason.message : "ERROR";
      if (code === "ONBOARDING_CHANGED") await request<Intake>().then(applyData).catch(() => {});
      setError(code);
    } finally { working.current = false; setBusy(""); }
  }

  function upload(files: File[], kind: PartnerDocumentKind) {
    if (!files.length || !liveData.current) return;
    void run(t("Uploading…", "Yükleniyor…"), async () => {
      let revision = liveData.current!.revision;
      let accepted = 0;
      const rejected: string[] = [];
      for (const file of files.slice(0, kind === "programs" ? 1 : partnerIntakeMaxFiles)) {
        if (!acceptByKind[kind].split(",").some(extension => file.name.toLowerCase().endsWith(extension)) || !file.size || file.size > partnerIntakeFileLimit) {
          rejected.push(file.name);
          continue;
        }
        try {
          const result = await request<{ revision: number }>("/documents", { method: "PUT", headers: {
            "Content-Type": "application/octet-stream", "X-Onboarding-Revision": String(revision), "X-Onboarding-Filename": encodeURIComponent(file.name),
            "X-Onboarding-Document-Kind": kind,
          }, body: file });
          revision = result.revision;
          accepted++;
        } catch (reason) {
          if (kind === "programs" || reason instanceof Error && ["ONBOARDING_CHANGED", "ONBOARDING_DOCUMENT_LIMIT", "ONBOARDING_LOGO_LIMIT", "429"].includes(reason.message)) {
            applyData(await request<Intake>());
            throw reason;
          }
          rejected.push(file.name);
        }
      }
      applyData(await request<Intake>());
      if (kind === "programs" || kind === "admissions" && accepted) setProgress(previous => ({ ...previous, programsReviewed: false }));
      setMessage(accepted + t(" files received.", " dosya alındı.") +
        (rejected.length ? t(" Check these files: ", " Şu dosyaları kontrol edin: ") + rejected.slice(0, 4).join(", ") : ""));
    });
  }

  function remove(id: string) {
    void run(t("Removing file…", "Dosya kaldırılıyor…"), async () => {
      const document = liveData.current?.documents.find(item => item.id === id);
      if (!document) return;
      await request("/documents/" + encodeURIComponent(id), { method: "DELETE", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: liveData.current!.revision }) });
      const response = await request<Intake>();
      applyData(response);
      setProgress(previous => ({ ...previous, documentsReady: previous.documentsReady && response.documents.some(admissionsFile),
        programsReviewed: response.progress?.programsReviewed ?? previous.programsReviewed,
        exceptions: previous.exceptions.map(item => ({ ...item, programIds: item.programIds.filter(programId => !programId.startsWith(id + ":")) })).filter(item => item.programIds.length),
      }));
      setDetails(previous => ({ ...previous, gradeExceptions: previous.gradeExceptions?.map(exception => ({ ...exception,
        programIds: exception.programIds.filter(programId => !programId.startsWith(id + ":")),
      })).filter(exception => exception.programIds.length || exception.catalogProgramIds?.length || exception.programName),
        programEdits: Object.fromEntries(Object.entries(previous.programEdits ?? {}).filter(([programId]) => !programId.startsWith(id + ":"))),
        approvedProgramIds: previous.approvedProgramIds?.filter(programId => !programId.startsWith(id + ":")),
      }));
    });
  }

  function confirm(fields: Answers) {
    setAnswers(previous => ({ ...previous, ...fields }));
    setEdits(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !Object.hasOwn(fields, key))));
  }

  function updateDetails(field: PartnerIntakeField, patch: Partial<PartnerIntakeDetails>) {
    setDetails(previous => ({ ...previous, ...patch }));
    setAnswers(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => key !== field)));
  }

  function updateProgramDetails(patch: Pick<PartnerIntakeDetails, "programEdits" | "approvedProgramIds">) {
    setDetails(previous => ({ ...previous, ...patch }));
    if (patch.programEdits) setProgress(previous => ({ ...previous, programsReviewed: false }));
  }

  const confirmed = partnerIntakeFields.filter(field => answers[field]?.trim() && edits[field] === undefined &&
    partnerDetailsComplete(details, field) && (field !== "process" || !incompleteProcess(data, answers[field]!)));
  const hasDocuments = Boolean(data?.documents.some(admissionsFile));
  const ready = hasDocuments && progress.documentsReady && confirmed.length === partnerIntakeFields.length && (!data?.programs?.length || progress.programsReviewed);

  function save(target: PartnerIntakeProgress["step"], advance = false, submit = false) {
    if (!liveData.current || submit && (reading || !ready)) return;
    const checkedDetails = partnerIntakeDetails.safeParse(details);
    if (!checkedDetails.success) { setError("INVALID_ONBOARDING_INPUT"); return; }
    const from = progress.step;
    const next = { ...progress, step: target,
      documentsReady: progress.documentsReady || (from === "documents" && advance && hasDocuments),
      programsReviewed: progress.programsReviewed || (from === "programs" && advance && !reading),
    };
    const merged = Object.fromEntries(Object.entries({ ...answers, ...edits }).map(([key, value]) => [key, value.trim()])
      .filter(([key, value]) => value && (key !== "process" || !incompleteProcess(liveData.current, value))));
    void run(submit ? t("Sending…", "Gönderiliyor…") : t("Saving…", "Kaydediliyor…"), async () => {
      const result = await request<{ revision: number; submittedAt: string | null }>("", {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: liveData.current!.revision, answers: merged, details: checkedDetails.data, progress: next, submit }),
      });
      applyData({ ...liveData.current!, ...result, progress: next, answers: merged, details });
      setAnswers(merged); setEdits({}); setProgress(next);
      if (from === target && !submit) setMessage(t("Draft saved.", "Taslak kaydedildi."));
      if (from === "documents" && advance && liveData.current?.aiEnabled) void startReading();
    });
  }

  return { data, answers, edits, setEdits, progress, setProgress, details, updateDetails, updateProgramDetails, busy, reading, error, readError, message, confirmed, hasDocuments, ready,
    upload, remove, confirm, save, loadMedia, startReading };
}
