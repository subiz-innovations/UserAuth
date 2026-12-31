import { Body, Controller, Get, Header, Headers, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Audit } from '../core/audit.js';
import { Db } from '../core/db.js';
import { AppError, notFound } from '../core/errors.js';
import { Access } from '../domain/access.js';
import { Applications } from '../domain/applications.js';
import { Keys } from '../domain/keys.js';
import { Login, RequestMeta } from '../domain/login.js';
import { Profiles } from '../domain/profiles.js';
import { Sessions } from '../domain/sessions.js';
import { Tokens } from '../domain/tokens.js';
import type { Application, User } from '../generated/prisma/client.js';
import { CallingApp, ClientGuard } from './guards.js';
import { Meta, Zod } from './util.js';

const str = z.string().min(1).max(4000);
const refresh = z.object({ refresh_token: str });
const permissionList = z.object({ permissions: z.array(z.object({ code: z.string().max(150), description: z.string().max(500).optional() })).max(500) });

@Controller('.well-known')
export class WellKnownController {
  constructor(private readonly keys: Keys) {}
  @Get('jwks.json')
  @Header('Cache-Control', 'public, max-age=300')
  jwks() {
    return this.keys.jwks();
  }
}

/** Called by a system's backend, which proves itself with its client ID and secret. */
@Controller('api/v1')
@UseGuards(ClientGuard)
export class ApiV1Controller {
  constructor(
    private readonly db: Db,
    private readonly login_: Login,
    private readonly tokens: Tokens,
    private readonly sessions: Sessions,
    private readonly apps: Applications,
    private readonly access: Access,
    private readonly audit: Audit,
  ) {}

  private async signIn(app: Application, user: User, amr: string[], meta: RequestMeta) {
    await this.tokens.assertAccess(user.id, app).catch(async (e) => {
      await this.audit.write({ id: user.id, name: user.username, ip: meta.ip }, { action: 'LOGIN', target: { id: user.id, name: user.username }, result: 'FAILURE', detail: { via: app.code, reason: 'no access to the system' } });
      throw e;
    });
    const { session } = await this.sessions.create(user, 'API', amr, meta);
    const actor = { id: user.id, name: user.username, ip: meta.ip };
    await this.audit.write(actor, { action: 'LOGIN', target: { id: user.id, name: user.username }, detail: { via: app.code, amr, session: session.id } });
    return { status: 'ok', ...(await this.tokens.start(user, app, session, actor, 'api')) };
  }

