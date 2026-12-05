import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "./use-auth";

type Context = { nationalityCode: string | null; source: "student" | "lead" | "declaration" | "missing"; countries: Array<{ name: string; code: string }> };
export function useApplicantNationality() {
  const { user, isLoading } = useAuth(false);
  const [declaration, setDeclarationState] = useState({owner:"",value:""});
  const studentId = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("studentId") : null;
  const leadId = typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("leadId") : null;
  const owner = `${user?.id ?? "public"}:${user?.role ?? "public"}:${studentId ?? ""}:${leadId ?? ""}`;
  const setDeclaration = (value:string) => setDeclarationState({owner,value});
  const subjectParams = new URLSearchParams();
  if (studentId) subjectParams.set("studentId", studentId);
  if (leadId) subjectParams.set("leadId", leadId);
  const context = useQuery<Context>({
    queryKey: ["applicant-nationality", user?.id ?? "public", user?.role ?? "public", studentId, leadId],
    enabled: !isLoading, staleTime: 0, retry: false,
    queryFn: ({ signal }) => customFetch(`/api/course-finder/applicant-context${subjectParams.size ? `?${subjectParams}` : ""}`, { method: "GET", signal }),
    placeholderData: undefined,
  });
  const code = ["student", "lead"].includes(context.data?.source ?? "") ? context.data?.nationalityCode : declaration.owner===owner ? declaration.value : "";
  const ready = !isLoading && context.isSuccess && Boolean(code);
  const params = useMemo(() => {
    const value = new URLSearchParams({ applicationSearch: "1" });
    if (code) value.set("nationalityCode", code);
    if (studentId) value.set("studentId", studentId);
    if (leadId) value.set("leadId", leadId);
    return value.toString();
  }, [code, studentId, leadId]);
  return { code: code || "", ready, params, setDeclaration, context };
}
