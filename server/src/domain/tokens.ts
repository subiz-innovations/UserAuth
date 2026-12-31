import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { Actor, Audit } from '../core/audit.js';
import { config } from '../core/config.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { Db } from '../core/db.js';
import { AppError } from '../core/errors.js';
import { RedisStore } from '../core/redis.js';
import type { Application, Session, User } from '../generated/prisma/client.js';
import { Access } from './access.js';
import { ALG, Keys } from './keys.js';
import { Sessions } from './sessions.js';
import { Settings } from './settings.js';
import { Users } from './users.js';

export const LAUNCH_CODE_SECONDS = 45;
const noAccess = () => new AppError(403, 'no_application_access', 'You do not have access to this system.');
/** One answer for expired, revoked, reused and foreign refresh tokens. */
const invalidGrant = () => new AppError(401, 'invalid_grant', 'The session has ended. Sign in again.');

export interface TokenResponse {
  token_type: 'Bearer';
  access_token: string;
  expires_in: number;
  refresh_token: string;
}

@Injectable()
export class Tokens {
  constructor(
    private readonly db: Db,
    private readonly keys: Keys,
    private readonly access: Access,
    private readonly sessions: Sessions,
    private readonly settings: Settings,
    private readonly users: Users,
    private readonly redis: RedisStore,
    private readonly audit: Audit,
  ) {}

