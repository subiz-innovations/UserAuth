/**
 * A pretend userauth server, Active Directory and business system, all in memory.
 * It follows the rules of the real server closely enough to walk through every process. It proves nothing about security:
 * the tests in server/ do that, against the real thing.
 */
export const PASSWORD = 'Demo-Pass-1';
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const now = () => Date.now();
const iso = (t = now()) => new Date(t).toISOString();
let seq = 1;
const uid = () => `00000000-0000-4000-8000-${String(seq++).padStart(12, '0')}`;
const token = (n = 24) => Array.from({ length: n }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 55)]).join('');

export type Scope = 'OWN_BRANCH' | 'BRANCH_AND_CHILDREN' | 'ALL';
const SCOPE_TEXT: Record<string, string> = { OWN_BRANCH: 'their own branch', BRANCH_AND_CHILDREN: 'their branch and those below it', ALL: 'all branches' };
interface User {
  id: string; username: string; displayName: string; authType: 'AD' | 'LOCAL'; department: string | null; title: string | null; office: string | null; adDisabled: boolean; mustChange: boolean; status: 'ACTIVE' | 'BLOCKED';
  password: string; global: string[]; mfaRequired: boolean; secret: string | null; enrolledAt: string | null; lastLoginAt: string | null; failures: number; notices: { id: string; message: string; createdAt: string }[];
  branches: { id: string; branchCode: string; source: string; validFrom: string; validTo: string | null; assignedBy: string | null; reason: string | null }[];
  apps: { appId: string; grantedBy: string }[]; roles: { id: string; roleId: string; scope: Scope; validFrom: string | null; validTo: string | null; grantedBy: string }[];
}
interface Role { id: string; code: string; name: string; description: string | null; sensitive: boolean; status: string; permissionIds: string[] }
interface App { id: string; code: string; name: string; icon: string | null; launchUrl: string; redirectUris: string[]; profileFields: string[]; receiveAllModules: boolean; approvalLevels: number; displayOrder: number; status: string; clientId: string; roles: Role[]; permissions: { id: string; code: string; description: string | null; status: string }[]; sodRules: { id: string; roleA: string; roleB: string }[] }
interface Session { id: string; userId: string; amr: string; createdAt: string; lastActivityAt: string; expiresAt: string; ended: boolean }
interface Request { id: string; type: string; summary: string; reason: string; status: string; requestedBy: string; requester: string; createdAt: string; expiresAt: string; decider: string | null; decidedAt: string | null; decisionNote: string | null; targetUserId: string; payload: any }
export interface Fee { id: number; branch: string; customer: string; amount: number; byId: string; by: string; approvedBy: string | null }
export interface Claims { sub: string; username: string; name: string; home_branch: string; branches: string[]; permissions: string[]; permission_scope: Record<string, Scope>; roles: string[]; fields: Record<string, string>; iat: number }
/** One person's computer. */
export interface Desk { person: string; cookie: string | null; path: string; view: 'portal' | 'charge'; charge: { sessionId: string; claims: Claims } | null; notice: string | null; run: number }
export interface Trail { id: number; from: string; to: string; text: string; bad?: boolean }

class Refused extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly extra: object = {}) { super(message); }
}
const bad = (m: string) => new Refused(400, 'invalid_request', m);
const forbidden = (m: string) => new Refused(403, 'forbidden', m);
const conflict = (m: string) => new Refused(409, 'conflict', m);
const missing = (what: string) => new Refused(404, 'not_found', `${what} was not found.`);

const CHARGE_URL = 'https://charge.company.example/sso';

/** Yesterday, so that the audit log and the reports are not empty. */
function history(users: User[], charge: App) {
  const rows: [number, string, string, string, boolean, object | null][] = [
    [18, 'sita', 'LOGIN', 'sita', true, { via: 'portal' }], [18.2, 'sita', 'APPLICATION_OPENED', 'charge', true, null], [19, 'kiran', 'LOGIN', 'kiran', false, { reason: 'password change required' }], [20, 'ramesh', 'LOGIN', 'ramesh', false, { reason: 'invalid credentials' }],
    [20.1, 'ramesh', 'LOGIN', 'ramesh', true, { via: 'portal' }], [21, 'anita', 'LOGIN', 'anita', true, { via: 'portal', verified_with: 'pwd otp' }], [22, 'anita', 'ROLE_ASSIGNED', 'ramesh', true, { role: 'charge:VIEWER', scope: 'BRANCH_AND_CHILDREN' }], [22.1, 'anita', 'APPLICATION_GRANTED', 'ramesh', true, { application: 'charge' }], [23, 'system', 'USER_DISABLED_BY_AD', 'puja', true, null], [23.1, 'system', 'DIRECTORY_SYNC', '', true, { seen: 8 }],
  ];
  return rows.map(([h, actor, action, target, ok, detail], i): any => ({ id: `h${i}`, time: iso(now() - h * HOUR), actor, action, targetId: users.find((u) => u.username === target)?.id ?? (target === 'charge' ? charge.id : null), target: target || null, ip: actor === 'system' ? null : '10.1.4.21', result: ok ? 'SUCCESS' : 'FAILURE', detail }));
}

