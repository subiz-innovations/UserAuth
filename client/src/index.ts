import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';

/** The branch code of a user who has no branch yet. It never gives access to branch data. */
export const NO_BRANCH = 'XXX';
export type Scope = 'OWN_BRANCH' | 'BRANCH_AND_CHILDREN' | 'ALL';

export interface ModuleAccess {
  roles: string[];
  permissions: string[];
  scope: Record<string, Scope>;
  permission_scope: Record<string, Scope>;
}
export interface Claims {
  sub: string;
  sid: string;
  username: string;
  name: string;
  /** Only the fields that the administrator allows this system to see. */
  email?: string;
  employee_id?: string;
  department?: string;
  title?: string;
  home_branch: string;
  branches: string[];
  global_roles: string[];
  modules: Record<string, ModuleAccess>;
  amr: string[];
  iss: string;
  aud: string;
  iat: number;
  exp: number;
}
export interface Tokens {
  token_type: 'Bearer';
  access_token: string;
  expires_in: number;
  refresh_token: string;
}
export type LoginResult = ({ status: 'ok' } & Tokens) | { status: 'mfa_required'; mfa_required: true; mfa_token: string; expires_in: number };
export type LiveCheck =
  | { active: false; allowed: false; reason: 'session_ended' | 'account_disabled' | 'no_application_access' }
  | { active: true; allowed: boolean; reason: null | 'permission_denied'; sub: string; home_branch: string; branches: string[]; global_roles: string[]; modules: Record<string, ModuleAccess> };
export interface Branch {
  code: string;
  name: string;
  parent_code: string | null;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface Options {
  /** Address your server uses to reach userauth, for example https://userauth.company.local */
  baseUrl: string;
  /** Address in the tokens and in the user's browser, if it differs from baseUrl. */
  publicUrl?: string;
  /** The system's code in userauth, for example "charge". */
  appCode: string;
  clientId: string;
  clientSecret: string;
  /** Must be registered in userauth, letter for letter. */
  redirectUri: string;
  /** How long to wait for userauth, in milliseconds. */
  timeoutMs?: number;
}

/** `code` is userauth's own error code, or "unavailable" when userauth could not be reached. */
export class UserAuthError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = 'UserAuthError';
  }
  /** True when the only way forward is to sign in again. */
  get signInAgain() {
    return this.status === 401 && ['invalid_grant', 'invalid_token', 'session_ended', 'invalid_code'].includes(this.code);
  }
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};
const BRANCHES_FRESH_MS = 5 * 60_000;
/** A slow request may still hold the refresh token that a faster one has just used. */
const REFRESH_REMEMBERED_MS = 30_000;

export class UserAuth {
  private readonly base: string;
  private readonly issuer: string;
  private readonly jwks;
  private readonly refreshes = new Map<string, Promise<Tokens>>();
  private branchCache?: { at: number; rows: Promise<Branch[]> };