  private async sign(user: User, app: Application, session: Session, claims: Awaited<ReturnType<Access['forUser']>>) {
    const s = await this.settings.get();
    const fields = new Set(JSON.parse(app.profileFields) as string[]);
    const profile = await this.db.userDirectoryProfile.findUnique({ where: { userId: user.id }, select: { employeeId: true, department: true, title: true } });
    const left = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);
    const ttl = Math.min(s.accessTokenMinutes * 60, left);
    const optional = { email: user.email, employee_id: profile?.employeeId, department: profile?.department, title: profile?.title };
    const { granted: _granted, ...rest } = claims;
    const { kid, privateKey } = this.keys.signer();
    const token = await new SignJWT({
      sid: session.id,
      username: user.username,
      name: user.displayName,
      ...Object.fromEntries(Object.entries(optional).filter(([k, v]) => v && fields.has(k))),
      ...rest,
      amr: session.amr.split(' '),
    })
      .setProtectedHeader({ alg: ALG, kid, typ: 'at+jwt' })
      .setIssuer(config.PUBLIC_URL)
      .setAudience(app.code)
      .setSubject(user.id)
      .setIssuedAt()
      .setExpirationTime(`${ttl}s`)
      .setJti(randomUUID())
      .sign(privateKey);
    return { token, ttl };
  }

  private async issue(user: User, app: Application, session: Session, chainId: string): Promise<TokenResponse> {
    const claims = await this.access.forUser(user.id, app);
    if (!claims.granted) throw noAccess();
    const { token, ttl } = await this.sign(user, app, session, claims);
    const refresh = randomToken();
    await this.db.refreshToken.create({ data: { tokenHash: sha256(refresh), chainId, sessionId: session.id, appId: app.id, expiresAt: session.expiresAt } });
    return { token_type: 'Bearer', access_token: token, expires_in: ttl, refresh_token: refresh };
  }

  /** First tokens for a system within a session. */
  async start(user: User, app: Application, session: Session, actor: Actor, via: string) {
    const res = await this.issue(user, app, session, randomUUID());
    await this.audit.write(actor, { action: 'TOKEN_ISSUED', target: { id: user.id, name: user.username }, detail: { application: app.code, via, session: session.id } });
    return res;
  }

  async assertAccess(userId: string, app: Application) {
    if (app.status !== 'ACTIVE') throw noAccess();
    const g = await this.db.userApplication.findUnique({ where: { userId_appId: { userId, appId: app.id } } });
    if (g?.status !== 'ACTIVE') throw noAccess();
  }

  async refresh(app: Application, token: string, ip?: string): Promise<TokenResponse> {
    const row = await this.db.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { session: { include: { user: true } } } });
    const client: Actor = { id: null, name: `system:${app.code}`, ip };
    if (!row || row.appId !== app.id) throw invalidGrant();
    const target = { id: row.session.user.id, name: row.session.user.username };
    const reused = async () => {
      await this.db.refreshToken.updateMany({ where: { chainId: row.chainId, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.write(client, { action: 'REFRESH_TOKEN_REUSED', target, result: 'FAILURE', detail: { application: app.code, session: row.sessionId } });
      return invalidGrant();
    };
    if (row.usedAt) throw await reused();
    if (row.revokedAt || row.expiresAt <= new Date()) throw invalidGrant();

    const denied = async (reason: string) => {
      await this.audit.write(client, { action: 'TOKEN_REFRESH_DENIED', target, result: 'FAILURE', detail: { application: app.code, reason } });
      return invalidGrant();
    };
    if (!(await this.users.stillEnabled(row.session.user))) throw await denied('disabled in Active Directory');
    const session = await this.sessions.byId(row.sessionId, true);
    if (!session) throw await denied('session ended or user blocked');
    await this.assertAccess(session.userId, app).catch(async () => {
      throw await denied('no access to the system');
    });
    // Only one of several parallel requests can win this update.
    const { count } = await this.db.refreshToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null }, data: { usedAt: new Date() } });
    if (count !== 1) throw await reused();
    return this.issue(session.user, app, session, row.chainId);
  }

  /** Ends the whole session, in every system. */
  async logout(app: Application, token: string, ip?: string) {
    const row = await this.db.refreshToken.findUnique({ where: { tokenHash: sha256(token) }, include: { session: { include: { user: true } } } });
    if (!row || row.appId !== app.id) return;
    await this.sessions.revoke(row.sessionId, `Signed out in ${app.code}`);
    await this.audit.write({ id: row.session.userId, name: row.session.user.username, ip }, { action: 'LOGOUT', target: { id: row.session.userId, name: row.session.user.username }, detail: { application: app.code } });
  }

  // ---- one-time launch codes ----

  async createLaunchCode(userId: string, sessionId: string, app: Application) {
    const code = randomToken();
    await this.redis.setJson(`launch:${sha256(code)}`, { userId, sessionId, appId: app.id }, LAUNCH_CODE_SECONDS);
    return code;
  }

  async exchange(app: Application, code: string, ip?: string) {
    const fail = async (reason: string) => {
      await this.audit.write({ id: null, name: `system:${app.code}`, ip }, { action: 'LAUNCH_CODE_REJECTED', result: 'FAILURE', detail: { application: app.code, reason } });
      return new AppError(401, 'invalid_code', 'This sign-in link has expired or was already used. Open the system again.');
    };
    // Taking the code deletes it, so even a wrong system asking burns it.
    const data = await this.redis.takeJson<{ userId: string; sessionId: string; appId: string }>(`launch:${sha256(code)}`);
    if (!data) throw await fail('unknown, expired or already used');
    if (data.appId !== app.id) throw await fail('issued to another system');
    const session = await this.sessions.byId(data.sessionId, true);
    if (!session) throw await fail('session ended');
    await this.assertAccess(session.userId, app);
    return this.start(session.user, app, session, { id: session.userId, name: session.user.username, ip }, 'launch');
  }

  // ---- reading tokens back ----

  /** Verifies a token of any registered system and loads its live session. */
  async read(token: string, app?: Application) {
    let payload;
    try {
      ({ payload } = await jwtVerify(token, (h) => this.keys.publicKey(h.kid), { issuer: config.PUBLIC_URL, algorithms: [ALG], typ: 'at+jwt', ...(app ? { audience: app.code } : {}) }));
    } catch {
      throw new AppError(401, 'invalid_token', 'The access token is not valid.');
    }
    const target = app ?? (await this.db.application.findUnique({ where: { code: String(payload.aud) } }));
    const session = await this.sessions.byId(String(payload.sid));
    if (!target || target.status !== 'ACTIVE' || !session || session.userId !== payload.sub) throw new AppError(401, 'session_ended', 'The session has ended. Sign in again.');
    return { payload, session, user: session.user, app: target };
  }

  /** Live check before a sensitive step: the session, the account in AD, the grant, the permission and the branch as they are now. */
  async check(app: Application, token: string, permission?: string, branch?: string) {
    const no = (reason: string) => ({ active: false, allowed: false, reason });
    let t;
    try {
      t = await this.read(token, app);
    } catch {
      return no('session_ended');
    }
    if (!(await this.users.stillEnabled(t.user, 5_000))) return no('account_disabled');
    const a = await this.access.forUser(t.user.id, app);
    if (!a.granted) return no('no_application_access');
    const { granted: _g, ...rest } = a;
    const allowed = permission ? await this.access.allows(a, app.code, permission, branch) : true;
    return { active: true, allowed, reason: allowed ? null : 'permission_denied', sub: t.user.id, ...rest };
  }
}
