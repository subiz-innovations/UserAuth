import { Attribute, Change, Client } from 'ldapts';
import { readFileSync } from 'node:fs';
import { generateSync } from 'otplib';
import { BASE, SPARE, SUPER, testEnv } from './env.js';

export interface Res<T = any> {
  status: number;
  body: T;
  headers: Headers;
}
export class Browser {
  cookie = '';
  constructor(readonly base = BASE) {}
  async call<T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res<T>> {
    const r = await fetch(this.base + path, {
      method,
      headers: { 'x-requested-with': 'userauth', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(this.cookie ? { cookie: this.cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get('set-cookie');
    if (set) this.cookie = set.split(';')[0]!;
    const text = await r.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status: r.status, body: parsed as T, headers: r.headers };
  }
  get = (p: string) => this.call('GET', p);
  post = (p: string, b: unknown = {}) => this.call('POST', p, b);
  put = (p: string, b: unknown = {}) => this.call('PUT', p, b);
  del = (p: string) => this.call('DELETE', p);
  admin = (m: string, p: string, b?: unknown) => this.call(m, `/api/portal/admin${p}`, b);
  login = (username: string, password: string) => this.post('/api/portal/auth/login', { username, password });
}

/** Codes work once. Each call takes the next time step the server still accepts, so tests need not wait 30 seconds. */
export class Authenticator {
  last = 0;
  constructor(readonly secret: string) {}
  async code(): Promise<string> {
    const now = () => Math.floor(Date.now() / 30_000);
    let step = Math.max(this.last + 1, now() - 1);
    while (step > now() + 1) await new Promise((r) => setTimeout(r, 500));
    this.last = step;
    return generateSync({ secret: this.secret, epoch: step * 30 });
  }
}

export async function enroll(b: Browser, token: string): Promise<{ auth: Authenticator; recovery: string[] }> {
  const s = await b.post('/api/portal/auth/enroll/start', { token });
  if (s.status !== 200) throw new Error(JSON.stringify(s.body));
  const auth = new Authenticator(s.body.secret);
  const c = await b.post('/api/portal/auth/enroll/confirm', { token: s.body.token, code: await auth.code() });
  if (c.status !== 200) throw new Error(JSON.stringify(c.body));
  return { auth, recovery: c.body.recoveryCodes };
}

export async function setUpSuper(a: typeof SUPER | typeof SPARE) {
  const b = new Browser();
  const r = await b.login(a.username, a.initial);
  if (r.body.status !== 'password') throw new Error(`Expected a forced password change, got ${JSON.stringify(r.body)}`);
  const p = await b.post('/api/portal/auth/password', { token: r.body.token, newPassword: a.password });
  if (p.body.status !== 'enroll') throw new Error(`Expected MFA enrolment, got ${JSON.stringify(p.body)}`);
  await enroll(b, p.body.token);
  return b;
}

/** Browser sessions prepared by the global setup. */
export function prepared(name: 'super' | 'spare' | 'admin1' | 'admin2'): Browser {
  const b = new Browser();
  b.cookie = JSON.parse(process.env.TEST_COOKIES!)[name];
  return b;
}

export async function findUser(admin: Browser, username: string) {
  const r = await admin.admin('GET', `/users?search=${username}`);
  const u = r.body.rows.find((x: any) => x.username === username);
  if (!u) throw new Error(`No user ${username}`);
  return u as { id: string; username: string; mfa: string; branch: string; globalRoles: string[] };
}

export interface App {
  id: string;
  code: string;
  clientId: string;
  clientSecret: string;
  basic: string;
  redirect: string;
}
export async function createApp(admin: Browser, code: string, extra: object = {}): Promise<App> {
  const redirect = `https://${code}.example.test/sso`;
  const r = await admin.admin('POST', '/apps', { code, name: code, launchUrl: redirect, redirectUris: [redirect], profileFields: ['email', 'department'], ...extra });
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return { ...r.body, code, redirect, basic: `Basic ${Buffer.from(`${r.body.clientId}:${r.body.clientSecret}`).toString('base64')}` };
}
export const api = (app: App, method: string, path: string, body?: unknown, base = BASE) => new Browser(base).call(method, `/api/v1${path}`, body, { authorization: app.basic });
export const bearer = (token: string, path: string) => new Browser().call('GET', `/api/v1${path}`, undefined, { authorization: `Bearer ${token}` });
export const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1]!, 'base64url').toString());

/** Changes the test directory as its administrator, like a domain team would. */
export async function inAd<T>(fn: (c: Client) => Promise<T>, dn = 'CN=Administrator,CN=Users,DC=example,DC=test', password = 'Adm1n-Passw0rd!'): Promise<T> {
  const c = new Client({ url: 'ldaps://localhost:6361', tlsOptions: { ca: [readFileSync(testEnv.LDAP_CA_FILE!)] } });
  try {
    await c.bind(dn, password);
    return await fn(c);
  } finally {
    await c.unbind();
  }
}
export const adDn = (name: string) => `CN=${name[0]!.toUpperCase()}${name.slice(1)} Test,OU=Staff,DC=example,DC=test`;
export const setAd = (name: string, type: string, values: string[]) =>
  inAd((c) => c.modify(adDn(name), new Change({ operation: 'replace', modification: new Attribute({ type, values }) })));
export const adBind = (name: string, password: string) =>
  inAd(async () => true, adDn(name), password).catch((e: Error) => /data ([0-9a-f]+)/.exec(e.message)?.[1] ?? e.message);
export async function setAdPassword(name: string, password: string) {
  await inAd((c) =>
    c.modify(adDn(name), [
      new Change({ operation: 'replace', modification: new Attribute({ type: 'unicodePwd', values: [Buffer.from(`"${password}"`, 'utf16le')] as never }) }),
      new Change({ operation: 'replace', modification: new Attribute({ type: 'lockoutTime', values: ['0'] }) }),
    ]),
  );
}