  constructor(private readonly o: Options) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.issuer = (o.publicUrl ?? o.baseUrl).replace(/\/+$/, '');
    this.jwks = createRemoteJWKSet(new URL(`${this.base}/.well-known/jwks.json`), { timeoutDuration: this.timeout, cacheMaxAge: 5 * 60_000 });
  }
  private get timeout() {
    return this.o.timeoutMs ?? 10_000;
  }

  private async call<T>(method: string, path: string, body?: unknown, bearer?: string): Promise<T> {
    const basic = Buffer.from(`${this.o.clientId}:${this.o.clientSecret}`).toString('base64');
    let r: Response;
    let text: string;
    try {
      r = await fetch(`${this.base}/api/v1${path}`, {
        method,
        redirect: 'error',
        headers: { authorization: bearer ? `Bearer ${bearer}` : `Basic ${basic}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeout),
      });
      text = await r.text();
    } catch {
      throw new UserAuthError(503, 'unavailable', 'The sign-in service did not answer.');
    }
    let data: any;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      throw new UserAuthError(502, 'unavailable', 'The sign-in service gave an unreadable answer.');
    }
    if (!r.ok) throw new UserAuthError(r.status, data?.error ?? 'error', data?.message ?? 'The sign-in service refused the request.');
    return data as T;
  }

  // ---- signing in ----

  /** Send the browser to `url`, and keep `state` in a short-lived HttpOnly cookie. */
  signInUrl(): { url: string; state: string } {
    const state = randomBytes(24).toString('base64url');
    const q = new URLSearchParams({ client_id: this.o.clientId, redirect_uri: this.o.redirectUri, state });
    return { url: `${this.issuer}/sso?${q}`, state };
  }

  /**
   * Handles the visit to your redirect address.
   * A click on the dashboard arrives without a state from this browser, so it is sent round once more. The user sees
   * nothing of it, and nobody can sign a colleague in to somebody else's account with a prepared link.
   */
  async callback(q: { code?: string | null; state?: string | null }, stateFromCookie?: string | null): Promise<{ tokens: Tokens; claims: Claims } | { signIn: { url: string; state: string } }> {
    // We sent a state, but the browser did not bring the cookie back. Trying again could go round for ever.
    if (q.state && !stateFromCookie) throw new UserAuthError(400, 'state_missing', 'The sign-in took too long, or the browser does not keep cookies. Open the system again.');
    if (!q.code || !q.state || !same(q.state, stateFromCookie!)) return { signIn: this.signInUrl() };
    const tokens = await this.call<Tokens>('POST', '/auth/exchange', { code: q.code });
    return { tokens, claims: await this.verify(tokens.access_token) };
  }

  /** For a system with its own sign-in form. Prefer signInUrl: then your system never handles a password. */
  login(username: string, password: string): Promise<LoginResult> {
    return this.call('POST', '/auth/login', { username, password });
  }
  verifyMfa(mfaToken: string, code: string): Promise<{ status: 'ok' } & Tokens> {
    return this.call('POST', '/auth/mfa/verify', { mfa_token: mfaToken, code });
  }

  // ---- tokens ----

  /** Checks signature, issuer, audience and expiry. Needs no call to userauth, apart from fetching keys now and then. */
  async verify(accessToken: string): Promise<Claims> {
    try {
      const { payload } = await jwtVerify(accessToken, this.jwks, { issuer: this.issuer, audience: this.o.appCode, algorithms: ['RS256'], typ: 'at+jwt', requiredClaims: ['sub', 'sid', 'exp'] });
      return payload as unknown as Claims;
    } catch (e) {
      const badToken = e instanceof errors.JOSEError && !(e instanceof errors.JWKSTimeout) && e.code !== 'ERR_JOSE_GENERIC';
      if (badToken) throw new UserAuthError(401, 'invalid_token', 'The access token is not valid.');
      throw new UserAuthError(503, 'unavailable', 'The signing keys could not be loaded.');
    }
  }

  /**
   * Gets a new pair of tokens. A refresh token works once, and using it twice ends the chain, so parallel requests in
   * this process share one refresh. If your system runs on several servers, also hold a lock per user session and
   * read the stored tokens again once you have it.
   */
  refresh(refreshToken: string): Promise<Tokens> {
    const running = this.refreshes.get(refreshToken);
    if (running) return running;
    const p = this.call<Tokens>('POST', '/auth/refresh', { refresh_token: refreshToken });
    this.refreshes.set(refreshToken, p);
    const forget = () => void this.refreshes.delete(refreshToken);
    p.then(() => setTimeout(forget, REFRESH_REMEMBERED_MS).unref(), forget);
    return p;
  }

  /** Signs the user out of every system. */
  async logout(refreshToken: string): Promise<void> {
    await this.call('POST', '/auth/logout', { refresh_token: refreshToken });
  }

  // ---- what the user may do ----

  /** The branches in which the user has a permission: a list, or 'ALL'. Use it to filter lists and searches. */
  async branchesFor(claims: Pick<Claims, 'branches' | 'modules'>, permission: string): Promise<'ALL' | string[]> {
    const module = claims.modules[this.o.appCode];
    const scope = module && Object.hasOwn(module.permission_scope, permission) ? module.permission_scope[permission] : undefined;
    const own = claims.branches[0];
    if (!scope || !own || own === NO_BRANCH) return [];
    if (scope === 'ALL') return 'ALL';
    if (scope === 'OWN_BRANCH') return [own];
    return this.withChildren(own);
  }

  /** Whether the token gives a permission, and in this branch if you name one. */
  async can(claims: Pick<Claims, 'branches' | 'modules'>, permission: string, branch?: string): Promise<boolean> {
    if (branch === undefined) return claims.modules[this.o.appCode]?.permissions.includes(permission) ?? false;
    if (branch === NO_BRANCH) return false;
    const list = await this.branchesFor(claims, permission);
    return list === 'ALL' || list.includes(branch);
  }

  /** Asks userauth now. Call it just before an approval, a payment or anything else that cannot be taken back. */
  check(accessToken: string, permission?: string, branch?: string): Promise<LiveCheck> {
    return this.call('POST', '/auth/check', { access_token: accessToken, permission, branch });
  }
  /** Same as check, but throws unless the answer is yes. If userauth cannot be reached, it throws too. */
  async requireNow(accessToken: string, permission: string, branch?: string): Promise<LiveCheck & { active: true }> {
    const r = await this.check(accessToken, permission, branch);
    if (!r.active) throw new UserAuthError(401, 'session_ended', 'The session has ended. Sign in again.');
    if (!r.allowed) throw new UserAuthError(403, 'permission_denied', 'You do not have permission for this.');
    return r;
  }

  // ---- directory data ----

  me<T = Record<string, unknown>>(accessToken: string): Promise<T> {
    return this.call('GET', '/me', undefined, accessToken);
  }
  users(search?: string, page = 1): Promise<{ total: number; page: number; users: { id: string; username: string; name: string; active: boolean; home_branch: string }[] }> {
    return this.call('GET', `/users?${new URLSearchParams({ page: String(page), ...(search ? { search } : {}) })}`);
  }
  userBranches(userId: string): Promise<{ current: string; history: { branch: string; valid_from: string; valid_to: string | null }[] }> {
    return this.call('GET', `/users/${encodeURIComponent(userId)}/branches`);
  }
  /** Kept for five minutes. */
  branches(): Promise<Branch[]> {
    if (!this.branchCache || Date.now() - this.branchCache.at > BRANCHES_FRESH_MS) {
      const cache = { at: Date.now(), rows: this.call<Branch[]>('GET', '/branches') };
      this.branchCache = cache;
      cache.rows.catch(() => {
        if (this.branchCache === cache) this.branchCache = undefined;
      });
    }
    return this.branchCache.rows;
  }
  /** Call it when your system starts, so that administrators can build roles from its actions. It never removes one. */
  registerPermissions(permissions: { code: string; description?: string }[]): Promise<unknown> {
    return this.call('PUT', '/app/permissions', { permissions });
  }

  private async withChildren(code: string): Promise<string[]> {
    const all = await this.branches();
    const out = new Set<string>();
    const seen = new Set<string>();
    const walk = (c: string) => {
      if (seen.has(c)) return;
      seen.add(c);
      if (all.find((b) => b.code === c)?.status === 'ACTIVE') out.add(c);
      for (const b of all) if (b.parent_code === c) walk(b.code);
    };
    walk(code);
    return [...out];
  }
}
