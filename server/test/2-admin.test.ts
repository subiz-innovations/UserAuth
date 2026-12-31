import { PrismaMssql } from '@prisma/adapter-mssql';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { PASSWORD, SA_URL, TEST_DB } from './env.js';
import { adBind, App, Browser, createApp, enroll, findUser, prepared, setAdPassword } from './helpers.js';

const superAdmin = prepared('super');
const spare = prepared('spare');
const admin1 = prepared('admin1');
const admin2 = prepared('admin2');
const why = { reason: 'Needed for the test' };
const known = async (name: string) => {
  await new Browser().login(name, PASSWORD);
  return (await findUser(admin1, name)).id;
};

beforeAll(async () => {
  for (const b of [{ code: '001', name: 'Head office' }, { code: '010', name: 'Region' }, { code: '011', name: 'Branch 11', parentCode: '010' }]) await admin1.admin('POST', '/branches', b);
});

describe('who may change whom', () => {
  test('an ADMIN cannot grant ADMIN, change their own access or touch another administrator', async () => {
    const jdoe = await known('jdoe');
    expect((await admin1.admin('POST', `/users/${jdoe}/admin`, why)).body.error).toBe('super_admin_only');
    const me = (await findUser(admin1, 'admin1')).id;
    const other = (await findUser(admin1, 'admin2')).id;
    const top = (await findUser(admin1, 'superadmin')).id;
    const app = await createApp(admin1, 'selfgrant');
    for (const [id, error] of [[me, 'self_change'], [other, 'admin_target'], [top, 'admin_target']] as const) {
      expect((await admin1.admin('PUT', `/users/${id}/apps/${app.id}`)).body.error).toBe(error);
      expect((await admin1.admin('POST', `/users/${id}/mfa/reset`, why)).body.error).toBe(error);
      expect((await admin1.admin('POST', `/users/${id}/branch`, { code: '001' })).body.error).toBe(error);
      expect((await admin1.admin('POST', `/users/${id}/block`, { blocked: true, ...why })).body.error).toBe(error);
      expect((await admin1.admin('POST', '/users/mfa', { userIds: [id], required: false })).body.failed).toHaveLength(1);
    }
  });
  test('MFA stays mandatory for administrators', async () => {
    const id = (await findUser(superAdmin, 'admin2')).id;
    expect((await superAdmin.admin('POST', '/users/mfa', { userIds: [id], required: false })).body.failed[0].message).toMatch(/mandatory/);
  });
});

