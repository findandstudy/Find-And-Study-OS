import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { validatePasswordPolicy } from '../src/components/password-policy';
import { validatePassword } from '../../api-server/src/lib/passwordPolicy';
import { AGENT_ROLES, STAFF_ROLES } from '../../../lib/roles/src';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
test('self-service policy matches the API for short, incomplete and valid passwords', () => {
  for (const value of ['', 'Abc1234', 'abcdefgh1', 'ABCDEFGH', 'Abcdefg1', 'Longer TEST9', 'Şifremiz9', '   A1234']) {
    assert.equal(validatePasswordPolicy(value) === null, validatePassword(value).ok, value);
  }
});
test('student, partner and staff surfaces reuse the same accessible credential form', () => {
  for (const path of ['student/Account.tsx', 'agent/Account.tsx', 'staff/Settings.tsx']) {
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
  assert.match(change, /deleteSessionsForUser\(req.user!\.id, getSessionId\(req\)\)/);
  assert.match(change, /auth.change_password/);
  assert.doesNotMatch(change, /requireRole|req.body.userId/);
});