function seed() {
  const branches = [['XXX', 'No branch', null], ['001', 'Head office', null], ['100', 'Western region', null], ['101', 'Lakeside branch', '100'], ['102', 'Hilltop branch', '100'], ['200', 'Eastern region', null], ['201', 'Market branch', '200']]
    .map(([code, name, parentCode]) => ({ code: code!, name: name!, parentCode: parentCode as string | null, adValue: null as string | null, status: 'ACTIVE' }));
  const app = (code: string, name: string, order: number, perms: [string, string][], give: Record<string, string[]>): App => {
    const permissions = perms.map(([c, d]) => ({ id: uid(), code: `${code}.${c}`, description: d, status: 'ACTIVE' }));
    const T: [string, string, string, boolean][] = [['MAKER', 'Maker', 'Create and edit requests, submit. Cannot check or approve own request.', false], ['CHECKER', 'Checker', 'Verify, return or reject. Cannot edit the data or check own entry.', false], ['APPROVER', 'Approver', 'Give final approval or reject. Cannot approve a request they made or checked.', true], ['VIEWER', 'Viewer', 'Read and report. Cannot change anything.', false], ['APP_ADMIN', 'Application admin', 'Configure the application. Does not approve business transactions by default.', false]];
    const roles = T.map(([c, n, d, s]) => ({ id: uid(), code: c, name: n, description: d, sensitive: s, status: 'ACTIVE', permissionIds: permissions.filter((p) => give[c]?.some((g) => p.code === `${code}.${g}`)).map((p) => p.id) }));
    const url = `https://${code}.company.example/sso`;
    return { id: uid(), code, name, icon: null, launchUrl: url, redirectUris: [url], profileFields: ['email', 'department'], receiveAllModules: false, approvalLevels: 3, displayOrder: order, status: 'ACTIVE', clientId: `${code}-${token(8).toLowerCase()}`, roles, permissions, sodRules: [{ id: uid(), roleA: roles[0]!.id, roleB: roles[2]!.id }] };
  };
  const charge = app('charge', 'Charge', 1, [['fee.read', 'See fees'], ['fee.create', 'Enter a fee'], ['fee.approve', 'Approve a fee']], { MAKER: ['fee.read', 'fee.create'], CHECKER: ['fee.read'], APPROVER: ['fee.read', 'fee.approve'], VIEWER: ['fee.read'] });
  const edocs = app('edocs', 'edocs', 2, [['file.read', 'Open documents'], ['file.upload', 'Add documents']], { MAKER: ['file.read', 'file.upload'], VIEWER: ['file.read'] });
  const role = (a: App, code: string) => a.roles.find((r) => r.code === code)!.id;
  const person = (username: string, displayName: string, department: string, title: string, office: string | null, o: Partial<User> = {}): User => {
    const code = branches.some((b) => b.code === office) ? office! : 'XXX';
    return { id: uid(), username, displayName, authType: 'AD', department, title, office, adDisabled: false, mustChange: false, status: 'ACTIVE', password: PASSWORD, global: ['STAFF'], mfaRequired: false, secret: null, enrolledAt: null, lastLoginAt: iso(now() - 20 * HOUR), failures: 0, notices: [],
      branches: [{ id: uid(), branchCode: code, source: code === 'XXX' ? 'DEFAULT' : 'AD', validFrom: iso(now() - 90 * DAY), validTo: null, assignedBy: null, reason: null }], apps: [], roles: [], ...o };
  };
  const admin = { global: ['STAFF', 'ADMIN'], mfaRequired: true, enrolledAt: iso(now() - 80 * DAY) };
  const has = (a: App, code: string | null, scope: Scope = 'OWN_BRANCH') => ({ apps: [{ appId: a.id, grantedBy: 'anita' }], roles: code ? [{ id: uid(), roleId: role(a, code), scope, validFrom: null, validTo: null, grantedBy: 'anita' }] : [] });
  const local = (username: string, displayName: string) => person(username, displayName, '', '', null, { authType: 'LOCAL', department: null, title: null, global: ['SUPER_ADMIN'], mfaRequired: true, secret: token(16).toUpperCase(), enrolledAt: iso(now() - 90 * DAY) });
  const users = [
    person('anita', 'Anita Karki', 'Information technology', 'System administrator', '001', { ...admin, secret: token(16).toUpperCase() }),
    person('bikash', 'Bikash Lama', 'Information technology', 'Security officer', '001', { ...admin, secret: token(16).toUpperCase() }),
    person('sita', 'Sita Sharma', 'Operations', 'Officer', '101', has(charge, 'MAKER')),
    person('gita', 'Gita Rai', 'Operations', 'Branch manager', '101', has(charge, null)),
    person('nabin', 'Nabin Gurung', 'Operations', 'Trainee', null, { lastLoginAt: null }),
    person('kiran', 'Kiran Thapa', 'Finance', 'Accountant', '201', { ...has(charge, 'VIEWER'), mustChange: true, lastLoginAt: iso(now() - 40 * DAY) }),
    person('puja', 'Puja Shrestha', 'Finance', 'Officer', '001', { ...has(edocs, 'VIEWER'), adDisabled: true, lastLoginAt: iso(now() - 12 * DAY) }),
    person('ramesh', 'Ramesh Adhikari', 'Credit', 'Senior officer', '100', has(charge, 'VIEWER', 'BRANCH_AND_CHILDREN')),
    local('superadmin', 'Super admin'), local('superadmin2', 'Super admin (sealed spare)'),
  ];
  const s = users[2]!;
  const fees: Fee[] = [
    { id: 1, branch: '101', customer: 'Lakeside Traders', amount: 12_500, byId: s.id, by: 'sita', approvedBy: null },
    { id: 2, branch: '101', customer: 'Blue Hill Hotel', amount: 8_200, byId: s.id, by: 'sita', approvedBy: null },
    { id: 3, branch: '102', customer: 'Hilltop Motors', amount: 4_750, byId: 'x', by: 'dipak', approvedBy: null },
    { id: 4, branch: '201', customer: 'Market Fresh', amount: 21_000, byId: 'x', by: 'mina', approvedBy: null },
  ];
  return { branches, apps: [charge, edocs], users, sessions: [] as Session[], requests: [] as Request[], audit: history(users, charge), fees, codes: new Map<string, { appId: string; sessionId: string }>(), flows: new Map<string, { userId: string; step: string }>(),
    settings: { branchSource: 'AD', adBranchAttribute: 'physicalDeliveryOfficeName' as string | null, accessTokenMinutes: 20, sessionIdleMinutes: 30, sessionAbsoluteMinutes: 600, updatedBy: null as string | null, updatedAt: iso(now() - 30 * DAY) },
    sync: { startedAt: iso(now() - 12 * MIN), finishedAt: iso(now() - 12 * MIN + 2000), running: false, seen: 8, created: 0, disabled: 0, failed: 0 } };
}

class World {
  db = seed();
  desks = new Map<string, Desk>();
  at = 'sita';
  trail: Trail[] = [];
  done = new Set<string>();
  version = 0;
  private n = 1;
  private listeners = new Set<() => void>();
  subscribe = (f: () => void) => { this.listeners.add(f); return () => void this.listeners.delete(f); };
  changed() { this.version++; for (const f of this.listeners) f(); }

  get desk() { return this.deskOf(this.at); }
  deskOf(person: string): Desk {
    let d = this.desks.get(person);
    if (!d) this.desks.set(person, (d = { person, cookie: null, path: '/login', view: 'portal', charge: null, notice: null, run: 0 }));
    return d;
  }
  user(username: string) { return this.db.users.find((u) => u.username === username)!; }
  get charge() { return this.db.apps[0]!; }

  // ---- the walkthroughs drive the world with these ----

  reset(prepare?: () => void) {
    this.db = seed(); this.desks.clear(); this.trail = []; this.done.clear(); this.at = 'sita';
    prepare?.();
    this.trail = []; this.done.clear();
    this.changed();
  }
  sitAt(person: string) { this.at = person; this.changed(); }
  /** Someone who already has Charge open. */
  inCharge(person: string) {
    this.bring(person, '/');
    const d = this.desk;
    d.charge = { sessionId: d.cookie!, claims: this.claims(this.user(person), this.charge) }; d.view = 'charge';
  }
  /** Brings a person to a page, already signed in. */
  bring(person: string, where: string, signedIn = true) {
    this.at = person;
    const d = this.desk;
    d.notice = null;
    if (signedIn && !this.live(d.cookie)) {
      const u = this.user(person);
      if (!u.adDisabled && u.status === 'ACTIVE' && !u.mustChange) d.cookie = this.startSession(u, u.secret && u.mfaRequired ? 'pwd otp' : 'pwd').id;
    }
    if (!signedIn && this.live(d.cookie)) { this.live(d.cookie)!.ended = true; d.cookie = null; d.charge = null; }
    if (where === 'charge') this.visitCharge();
    else { d.view = 'portal'; d.path = where; d.run++; }
    this.changed();
  }
  reload() { const d = this.desk; d.path = '/login'; d.run++; this.changed(); }
  give(person: string, role: string, scope: Scope = 'OWN_BRANCH') { const r = this.charge.roles.find((x) => x.code === role)!; this.user(person).roles.push({ id: uid(), roleId: r.id, scope, validFrom: null, validTo: null, grantedBy: 'anita' }); }
  changeInWindows(person: string) {
    const u = this.user(person);
    u.mustChange = false; u.password = PASSWORD;
    this.note('Windows', 'Active Directory', `${u.displayName} chose a new password on their own computer. userauth never sees this.`);
    this.flag(`windows:${person}`); this.changed();
  }
  phoneCode(person: string) {
    const u = this.user(person);
    if (!u.secret) return null;
    let h = Math.floor(now() / 30_000);
    for (const c of u.secret) h = (h * 31 + c.charCodeAt(0)) % 1_000_003;
    return String((h * 7919) % 1_000_000).padStart(6, '0');
  }