describe('second approver', () => {
  test('ADMIN is granted only after another administrator approves, and can be taken away', async () => {
    const id = await known('temp1');
    const { requestId } = (await superAdmin.admin('POST', `/users/${id}/admin`, why)).body;
    expect((await superAdmin.admin('POST', `/requests/${requestId}/decide`, { approve: true })).body.error).toBe('second_person');
    expect((await findUser(superAdmin, 'temp1')).globalRoles).toEqual(['STAFF']);
    const both = await Promise.all([spare, admin1].map((b) => b.admin('POST', `/requests/${requestId}/decide`, { approve: true })));
    expect(both.map((r) => r.status).sort()).toEqual([204, 409]);
    expect((await findUser(superAdmin, 'temp1')).globalRoles.sort()).toEqual(['ADMIN', 'STAFF']);
    expect((await new Browser().login('temp1', PASSWORD)).body.status).toBe('enroll');
    expect((await admin1.admin('DELETE', `/users/${id}/admin`)).status).toBe(403);
    expect((await superAdmin.admin('DELETE', `/users/${id}/admin`)).status).toBe(204);
  });
  test('an APPROVER role waits for approval; a MAKER role does not; duties stay separate', async () => {
    const app = await createApp(admin1, 'loans');
    const id = await known('jdoe');
    const detail = (await admin1.admin('GET', `/apps/${app.id}`)).body;
    const role = (c: string) => detail.roles.find((r: any) => r.code === c).id;
    expect((await admin1.admin('POST', `/users/${id}/roles`, { roleId: role('MAKER'), scope: 'OWN_BRANCH' })).body.message).toMatch(/Grant access/);
    await admin1.admin('PUT', `/users/${id}/apps/${app.id}`);
    await admin1.admin('POST', `/apps/${app.id}/sod`, { roleA: role('MAKER'), roleB: role('CHECKER') });

    const ask = await admin1.admin('POST', `/users/${id}/roles`, { roleId: role('APPROVER'), scope: 'ALL', ...why });
    expect(ask.body.pending).toBe(true);
    expect((await admin1.admin('GET', `/users/${id}`)).body.roles).toEqual([]);
    expect((await admin1.admin('POST', `/requests/${ask.body.requestId}/decide`, { approve: true })).body.error).toBe('second_person');
    expect((await admin2.admin('POST', `/requests/${ask.body.requestId}/decide`, { approve: true })).status).toBe(204);
    expect((await admin1.admin('GET', `/users/${id}`)).body.roles.map((r: any) => r.role.code)).toEqual(['APPROVER']);

    expect((await admin1.admin('POST', `/users/${id}/roles`, { roleId: role('MAKER'), scope: 'OWN_BRANCH' })).body).toEqual({ pending: false });
    expect((await admin1.admin('POST', `/users/${id}/roles`, { roleId: role('CHECKER'), scope: 'OWN_BRANCH' })).body.error).toBe('sod_conflict');

    // the approval rule cannot be switched off to get around it
    const approver = detail.roles.find((r: any) => r.code === 'APPROVER');
    expect((await admin1.admin('PUT', `/apps/${app.id}/roles/${approver.id}`, { code: 'APPROVER', name: 'x', sensitive: false, permissionIds: [] })).status).toBe(400);

    // removing the system removes its roles for good
    await admin1.admin('DELETE', `/users/${id}/apps/${app.id}`);
    await admin1.admin('PUT', `/users/${id}/apps/${app.id}`);
    expect((await admin1.admin('GET', `/users/${id}`)).body.roles).toEqual([]);
    // used roles and systems are deactivated, unused ones deleted
    expect((await admin1.admin('DELETE', `/apps/${app.id}/roles/${role('MAKER')}`)).body).toEqual({ deleted: false });
    expect((await admin1.admin('DELETE', `/apps/${app.id}/roles/${role('VIEWER')}`)).body).toEqual({ deleted: true });
    expect((await admin1.admin('DELETE', `/apps/${app.id}`)).body).toEqual({ deleted: false });
  });
});

