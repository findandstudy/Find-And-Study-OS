import { lazy, Suspense, useState } from "react";
import { FileUp } from "lucide-react";
import type { Student } from "@workspace/api-client-react";
import { isAgentRole, isStaffRole } from "@workspace/roles";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { translateUi, useUiLanguage } from "@/lib/ui-localization";

const StaffIntake = lazy(() => import("@/components/AddStudentModal").then(module => ({ default: module.AddStudentModal })));
const AgentIntake = lazy(() => import("@/components/agent/AddStudentModal").then(module => ({ default: module.AddStudentModal })));

export function ApplicationStudentIntakeButton({ onCreated }: { onCreated: (student: Student) => void }) {
  const { user, hasAgentStaffPermission } = useAuth(false);
  const { lang } = useUiLanguage();
  const [open, setOpen] = useState(false);
  if (!user || (!isStaffRole(user.role) && !isAgentRole(user.role))) return null;
  if (user.role === "agent_staff" && (!hasAgentStaffPermission("students") || !hasAgentStaffPermission("documents"))) return null;
  const Intake = isAgentRole(user.role) ? AgentIntake : StaffIntake;

  return <>
    <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setOpen(true)}>
      <FileUp className="h-4 w-4" />
      {lang === "tr" ? "Belgeden öğrenci ekle" : translateUi(lang, "Add student from documents")}
    </Button>
    {open && <Suspense fallback={null}>
      <Intake open onClose={() => setOpen(false)} onSuccess={() => setOpen(false)} onCreated={(_, student) => onCreated(student)} />
    </Suspense>}
  </>;
}
