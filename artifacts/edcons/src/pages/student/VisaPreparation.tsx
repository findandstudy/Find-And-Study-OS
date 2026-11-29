import { VisaWorkflowPanel } from "@/components/visa-preparation/VisaWorkflowPanel";
import { AdminPageHeader, AdminPageTitle } from "@/components/layout/AdminPage";
import { useI18n } from "@/hooks/use-i18n";
export default function StudentVisaPreparation() {
  const { t } = useI18n();
  return (
    <div className="w-full min-w-0 space-y-4">
      <AdminPageHeader>
        <AdminPageTitle>{t("visaPreparation.title")}</AdminPageTitle>
      </AdminPageHeader>
      <VisaWorkflowPanel portal />
    </div>
  );
}