describe('password reset in Active Directory', () => {
  test('full path: request, approval, temporary password, change forced in Windows', async () => {
    const id = await known('reset1');
    const session = new Browser();
    await session.login('reset1', PASSWORD);
    const { requestId } = (await admin1.admin('POST', `/users/${id}/password-reset`, why)).body;
    const set = (b: Browser, password: string) => b.admin('POST', `/requests/${requestId}/set-password`, { password });
    expect((await set(admin1, 'Temp-Passw0rd!9')).body.error).toBe('not_approved');
    expect((await admin2.admin('POST', `/requests/${requestId}/decide`, { approve: true })).status).toBe(204);
    expect((await set(admin2, 'Temp-Passw0rd!9')).status).toBe(403); // only the requester completes it

    // AD's own policy decides, and a refusal changes nothing
    expect((await set(admin1, 'aaaaaaaa')).body.error).toBe('password_rejected');
    expect((await session.get('/api/portal/me')).status).toBe(200);
    expect(await adBind('reset1', PASSWORD)).toBe(true);

    expect((await set(admin1, 'Temp-Passw0rd!9')).body).toEqual({ changeForced: true });
    expect((await session.get('/api/portal/me')).status).toBe(401);
    expect(await adBind('reset1', PASSWORD)).not.toBe(true);
    expect((await new Browser().login('reset1', 'Temp-Passw0rd!9')).body.error).toBe('password_change_required');
    expect((await set(admin1, 'Temp-Passw0rd!8')).body.error).toBe('not_approved'); // used once

    // the same admin may not also remove the second factor
    await admin2.admin('POST', '/users/mfa', { userIds: [id], required: true });
    expect((await admin1.admin('POST', '/users/mfa', { userIds: [id], required: false })).body.failed).toHaveLength(1);
    expect((await admin2.admin('POST', '/users/mfa', { userIds: [id], required: false })).body.failed).toHaveLength(0);
    await setAdPassword('reset1', PASSWORD);
    // and the other way round
    expect((await admin2.admin('POST', `/users/${id}/password-reset`, why)).body.error).toBe('both_factors');
    const log = JSON.stringify((await admin1.admin('GET', '/audit?pageSize=200')).body);
    expect(log).toContain('PASSWORD_RESET');
    expect(log).not.toContain('Temp-Passw0rd');
  });
  test('is refused for administrators and for privileged AD accounts, nested groups included', async () => {
    const priv = await known('priv1');
    expect((await admin1.admin('POST', `/users/${priv}/password-reset`, why)).body.error).toBe('privileged_account');
    const adm = (await findUser(superAdmin, 'admin1')).id;
    expect((await superAdmin.admin('POST', `/users/${adm}/password-reset`, why)).body.error).toBe('admin_target');
    const top = (await findUser(superAdmin, 'superadmin2')).id;
    expect((await superAdmin.admin('POST', `/users/${top}/password-reset`, why)).body.error).toBe('local_account');
  });
});

test('a lost phone: reset MFA, then enrol again', async () => {
  const id = await known('checker');
  await admin1.admin('POST', '/users/mfa', { userIds: [id], required: true });
  const b = new Browser();
  await enroll(b, (await b.login('checker', PASSWORD)).body.token);
  expect((await admin1.admin('POST', `/users/${id}/mfa/reset`, why)).status).toBe(204);
  expect((await b.get('/api/portal/me')).status).toBe(401);
  const r = await b.login('checker', PASSWORD);
  expect(r.body.status).toBe('enroll');
  await admin1.admin('POST', '/users/mfa', { userIds: [id], required: false });
});

test('blocking ends sessions and stops sign-in without touching AD', async () => {
  const id = await known('checker');
  const b = new Browser();
  await b.login('checker', PASSWORD);
  expect((await admin1.admin('POST', `/users/${id}/block`, { blocked: true, ...why })).status).toBe(204);
  expect((await b.get('/api/portal/me')).status).toBe(401);
  expect((await b.login('checker', PASSWORD)).body.error).toBe('account_blocked');
  expect(await adBind('checker', PASSWORD)).toBe(true);
  await admin1.admin('POST', `/users/${id}/block`, { blocked: false, ...why });
  expect((await b.login('checker', PASSWORD)).status).toBe(200);
});