  @Post('auth/login') @HttpCode(200)
  async login(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(z.object({ username: str, password: str }))) b: { username: string; password: string }) {
    const r = await this.login_.apiLogin(app, b.username, b.password, meta);
    if ('mfaToken' in r) return { status: 'mfa_required', mfa_required: true, mfa_token: r.mfaToken, expires_in: 300 };
    return this.signIn(app, r.user, r.amr, meta);
  }
  @Post('auth/mfa/verify') @HttpCode(200)
  async mfa(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(z.object({ mfa_token: str, code: z.string().max(40) }))) b: { mfa_token: string; code: string }) {
    const r = await this.login_.apiMfa(app, b.mfa_token, b.code, meta);
    return this.signIn(app, r.user, r.amr, meta);
  }
  @Post('auth/exchange') @HttpCode(200)
  exchange(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(z.object({ code: str }))) b: { code: string }) {
    return this.tokens.exchange(app, b.code, meta.ip);
  }
  @Post('auth/refresh') @HttpCode(200)
  refresh(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(refresh)) b: { refresh_token: string }) {
    return this.tokens.refresh(app, b.refresh_token, meta.ip);
  }
  @Post('auth/logout') @HttpCode(204)
  async logout(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(refresh)) b: { refresh_token: string }) {
    await this.tokens.logout(app, b.refresh_token, meta.ip);
  }
  /** Live check. Call it before an approval, instead of trusting a token that may be 20 minutes old. */
  @Post('auth/check') @HttpCode(200)
  check(@CallingApp() app: Application, @Body(new Zod(z.object({ access_token: str, permission: z.string().max(150).optional(), branch: z.string().max(20).optional() }))) b: { access_token: string; permission?: string; branch?: string }) {
    return this.tokens.check(app, b.access_token, b.permission, b.branch);
  }

  // ---- directory data for systems ----

  @Get('app')
  async app(@CallingApp() app: Application) {
    const roles = await this.db.role.findMany({ where: { appId: app.id }, include: { permissions: { include: { permission: true } } }, orderBy: { code: 'asc' } });
    return { code: app.code, name: app.name, approval_levels: app.approvalLevels, roles: roles.map((r) => ({ code: r.code, name: r.name, status: r.status, permissions: r.permissions.map((p) => p.permission.code).sort() })) };
  }
  /** Lets a release register its new actions. It never removes one. */
  @Put('app/permissions')
  permissions(@CallingApp() app: Application, @Meta() meta: RequestMeta, @Body(new Zod(permissionList)) b: z.infer<typeof permissionList>) {
    return this.apps.savePermissions({ id: null, name: `system:${app.code}`, ip: meta.ip }, app.id, b.permissions);
  }
  /** Users who have access to the calling system. */
  @Get('users')
  async users(@CallingApp() app: Application, @Query(new Zod(z.object({ search: z.string().max(100).optional(), page: z.coerce.number().int().min(1).default(1) }))) q: { search?: string; page: number }) {
    const where = { applications: { some: { appId: app.id, status: 'ACTIVE' } }, ...(q.search ? { OR: [{ username: { contains: q.search } }, { displayName: { contains: q.search } }] } : {}) };
    const [total, rows] = await Promise.all([
      this.db.user.count({ where }),
      this.db.user.findMany({ where, orderBy: { username: 'asc' }, skip: (q.page - 1) * 100, take: 100, include: { branches: { where: { validTo: null } } } }),
    ]);
    return { total, page: q.page, users: rows.map((u) => ({ id: u.id, username: u.username, name: u.displayName, active: u.status === 'ACTIVE' && !u.adDisabled, home_branch: u.branches[0]?.branchCode ?? 'XXX' })) };
  }
  @Get('users/:id/branches')
  async userBranches(@CallingApp() app: Application, @Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.db.userApplication.findFirst({ where: { userId: id, appId: app.id, status: 'ACTIVE' } }))) throw notFound('User');
    const rows = await this.db.userBranch.findMany({ where: { userId: id }, orderBy: { validFrom: 'desc' } });
    return { current: rows.find((r) => !r.validTo)?.branchCode ?? 'XXX', history: rows.map((r) => ({ branch: r.branchCode, valid_from: r.validFrom, valid_to: r.validTo })) };
  }
  @Get('branches')
  async branches() {
    const rows = await this.db.branch.findMany({ where: { code: { not: 'XXX' } }, orderBy: { code: 'asc' } });
    return rows.map((b) => ({ code: b.code, name: b.name, parent_code: b.parentCode, status: b.status }));
  }
}

/** Called with a user's access token. */
@Controller('api/v1/me')
export class ApiMeController {
  constructor(
    private readonly tokens: Tokens,
    private readonly profiles: Profiles,
    private readonly access: Access,
  ) {}
  private read(authorization?: string) {
    if (!authorization?.startsWith('Bearer ')) throw new AppError(401, 'invalid_token', 'Send the access token as a Bearer token.');
    return this.tokens.read(authorization.slice(7));
  }
  @Get()
  async me(@Headers('authorization') a?: string) {
    const { user, app } = await this.read(a);
    await this.tokens.assertAccess(user.id, app);
    return this.profiles.forApplication(user.id, JSON.parse(app.profileFields) as string[]);
  }
  @Get('permissions')
  async permissions(@Headers('authorization') a?: string) {
    const { user, app } = await this.read(a);
    await this.tokens.assertAccess(user.id, app);
    const { granted: _g, ...rest } = await this.access.forUser(user.id, app);
    return rest;
  }
}
