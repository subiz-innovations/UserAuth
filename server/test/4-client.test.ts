import { type ChildProcess, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { UserAuth, UserAuthError } from '@userauth/client';
import { BASE, PASSWORD } from './env.js';
import { api, App, Browser, createApp, findUser, prepared } from './helpers.js';

// The library and the example system against the real server.
const admin = prepared('admin1');
const DEMO = 'http://localhost:4055';
let app: App;
let demoApp: App;
let lib: UserAuth;
let user: string;
const portal = new Browser();
let demo: ChildProcess;

const role = async (a: App, code: string, permissions: string[], scope: string) => {
  const saved = await api(a, 'PUT', '/app/permissions', { permissions: permissions.map((c) => ({ code: c })) });
  if (saved.status !== 200) throw new Error(JSON.stringify(saved.body));
  const all = (await admin.admin('GET', `/apps/${a.id}`)).body.permissions;
  const id = (await admin.admin('POST', `/apps/${a.id}/roles`, { code, name: code, permissionIds: permissions.map((c) => all.find((p: any) => p.code === c).id) })).body.id;
  const r = await admin.admin('POST', `/users/${user}/roles`, { roleId: id, scope });
  if (r.status >= 300) throw new Error(JSON.stringify(r.body));
};
/** What the portal page /sso does for the browser. */
const viaPortal = async (signInUrl: string) => {
  const q = new URL(signInUrl).searchParams;
  const r = await portal.post('/api/portal/sso', { clientId: q.get('client_id'), redirectUri: q.get('redirect_uri'), state: q.get('state') });
  return new URL(r.body.url);
};
const signIn = async () => {
  const { url, state } = lib.signInUrl();
  const back = await viaPortal(url);
  const r = await lib.callback({ code: back.searchParams.get('code'), state: back.searchParams.get('state') }, state);
  if (!('tokens' in r)) throw new Error('expected tokens');
  return r;
};
const code = async (p: Promise<unknown>) => p.then(() => 'no error', (e: UserAuthError) => `${e.status} ${e.code}`);

beforeAll(async () => {
  for (const b of [{ code: '100', name: 'Region 100' }, { code: '200', name: 'Region 200' }, { code: '201', name: 'Branch 201', parentCode: '200' }, { code: '300', name: 'Branch 300' }]) await admin.admin('POST', '/branches', b);
  await portal.login('checker', PASSWORD);
  user = (await findUser(admin, 'checker')).id;
  await admin.admin('POST', `/users/${user}/branch`, { code: '200' });

  app = await createApp(admin, 'libtest');
  await admin.admin('PUT', `/users/${user}/apps/${app.id}`);
  await role(app, 'R1', ['libtest.own'], 'OWN_BRANCH');
  await role(app, 'R2', ['libtest.below'], 'BRANCH_AND_CHILDREN');
  await role(app, 'R3', ['libtest.all'], 'ALL');
  lib = new UserAuth({ baseUrl: BASE, appCode: 'libtest', clientId: app.clientId, clientSecret: app.clientSecret, redirectUri: app.redirect });
});
afterAll(() => void demo?.kill());

describe('client library', () => {
  test('signs in only when the state belongs to this browser', async () => {
    const { claims } = await signIn();
    expect(claims).toMatchObject({ username: 'checker', home_branch: '200', aud: 'libtest' });

    const { url } = lib.signInUrl();
    const back = await viaPortal(url);
    const q = { code: back.searchParams.get('code'), state: back.searchParams.get('state') };
    expect(await lib.callback(q, 'the-state-of-another-browser')).toHaveProperty('signIn.url');
    expect(await lib.callback({ code: q.code }, undefined)).toHaveProperty('signIn.url'); // a click on the dashboard
    expect(await code(lib.callback(q, undefined))).toBe('400 state_missing'); // no cookies: stop, do not go round
  });
  test('rejects tokens that are changed, or meant for another system', async () => {
    const { tokens } = await signIn();
    const [h, , s] = tokens.access_token.split('.');
    const forged = `${h}.${Buffer.from(JSON.stringify({ ...(await lib.verify(tokens.access_token)), username: 'admin1' })).toString('base64url')}.${s}`;
    expect(await code(lib.verify(forged))).toBe('401 invalid_token');
    expect(await code(lib.verify('nonsense'))).toBe('401 invalid_token');
    const other = new UserAuth({ baseUrl: BASE, appCode: 'edocs', clientId: 'x', clientSecret: 'x', redirectUri: 'https://x' });
    expect(await code(other.verify(tokens.access_token))).toBe('401 invalid_token');
  });
  test('applies branch scopes exactly as the live check does', async () => {
    const { tokens, claims } = await signIn();
    expect(await lib.branchesFor(claims, 'libtest.own')).toEqual(['200']);
    expect(await lib.branchesFor(claims, 'libtest.below')).toEqual(['200', '201']);
    expect(await lib.branchesFor(claims, 'libtest.all')).toBe('ALL');
    expect(await lib.branchesFor(claims, 'libtest.none')).toEqual([]);
    expect(await lib.branchesFor(claims, 'constructor')).toEqual([]);
    for (const p of ['libtest.own', 'libtest.below', 'libtest.all', 'libtest.none'])
      for (const b of [undefined, '200', '201', '300', 'XXX']) {
        const live = await lib.check(tokens.access_token, p, b);
        expect([p, b, await lib.can(claims, p, b)]).toEqual([p, b, live.allowed]);
      }
  });
  test('twenty parallel requests refresh once', async () => {
    const { tokens } = await signIn();
    const all = await Promise.all(Array.from({ length: 20 }, () => lib.refresh(tokens.refresh_token)));
    expect(new Set(all.map((t) => t.refresh_token)).size).toBe(1);
    expect((await lib.refresh(all[0]!.refresh_token)).access_token).toBeTruthy(); // the chain is still alive
  });
  test('says clearly when to sign in again, and when userauth is down', async () => {
    const { tokens } = await signIn();
    await lib.requireNow(tokens.access_token, 'libtest.own', '200');
    expect(await code(lib.requireNow(tokens.access_token, 'libtest.own', '300'))).toBe('403 permission_denied');
    await lib.logout(tokens.refresh_token);
    expect(await code(lib.requireNow(tokens.access_token, 'libtest.own', '200'))).toBe('401 session_ended');
    expect(await lib.refresh(tokens.refresh_token).catch((e: UserAuthError) => e.signInAgain)).toBe(true);
    const down = new UserAuth({ baseUrl: 'http://localhost:1', appCode: 'libtest', clientId: 'x', clientSecret: 'x', redirectUri: 'https://x' });
    expect(await code(down.requireNow('t', 'libtest.own'))).toBe('503 unavailable');
    expect(await code(down.verify(tokens.access_token))).toBe('503 unavailable');
    await portal.login('checker', PASSWORD); // logout ended the portal session too
  });
});

test('the example system: sign in, see your branches, approve with a live check', async () => {
  demoApp = await createApp(admin, 'charge-x', { launchUrl: `${DEMO}/sso`, redirectUris: [`${DEMO}/sso`] });
  demo = spawn(process.execPath, [fileURLToPath(new URL('../../../examples/charge-demo/server.js', import.meta.url))], {
    env: { PATH: process.env.PATH, USERAUTH_URL: BASE, APP_CODE: 'charge-x', PORT: '4055', CLIENT_ID: demoApp.clientId, CLIENT_SECRET: demoApp.clientSecret },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => demo.stdout!.once('data', r));
  await admin.admin('PUT', `/users/${user}/apps/${demoApp.id}`);
  await role(demoApp, 'APPROVE', ['charge-x.fee.read', 'charge-x.fee.approve'], 'BRANCH_AND_CHILDREN');
  await admin.admin('POST', '/branches', { code: '101', name: 'Branch 101', parentCode: '100' });
  await admin.admin('POST', `/users/${user}/branch`, { code: '101' });

  const jar = new Map<string, string>();
  const go = async (path: string, init: RequestInit = {}) => {
    const r = await fetch(path.startsWith('http') ? path : DEMO + path, { redirect: 'manual', ...init, headers: { ...init.headers, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    for (const c of r.headers.getSetCookie()) jar.set(c.split('=')[0]!, c.split(';')[0]!.split('=')[1]!);
    return r;
  };
  const first = await go('/');
  expect(first.headers.get('location')).toContain(`${BASE}/sso?client_id=`);
  const back = await viaPortal(first.headers.get('location')!);
  expect((await go(back.href)).headers.get('location')).toBe('/');
  const list = await (await go('/')).text();
  expect(list).toContain('Fee 2, branch 101');
  expect(list).not.toContain('Fee 1');

  const approve = (origin = DEMO) => go('/fees/2/approve', { method: 'POST', headers: { origin } });
  expect((await approve('https://evil.example')).status).toBe(403);
  // the token still says yes, but the administrator has just moved the user
  await admin.admin('POST', `/users/${user}/branch`, { code: '300' });
  expect((await approve()).status).toBe(403);
  await admin.admin('POST', `/users/${user}/branch`, { code: '101' });
  expect((await approve()).status).toBe(303);
  expect(await (await go('/')).text()).toContain('approved by checker');
});