  note(from: string, to: string, text: string, isBad = false) { this.trail = [...this.trail.slice(-59), { id: this.n++, from, to, text, bad: isBad }]; }
  flag(f: string) { this.done.add(f); }
  private write(actor: string, action: string, target: { id: string; name: string } | null, detail: any = null, ok = true) {
    this.db.audit.unshift({ id: String(this.n++), time: iso(), actor, action, targetId: target?.id ?? null, target: target?.name ?? null, ip: '10.1.4.21', result: ok ? 'SUCCESS' : 'FAILURE', detail });
  }
  private on = (u: User) => ({ id: u.id, name: u.username });

  // ---- sessions and access ----

  live(id: string | null) {
    const s = this.db.sessions.find((x) => x.id === id);
    if (!s || s.ended) return null;
    const u = this.db.users.find((x) => x.id === s.userId)!;
    return u.status === 'ACTIVE' && !u.adDisabled ? s : null;
  }
  private startSession(u: User, amr: string) {
    const s: Session = { id: uid(), userId: u.id, amr, createdAt: iso(), lastActivityAt: iso(), expiresAt: iso(now() + this.db.settings.sessionAbsoluteMinutes * MIN), ended: false };
    this.db.sessions.unshift(s); u.lastLoginAt = iso(); u.failures = 0;
    this.write(u.username, 'LOGIN', this.on(u), { via: 'portal', verified_with: amr });
    return s;
  }
  private endAll(u: User, why: string) {
    const open = this.db.sessions.filter((s) => s.userId === u.id && !s.ended);
    for (const s of open) s.ended = true;
    if (open.length) this.note('userauth', 'userauth', `Ended ${open.length} session${open.length > 1 ? 's' : ''} of ${u.displayName} in every system (${why}).`);
    return open.length;
  }
  private isAdmin = (u: User) => u.global.includes('ADMIN') || u.global.includes('SUPER_ADMIN');
  branchOf = (u: User) => u.branches.find((b) => !b.validTo)!;
  private setBranch(u: User, code: string, source: string, by: string | null, reason: string | null) {
    const cur = this.branchOf(u);
    if (cur.branchCode === code && cur.source === source) return false;
    cur.validTo = iso();
    u.branches.unshift({ id: uid(), branchCode: code, source, validFrom: iso(), validTo: null, assignedBy: by, reason });
    this.write(by ?? 'system', 'USER_BRANCH_CHANGED', this.on(u), { from: cur.branchCode, to: code, source, reason });
    return cur.branchCode !== code;
  }
  claims(u: User, a: App): Claims {
    const permission_scope: Record<string, Scope> = {}, order = ['OWN_BRANCH', 'BRANCH_AND_CHILDREN', 'ALL'], roles: string[] = [];
    for (const g of u.roles) {
      const r = a.roles.find((x) => x.id === g.roleId && x.status === 'ACTIVE');
      if (!r || (g.validFrom && Date.parse(g.validFrom) > now()) || (g.validTo && Date.parse(g.validTo) <= now())) continue;
      roles.push(r.code);
      for (const id of r.permissionIds) { const p = a.permissions.find((x) => x.id === id); if (p?.status === 'ACTIVE' && order.indexOf(g.scope) >= order.indexOf(permission_scope[p.code] ?? '')) permission_scope[p.code] = g.scope; }
    }
    const b = this.branchOf(u).branchCode;
    const all: Record<string, string> = { email: `${u.username}@company.example`, department: u.department ?? '', title: u.title ?? '', employee_id: 'E-1042' };
    return { sub: u.id, username: u.username, name: u.displayName, home_branch: b, branches: b === 'XXX' ? [] : [b], roles, permissions: Object.keys(permission_scope).sort(), permission_scope, fields: Object.fromEntries(a.profileFields.filter((f) => all[f]).map((f) => [f, all[f]!])), iat: now() };
  }
  private below(code: string): string[] { return [code, ...this.db.branches.filter((b) => b.parentCode === code).flatMap((b) => this.below(b.code))]; }
  allows(c: Claims, permission: string, branch: string) {
    const s = c.permission_scope[permission], own = c.branches[0];
    if (!s || !own) return false;
    return s === 'ALL' || (s === 'OWN_BRANCH' ? branch === own : this.below(own).includes(branch));
  }

  // ---- the business system "Charge" ----

  visitCharge() {
    const d = this.desk;
    d.notice = null;
    if (d.charge) { d.view = 'charge'; return this.changed(); }
    this.note(d.person, 'Charge', 'Opens Charge directly, without a session there.');
    this.note('Charge', 'browser', 'Sends the browser to userauth with a state that only this browser knows.');
    this.flag(`direct:${d.person}`);
    d.view = 'portal';
    d.path = `/sso?client_id=${this.charge.clientId}&redirect_uri=${encodeURIComponent(CHARGE_URL)}&state=${token(12)}`;
    d.run++;
    this.changed();
  }
  arriveAtSystem(url: string) {
    const d = this.desk, u = new URL(url), code = u.searchParams.get('code')!;
    const hit = this.db.codes.get(code), a = this.db.apps.find((x) => x.id === hit?.appId);
    if (!a || a.code !== 'charge') { d.notice = `The one-time code went to ${u.host}. This demo has a pretend system only for Charge.`; d.path = '/'; d.run++; return this.changed(); }
    this.db.codes.delete(code);
    this.note('Charge', 'userauth', 'Exchanges the code for tokens, from its own server and with its client secret. The code now no longer works.');
    const s = this.live(hit!.sessionId), user = this.db.users.find((x) => x.id === s?.userId);
    if (!s || !user) return this.visitCharge();
    d.charge = { sessionId: s.id, claims: this.claims(user, a) };
    this.note('userauth', 'Charge', `Signed token: ${user.displayName}, branch ${this.branchOf(user).branchCode}, ${d.charge.claims.permissions.join(', ') || 'no permissions'}.`);
    this.write(user.username, 'TOKEN_ISSUED', this.on(user), { application: 'charge', via: 'launch' });
    d.view = 'charge'; d.notice = null; this.flag(`charge:${d.person}`);
    this.changed();
  }
  addFee(customer: string, amount: number) {
    const c = this.desk.charge!.claims;
    this.db.fees.push({ id: Math.max(...this.db.fees.map((f) => f.id)) + 1, branch: c.home_branch, customer, amount, byId: c.sub, by: c.username, approvedBy: null });
    this.note('Charge', 'Charge', 'Checks charge.fee.create in the token. No question to userauth is needed for this.');
    this.flag(`fee:${c.username}`); this.changed();
  }
  /** What a system must do before anything that cannot be undone. */
  approveFee(f: Fee): string | null {
    const d = this.desk, c = d.charge!;
    this.note('Charge', 'userauth', `Live check: may ${c.claims.name} approve in branch ${f.branch}, at this moment?`);
    const no = (text: string, code: string) => { this.note('userauth', 'Charge', text, true); this.flag(`${code}:${d.person}`); this.changed(); return text; };
    const s = this.live(c.sessionId);
    if (!s) { d.charge = null; d.view = 'portal'; d.path = '/login'; d.run++; d.cookie = this.live(d.cookie) ? d.cookie : null; d.notice = 'userauth says the session has ended, so Charge approved nothing and sent the user back to sign in.'; return no('No. The session has ended, so nothing was approved.', 'stopped'); }
    const u = this.db.users.find((x) => x.id === s.userId)!, fresh = this.claims(u, this.charge);
    if (!u.apps.some((a) => a.appId === this.charge.id)) return no('No. This user no longer has access to Charge.', 'stopped');
    if (!this.allows(fresh, 'charge.fee.approve', f.branch)) return no('No. This user does not have the permission now.', 'stopped');
    this.note('userauth', 'Charge', 'Yes. Session, AD account, role and branch are all in order.');
    if (f.byId === c.claims.sub) { this.note('Charge', 'Charge', 'Refused: nobody approves their own entry. Only Charge can know who made it.', true); this.changed(); return 'You cannot approve your own entry.'; }
    f.approvedBy = c.claims.username; this.flag(`approved:${d.person}`); this.changed();
    return null;
  }
  leaveCharge() {
    const d = this.desk, s = this.live(d.charge!.sessionId), u = this.user(d.person);
    this.note('Charge', 'userauth', 'Signs the user out. There is one session, so this ends it everywhere.');
    if (s) { s.ended = true; this.write(u.username, 'LOGOUT', this.on(u), { application: 'charge' }); }
    d.charge = null; d.cookie = null; d.view = 'portal'; d.path = '/login'; d.run++;
    this.flag(`signedout:${d.person}`); this.changed();
  }

