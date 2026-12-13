import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { validatePasswordPolicy } from '../src/components/password-policy';
import { validatePassword } from '../../api-server/src/lib/passwordPolicy';
import { AGENT_ROLES, STAFF_ROLES } from '../../../lib/roles/src';
import { clearAuthCache, getAuthCache, getStickyUser, setAuthCache, setStickyUser } from '../src/lib/auth-cache';
import { accountRoute } from '../src/lib/accountRoute';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
test('self-service policy matches the API for short, incomplete and valid passwords', () => {
  for (const value of ['', 'Abc1234', 'abcdefgh1', 'ABCDEFGH', 'Abcdefg1', 'Longer TEST9', 'Şifremiz9', '   A1234']) {
    assert.equal(validatePasswordPolicy(value) === null, validatePassword(value).ok, value);
  }
});
test('admin student reset uses the shared policy and retains transaction-scoped revocation and audit', () => {
  const menu = read('../src/components/RowActionsMenu.tsx');
  assert.match(menu, /validatePasswordPolicy\(password\)/);
  assert.match(menu, /customFetch\(\x60\/api\/students\/\$\{studentId\}\/set-password/);
  const students = read('../../api-server/src/routes/students.ts');
  const start = students.indexOf('router.post("/students/:id/set-password"');
  assert.ok(start >= 0);
  const end = students.indexOf('\nrouter.', start + 1);
  assert.ok(end > start);
  const setPassword = students.slice(start, end);
  assert.match(setPassword, /validatePassword\(req.body\?\.password\)/);
  assert.match(setPassword, /bcrypt.hash\(password.value, 10\)/);
  assert.match(setPassword, /await revokeAccountAccess\(tx,\s*target\.id\)/);
  assert.match(setPassword, /await writeAuditInTransaction\(tx,req.user!.id,"set_password","student"/);
});
test('student, partner and staff surfaces reuse the same accessible credential form', () => {
  for (const path of ['student/Account.tsx', 'agent/Account.tsx', 'staff/Settings.tsx', 'institution/Account.tsx']) {
    const source = read(`../src/pages/${path}`);
    assert.match(source, /<AccountPasswordForm\s*\/>/);
    assert.doesNotMatch(source, /newPassword\.length < 6|handleChangePassword/);
  }
  const form = read('../src/components/AccountPasswordForm.tsx');
  assert.match(form, /autoComplete=\{key === 'currentPassword' \? 'current-password' : 'new-password'\}/);
  assert.match(form, /htmlFor=/);
  assert.match(form, /validatePasswordPolicy\(form.newPassword\)/);
  assert.match(form, /form.newPassword !== form.confirmPassword/);
  assert.doesNotMatch(form, /localStorage|sessionStorage|console\./);
});
test('profile menu sends each supported account to its own portal settings', () => {
  for (const role of ['agent', 'sub_agent', 'agent_staff']) assert.equal(accountRoute(role), '/agent/account');
  for (const role of ['admin', 'super_admin', 'manager']) assert.equal(accountRoute(role), '/admin/settings');
  for (const role of ['staff', 'consultant', 'editor', 'accountant']) assert.equal(accountRoute(role), '/staff/settings');
  assert.equal(accountRoute('student'), '/student/account');
  assert.equal(accountRoute('institution_user'), '/institution/account');
  assert.match(read('../src/App.tsx'), /path="\/institution\/account" component=\{InstitutionAccount\}/);
});
test('all existing account-role families retain their shared account routes', () => {
  assert.deepEqual(AGENT_ROLES, ['agent', 'sub_agent', 'agent_staff']);
  assert.ok(STAFF_ROLES.includes('admin'));
  const app = read('../src/App.tsx');
  assert.match(app, /path="\/student\/account" component=\{StudentAccount\}/);
  assert.match(app, /path="\/agent\/account" component=\{AgentAccount\}/);
  for (const prefix of ['staff', 'admin']) assert.ok(app.includes(`path="/${prefix}/settings" component={StaffSettings}`));
});
test('self change-password API keeps current password, policy, session revocation and audit checks', () => {
  const users = read('../../api-server/src/routes/users.ts');
  const change = users.slice(users.indexOf('router.post("/users/me/change-password"'), users.indexOf('router.post("/users/:id/impersonate"'));
  assert.match(change, /requireAuth/);
  assert.match(change, /bcrypt.compare\(currentPassword, user.passwordHash\)/);
  assert.match(change, /validatePassword\(newPassword\)/);
  assert.match(change, /await db\.transaction\(async tx =>/);
  assert.match(change, /await revokeAccountAccess\(tx,\s*req\.user!\.id,\s*getSessionId\(req\)\)/);
  const grants = read('../../api-server/src/lib/replitAuth.ts');
  assert.match(grants, /await deleteSessionsForUser\(id, keepSession, tx\);\s*await revokeAccountGrants\(tx, id\)/);
  assert.match(grants, /tx\.update\(apiTokensTable\)[\s\S]+tx\.delete\(adminMfaChallengesTable\)/);
  assert.match(change, /auth.change_password/);
  assert.doesNotMatch(change, /requireRole|req.body.userId/);
});
test('identity switch removes both role caches, including when storage is blocked', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const values = new Map<string, string>();
  try {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
      setItem: (key: string, value: string) => values.set(key, value),
      getItem: (key: string) => values.get(key) ?? null,
      removeItem: (key: string) => values.delete(key),
    } } });
    setAuthCache({ id: 1, role: 'admin' }); setStickyUser({ id: 1, role: 'admin' });
    clearAuthCache();
    assert.equal(getAuthCache(), undefined); assert.equal(getStickyUser(), undefined);
    setStickyUser({ id: 2, role: 'student' });
    Object.defineProperty(globalThis, 'window', { configurable: true, get() { throw new Error('TEST storage unavailable'); } });
    clearAuthCache(); assert.equal(getStickyUser(), undefined);
  } finally {
    if (prior) Object.defineProperty(globalThis, 'window', prior); else Reflect.deleteProperty(globalThis, 'window');
  }
});
test('successful role transitions clear the previous identity before navigation', () => {
  for (const path of ['components/RowActionsMenu.tsx', 'pages/admin/Users.tsx', 'pages/agent/SubAgents.tsx', 'components/layout/DashboardLayout.tsx']) {
    const source = read(`../src/${path}`);
    assert.match(source, /clearAuthCache\(\);\s*(?:if \(\(res as any\)\.redirectTo\) \{|window.location.href)/);
  }
});
