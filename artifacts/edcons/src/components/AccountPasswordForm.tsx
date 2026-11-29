import { useId, useState, type FormEvent } from 'react';
import { customFetch } from '@workspace/api-client-react';
import { Loader2, Lock } from 'lucide-react';
import { useI18n } from '@/hooks/use-i18n';
import { useToast } from '@/hooks/use-toast';
import { translateUi } from '@/lib/ui-localization';
import { validatePasswordPolicy } from './password-policy';
import { PasswordStrengthIndicator } from './PasswordStrengthIndicator';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';

/** The same self-service change-password flow for every portal role. */
export function AccountPasswordForm() {
  const { t, lang } = useI18n();
  const { toast } = useToast();
  const id = useId();
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !form.currentPassword || !form.newPassword || !form.confirmPassword) return;
    const problem = validatePasswordPolicy(form.newPassword)
      ? t('login.passwordMinLength')
      : form.newPassword !== form.confirmPassword ? t('login.passwordsNoMatch') : null;
    if (problem) {
      toast({ title: t('account.toastError'), description: problem, variant: 'destructive' });
      return;
    }
    setSaving(true);
    try {
      await customFetch('/api/users/me/change-password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: form.currentPassword, newPassword: form.newPassword }),
      });
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      toast({ title: t('teamPage.passwordUpdated') });
    } catch {
      // Never expose raw backend/provider errors or credential values in UI.
      toast({ title: t('account.toastError'), description: translateUi(lang, 'Failed to change password'), variant: 'destructive' });
    } finally { setSaving(false); }
  }
  return <form onSubmit={submit} className="space-y-4" aria-label={t('settingsPage.changePassword')}>
    <div>
      <h3 className="font-display font-semibold text-base">{t('settingsPage.changePassword')}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t('settingsPage.changePasswordDesc')}</p>
    </div>
    <div className="grid gap-4 md:grid-cols-3">
      {(['currentPassword', 'newPassword', 'confirmPassword'] as const).map(key => <div key={key} className="min-w-0 space-y-1.5">
        <Label htmlFor={`${id}-${key}`}>{key === 'currentPassword' ? translateUi(lang, 'Current Password') : t(key === 'newPassword' ? 'login.newPassword' : 'login.confirmPassword')}</Label>
        <Input id={`${id}-${key}`} name={key} type="password" autoComplete={key === 'currentPassword' ? 'current-password' : 'new-password'}
          required disabled={saving} value={form[key]} minLength={key === 'currentPassword' ? undefined : 8}
          onChange={e => setForm(previous => ({ ...previous, [key]: e.target.value }))} className="rounded-xl" />
        {key === 'newPassword' && <PasswordStrengthIndicator password={form.newPassword} />}
      </div>)}
    </div>
    <Button type="submit" disabled={saving || !form.currentPassword || !form.newPassword || !form.confirmPassword} className="rounded-xl gap-2">
      {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}{t('teamPage.updatePassword')}
    </Button>
  </form>;
}
