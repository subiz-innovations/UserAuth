import { PASSWORD, SECOND, SUPER } from './env.js';
import { adBind, Authenticator, Browser, enroll, findUser, prepared, setAd } from './helpers.js';

const admin = prepared('admin1');

describe('first sign-in', () => {
  test('creates the user with STAFF and branch XXX, and nothing else', async () => {
    const b = new Browser();
    const r = await b.login('checker', PASSWORD);
    expect(r.body).toEqual({ status: 'ok' });
    expect(r.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(r.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
    expect((await b.get('/api/portal/me')).body).toMatchObject({ username: 'checker', roles: ['STAFF'], isAdmin: false });
    expect((await b.get('/api/portal/apps')).body).toEqual([]);
    const p = (await b.get('/api/portal/profile')).body;
    expect(p).toMatchObject({ email: 'checker@example.test', department: 'Operations', title: 'Officer', branch: { code: 'XXX' } });
    expect(p.attributes.objectSid).toMatch(/^S-1-5-21-/);
  });
  test('nested groups are resolved', async () => {
    const b = new Browser();
    await b.login('jdoe', PASSWORD);
    const g = (await b.get('/api/portal/profile')).body.attributes.allGroups.map((x: string) => x.split(',')[0]);
    expect(g).toEqual(expect.arrayContaining(['CN=AppUsers', 'CN=AllStaff']));
  });
  test('a session works on the other instance', async () => {
    const b = new Browser();
    await b.login('checker', PASSWORD);
    const other = new Browser(SECOND);
    other.cookie = b.cookie;
    expect((await other.get('/api/portal/me')).status).toBe(200);
  });
});

describe('refusals', () => {
  test.each([['checker', 'wrong-password'], ['nosuchuser', 'x'], ['disabled1', PASSWORD], ['expired1', PASSWORD], ['checker', ''], ['*', 'x'], ['checker)(objectClass=*', PASSWORD], ['svc-userauth-read', 'Svc-Read-1234!']])('%s gets the same generic answer', async (u, p) => {
    const r = await new Browser().login(u, p);
    expect(r.status).toBe(401);
    expect(r.body).toEqual({ error: 'invalid_credentials', message: 'Incorrect username or password.' });
  });

  test('guessing stops before the domain would lock the account, whatever form the name takes', async () => {
    const answers = [];
    for (const u of ['rate1', 'EXAMPLE\\rate1', 'rate1@example.test', 'RATE1', ' rate1 ', 'rate1']) answers.push((await new Browser().login(u, 'wrong')).status);
    expect(answers).toEqual([401, 401, 401, 401, 429, 429]); // the domain locks at 5
    expect((await new Browser(SECOND).login('rate1', PASSWORD)).status).toBe(429); // also on the other instance
    expect(await adBind('rate1', PASSWORD)).toBe(true); // Windows sign-in still works
  });
  test('parallel guesses cannot pass the limit', async () => {
    const r = await Promise.all(Array.from({ length: 12 }, () => new Browser().login('approver', 'wrong')));
    expect(r.filter((x) => x.status === 401).length).toBeLessThanOrEqual(4);
    expect(await adBind('approver', PASSWORD)).toBe(true);
  });

  test('a password that must be changed is refused with a clear message, only for the right password', async () => {
    await setAd('temp1', 'pwdLastSet', ['0']);
    const ok = await new Browser().login('temp1', PASSWORD);
    expect(ok.status).toBe(403);
    expect(ok.body.error).toBe('password_change_required');
    expect(ok.body.message).toMatch(/Windows/);
    expect((await new Browser().login('temp1', 'wrong')).body.error).toBe('invalid_credentials');
    await setAd('temp1', 'userAccountControl', ['66048']); // "password never expires"
    expect((await new Browser().login('temp1', PASSWORD)).body.error).toBe('password_change_required');
    await setAd('temp1', 'userAccountControl', ['512']);
    await setAd('temp1', 'pwdLastSet', ['-1']);
    expect((await new Browser().login('temp1', PASSWORD)).status).toBe(200);
  });

  test('requests from another site are refused', async () => {
    const b = new Browser();
    expect((await b.call('POST', '/api/portal/auth/login', { username: 'checker', password: PASSWORD }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await b.call('POST', '/api/portal/auth/login', { username: 'checker', password: PASSWORD }, { 'x-requested-with': '' })).status).toBe(403);
  });
  test('admin pages refuse staff and strangers', async () => {
    expect((await new Browser().admin('GET', '/users')).status).toBe(401);
    const b = new Browser();
    await b.login('checker', PASSWORD);
    expect((await b.admin('GET', '/users')).status).toBe(403);
  });
});

describe('authenticator app', () => {
  let auth: Authenticator;
  let recovery: string[];
  test('turning MFA on ends current sessions and asks for enrolment', async () => {
    const before = new Browser();
    await before.login('mfa1', PASSWORD);
    const u = await findUser(admin, 'mfa1');
    expect((await admin.admin('POST', '/users/mfa', { userIds: [u.id], required: true })).body).toEqual({ changed: 1, failed: [] });
    expect((await before.get('/api/portal/me')).status).toBe(401);
    const b = new Browser();
    const r = await b.login('mfa1', PASSWORD);
    expect(r.body.status).toBe('enroll');
    expect(b.cookie).toBe('');
    ({ auth, recovery } = await enroll(b, r.body.token));
    expect(recovery).toHaveLength(10);
    expect((await b.get('/api/portal/me')).status).toBe(200);
  });
  test('the password alone is not enough, and a code works once', async () => {
    const b = new Browser();
    const r = await b.login('mfa1', PASSWORD);
    expect(r.body.status).toBe('mfa');
    const code = await auth.code();
    expect((await b.post('/api/portal/auth/mfa', { token: r.body.token, code })).body.status).toBe('ok');
    const again = await b.login('mfa1', PASSWORD);
    const reused = await b.post('/api/portal/auth/mfa', { token: again.body.token, code });
    expect(reused.status).toBe(401);
    expect(reused.body.error).toBe('invalid_mfa_code');
    // the token of a finished step is gone
    expect((await b.post('/api/portal/auth/mfa', { token: r.body.token, code: await auth.code() })).body.error).toBe('flow_expired');
  });
  test('a recovery code works once', async () => {
    const use = async () => {
      const b = new Browser();
      const r = await b.login('mfa1', PASSWORD);
      return b.post('/api/portal/auth/mfa', { token: r.body.token, code: recovery[0]!.toLowerCase() });
    };
    expect((await use()).body.status).toBe('ok');
    expect((await use()).status).toBe(401);
  });
  test('code guessing is limited', async () => {
    const b = new Browser();
    let token = (await b.login('mfa1', PASSWORD)).body.token;
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await b.post('/api/portal/auth/mfa', { token, code: '000000' });
      seen.push(r.body.error);
      token = r.body.mfa_token;
    }
    expect(seen).toEqual(['invalid_mfa_code', 'invalid_mfa_code', 'invalid_mfa_code', 'invalid_mfa_code', 'flow_expired']);
  });
});

test('the initial super admin password no longer works', async () => {
  expect((await new Browser().login(SUPER.username, SUPER.initial)).status).toBe(401);
  expect((await new Browser().login(SUPER.username, SUPER.password)).body.status).toBe('mfa');
});