describe('branches', () => {
  test('rules of the branch list', async () => {
    expect((await admin1.admin('PUT', '/branches/010', { name: 'Region', parentCode: '011' })).body.message).toMatch(/under itself/);
    expect((await admin1.admin('PUT', '/branches/XXX', { name: 'x' })).status).toBe(400);
    expect((await admin1.admin('POST', '/branches', { code: '001', name: 'x' })).status).toBe(409);
    const r = await admin1.admin('POST', '/branches/import', { rows: [{ code: '020', name: 'Twenty' }, { code: '021', name: 'x', parentCode: '999' }] });
    expect(r.body).toMatchObject({ saved: 1, failed: [{ code: '021' }] });
  });
  test('switching to AD shows a preview first, keeps admin choices and lists exceptions', async () => {
    const jdoe = await known('jdoe');
    const nobranch = await known('nobranch');
    const checker = await known('checker');
    await admin1.admin('POST', `/users/${jdoe}/branch`, { code: '020' });
    await admin1.admin('POST', `/users/${checker}/branch`, { code: '001' });
    expect((await admin1.admin('PUT', '/branches/001', { name: 'Head office', status: 'INACTIVE' })).body.error).toBe('branch_in_use');

    const settings = { branchSource: 'AD', adBranchAttribute: 'physicalDeliveryOfficeName', accessTokenMinutes: 20, sessionIdleMinutes: 30, sessionAbsoluteMinutes: 600 };
    const preview = (await admin1.admin('POST', '/settings/branch-preview', settings)).body;
    expect(preview.rows.find((r: any) => r.username === 'jdoe')).toMatchObject({ from: '020', to: '001', matched: true });
    expect(preview.rows.find((r: any) => r.username === 'nobranch')).toMatchObject({ to: 'XXX', matched: false, adValue: 'Nowhere' });
    expect((await findUser(admin1, 'jdoe')).branch).toBe('020'); // a preview changes nothing

    expect((await admin1.admin('PUT', '/settings', settings)).status).toBe(200);
    expect((await findUser(admin1, 'jdoe')).branch).toBe('001');
    expect((await admin1.admin('POST', `/users/${jdoe}/branch`, { code: '010' })).body.error).toBe('branch_managed_by_ad');
    // AD has nothing usable for this user, so an admin sets the branch, and later sign-ins keep it
    expect((await admin1.admin('GET', '/users?filter=no_branch')).body.rows.map((r: any) => r.username)).toContain('nobranch');
    expect((await admin1.admin('POST', `/users/${nobranch}/branch`, { code: '010' })).status).toBe(204);
    await new Browser().login('nobranch', PASSWORD);
    expect((await findUser(admin1, 'nobranch')).branch).toBe('010');

    expect((await admin1.admin('PUT', '/settings', { ...settings, branchSource: 'LOCAL' })).status).toBe(200);
    expect((await findUser(admin1, 'jdoe')).branch).toBe('001');
    const history = (await admin1.admin('GET', `/users/${jdoe}`)).body.branchHistory.map((h: any) => h.branchCode);
    expect(history).toEqual(['001', '001', '020', 'XXX']);
  });
  test('settings that would sign active users out are refused', async () => {
    const s = { branchSource: 'LOCAL', adBranchAttribute: null, accessTokenMinutes: 30, sessionIdleMinutes: 30, sessionAbsoluteMinutes: 600 };
    expect((await admin1.admin('PUT', '/settings', s)).status).toBe(400);
  });
});

test('synchronisation imports everyone in scope', async () => {
  expect((await admin1.admin('POST', '/directory/sync')).status).toBe(202);
  let s: any;
  do {
    await new Promise((r) => setTimeout(r, 200));
    s = (await admin1.admin('GET', '/directory/status')).body;
  } while (!s.lastSync?.finishedAt);
  expect(s).toMatchObject({ reachable: true, lastSync: { failed: 0, seen: 14 } });
  expect(s.lastSync.error).toBeUndefined();
  expect((await admin1.admin('GET', '/users?filter=ad_disabled')).body.rows.map((r: any) => r.username).sort()).toEqual(['disabled1', 'expired1']);
  expect((await admin1.admin('GET', '/users?search=svc-')).body.total).toBe(0);
});

test('audit records cannot be changed or deleted, not even by the database owner', async () => {
  const db = new PrismaClient({ adapter: new PrismaMssql(`${SA_URL};database=${TEST_DB}`) });
  await expect(db.$executeRawUnsafe("UPDATE audit_log SET actor = 'x'")).rejects.toThrow(/append-only/);
  await expect(db.$executeRawUnsafe('DELETE FROM audit_log')).rejects.toThrow(/append-only/);
  await db.$disconnect();
});

test('reports', async () => {
  const r = await admin1.admin('GET', '/reports/access.csv');
  expect(r.headers.get('content-type')).toMatch(/text\/csv/);
  expect((await admin1.admin('GET', '/reports/audit.csv?result=FAILURE')).status).toBe(200);
  expect((await admin1.admin('GET', '/overview')).body.users).toBeGreaterThan(5);
});
