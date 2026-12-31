import { createLocalJWKSet, jwtVerify } from 'jose';
import { Redis } from 'ioredis';
import { BASE, PASSWORD, SECOND, testEnv } from './env.js';
import { api, App, Authenticator, bearer, Browser, claims, createApp, enroll, findUser, prepared, setAd } from './helpers.js';

const admin = prepared('admin1');
const admin2 = prepared('admin2');
let charge: App;
let edocs: App;
let maker: string;
const makerBrowser = new Browser();
const roleIds: Record<string, string> = {};

async function codeFrom(b: Browser, app: App) {
  const r = await b.post(`/api/portal/apps/${app.id}/launch`);
  return { status: r.status, url: r.body.url as string, code: r.body.url ? new URL(r.body.url).searchParams.get('code')! : '' };
}
const exchange = (app: App, code: string, base?: string) => api(app, 'POST', '/auth/exchange', { code }, base);
const start = async (app: App) => (await exchange(app, (await codeFrom(makerBrowser, app)).code)).body;
const refresh = (app: App, refresh_token: string, base?: string) => api(app, 'POST', '/auth/refresh', { refresh_token }, base);

beforeAll(async () => {
  await admin.admin('POST', '/branches', { code: '001', name: 'Head office' });
  await admin.admin('POST', '/branches', { code: '100', name: 'Region 100' });
  await admin.admin('POST', '/branches', { code: '101', name: 'Branch 101', parentCode: '100' });
  charge = await createApp(admin, 'charge');
  edocs = await createApp(admin, 'edocs');
  // the system registers its own actions; the admin builds roles from them
  await api(charge, 'PUT', '/app/permissions', { permissions: [{ code: 'charge.fee.create' }, { code: 'charge.fee.verify' }, { code: 'charge.fee.read' }] });
  const detail = (await admin.admin('GET', `/apps/${charge.id}`)).body;
  const perm = (c: string) => detail.permissions.find((p: any) => p.code === c).id;
  for (const [code, perms] of [['A', ['charge.fee.create']], ['B', ['charge.fee.verify', 'charge.fee.read']]] as const) {
    roleIds[code] = (await admin.admin('POST', `/apps/${charge.id}/roles`, { code, name: code, permissionIds: perms.map(perm) })).body.id;
  }
  await makerBrowser.login('maker', PASSWORD);
  maker = (await findUser(admin, 'maker')).id;
  await admin.admin('POST', `/users/${maker}/branch`, { code: '100' });
  await admin.admin('PUT', `/users/${maker}/apps/${charge.id}`);
  await admin.admin('POST', `/users/${maker}/roles`, { roleId: roleIds.A, scope: 'OWN_BRANCH' });
  await admin.admin('POST', `/users/${maker}/roles`, { roleId: roleIds.B, scope: 'BRANCH_AND_CHILDREN' });
});

