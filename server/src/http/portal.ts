import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Audit } from '../core/audit.js';
import { Db } from '../core/db.js';
import { AppError, notFound } from '../core/errors.js';
import { Access } from '../domain/access.js';
import { Login, RequestMeta, WebResult } from '../domain/login.js';
import { Profiles } from '../domain/profiles.js';
import { Sessions } from '../domain/sessions.js';
import { Tokens } from '../domain/tokens.js';
import type { AdminActor } from '../domain/user-admin.js';
import type { Session, User } from '../generated/prisma/client.js';
import { CurrentSession, Me, PortalGuard } from './guards.js';
import { assertSameOrigin, clearSession, Meta, readCookie, setSession, Zod } from './util.js';

const str = z.string().max(1000);
const token = z.object({ token: str });
const withCode = z.object({ token: str, code: z.string().max(40) });

/** Browser sign-in, one step at a time. */
@Controller('api/portal/auth')
export class PortalAuthController {
  constructor(
    private readonly login_: Login,
    private readonly sessions: Sessions,
    private readonly audit: Audit,
  ) {}

  private finish(res: Response, r: WebResult) {
    if (r.status !== 'ok') return r;
    setSession(res, r.sessionToken);
    return { status: 'ok', recoveryCodes: r.recoveryCodes };
  }

  @Post('login') @HttpCode(200)
  async login(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Meta() meta: RequestMeta, @Body(new Zod(z.object({ username: str, password: str }))) b: { username: string; password: string }) {
    assertSameOrigin(req);
    const old = await this.sessions.byCookie(readCookie(req), false);
    const r = await this.login_.webLogin(b.username, b.password, meta);
    if (old) await this.sessions.revoke(old.id, 'Signed in again');
    return this.finish(res, r);
  }
  @Post('mfa') @HttpCode(200)
  async mfa(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Meta() meta: RequestMeta, @Body(new Zod(withCode)) b: { token: string; code: string }) {
    assertSameOrigin(req);
    return this.finish(res, await this.login_.webMfa(b.token, b.code, meta));
  }
  @Post('password') @HttpCode(200)
  async password(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Meta() meta: RequestMeta, @Body(new Zod(z.object({ token: str, newPassword: str }))) b: { token: string; newPassword: string }) {
    assertSameOrigin(req);
    return this.finish(res, await this.login_.webChangePassword(b.token, b.newPassword, meta));
  }
  @Post('enroll/start') @HttpCode(200)
  enrollStart(@Req() req: Request, @Body(new Zod(token)) b: { token: string }) {
    assertSameOrigin(req);
    return this.login_.webEnrollStart(b.token);
  }
  @Post('enroll/confirm') @HttpCode(200)
  async enrollConfirm(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Meta() meta: RequestMeta, @Body(new Zod(withCode)) b: { token: string; code: string }) {
    assertSameOrigin(req);
    return this.finish(res, await this.login_.webEnrollConfirm(b.token, b.code, meta));
  }
  @Post('logout') @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Meta() meta: RequestMeta) {
    assertSameOrigin(req);
    const s = await this.sessions.byCookie(readCookie(req), false);
    if (s) {
      await this.sessions.revoke(s.id, 'Signed out');
      await this.audit.write({ id: s.userId, name: s.user.username, ip: meta.ip }, { action: 'LOGOUT', target: { id: s.userId, name: s.user.username } });
    }
    clearSession(res);
  }
}

/** The signed-in user's own dashboard and profile. */
@Controller('api/portal')
@UseGuards(PortalGuard)
export class PortalController {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly profiles: Profiles,
    private readonly tokens: Tokens,
    private readonly audit: Audit,
  ) {}

  @Get('me')
  async me(@CurrentSession() s: Session & { user: User }) {
    const [roles, notifications] = await Promise.all([
      this.access.globalRoles(s.userId),
      this.db.notification.findMany({ where: { userId: s.userId, readAt: null }, orderBy: { createdAt: 'desc' }, take: 20 }),
    ]);
    return { id: s.userId, username: s.user.username, displayName: s.user.displayName, roles, isAdmin: roles.some((r) => r.endsWith('ADMIN')), isSuperAdmin: roles.includes('SUPER_ADMIN'), notifications };
  }
  @Get('profile')
  profile(@CurrentSession() s: Session) {
    return this.profiles.full(s.userId);
  }
  @Post('notifications/read') @HttpCode(204)
  async read(@CurrentSession() s: Session) {
    await this.db.notification.updateMany({ where: { userId: s.userId, readAt: null }, data: { readAt: new Date() } });
  }

  @Get('apps')
  async apps(@CurrentSession() s: Session) {
    const rows = await this.db.application.findMany({
      where: { status: 'ACTIVE', users: { some: { userId: s.userId, status: 'ACTIVE' } } },
      select: { id: true, code: true, name: true, icon: true },
      orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }],
    });
    return rows.map(({ icon, ...a }) => ({ ...a, icon: icon ? `data:image/png;base64,${Buffer.from(icon).toString('base64')}` : null }));
  }

  private async open(s: Session & { user: User }, actor: AdminActor, where: { id: string } | { clientId: string }, redirectUri?: string, state?: string) {
    const app = await this.db.application.findUnique({ where });
    if (!app) throw notFound('System');
    if (redirectUri !== undefined && !(JSON.parse(app.redirectUris) as string[]).includes(redirectUri)) throw new AppError(400, 'invalid_redirect_uri', 'This return address is not registered for the system.');
    try {
      await this.tokens.assertAccess(s.userId, app);
    } catch (e) {
      await this.audit.write(actor, { action: 'APPLICATION_OPENED', target: { id: app.id, name: app.code }, result: 'FAILURE', detail: { reason: 'no access' } });
      throw e;
    }
    const url = new URL(redirectUri ?? app.launchUrl);
    url.searchParams.set('code', await this.tokens.createLaunchCode(s.userId, s.id, app));
    if (state !== undefined) url.searchParams.set('state', state);
    await this.audit.write(actor, { action: 'APPLICATION_OPENED', target: { id: app.id, name: app.code } });
    return { url: url.href };
  }

  /** Dashboard icon. */
  @Post('apps/:id/launch') @HttpCode(200)
  launch(@CurrentSession() s: Session & { user: User }, @Me() actor: AdminActor, @Param('id', ParseUUIDPipe) id: string) {
    return this.open(s, actor, { id });
  }
  /** A system sent its user here to sign in: /sso?client_id=...&redirect_uri=...&state=... */
  @Post('sso') @HttpCode(200)
  sso(@CurrentSession() s: Session & { user: User }, @Me() actor: AdminActor, @Body(new Zod(z.object({ clientId: str, redirectUri: str, state: str.optional() }))) b: { clientId: string; redirectUri: string; state?: string }) {
    return this.open(s, actor, { clientId: b.clientId }, b.redirectUri, b.state);
  }
}
