import { AccountPasswordForm } from '@/components/AccountPasswordForm';
import { Card } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';

export default function InstitutionAccount() {
  const { t } = useI18n();
  return <div className="mx-auto w-full min-w-0 max-w-7xl space-y-6">
    <h1 className="font-display text-2xl font-bold">{t('dashboard.myAccount')}</h1>
    <Card className="p-6"><AccountPasswordForm /></Card>
  </div>;
}
