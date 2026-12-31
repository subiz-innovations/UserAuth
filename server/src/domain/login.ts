import { Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { Actor, Audit } from '../core/audit.js';
import { config } from '../core/config.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { Db } from '../core/db.js';
import { AppError, badCredentials, badRequest } from '../core/errors.js';
import { RateLimit } from '../core/ratelimit.js';
import { RedisStore } from '../core/redis.js';
import { Directory, DirectoryUnavailable } from '../directory/directory.js';
import type { User } from '../generated/prisma/client.js';
import { Mfa } from './mfa.js';
import { Sessions } from './sessions.js';
import { Users } from './users.js';

const FLOW_SECONDS = 600;
const API_MFA_SECONDS = 300;
const MAX_CODE_TRIES = 5;

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}
type Step = 'mfa' | 'password' | 'enroll';
interface Flow {
  userId: string;
  amr: string[];
  step: Step;
  tries: number;
  secret?: string;
  /** Set when a system started the sign-in through the authentication API. */
  appId?: string;
}
export type WebResult = { status: 'ok'; sessionToken: string; recoveryCodes?: string[] } | { status: Step; token: string };

export const hashPassword = (p: string) => argon2.hash(p, { type: argon2.argon2id });

export function checkLocalPassword(p: string, username: string) {
  if (p.length < 14) throw badRequest('Use at least 14 characters.', 'weak_password');
  if (p.length > 256) throw badRequest('Use at most 256 characters.', 'weak_password');
  if (p.toLowerCase().includes(username.toLowerCase())) throw badRequest('The password must not contain the username.', 'weak_password');
  if (new Set(p).size < 6) throw badRequest('Use a less repetitive password.', 'weak_password');
}

@Injectable()
export class Login {
  constructor(
    private readonly db: Db,
    private readonly directory: Directory,
    private readonly users: Users,
    private readonly mfa: Mfa,
    private readonly sessions: Sessions,
    private readonly redis: RedisStore,
    private readonly limit: RateLimit,
    private readonly audit: Audit,
  ) {}

  /** Checks username and password. Every refusal looks the same to the caller, except what only the right password can reveal. */
  async authenticate(username: string, password: string, meta: RequestMeta, client?: { id: string; code: string }): Promise<User> {
    const via = client?.code ?? 'web';
    const name = username.trim().toLowerCase();
    const windowSeconds = config.LOGIN_WINDOW_MINUTES * 60;
    const sourceKey = client ? `client:${client.id}` : `ip:${meta.ip}`;
    const fail = async (reason: string, user?: { id?: string | null; name?: string | null }) => {
      // An unknown name is not recorded: people sometimes type their password into the wrong box.
      await this.audit.write({ id: null, name: user?.name ?? 'unknown user', ip: meta.ip }, { action: 'LOGIN', target: user, result: 'FAILURE', detail: { reason, via } });
      return badCredentials();
    };
    if (!name || !password || name.length > 256 || password.length > 256) throw await fail('empty or oversized input');
    await this.limit.reserve(sourceKey, client ? config.CLIENT_MAX_FAILURES_PER_MINUTE : config.IP_MAX_FAILURES, client ? 60 : 900);

    const local = await this.db.user.findFirst({ where: { username: name, authType: 'LOCAL' } });
    if (local) {
      const key = `login:${local.id}`;
      await this.limit.reserve(key, 5, windowSeconds);
      if (!(await argon2.verify(local.passwordHash!, password))) throw await fail('wrong password', { id: local.id, name: local.username });
      if (local.status !== 'ACTIVE') throw await fail('blocked', { id: local.id, name: local.username });
      await this.limit.reset(key);
      await this.limit.release(sourceKey);
      return local;
    }

    let userKey: string | undefined;
    try {
      const d = await this.directory.findByLogin(name);
      // Keyed by the account, not the typed text, so jdoe, DOMAIN\jdoe and jdoe@domain share one counter.
      const key = `login:${d ? d.guid : sha256(name)}`;
      await this.limit.reserve(key, await this.directory.maxFailures(), windowSeconds);
      userKey = key;
      const known = d ? await this.db.user.findFirst({ where: { objectGuid: d.guid } }) : null;
      const target = d ? { id: known?.id ?? null, name: d.username } : undefined;
      // An unknown name still costs a bind, so response time does not tell which names exist.
      const result = await this.directory.verifyPassword(d?.dn ?? `CN=userauth-no-such-user,${config.LDAP_SEARCH_BASES[0]}`, password);
      if (!d) throw await fail('unknown user');
      // AD lets accounts marked "password never expires" in even when a change is due, so the flag is checked too.
      if (result === 'must_change' || (result === 'ok' && d.mustChangePassword)) {
        await this.limit.reset(key);
        await this.limit.release(sourceKey);
        await this.audit.write({ id: known?.id ?? null, name: d.username, ip: meta.ip }, { action: 'LOGIN', target, result: 'FAILURE', detail: { reason: 'password must be changed in AD', via } });
        throw new AppError(403, 'password_change_required', 'Your password must be changed first. Change it in Windows (press Ctrl+Alt+Del and choose Change a password), then sign in here again.');
      }
      if (result !== 'ok') throw await fail(result, target);
      if (d.disabled) throw await fail('disabled', target);
      await this.limit.reset(key);
      await this.limit.release(sourceKey);
      const { user } = await this.users.upsertFromDirectory(d);
      if (user.status !== 'ACTIVE') {
        await fail('blocked in userauth', { id: user.id, name: user.username });
        throw new AppError(403, 'account_blocked', 'Your account is blocked in userauth. Contact an administrator.');
      }
      return user;
    } catch (e) {
      if (e instanceof DirectoryUnavailable) {
        if (userKey) await this.limit.release(userKey);
        await this.limit.release(sourceKey);
      }
      throw e;
    }
  }

