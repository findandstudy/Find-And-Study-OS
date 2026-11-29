export function accountRoute(role: string): string {
  if (['super_admin', 'admin', 'manager'].includes(role)) return '/admin/settings';
  if (['agent', 'sub_agent', 'agent_staff'].includes(role)) return '/agent/account';
  if (role === 'student') return '/student/account';
  if (role === 'institution_user') return '/institution/account';
  return '/staff/settings';
}