describe('dashboard and launch', () => {
  test('shows only permitted systems, and one click signs the user in without a password', async () => {
    expect((await makerBrowser.get('/api/portal/apps')).body.map((a: any) => a.code)).toEqual(['charge']);
    const l = await codeFrom(makerBrowser, charge);
    expect(l.url.startsWith(`${charge.redirect}?code=`)).toBe(true);
    const t = (await exchange(charge, l.code, SECOND)).body;
    expect(t).toMatchObject({ token_type: 'Bearer', expires_in: 1200 });

    const { payload } = await jwtVerify(t.access_token, createLocalJWKSet((await new Browser().get('/.well-known/jwks.json')).body), { issuer: BASE, audience: 'charge' });
    expect(payload.exp! - payload.iat!).toBe(1200);
    expect(payload).toMatchObject({
      sub: maker, username: 'maker', email: 'maker@example.test', department: 'Operations', home_branch: '100', branches: ['100'], global_roles: ['STAFF'],
      modules: { charge: { roles: ['A', 'B'], permissions: ['charge.fee.create', 'charge.fee.read', 'charge.fee.verify'], scope: { A: 'OWN_BRANCH', B: 'BRANCH_AND_CHILDREN' } } },
    });
    expect(payload.title).toBeUndefined(); // not among the fields the admin chose
    expect(Object.keys(payload.modules as object)).toEqual(['charge']);
  });
  test('a code works once, only for its system, and only for a moment', async () => {
    const once = await codeFrom(makerBrowser, charge);
    const both = await Promise.all([exchange(charge, once.code), exchange(charge, once.code, SECOND)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);
    const foreign = await codeFrom(makerBrowser, charge);
    expect((await exchange(edocs, foreign.code)).body.error).toBe('invalid_code');
    expect((await exchange(charge, foreign.code)).status).toBe(401);

    const late = await codeFrom(makerBrowser, charge);
    const redis = new Redis(testEnv.REDIS_URL!);
    const keys = await redis.keys('userauth:launch:*');
    expect(keys).toHaveLength(1);
    const ttl = await redis.ttl(keys[0]!);
    expect(ttl).toBeGreaterThanOrEqual(30);
    expect(ttl).toBeLessThanOrEqual(60);
    await redis.pexpire(keys[0]!, 1);
    redis.disconnect();
    await new Promise((r) => setTimeout(r, 20));
    expect((await exchange(charge, late.code)).status).toBe(401);
  });
  test('a system without a grant stays closed', async () => {
    expect((await codeFrom(makerBrowser, edocs)).status).toBe(403);
  });
  test('opening a system directly returns the user with a code and the state', async () => {
    const r = await makerBrowser.post('/api/portal/sso', { clientId: charge.clientId, redirectUri: charge.redirect, state: 'abc' });
    const u = new URL(r.body.url);
    expect(u.searchParams.get('state')).toBe('abc');
    expect((await exchange(charge, u.searchParams.get('code')!)).status).toBe(200);
    expect((await makerBrowser.post('/api/portal/sso', { clientId: charge.clientId, redirectUri: 'https://evil.example/', state: 'x' })).body.error).toBe('invalid_redirect_uri');
  });
});

describe('refresh', () => {
  test('gives current roles, and reuse ends the chain', async () => {
    const t = await start(charge);
    await admin.admin('DELETE', `/users/${maker}/roles/${roleIds.B}`);
    const r = await refresh(charge, t.refresh_token, SECOND);
    expect(claims(r.body.access_token).modules.charge.roles).toEqual(['A']);
    await admin.admin('POST', `/users/${maker}/roles`, { roleId: roleIds.B, scope: 'BRANCH_AND_CHILDREN' });
    expect((await refresh(charge, t.refresh_token)).body.error).toBe('invalid_grant');
    expect((await refresh(charge, r.body.refresh_token)).status).toBe(401);
  });
  test('parallel use of one token succeeds at most once', async () => {
    const t = await start(charge);
    const r = await Promise.all(Array.from({ length: 6 }, (_, i) => refresh(charge, t.refresh_token, i % 2 ? SECOND : BASE)));
    expect(r.filter((x) => x.status === 200).length).toBeLessThanOrEqual(1);
    expect(r.filter((x) => x.status === 401).length).toBeGreaterThanOrEqual(5);
  });
  test('works only for the system it was issued to', async () => {
    const t = await start(charge);
    expect((await refresh(edocs, t.refresh_token)).status).toBe(401);
    expect((await refresh(charge, t.refresh_token)).status).toBe(200);
  });
  test('removing the system stops it', async () => {
    const id = (await admin.admin('GET', `/users/${maker}`)).body.profile.id;
    const t0 = await start(charge);
    await admin.admin('DELETE', `/users/${id}/apps/${charge.id}`);
    expect((await refresh(charge, t0.refresh_token)).status).toBe(401);
    await admin.admin('PUT', `/users/${id}/apps/${charge.id}`);
    await admin.admin('POST', `/users/${id}/roles`, { roleId: roleIds.A, scope: 'OWN_BRANCH' });
    await admin.admin('POST', `/users/${id}/roles`, { roleId: roleIds.B, scope: 'BRANCH_AND_CHILDREN' });
  });
});

describe('authentication API', () => {
  const login = (app: App, username: string, password = PASSWORD) => api(app, 'POST', '/auth/login', { username, password });
  test('returns a verifiable token, and refuses unregistered systems', async () => {
    const r = await login(charge, 'maker');
    expect(r.body.status).toBe('ok');
    expect(claims(r.body.access_token)).toMatchObject({ aud: 'charge', username: 'maker', amr: ['pwd'] });
    expect((await login({ ...charge, basic: `Basic ${Buffer.from(`${charge.clientId}:wrong`).toString('base64')}` }, 'maker')).body.error).toBe('invalid_client');
    expect((await new Browser().call('POST', '/api/v1/auth/login', { username: 'maker', password: PASSWORD })).status).toBe(401);
  });
  test('gives nothing to a user without the system, and one answer for bad credentials', async () => {
    const no = await login(edocs, 'maker');
    expect(no.status).toBe(403);
    expect(no.body.access_token).toBeUndefined();
    expect((await login(charge, 'maker', 'wrong')).body).toEqual((await login(charge, 'nosuch', 'wrong')).body);
  });
  test('with MFA the password alone gives no token', async () => {
    await new Browser().login('approver', PASSWORD).catch(() => {});
    const u = await findUser(admin, 'maker');
    await admin.admin('POST', '/users/mfa', { userIds: [u.id], required: true });
    expect((await login(charge, 'maker')).body.error).toBe('mfa_enrollment_required');
    const b = new Browser();
    const { auth } = await enroll(b, (await b.login('maker', PASSWORD)).body.token);
    const r = await login(charge, 'maker');
    expect(r.body).toMatchObject({ mfa_required: true });
    expect(r.body.access_token).toBeUndefined();
    const code = await (auth as Authenticator).code();
    expect((await api(edocs, 'POST', '/auth/mfa/verify', { mfa_token: r.body.mfa_token, code })).status).toBe(401); // another system cannot finish it
    const again = await login(charge, 'maker');
    const ok = await api(charge, 'POST', '/auth/mfa/verify', { mfa_token: again.body.mfa_token, code });
    expect(claims(ok.body.access_token).amr).toEqual(['pwd', 'otp']);
    expect((await api(charge, 'POST', '/auth/mfa/verify', { mfa_token: again.body.mfa_token, code })).status).toBe(401);
    await admin.admin('POST', '/users/mfa', { userIds: [u.id], required: false });
    await makerBrowser.login('maker', PASSWORD);
  });
});

describe('live check, /me and one session for all systems', () => {
  const check = (app: App, access_token: string, body: object = {}) => api(app, 'POST', '/auth/check', { access_token, ...body }).then((r) => r.body);

  test('branch scope is enforced', async () => {
    const { access_token } = await start(charge);
    expect(await check(charge, access_token, { permission: 'charge.fee.create', branch: '100' })).toMatchObject({ allowed: true });
    expect(await check(charge, access_token, { permission: 'charge.fee.create', branch: '101' })).toMatchObject({ allowed: false }); // own branch only
    expect(await check(charge, access_token, { permission: 'charge.fee.verify', branch: '101' })).toMatchObject({ allowed: true }); // branch and children
    expect(await check(charge, access_token, { permission: 'charge.fee.verify', branch: '001' })).toMatchObject({ allowed: false });
    expect(await check(charge, access_token, { permission: 'charge.nothing' })).toMatchObject({ allowed: false });
    expect(await check(edocs, access_token)).toMatchObject({ active: false }); // a charge token does not work on edocs
  });
  test('a change counts at once, before the token expires', async () => {
    const { access_token } = await start(charge);
    await admin.admin('DELETE', `/users/${maker}/roles/${roleIds.B}`);
    expect(claims(access_token).modules.charge.permissions).toContain('charge.fee.verify');
    expect(await check(charge, access_token, { permission: 'charge.fee.verify', branch: '100' })).toMatchObject({ allowed: false, reason: 'permission_denied' });
    await admin.admin('POST', `/users/${maker}/roles`, { roleId: roleIds.B, scope: 'ALL' });
    expect(await check(charge, access_token, { permission: 'charge.fee.verify', branch: '001' })).toMatchObject({ allowed: true });
  });
  test('branch XXX sees no branch data, whatever the role', async () => {
    await admin.admin('POST', `/users/${maker}/branch`, { code: 'XXX' });
    const { access_token } = await start(charge);
    expect(claims(access_token)).toMatchObject({ home_branch: 'XXX', branches: [] });
    for (const branch of ['001', '100', 'XXX']) expect(await check(charge, access_token, { permission: 'charge.fee.verify', branch })).toMatchObject({ allowed: false });
    await admin.admin('POST', `/users/${maker}/branch`, { code: '100' });
  });
  test('/me returns only what the admin chose for the system', async () => {
    const { access_token } = await start(charge);
    const me = (await bearer(access_token, '/me')).body;
    expect(Object.keys(me).sort()).toEqual(['department', 'email', 'home_branch', 'name', 'sub', 'username']);
    const app = (await admin.admin('GET', `/apps/${charge.id}`)).body;
    await admin.admin('PUT', `/apps/${charge.id}`, { name: app.name, launchUrl: app.launchUrl, redirectUris: app.redirectUris, profileFields: ['title', 'ad:telephoneNumber'] });
    const now = (await bearer(access_token, '/me')).body;
    expect(now).toMatchObject({ title: 'Officer', attributes: { telephoneNumber: '1234' } });
    expect(now.email).toBeUndefined();
    expect((await bearer(access_token, '/me/permissions')).body.modules.charge.roles).toContain('A');
    expect((await bearer(access_token.slice(0, -3) + 'abc', '/me')).status).toBe(401);
  });
  test('signing out in one system ends all of them', async () => {
    await admin.admin('PUT', `/users/${maker}/apps/${edocs.id}`);
    const b = new Browser();
    await b.login('maker', PASSWORD);
    const c = (await exchange(charge, (await codeFrom(b, charge)).code)).body;
    const e = (await exchange(edocs, (await codeFrom(b, edocs)).code)).body;
    const unused = await codeFrom(b, charge);
    expect((await api(charge, 'POST', '/auth/logout', { refresh_token: c.refresh_token })).status).toBe(204);
    expect((await refresh(edocs, e.refresh_token)).status).toBe(401);
    expect(await check(edocs, e.access_token)).toMatchObject({ active: false });
    expect((await b.get('/api/portal/me')).status).toBe(401);
    expect((await exchange(charge, unused.code)).status).toBe(401);
  });
  test('a system sees only its own users', async () => {
    const r = (await api(charge, 'GET', '/users')).body;
    expect(r.users.map((u: any) => u.username)).toEqual(['maker']);
    expect((await api(charge, 'GET', `/users/${maker}/branches`)).body.current).toBe('100');
    const stranger = (await findUser(admin, 'admin2')).id;
    expect((await api(charge, 'GET', `/users/${stranger}/branches`)).status).toBe(404);
    expect((await api(charge, 'GET', '/branches')).body.map((x: any) => x.code)).not.toContain('XXX');
  });
  test('an account disabled in AD gets no new token, at the next refresh or live check', async () => {
    const t = await start(charge);
    await new Promise((r) => setTimeout(r, 5_100)); // the live check remembers AD's answer for 5 seconds
    await setAd('maker', 'userAccountControl', ['514']);
    expect(await check(charge, t.access_token)).toMatchObject({ active: false });
    expect((await refresh(charge, t.refresh_token)).status).toBe(401);
    expect((await new Browser().login('maker', PASSWORD)).status).toBe(401);
    await setAd('maker', 'userAccountControl', ['512']);
    expect((await new Browser().login('maker', PASSWORD)).status).toBe(200);
  });
  test('a leaked client secret can be replaced', async () => {
    const r = (await admin2.admin('POST', `/apps/${edocs.id}/secret`)).body;
    expect((await api(edocs, 'GET', '/app')).status).toBe(401);
    expect((await api({ ...edocs, basic: `Basic ${Buffer.from(`${r.clientId}:${r.clientSecret}`).toString('base64')}` }, 'GET', '/app')).body.code).toBe('edocs');
  });
});