  private async saveFlow(f: Flow) {
    const token = randomToken();
    await this.redis.setJson(`flow:${sha256(token)}`, f, f.appId ? API_MFA_SECONDS : FLOW_SECONDS);
    return token;
  }
  private async takeFlow(token: string, step: Step, appId?: string): Promise<Flow> {
    const f = await this.redis.takeJson<Flow>(`flow:${sha256(token)}`);
    if (!f || f.step !== step || f.appId !== appId) throw new AppError(401, 'flow_expired', 'This sign-in has expired. Start again.');
    return f;
  }
  private async userOf(f: Flow) {
    const user = await this.db.user.findUniqueOrThrow({ where: { id: f.userId } });
    if (user.status !== 'ACTIVE' || user.adDisabled) throw badCredentials();
    return user;
  }

  private async nextStep(user: User, amr: string[]): Promise<Step | null> {
    const m = await this.mfa.state(user.id);
    if (m.required && m.enrolled && !amr.includes('otp')) return 'mfa';
    if (user.authType === 'LOCAL' && user.mustChangePassword) return 'password';
    if (m.required && !m.enrolled) return 'enroll';
    return null;
  }

  private async advance(user: User, amr: string[], meta: RequestMeta, recoveryCodes?: string[]): Promise<WebResult> {
    const step = await this.nextStep(user, amr);
    if (step) return { status: step, token: await this.saveFlow({ userId: user.id, amr, step, tries: 0 }) };
    const { session, token } = await this.sessions.create(user, 'WEB', amr, meta);
    await this.audit.write({ id: user.id, name: user.username, ip: meta.ip }, { action: 'LOGIN', target: { id: user.id, name: user.username }, detail: { via: 'web', amr, session: session.id } });
    return { status: 'ok', sessionToken: token!, recoveryCodes };
  }

  async webLogin(username: string, password: string, meta: RequestMeta) {
    return this.advance(await this.authenticate(username, password, meta), ['pwd'], meta);
  }

  /** Checks a code. A wrong one gives a fresh token until the tries run out, so each token is used once. */
  private async checkCode(f: Flow, user: User, code: string, meta: RequestMeta) {
    const r = await this.mfa.verify(user.id, code);
    const actor: Actor = { id: user.id, name: user.username, ip: meta.ip };
    const target = { id: user.id, name: user.username };
    if (!r.ok) {
      await this.audit.write(actor, { action: 'MFA_CODE', target, result: 'FAILURE' });
      const tries = f.tries + 1;
      if (tries >= MAX_CODE_TRIES) throw new AppError(401, 'flow_expired', 'Too many wrong codes. Start again.');
      throw new AppError(401, 'invalid_mfa_code', 'That code is not correct or was already used.', { mfa_token: await this.saveFlow({ ...f, tries }) });
    }
    if (r.method === 'recovery') await this.audit.write(actor, { action: 'MFA_RECOVERY_CODE_USED', target, detail: { left: r.left } });
  }