  // ---- the portal's API ----

  fetch = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input), 'https://userauth.company.example');
    const desk = this.desk, method = init.method ?? 'GET';
    await new Promise((r) => setTimeout(r, method === 'GET' ? 60 : 220));
    const before = this.done.size;
    let status = 200, body: unknown;
    try {
      body = await this.handle(desk, method, url.pathname.replace('/api/portal', ''), url.searchParams, init.body ? JSON.parse(String(init.body)) : {});
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      status = e.status; body = { error: e.code, message: e.message, ...e.extra };
    }
    if (method !== 'GET' || this.done.size !== before) this.changed();
    return new Response(JSON.stringify(body ?? {}), { status, headers: { 'content-type': 'application/json' } });
  };

  private next(u: User, amr: string, desk: Desk) {
    const step = !amr.includes('otp') && (u.mfaRequired || this.isAdmin(u)) ? (u.secret ? 'mfa' : 'enroll') : null;
    if (step) {
      const t = token(); this.db.flows.set(t, { userId: u.id, step });
      this.note('userauth', 'browser', step === 'mfa' ? 'Asks for a code from the authenticator app.' : 'This account needs an authenticator app, and has none yet.');
      return { status: step, token: t };
    }
    desk.cookie = this.startSession(u, amr).id;
    this.note('userauth', 'browser', 'Starts one session for all systems, kept in a protected cookie.');
    this.flag(`login:${u.username}`);
    return { status: 'ok' };
  }

  private async handle(desk: Desk, method: string, path: string, q: URLSearchParams, b: any): Promise<any> {
    const db = this.db, is = (m: string, re: RegExp) => (method === m ? path.match(re) : null);
    let m: RegExpMatchArray | null;

    // ---- signing in ----
    if (is('POST', /^\/auth\/login$/)) {
      const u = db.users.find((x) => x.username === String(b.username).trim().toLowerCase());
      if (u && u.failures >= 3) { this.note('userauth', 'browser', 'Stops before Active Directory would lock the Windows account.', true); throw new Refused(429, 'too_many_attempts', 'Too many attempts. Wait a while and try again.'); }
      const fail = (reason: string, e: Refused) => { this.write(b.username, 'LOGIN', u ? this.on(u) : null, { reason }, false); return e; };
      if (u?.authType !== 'LOCAL') this.note('userauth', 'Active Directory', `Checks the password of "${b.username}" over an encrypted connection. It is not stored.`);
      if (!u || u.password !== b.password || u.adDisabled) {
        if (u) u.failures++;
        this.note('Active Directory', 'userauth', u?.adDisabled ? 'No: this account is disabled.' : 'No: wrong username or password.', true);
        this.flag(`wrong:${desk.person}`);
        throw fail('invalid credentials', new Refused(401, 'invalid_credentials', 'Incorrect username or password.'));
      }
      if (u.mustChange) {
        this.note('Active Directory', 'userauth', 'The password must be changed first.', true); this.flag(`mustchange:${u.username}`);
        throw fail('password change required', new Refused(403, 'password_change_required', 'Your password must be changed first. Change it in Windows (press Ctrl+Alt+Del and choose Change a password), then sign in here again.'));
      }
      if (u.status === 'BLOCKED') { this.flag(`blocked:${u.username}`); throw fail('blocked', new Refused(403, 'account_blocked', 'Your account is blocked in userauth. Contact an administrator.')); }
      if (u.authType === 'AD') this.note('Active Directory', 'userauth', `Yes. Also gives the current name, department and branch value (${u.office ?? 'empty'}).`);
      return this.next(u, 'pwd', desk);
    }
    if (is('POST', /^\/auth\/enroll\/start$/)) {
      const f = db.flows.get(b.token), u = db.users.find((x) => x.id === f?.userId);
      if (!u) throw new Refused(401, 'flow_expired', 'This sign-in has expired. Start again.');
      u.secret ??= token(32).toUpperCase().replace(/[0189]/g, 'K');
      const QR = await import('qrcode');
      return { token: b.token, secret: u.secret, qr: await QR.toDataURL(`otpauth://totp/userauth-demo:${u.username}?secret=${u.secret}&issuer=userauth-demo`, { margin: 1 }) };
    }
    if (is('POST', /^\/auth\/(mfa|enroll\/confirm)$/)) {
      const f = db.flows.get(b.token), u = db.users.find((x) => x.id === f?.userId);
      if (!u) throw new Refused(401, 'flow_expired', 'This sign-in has expired. Start again.');
      if (String(b.code).replace(/\s/g, '') !== this.phoneCode(u.username)) { this.note('userauth', 'browser', 'The code is wrong.', true); throw new Refused(401, 'invalid_mfa_code', 'That code is not correct or was already used.', { mfa_token: b.token }); }
      db.flows.delete(b.token);
      const first = path.includes('enroll');
      if (first) { u.enrolledAt = iso(); this.write(u.username, 'MFA_ENROLLED', this.on(u)); this.flag(`enrolled:${u.username}`); }
      this.note('userauth', 'browser', 'The code is right. It cannot be used again.');
      return { ...this.next(u, 'pwd otp', desk), ...(first ? { recoveryCodes: Array.from({ length: 10 }, () => Array.from({ length: 4 }, () => token(4).toUpperCase()).join('-')) } : {}) };
    }
    if (is('POST', /^\/auth\/logout$/)) {
      const s = this.live(desk.cookie), u = this.user(desk.person);
      if (s) { s.ended = true; this.write(u.username, 'LOGOUT', this.on(u)); this.note('browser', 'userauth', 'Signs out. The one session ends, in every system.'); }
      desk.cookie = null; this.flag(`signedout:${desk.person}`);
      return {};
    }

    // ---- everything below needs a session ----
    const s = this.live(desk.cookie);
    if (!s) throw new Refused(401, 'not_signed_in', 'Sign in to continue.');
    s.lastActivityAt = iso();
    const me = db.users.find((u) => u.id === s.userId)!, superAdmin = me.global.includes('SUPER_ADMIN');

    if (path === '/me') return { id: me.id, username: me.username, displayName: me.displayName, roles: me.global, isAdmin: this.isAdmin(me), isSuperAdmin: superAdmin, notifications: me.notices };
    if (path === '/profile') return this.profile(me);
    if (path === '/notifications/read') { me.notices = []; return {}; }
    if (path === '/apps') return db.apps.filter((a) => a.status === 'ACTIVE' && me.apps.some((g) => g.appId === a.id)).map(({ id, code, name, icon }) => ({ id, code, name, icon }));
    if ((m = is('POST', /^\/apps\/([^/]+)\/launch$/)) || is('POST', /^\/sso$/)) {
      const a = db.apps.find((x) => (m ? x.id === m[1] : x.clientId === b.clientId));
      if (!a) throw missing('System');
      if (!m && !a.redirectUris.includes(b.redirectUri)) throw bad('This return address is not registered for the system.');
      if (a.status !== 'ACTIVE' || !me.apps.some((g) => g.appId === a.id)) { this.write(me.username, 'APPLICATION_OPENED', { id: a.id, name: a.code }, { reason: 'no access' }, false); this.flag(`noaccess:${me.username}`); throw new Refused(403, 'no_application_access', 'You do not have access to this system.'); }
      const code = token(32); db.codes.set(code, { appId: a.id, sessionId: s.id });
      this.write(me.username, 'APPLICATION_OPENED', { id: a.id, name: a.code });
      this.note('userauth', 'browser', `Sends the browser to ${a.name} with a one-time code that works for 45 seconds.`);
      return { url: `${m ? a.launchUrl : b.redirectUri}?code=${code}${b.state ? `&state=${b.state}` : ''}` };
    }

    // ---- administration ----
    if (!this.isAdmin(me)) throw forbidden('Administrators only.');
    if (!s.amr.includes('otp')) throw forbidden('Sign in again with your authenticator app.');
    const page = <T,>(rows: T[]) => { const n = Number(q.get('pageSize') ?? 25), p = Number(q.get('page') ?? 1); return { total: rows.length, rows: rows.slice((p - 1) * n, p * n) }; };
    const by = me.username;
    const liveSessions = () => db.sessions.filter((x) => this.live(x.id));
    const userOf = (id: string) => db.users.find((u) => u.id === id) ?? (() => { throw missing('User'); })();
    const target = (id: string) => {
      const u = userOf(id);
      if (u.id === me.id) throw forbidden('You cannot change your own access.');
      if (this.isAdmin(u) && !superAdmin) throw forbidden('Only a SUPER_ADMIN can change another administrator.');
      return u;
    };
    const ask = (type: string, u: User, payload: any, summary: string, reason?: string) => {
      if (!reason?.trim()) throw bad('Give a reason. A second administrator will read it.');
      if (db.requests.some((r) => r.type === type && r.targetUserId === u.id && JSON.stringify(r.payload) === JSON.stringify(payload) && ['PENDING', 'APPROVED'].includes(r.status))) throw conflict('The same change is already waiting for approval.');
      const r: Request = { id: uid(), type, summary, reason, status: 'PENDING', requestedBy: me.id, requester: by, createdAt: iso(), expiresAt: iso(now() + 7 * DAY), decider: null, decidedAt: null, decisionNote: null, targetUserId: u.id, payload };
      db.requests.unshift(r);
      this.write(by, 'CHANGE_REQUESTED', this.on(u), { type, summary, reason });
      this.note('userauth', 'userauth', `"${summary}" waits. Nothing has changed yet: a second administrator must approve.`);
      this.flag(`ask:${type}:${u.username}`);
      return r.id;
    };
    const checkRole = (u: User, g: any) => {
      const a = db.apps.find((x) => x.roles.some((r) => r.id === g.roleId)), r = a?.roles.find((x) => x.id === g.roleId);
      if (!a || !r) throw missing('Role');
      if (!u.apps.some((x) => x.appId === a.id)) throw bad(`Grant access to ${a.name} first.`);
      const clash = u.roles.find((h) => a.sodRules.some((x) => [x.roleA, x.roleB].includes(r.id) && [x.roleA, x.roleB].includes(h.roleId) && h.roleId !== r.id));
      if (clash) { this.flag('sod'); throw conflict(`Segregation of duties: ${r.code} cannot be combined with ${a.roles.find((x) => x.id === clash.roleId)!.code}, which this user already has.`); }
      return { a, r };
    };
    const saveRole = (u: User, g: any, extra: object, giver = by) => {
      const { a, r } = checkRole(u, g);
      u.roles = [...u.roles.filter((x) => x.roleId !== r.id), { id: uid(), roleId: r.id, scope: g.scope, validFrom: g.validFrom ?? null, validTo: g.validTo ?? null, grantedBy: giver }];
      this.write(giver, 'ROLE_ASSIGNED', this.on(u), { role: `${a.code}:${r.code}`, scope: g.scope, ...extra });
      this.flag(`role:${r.code}:${u.username}`);
    };

    if (path === '/admin/overview') {
      const logins = db.audit.filter((x) => x.action === 'LOGIN');
      return { users: db.users.filter((u) => u.authType === 'AD').length, blocked: db.users.filter((u) => u.status === 'BLOCKED').length, adDisabled: db.users.filter((u) => u.adDisabled).length, noBranch: db.users.filter((u) => u.authType === 'AD' && !u.adDisabled && this.branchOf(u).branchCode === 'XXX').length, sessions: liveSessions().length, pending: db.requests.filter((r) => r.status === 'PENDING').length, loginsOk: logins.filter((x) => x.result === 'SUCCESS').length, loginsFailed: logins.filter((x) => x.result === 'FAILURE').length, apps: db.apps.filter((a) => a.status === 'ACTIVE').length, lastSync: db.sync };
    }
    if (method === 'GET' && path === '/admin/users') {
      const f = q.get('filter'), t = (q.get('search') ?? '').toLowerCase();
      return page(db.users.filter((u) => (!t || `${u.username} ${u.displayName}`.toLowerCase().includes(t)) && (f !== 'blocked' || u.status === 'BLOCKED') && (f !== 'ad_disabled' || u.adDisabled) && (f !== 'admins' || this.isAdmin(u)) && (f !== 'no_mfa' || !u.secret) && (f !== 'no_branch' || (u.authType === 'AD' && !u.adDisabled && this.branchOf(u).branchCode === 'XXX')) && (!q.get('branch') || this.branchOf(u).branchCode === q.get('branch')) && (!q.get('appId') || u.apps.some((a) => a.appId === q.get('appId'))))
        .sort((x, y) => x.displayName.localeCompare(y.displayName)).map((u) => ({ id: u.id, username: u.username, displayName: u.displayName, email: null, status: u.status, adDisabled: u.adDisabled, authType: u.authType, lastLoginAt: u.lastLoginAt, department: u.department, title: u.title, branch: this.branchOf(u).branchCode, globalRoles: u.global, mfa: u.enrolledAt ? 'on' : u.mfaRequired ? 'waiting' : 'off' })));
    }
    if (is('POST', /^\/admin\/users\/mfa$/)) {
      const failed: any[] = []; let changed = 0;
      for (const id of b.userIds) try {
        const u = target(id);
        if (!b.required && this.isAdmin(u)) throw forbidden('MFA is mandatory for administrators.');
        if (u.mfaRequired === b.required) continue;
        u.mfaRequired = b.required; if (!b.required) { u.secret = null; u.enrolledAt = null; }
        this.write(by, b.required ? 'MFA_REQUIRED' : 'MFA_DISABLED', this.on(u)); this.flag(`${b.required ? 'mfa' : 'nomfa'}:${u.username}`);
        if (b.required) this.endAll(u, 'MFA required'); changed++;
      } catch (e) { failed.push({ id, message: (e as Error).message }); }
      if (!changed && failed.length === 1) throw forbidden(failed[0].message);
      return { changed, failed };
    }
    if ((m = is('GET', /^\/admin\/users\/([^/]+)$/))) {
      const u = userOf(m[1]!);
      return { profile: this.profile(u), status: u.status, adDisabled: u.adDisabled, lastLoginAt: u.lastLoginAt, lastSyncAt: db.sync.finishedAt, globalRoles: u.global, isAdmin: this.isAdmin(u), canChange: u.id !== me.id && (superAdmin || !this.isAdmin(u)), canResetPassword: u.authType === 'AD' && !this.isAdmin(u) && !u.adDisabled,
        mfa: { required: u.mfaRequired, mandatory: this.isAdmin(u), enrolledAt: u.enrolledAt }, branchHistory: u.branches.map((x) => ({ ...x, branch: { name: db.branches.find((y) => y.code === x.branchCode)!.name } })),
        apps: u.apps.map((g) => ({ ...g, app: db.apps.find((a) => a.id === g.appId)! })), roles: u.roles.map((g) => { const a = db.apps.find((x) => x.roles.some((r) => r.id === g.roleId))!, r = a.roles.find((x) => x.id === g.roleId)!; return { ...g, role: { code: r.code, name: r.name, appId: a.id, status: r.status } }; }),
        sessions: liveSessions().filter((x) => x.userId === u.id).map((x) => ({ ...x, kind: 'WEB', ip: '10.1.4.21', userAgent: 'Chrome/' })), pending: db.requests.filter((r) => r.targetUserId === u.id && ['PENDING', 'APPROVED'].includes(r.status)) };
    }
    if ((m = path.match(/^\/admin\/users\/([^/]+)\/(.+)$/))) {
      const u = target(m[1]!), what = `${method} ${m[2]}`;
      let r: RegExpMatchArray | null;
      if (what === 'POST block') {
        if (u.authType === 'LOCAL') throw forbidden('Local super admin accounts cannot be blocked here.');
        u.status = b.blocked ? 'BLOCKED' : 'ACTIVE'; this.write(by, b.blocked ? 'USER_BLOCKED' : 'USER_UNBLOCKED', this.on(u), { reason: b.reason });
        if (b.blocked) { this.db.sessions.filter((x) => x.userId === u.id).forEach((x) => { x.ended = true; }); this.note('userauth', 'userauth', `Blocked ${u.displayName} and ended every session.`); this.flag(`block:${u.username}`); }
        return {};
      }
      if (what === 'POST branch') {
        if (this.branchOf(u).source === 'AD') throw conflict('This branch comes from Active Directory. Change it there.');
        this.setBranch(u, b.code, 'ADMIN', by, b.reason || null); this.note('userauth', 'userauth', `${u.displayName} now belongs to branch ${b.code}. It counts from the next token, and at once for live checks.`); this.flag(`branch:${u.username}`); return {};
      }
      if (what === 'POST mfa/reset') { u.secret = null; u.enrolledAt = null; this.write(by, 'MFA_RESET', this.on(u), { reason: b.reason }); this.endAll(u, 'authenticator app reset'); this.flag(`mfareset:${u.username}`); return {}; }
      if (what === 'POST sessions/revoke') { const n = this.endAll(u, 'ended by an administrator'); this.write(by, 'SESSIONS_REVOKED', this.on(u), { sessions: n }); this.flag(`revoke:${u.username}`); return { ended: n }; }
      if (what === 'POST admin') { if (!superAdmin) throw forbidden('Only a SUPER_ADMIN can grant or remove ADMIN.'); return { requestId: ask('GRANT_ADMIN', u, {}, `Make ${u.displayName} an ADMIN`, b.reason) }; }
      if (what === 'DELETE admin') { u.global = ['STAFF']; this.write(by, 'ADMIN_REMOVED', this.on(u)); this.endAll(u, 'administrator role removed'); return {}; }
      if (what === 'POST password-reset') {
        if (db.audit.some((x) => x.action === 'MFA_RESET' && x.actor === by && x.targetId === u.id)) throw forbidden('You already reset the other sign-in factor of this user in the last 24 hours. Another administrator must do this.');
        return { requestId: ask('PASSWORD_RESET', u, {}, `Reset the Windows password of ${u.displayName}`, b.reason) };
      }
      if (what === 'POST roles') {
        const { a, r: role } = checkRole(u, b);
        if (role.sensitive) return { pending: true, requestId: ask('ASSIGN_ROLE', u, { roleId: b.roleId, scope: b.scope, validFrom: b.validFrom, validTo: b.validTo }, `Give ${u.displayName} the role ${role.name} in ${a.name}, for ${SCOPE_TEXT[b.scope]}`, b.reason) };
        saveRole(u, b, {}); return { pending: false };
      }
      if ((r = what.match(/^DELETE roles\/(.+)$/))) { u.roles = u.roles.filter((x) => x.roleId !== r![1]); this.write(by, 'ROLE_REMOVED', this.on(u)); this.flag(`unrole:${u.username}`); return {}; }
      if ((r = what.match(/^(PUT|DELETE) apps\/(.+)$/))) {
        const a = db.apps.find((x) => x.id === r![2]); if (!a) throw missing('System');
        u.apps = u.apps.filter((x) => x.appId !== a.id);
        if (r[1] === 'PUT') { u.apps.push({ appId: a.id, grantedBy: by }); this.flag(`grant:${u.username}`); } else { u.roles = u.roles.filter((x) => !a.roles.some((y) => y.id === x.roleId)); this.flag(`ungrant:${u.username}`); }
        this.write(by, r[1] === 'PUT' ? 'APPLICATION_GRANTED' : 'APPLICATION_REVOKED', this.on(u), { application: a.code });
        return {};
      }
    }
    if (method === 'GET' && path === '/admin/requests') {
      const open = q.get('status') !== 'closed';
      return page(db.requests.filter((r) => ['PENDING', 'APPROVED'].includes(r.status) === open).map((r) => { const u = userOf(r.targetUserId); return { ...r, target: { username: u.username, displayName: u.displayName }, expired: false }; }));
    }
    if ((m = is('POST', /^\/admin\/requests\/([^/]+)\/decide$/))) {
      const r = db.requests.find((x) => x.id === m![1]); if (!r) throw missing('Request');
      if (r.targetUserId === me.id) throw forbidden('You cannot decide on a change to your own account.');
      if (r.requestedBy === me.id && b.approve) throw forbidden('A different administrator must approve this.');
      if (r.status !== 'PENDING') throw conflict('This request was already decided or has expired.');
      const u = userOf(r.targetUserId), asker = userOf(r.requestedBy), mine = r.requestedBy === me.id;
      if (b.approve && r.type === 'ASSIGN_ROLE') saveRole(u, r.payload, { approvedBy: by, reason: r.reason }, r.requester);
      if (b.approve && r.type === 'GRANT_ADMIN') { u.global = ['STAFF', 'ADMIN']; u.mfaRequired = true; this.write(r.requester, 'ADMIN_GRANTED', this.on(u), { approvedBy: by }); this.endAll(u, 'became an administrator'); }
      r.status = b.approve ? (r.type === 'PASSWORD_RESET' ? 'APPROVED' : 'DONE') : mine ? 'CANCELLED' : 'REJECTED';
      if (r.status === 'APPROVED') r.expiresAt = iso(now() + DAY);
      Object.assign(r, { decider: by, decidedAt: iso(), decisionNote: b.note ?? null });
      this.write(by, b.approve ? 'CHANGE_APPROVED' : mine ? 'CHANGE_CANCELLED' : 'CHANGE_REJECTED', this.on(u), { type: r.type, summary: r.summary, requestedBy: r.requester, note: b.note });
      if (!mine) asker.notices.unshift({ id: uid(), message: `${me.displayName} ${b.approve ? 'approved' : 'rejected'}: ${r.summary}.`, createdAt: iso() });
      this.note('userauth', 'userauth', `${me.displayName} ${b.approve ? 'approved' : 'did not approve'} "${r.summary}". Both names go to the audit log.`);
      this.flag(`${b.approve ? 'approve' : 'reject'}:${r.type}:${u.username}`);
      return {};
    }
    if ((m = is('POST', /^\/admin\/requests\/([^/]+)\/set-password$/))) {
      const r = db.requests.find((x) => x.id === m![1]);
      if (r?.status !== 'APPROVED') throw conflict('This request is not approved, or its approval has expired.');
      if (r.requestedBy !== me.id) throw forbidden('Only the administrator who asked for this reset can complete it.');
      const u = userOf(r.targetUserId);
      u.password = b.password; u.mustChange = true; u.failures = 0; r.status = 'DONE';
      this.note('userauth', 'Active Directory', 'Sets the temporary password with its limited reset account, and marks it "must change".');
      this.write(by, 'PASSWORD_RESET', this.on(u), { reason: r.reason, approvedBy: r.decider }); this.endAll(u, 'password reset'); this.flag(`setpassword:${u.username}`);
      return { changeForced: true };
    }

    if (method === 'GET' && path === '/admin/branches') return db.branches.map((x) => ({ ...x, users: db.users.filter((u) => u.authType === 'AD' && !u.adDisabled && this.branchOf(u).branchCode === x.code).length }));
    if (is('POST', /^\/admin\/branches(\/import)?$/)) {
      const save = (x: any) => {
        const code = String(x.code ?? '').trim().toUpperCase(); if (!code || !x.name) throw bad('Code and name are needed.');
        const old = db.branches.find((y) => y.code === code);
        if (old && !path.endsWith('import')) throw conflict('This branch code already exists.');
        const row = { code, name: x.name, parentCode: x.parentCode || null, adValue: x.adValue || null, status: x.status ?? 'ACTIVE' };
        if (old) Object.assign(old, row); else db.branches.push(row);
        db.branches.sort((a, c) => a.code.localeCompare(c.code)); this.write(by, 'BRANCH_SAVED', { id: code, name: code }, row);
      };
      if (!path.endsWith('import')) return save(b), {};
      const failed: any[] = []; let saved = 0;
      for (const x of b.rows) try { save(x); saved++; } catch (e) { failed.push({ code: x.code, message: (e as Error).message }); }
      return { saved, failed };
    }
    if ((m = is('PUT', /^\/admin\/branches\/(.+)$/))) {
      const x = db.branches.find((y) => y.code === decodeURIComponent(m![1]!)); if (!x) throw missing('Branch');
      if (b.parentCode && this.below(x.code).includes(b.parentCode)) throw bad('A branch cannot be placed under itself.');
      Object.assign(x, { name: b.name, parentCode: b.parentCode ?? null, adValue: b.adValue || null, status: b.status }); this.write(by, 'BRANCH_SAVED', { id: x.code, name: x.code }, b); return {};
    }

    const appRow = (a: App) => ({ ...a, users: db.users.filter((u) => u.apps.some((g) => g.appId === a.id)).length, _count: { roles: a.roles.length, permissions: a.permissions.length } });
    if (method === 'GET' && path === '/admin/profile-fields') return { common: ['email', 'employee_id', 'department', 'title', 'company', 'phone', 'mobile', 'office', 'manager', 'photo', 'groups'], attributes: ['cn', 'department', 'displayName', 'extensionAttribute1', 'l', 'physicalDeliveryOfficeName', 'title', 'whenCreated'] };
    if (method === 'GET' && path === '/admin/apps') return db.apps.map(appRow);
    if (is('POST', /^\/admin\/apps$/)) {
      if (db.apps.some((a) => a.code === b.code)) throw conflict('A system with this code already exists.');
      for (const u of [b.launchUrl, ...b.redirectUris]) if (!/^https:\/\/[^\s]+$/.test(u)) throw bad(`"${u}" must be a full https address.`);
      if (!b.redirectUris.includes(b.launchUrl)) throw bad('The launch address must be one of the allowed redirect addresses, because the one-time code is sent there.');
      const from = this.charge.roles, a: App = { ...b, id: uid(), icon: null, status: 'ACTIVE', clientId: `${b.code}-${token(8).toLowerCase()}`, permissions: [], sodRules: [], roles: from.filter((r) => ['MAKER', 'CHECKER', 'APPROVER', 'VIEWER', 'APP_ADMIN'].includes(r.code)).map((r) => ({ ...r, id: uid(), permissionIds: [] })) };
      db.apps.push(a); this.write(by, 'SYSTEM_CREATED', { id: a.id, name: a.code }); this.flag('system');
      return { id: a.id, clientId: a.clientId, clientSecret: `demo-${token(32)}` };
    }
    if ((m = path.match(/^\/admin\/apps\/([^/]+)(?:\/(.+))?$/))) {
      const a = db.apps.find((x) => x.id === m![1]); if (!a) throw missing('System');
      const what = `${method} ${m[2] ?? ''}`.trim(), log = (action: string, d: any = null) => this.write(by, action, { id: a.id, name: a.code }, d);
      let r: RegExpMatchArray | null;
      if (what === 'GET') return { ...appRow(a), roles: a.roles.map((x) => ({ ...x, users: db.users.filter((u) => u.roles.some((g) => g.roleId === x.id)).length })) };
      if (what === 'PUT') { if (!b.redirectUris.includes(b.launchUrl)) throw bad('The launch address must be one of the allowed redirect addresses, because the one-time code is sent there.'); Object.assign(a, b); log('SYSTEM_CHANGED'); return {}; }
      if (what === 'PUT icon') { a.icon = `data:image/png;base64,${b.png}`; log('SYSTEM_CHANGED', { icon: true }); return {}; }
      if (what === 'POST secret') { log('SYSTEM_SECRET_CHANGED'); return { clientId: a.clientId, clientSecret: `demo-${token(32)}` }; }
      if (what === 'DELETE') { const used = db.users.some((u) => u.apps.some((g) => g.appId === a.id)); if (used) a.status = 'INACTIVE'; else db.apps = db.apps.filter((x) => x !== a); log(used ? 'SYSTEM_DEACTIVATED' : 'SYSTEM_DELETED'); return { deleted: !used }; }
      if (what === 'POST permissions') {
        if (!b.code.startsWith(`${a.code}.`) || !/^[a-z0-9-]+(\.[a-z0-9_-]+)+$/.test(b.code)) throw bad(`Permission "${b.code}" must look like ${a.code}.item.action.`);
        const old = a.permissions.find((p) => p.code === b.code); if (old) Object.assign(old, b); else a.permissions.push({ id: uid(), code: b.code, description: b.description || null, status: 'ACTIVE' }); log('PERMISSIONS_SAVED', { code: b.code }); return {};
      }
      if (what === 'POST roles') { if (a.roles.some((x) => x.code === b.code)) throw conflict('This role code already exists.'); a.roles.push({ ...b, id: uid(), status: 'ACTIVE' }); log('ROLE_CREATED', { role: b.code }); return {}; }
      if ((r = what.match(/^(PUT|DELETE) roles\/(.+)$/))) {
        const x = a.roles.find((y) => y.id === r![2])!;
        if (r[1] === 'PUT') { if (x.sensitive && !b.sensitive) throw bad('A role that needs a second approver keeps that rule. Create another role instead.'); Object.assign(x, b); } else if (db.users.some((u) => u.roles.some((g) => g.roleId === x.id))) x.status = 'INACTIVE'; else a.roles = a.roles.filter((y) => y !== x);
        log('ROLE_CHANGED', { role: x.code }); return {};
      }
      if (what === 'POST sod') { if (b.roleA === b.roleB) throw bad('Choose two different roles.'); a.sodRules.push({ id: uid(), ...b }); log('SOD_RULE_ADDED'); return { violations: db.users.filter((u) => [b.roleA, b.roleB].every((id) => u.roles.some((g) => g.roleId === id))).map((u) => u.username) }; }
      if ((r = what.match(/^DELETE sod\/(.+)$/))) { a.sodRules = a.sodRules.filter((x) => x.id !== r![1]); log('SOD_RULE_REMOVED'); return {}; }
    }

    const adValue = (u: User, attr: string | null) => ({ physicaldeliveryofficename: u.office, department: u.department, title: u.title, displayname: u.displayName, cn: u.displayName })[(attr ?? '').toLowerCase()] ?? null;
    const plan = (attr: string | null) => db.users.filter((u) => u.authType === 'AD').map((u) => { const v = adValue(u, attr), hit = db.branches.find((x) => x.code !== 'XXX' && x.status === 'ACTIVE' && v && (x.adValue ?? x.code).toLowerCase() === v.toLowerCase()), from = this.branchOf(u); const to = hit?.code ?? (from.source === 'ADMIN' ? from.branchCode : 'XXX'); return { u, id: u.id, username: u.username, displayName: u.displayName, adValue: v, from: from.branchCode, to, matched: !!hit, changed: from.branchCode !== to }; });
    if (method === 'GET' && path === '/admin/settings') return { ...db.settings };
    if (path === '/admin/settings/branch-preview') { const rows = b.branchSource === 'AD' ? plan(b.adBranchAttribute) : []; return { matched: rows.filter((r) => r.matched).length, unmatched: rows.filter((r) => !r.matched).length, changed: rows.filter((r) => r.changed).length, rows: rows.map(({ u: _u, ...r }) => r) }; }
    if (is('PUT', /^\/admin\/settings$/)) {
      if (b.accessTokenMinutes >= b.sessionIdleMinutes) throw bad('The access token must be shorter than the idle timeout, or active users would be signed out.');
      if (b.sessionIdleMinutes > b.sessionAbsoluteMinutes) throw bad('The idle timeout cannot be longer than the whole session.');
      let usersMoved = 0;
      if (b.branchSource === 'AD') { for (const r of plan(b.adBranchAttribute)) if (r.matched || r.changed) usersMoved += this.setBranch(r.u, r.to, r.matched ? 'AD' : this.branchOf(r.u).source === 'ADMIN' ? 'ADMIN' : 'DEFAULT', null, null) ? 1 : 0; }
      else for (const u of db.users) if (this.branchOf(u).source === 'AD') this.branchOf(u).source = 'ADMIN';
      Object.assign(db.settings, b, { updatedBy: by, updatedAt: iso() }); this.write(by, 'SETTINGS_CHANGED', null, { ...b, usersMoved });
      return { usersMoved };
    }
    if (path === '/admin/directory/status') return { reachable: true, lastSync: db.sync, canResetPasswords: true };
    if (path === '/admin/directory/sync') { db.sync = { ...db.sync, startedAt: iso(), finishedAt: iso() }; this.note('userauth', 'Active Directory', 'Reads every staff account and updates names, branches and disabled accounts.'); this.write(by, 'DIRECTORY_SYNC', null, { seen: 8 }); return {}; }
    if (method === 'GET' && path === '/admin/sessions') { const t = (q.get('search') ?? '').toLowerCase(); return page(liveSessions().map((x) => { const u = userOf(x.userId); return { ...x, kind: 'WEB', ip: '10.1.4.21', userAgent: 'Chrome/', user: { id: u.id, username: u.username, displayName: u.displayName } }; }).filter((x) => `${x.user.username} ${x.user.displayName}`.toLowerCase().includes(t))); }
    if ((m = is('DELETE', /^\/admin\/sessions\/(.+)$/))) { const x = db.sessions.find((y) => y.id === m![1]); if (!x) throw missing('Session'); x.ended = true; const u = userOf(x.userId); this.write(by, 'SESSION_REVOKED', this.on(u)); this.note('userauth', 'userauth', `Ended the session of ${u.displayName} in every system.`); this.flag(`revoke:${u.username}`); return {}; }
    if (path === '/admin/audit/actions') return [...new Set(db.audit.map((x) => x.action))].sort();
    if (path === '/admin/audit') {
      const t = (q.get('search') ?? '').toLowerCase(); if (!q.get('targetId')) this.flag(`audit:${by}`);
      return page(db.audit.filter((x) => (!t || `${x.actor} ${x.target} ${x.ip}`.toLowerCase().includes(t)) && (!q.get('action') || x.action === q.get('action')) && (!q.get('result') || x.result === q.get('result')) && (!q.get('targetId') || x.targetId === q.get('targetId')) && (!q.get('from') || x.time >= q.get('from')!) && (!q.get('to') || x.time < q.get('to')!)));
    }
    if (path === '/admin/reports/access') {
      this.flag(`access:${by}`);
      const rows = db.users.flatMap((u) => u.apps.flatMap((g): object[] => { const a = db.apps.find((x) => x.id === g.appId); if (!a) return []; const base = { username: u.username, name: u.displayName, state: u.adDisabled ? 'Disabled in AD' : u.status === 'BLOCKED' ? 'Blocked' : 'Active', branch: this.branchOf(u).branchCode, system: a.code, lastLogin: u.lastLoginAt }; const own = u.roles.filter((r) => a.roles.some((x) => x.id === r.roleId)); return own.length ? own.map((r) => ({ ...base, role: a.roles.find((x) => x.id === r.roleId)!.code, scope: r.scope, validTo: r.validTo, grantedBy: r.grantedBy })) : [{ ...base, role: '', scope: '', validTo: null, grantedBy: g.grantedBy }]; }));
      return { total: rows.length, rows };
    }
    throw missing('This page');
  }

  private profile(u: User) {
    const b = this.branchOf(u), ad = u.authType === 'AD';
    return { id: u.id, username: u.username, display_name: u.displayName, email: ad ? `${u.username}@company.example` : null, auth_type: u.authType, branch: ad ? { code: b.branchCode, name: b.branchCode === 'XXX' ? '' : this.db.branches.find((x) => x.code === b.branchCode)!.name, source: b.source } : null, employee_id: ad ? `E-10${u.id.slice(-2)}` : null, title: u.title, department: u.department, company: ad ? 'Example Company' : null, phone: null, mobile: null, office: u.office, manager: ad ? 'CN=Gita Rai,OU=Staff,DC=company,DC=example' : null, photo: null, synced_at: this.db.sync.finishedAt,
      attributes: ad ? { cn: u.displayName, sAMAccountName: u.username, department: u.department, title: u.title, ...(u.office ? { physicalDeliveryOfficeName: u.office } : {}), memberOf: ['CN=Staff,OU=Groups,DC=company,DC=example'] } : {} };
  }
}
export const world = new World();