  async webMfa(token: string, code: string, meta: RequestMeta) {
    const f = await this.takeFlow(token, 'mfa');
    const user = await this.userOf(f);
    await this.checkCode(f, user, code, meta);
    return this.advance(user, [...f.amr, 'otp'], meta);
  }

  /** Local super admins only. AD users change their password in Windows. */
  async webChangePassword(token: string, newPassword: string, meta: RequestMeta) {
    const f = await this.takeFlow(token, 'password');
    const user = await this.userOf(f);
    try {
      checkLocalPassword(newPassword, user.username);
      if (await argon2.verify(user.passwordHash!, newPassword)) throw badRequest('Choose a password you have not used before.', 'weak_password');
    } catch (e) {
      if (e instanceof AppError) throw new AppError(400, e.code, e.message, { token: await this.saveFlow(f) });
      throw e;
    }
    const passwordHash = await hashPassword(newPassword);
    const updated = await this.db.$transaction(async (tx) => {
      const actor = { id: user.id, name: user.username, ip: meta.ip };
      await this.audit.write(actor, { action: 'LOCAL_PASSWORD_CHANGED', target: { id: user.id, name: user.username } }, tx);
      await this.sessions.revokeAll(user, 'Password changed', actor, tx);
      return tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: false } });
    });
    return this.advance(updated, f.amr, meta);
  }

  async webEnrollStart(token: string) {
    const f = await this.takeFlow(token, 'enroll');
    const user = await this.userOf(f);
    const { secret, qr } = await this.mfa.newEnrolment(user.username);
    return { token: await this.saveFlow({ ...f, secret }), secret, qr };
  }
  async webEnrollConfirm(token: string, code: string, meta: RequestMeta) {
    const f = await this.takeFlow(token, 'enroll');
    const user = await this.userOf(f);
    if (!f.secret) throw badRequest('Start the enrolment first.');
    if ((await this.mfa.state(user.id)).enrolled) throw new AppError(409, 'already_enrolled', 'An authenticator app is already set up. Sign in again.');
    const codes = await this.mfa.confirmEnrolment(user.id, f.secret, code.replace(/\s/g, ''));
    if (!codes) {
      if (f.tries + 1 >= MAX_CODE_TRIES) throw new AppError(401, 'flow_expired', 'Too many wrong codes. Start again.');
      throw new AppError(400, 'invalid_mfa_code', 'That code is not correct. Check the clock on your phone and try the next code.', { token: await this.saveFlow({ ...f, tries: f.tries + 1 }) });
    }
    await this.audit.write({ id: user.id, name: user.username, ip: meta.ip }, { action: 'MFA_ENROLLED', target: { id: user.id, name: user.username } });
    return this.advance(user, [...f.amr, 'otp'], meta, codes);
  }

  // ---- authentication API ----

  async apiLogin(app: { id: string; code: string }, username: string, password: string, meta: RequestMeta): Promise<{ user: User; amr: string[] } | { mfaToken: string }> {
    const user = await this.authenticate(username, password, meta, app);
    const step = await this.nextStep(user, ['pwd']);
    if (step === 'mfa') return { mfaToken: await this.saveFlow({ userId: user.id, amr: ['pwd'], step, tries: 0, appId: app.id }) };
    if (step === 'password') throw new AppError(403, 'password_change_required', 'Change the password on the userauth web page first.', { url: `${config.PUBLIC_URL}/login` });
    if (step === 'enroll') throw new AppError(403, 'mfa_enrollment_required', 'Set up an authenticator app on the userauth web page first.', { url: `${config.PUBLIC_URL}/login` });
    return { user, amr: ['pwd'] };
  }
  async apiMfa(app: { id: string }, token: string, code: string, meta: RequestMeta) {
    const f = await this.takeFlow(token, 'mfa', app.id);
    const user = await this.userOf(f);
    await this.checkCode(f, user, code, meta);
    return { user, amr: [...f.amr, 'otp'] };
  }
}
