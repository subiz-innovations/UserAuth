import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import { Audit } from '../core/audit.js';
import { Db } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { Directory } from '../directory/directory.js';
import { Access, SCOPES } from '../domain/access.js';
import { Applications, PROFILE_FIELDS } from '../domain/applications.js';
import { Branches } from '../domain/branches.js';
import { Profiles } from '../domain/profiles.js';
import { Sessions } from '../domain/sessions.js';
import { AdminActor, UserAdmin } from '../domain/user-admin.js';
import { Users } from '../domain/users.js';
import type { Prisma } from '../generated/prisma/client.js';
import { AdminOnly, Me, PortalGuard } from './guards.js';
import { csv, Zod } from './util.js';

const uuid = z.uuid();
const reason = z.string().trim().min(5, 'give a reason of at least 5 characters').max(500);
const status = z.enum(['ACTIVE', 'INACTIVE']);
const text = (n: number) => z.string().trim().max(n);
const optional = (n: number) => text(n).nullish().transform((v) => v || null);
const paging = { page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(200).default(25) };
const Id = () => Param('id', ParseUUIDPipe);

const userQuery = z.object({ ...paging, search: text(100).optional(), filter: z.enum(['all', 'blocked', 'ad_disabled', 'no_branch', 'admins', 'no_mfa']).default('all'), branch: text(20).optional(), appId: uuid.optional() });
const branchBody = z.object({ name: text(200).min(1), parentCode: optional(20), adValue: optional(256), status: status.default('ACTIVE') });
const branchCode = z.string().trim().regex(/^[A-Za-z0-9_-]{1,20}$/, 'use letters, digits, - and _ (at most 20)');
const settingsBody = z.object({
  branchSource: z.enum(['AD', 'LOCAL']),
  adBranchAttribute: z.string().trim().regex(/^[A-Za-z][A-Za-z0-9-]{0,127}$/, 'is not an attribute name').nullish().transform((v) => v || null),
  accessTokenMinutes: z.number().int().min(1).max(60),
  sessionIdleMinutes: z.number().int().min(5).max(480),
  sessionAbsoluteMinutes: z.number().int().min(15).max(1440),
});
const appBody = z.object({
  name: text(200).min(1), launchUrl: text(1000), redirectUris: z.array(text(1000)).min(1).max(20), profileFields: z.array(text(140)).max(60),
  receiveAllModules: z.boolean().default(false), approvalLevels: z.union([z.literal(2), z.literal(3)]).default(3), displayOrder: z.number().int().min(0).max(9999).default(0), status: status.default('ACTIVE'),
});
const appCreate = appBody.extend({ code: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/, 'use small letters, digits and -'), withTemplates: z.boolean().default(true) });
const roleBody = z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,49}$/, 'use capital letters, digits and _'), name: text(200).min(1), description: optional(500), sensitive: z.boolean().default(false), status: status.default('ACTIVE'), permissionIds: z.array(uuid).max(500).default([]) });
const permissionBody = z.object({ code: text(150).min(3), description: optional(500), status: status.default('ACTIVE') });
const grantBody = z.object({ roleId: uuid, scope: z.enum(SCOPES), validFrom: z.iso.datetime({ offset: true }).nullish().transform((v) => v ?? null), validTo: z.iso.datetime({ offset: true }).nullish().transform((v) => v ?? null), reason: text(500).optional() });
const auditQuery = z.object({ ...paging, action: text(60).optional(), search: text(100).optional(), result: z.enum(['SUCCESS', 'FAILURE']).optional(), from: z.iso.datetime({ offset: true }).optional(), to: z.iso.datetime({ offset: true }).optional(), targetId: text(64).optional() });

@Controller('api/portal/admin')
@AdminOnly()
@UseGuards(PortalGuard)
export class AdminController {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly access: Access,
    private readonly admin: UserAdmin,
    private readonly users: Users,
    private readonly branches: Branches,
    private readonly apps: Applications,
    private readonly sessions: Sessions,
    private readonly profiles: Profiles,
    private readonly directory: Directory,
  ) {}

  // ---- overview ----

  @Get('overview')
  async overview() {
    const day = new Date(Date.now() - 86_400_000);
    const now = new Date();
    const [users, blocked, adDisabled, noBranch, sessions, pending, loginsOk, loginsFailed, apps, lastSync] = await Promise.all([
      this.db.user.count({ where: { authType: 'AD' } }),
      this.db.user.count({ where: { status: 'BLOCKED' } }),
      this.db.user.count({ where: { adDisabled: true } }),
      this.db.userBranch.count({ where: { branchCode: 'XXX', validTo: null, user: { adDisabled: false, authType: 'AD' } } }),
      this.db.session.count({ where: await this.liveSessions() }),
      this.db.changeRequest.count({ where: { status: 'PENDING', expiresAt: { gt: now } } }),
      this.db.auditLog.count({ where: { action: 'LOGIN', result: 'SUCCESS', time: { gt: day } } }),
      this.db.auditLog.count({ where: { action: 'LOGIN', result: 'FAILURE', time: { gt: day } } }),
      this.db.application.count({ where: { status: 'ACTIVE' } }),
      this.users.lastSync(),
    ]);
    return { users, blocked, adDisabled, noBranch, sessions, pending, loginsOk, loginsFailed, apps, lastSync };
  }
  private async liveSessions(): Promise<Prisma.SessionWhereInput> {
    const s = await this.db.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
    return { revokedAt: null, expiresAt: { gt: new Date() }, lastActivityAt: { gt: new Date(Date.now() - s.sessionIdleMinutes * 60_000) } };
  }

  // ---- users ----

  @Get('users')
  async listUsers(@Query(new Zod(userQuery)) q: z.infer<typeof userQuery>) {
    const admins: Prisma.UserWhereInput = { roles: { some: { role: { appId: null, code: { in: ['ADMIN', 'SUPER_ADMIN'] } } } } };
    const where: Prisma.UserWhereInput = {
      AND: [
        q.search ? { OR: [{ username: { contains: q.search } }, { displayName: { contains: q.search } }, { email: { contains: q.search } }, { profile: { employeeId: q.search } }] } : {},
        q.filter === 'blocked' ? { status: 'BLOCKED' } : {},
        q.filter === 'ad_disabled' ? { adDisabled: true } : {},
        q.filter === 'no_branch' ? { authType: 'AD', adDisabled: false, branches: { some: { validTo: null, branchCode: 'XXX' } } } : {},
        q.filter === 'admins' ? admins : {},
        q.filter === 'no_mfa' ? { OR: [{ mfa: null }, { mfa: { secretEncrypted: null } }] } : {},
        q.branch ? { branches: { some: { validTo: null, branchCode: q.branch } } } : {},
        q.appId ? { applications: { some: { appId: q.appId, status: 'ACTIVE' } } } : {},
      ],
    };
    const [total, rows] = await Promise.all([
      this.db.user.count({ where }),
      this.db.user.findMany({
        where, orderBy: { displayName: 'asc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        select: { id: true, username: true, displayName: true, email: true, status: true, adDisabled: true, authType: true, lastLoginAt: true, profile: { select: { department: true, title: true } }, mfa: { select: { required: true, enrolledAt: true } }, branches: { where: { validTo: null }, select: { branchCode: true } }, roles: { where: { role: { appId: null } }, select: { role: { select: { code: true } } } } },
      }),
    ]);
    return {
      total,
      rows: rows.map(({ profile, mfa, branches, roles, ...u }) => {
        const globalRoles = roles.map((r) => r.role.code);
        return { ...u, department: profile?.department ?? null, title: profile?.title ?? null, branch: branches[0]?.branchCode ?? null, globalRoles, mfa: mfa?.enrolledAt ? 'on' : mfa?.required || globalRoles.some((r) => r.endsWith('ADMIN')) ? 'waiting' : 'off' };
      }),
    };
  }

  @Get('users/:id')
  async getUser(@Me() actor: AdminActor, @Id() id: string) {
    const [profile, u, branchHistory, apps, roles, mfa, sessions, pending] = await Promise.all([
      this.profiles.full(id),
      this.db.user.findUniqueOrThrow({ where: { id }, select: { status: true, adDisabled: true, lastLoginAt: true, lastSyncAt: true, createdAt: true } }),
      this.db.userBranch.findMany({ where: { userId: id }, include: { branch: { select: { name: true } } }, orderBy: { validFrom: 'desc' } }),
      this.db.userApplication.findMany({ where: { userId: id, status: 'ACTIVE' }, include: { app: { select: { code: true, name: true, status: true } } } }),
      this.db.userRole.findMany({ where: { userId: id }, include: { role: { select: { code: true, name: true, appId: true, status: true, sensitive: true } } } }),
      this.db.userMfa.findUnique({ where: { userId: id }, select: { required: true, enrolledAt: true } }),
      this.db.session.findMany({ where: { userId: id, ...(await this.liveSessions()) }, select: { id: true, kind: true, ip: true, userAgent: true, createdAt: true, lastActivityAt: true }, orderBy: { createdAt: 'desc' } }),
      this.db.changeRequest.findMany({ where: { targetUserId: id, status: { in: ['PENDING', 'APPROVED'] }, expiresAt: { gt: new Date() } } }),
    ]);
    const globalRoles = roles.filter((r) => !r.role.appId).map((r) => r.role.code);
    const isAdmin = globalRoles.some((r) => r.endsWith('ADMIN'));
    return {
      profile, ...u, globalRoles, isAdmin, branchHistory, apps, roles: roles.filter((r) => r.role.appId), sessions, pending,
      mfa: { required: isAdmin || (mfa?.required ?? false), mandatory: isAdmin, enrolledAt: mfa?.enrolledAt ?? null },
      canChange: id !== actor.id && (actor.superAdmin || !isAdmin),
      canResetPassword: this.directory.canResetPasswords && profile.auth_type === 'AD' && !isAdmin && id !== actor.id,
    };
  }

  @Post('users/:id/block') @HttpCode(204)
  block(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ blocked: z.boolean(), reason }))) b: { blocked: boolean; reason: string }) {
    return this.admin.setBlocked(a, id, b.blocked, b.reason);
  }
  @Post('users/:id/branch') @HttpCode(204)
  async setBranch(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ code: text(20), reason: text(500).optional() }))) b: { code: string; reason?: string }) {
    await this.admin.target(a, id);
    await this.branches.assign(a, id, b.code, b.reason);
  }
  @Post('users/mfa') @HttpCode(200)
  async setMfa(@Me() a: AdminActor, @Body(new Zod(z.object({ userIds: z.array(uuid).min(1).max(500), required: z.boolean() }))) b: { userIds: string[]; required: boolean }) {
    const failed: { id: string; message: string }[] = [];
    for (const id of new Set(b.userIds)) {
      try {
        await this.admin.setMfa(a, id, b.required);
      } catch (e) {
        failed.push({ id, message: (e as Error).message });
      }
    }
    return { changed: new Set(b.userIds).size - failed.length, failed };
  }
  @Post('users/:id/mfa/reset') @HttpCode(204)
  resetMfa(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ reason }))) b: { reason: string }) {
    return this.admin.resetMfa(a, id, b.reason);
  }
  @Put('users/:id/apps/:appId') @HttpCode(204)
  grantApp(@Me() a: AdminActor, @Id() id: string, @Param('appId', ParseUUIDPipe) appId: string) {
    return this.admin.setApplication(a, id, appId, true);
  }
  @Delete('users/:id/apps/:appId') @HttpCode(204)
  revokeApp(@Me() a: AdminActor, @Id() id: string, @Param('appId', ParseUUIDPipe) appId: string) {
    return this.admin.setApplication(a, id, appId, false);
  }
  @Post('users/:id/roles') @HttpCode(200)
  assignRole(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(grantBody)) b: z.infer<typeof grantBody>) {
    const { reason: why, ...grant } = b;
    return this.admin.assignRole(a, id, grant, why);
  }
  @Delete('users/:id/roles/:roleId') @HttpCode(204)
  removeRole(@Me() a: AdminActor, @Id() id: string, @Param('roleId', ParseUUIDPipe) roleId: string) {
    return this.admin.removeRole(a, id, roleId);
  }
  @Post('users/:id/admin') @HttpCode(202)
  async grantAdmin(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ reason }))) b: { reason: string }) {
    return { requestId: await this.admin.requestAdmin(a, id, b.reason) };
  }
  @Delete('users/:id/admin') @HttpCode(204)
  removeAdmin(@Me() a: AdminActor, @Id() id: string) {
    return this.admin.removeAdmin(a, id);
  }
  @Post('users/:id/password-reset') @HttpCode(202)
  async requestReset(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ reason }))) b: { reason: string }) {
    return { requestId: await this.admin.requestPasswordReset(a, id, b.reason) };
  }
  @Post('users/:id/sessions/revoke') @HttpCode(200)
  async revokeSessions(@Me() a: AdminActor, @Id() id: string) {
    const user = await this.admin.target(a, id);
    return { count: await this.sessions.revokeAll(user, 'Ended by an administrator', a) };
  }

  // ---- approvals ----

  @Get('requests')
  async requests(@Query(new Zod(z.object({ ...paging, status: z.enum(['open', 'closed']).default('open') }))) q: { page: number; pageSize: number; status: 'open' | 'closed' }) {
    const open: Prisma.ChangeRequestWhereInput = { status: { in: ['PENDING', 'APPROVED'] }, expiresAt: { gt: new Date() } };
    const where = q.status === 'open' ? open : { NOT: open };
    const [total, rows] = await Promise.all([this.db.changeRequest.count({ where }), this.db.changeRequest.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize })]);
    const names = new Map((await this.db.user.findMany({ where: { id: { in: rows.map((r) => r.targetUserId) } }, select: { id: true, username: true, displayName: true } })).map((u) => [u.id, u]));
    return { total, rows: rows.map((r) => ({ ...r, target: names.get(r.targetUserId), expired: ['PENDING', 'APPROVED'].includes(r.status) && r.expiresAt <= new Date() })) };
  }
  @Post('requests/:id/decide') @HttpCode(204)
  decide(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ approve: z.boolean(), note: text(500).optional() }))) b: { approve: boolean; note?: string }) {
    return this.admin.decide(a, id, b.approve, b.note);
  }
  @Post('requests/:id/set-password') @HttpCode(200)
  setPassword(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ password: z.string().min(8).max(127) }))) b: { password: string }) {
    return this.admin.completePasswordReset(a, id, b.password);
  }

  // ---- branches ----

  @Get('branches')
  async listBranches() {
    const [rows, counts] = await Promise.all([this.db.branch.findMany({ orderBy: { code: 'asc' } }), this.db.userBranch.groupBy({ by: ['branchCode'], where: { validTo: null, user: { adDisabled: false, authType: 'AD' } }, _count: true })]);
    const n = new Map(counts.map((c) => [c.branchCode, c._count]));
    return rows.map((b) => ({ ...b, users: n.get(b.code) ?? 0 }));
  }
  @Post('branches')
  addBranch(@Me() a: AdminActor, @Body(new Zod(branchBody.extend({ code: branchCode }))) b: z.infer<typeof branchBody> & { code: string }) {
    const { code, ...data } = b;
    return this.branches.save(a, code, data, 'create');
  }
  @Put('branches/:code')
  editBranch(@Me() a: AdminActor, @Param('code') code: string, @Body(new Zod(branchBody)) b: z.infer<typeof branchBody>) {
    return this.branches.save(a, code, b, 'update');
  }
  /** Rows are saved one by one; parents must come before their children. */
  @Post('branches/import') @HttpCode(200)
  async importBranches(@Me() a: AdminActor, @Body(new Zod(z.object({ rows: z.array(branchBody.extend({ code: branchCode })).min(1).max(2000) }))) b: { rows: (z.infer<typeof branchBody> & { code: string })[] }) {
    const failed: { code: string; message: string }[] = [];
    for (const { code, ...data } of b.rows) {
      try {
        await this.branches.save(a, code, data, 'upsert');
      } catch (e) {
        failed.push({ code, message: (e as Error).message });
      }
    }
    return { saved: b.rows.length - failed.length, failed };
  }

  // ---- systems ----

  @Get('apps')
  async listApps() {
    const rows = await this.db.application.findMany({ orderBy: [{ displayOrder: 'asc' }, { name: 'asc' }], include: { _count: { select: { roles: true, permissions: true } }, users: { where: { status: 'ACTIVE' }, select: { userId: true } } } });
    return rows.map(({ secretHash: _s, icon, users, ...r }) => ({ ...this.appView(r), users: users.length, icon: icon ? `data:image/png;base64,${Buffer.from(icon).toString('base64')}` : null }));
  }
  private appView<T extends { redirectUris: string; profileFields: string }>(a: T) {
    return { ...a, redirectUris: JSON.parse(a.redirectUris) as string[], profileFields: JSON.parse(a.profileFields) as string[] };
  }
  @Get('apps/:id')
  async getApp(@Id() id: string) {
    const app = await this.db.application.findUnique({
      where: { id },
      include: { permissions: { orderBy: { code: 'asc' } }, roles: { orderBy: { code: 'asc' }, include: { permissions: { select: { permissionId: true } }, _count: { select: { users: true } } } }, sodRules: true },
    });
    if (!app) throw notFound('System');
    const { secretHash: _s, icon, ...rest } = app;
    return { ...this.appView(rest), icon: icon ? `data:image/png;base64,${Buffer.from(icon).toString('base64')}` : null, roles: app.roles.map(({ permissions, _count, ...r }) => ({ ...r, permissionIds: permissions.map((p) => p.permissionId), users: _count.users })) };
  }
  /** Fields a system may be allowed to see, with the AD attributes found in this directory. */
  @Get('profile-fields')
  async profileFields() {
    const rows = await this.db.userDirectoryProfile.findMany({ take: 50, orderBy: { syncedAt: 'desc' }, select: { rawAttributes: true } });
    const names = new Set(rows.flatMap((r) => Object.keys(JSON.parse(r.rawAttributes) as object)));
    return { common: PROFILE_FIELDS, attributes: [...names].sort() };
  }
  @Post('apps')
  createApp(@Me() a: AdminActor, @Body(new Zod(appCreate)) b: z.infer<typeof appCreate>) {
    const { code, withTemplates, ...input } = b;
    return this.apps.create(a, code, input, withTemplates);
  }
  @Put('apps/:id') @HttpCode(204)
  updateApp(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(appBody)) b: z.infer<typeof appBody>) {
    return this.apps.update(a, id, b);
  }
  @Put('apps/:id/icon') @HttpCode(204)
  setIcon(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ png: z.base64().max(140_000) }))) b: { png: string }) {
    return this.apps.setIcon(a, id, Buffer.from(b.png, 'base64'));
  }
  @Post('apps/:id/secret') @HttpCode(200)
  rotateSecret(@Me() a: AdminActor, @Id() id: string) {
    return this.apps.rotateSecret(a, id);
  }
  @Delete('apps/:id')
  removeApp(@Me() a: AdminActor, @Id() id: string) {
    return this.apps.remove(a, id);
  }
  @Post('apps/:id/permissions') @HttpCode(200)
  savePermission(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(permissionBody)) b: z.infer<typeof permissionBody>) {
    return this.apps.savePermissions(a, id, [b]);
  }
  @Post('apps/:id/roles')
  addRole(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(roleBody)) b: z.infer<typeof roleBody>) {
    return this.apps.saveRole(a, id, null, b);
  }
  @Put('apps/:id/roles/:roleId')
  editRole(@Me() a: AdminActor, @Id() id: string, @Param('roleId', ParseUUIDPipe) roleId: string, @Body(new Zod(roleBody)) b: z.infer<typeof roleBody>) {
    return this.apps.saveRole(a, id, roleId, b);
  }
  @Delete('apps/:id/roles/:roleId')
  deleteRole(@Me() a: AdminActor, @Id() id: string, @Param('roleId', ParseUUIDPipe) roleId: string) {
    return this.apps.removeRole(a, id, roleId);
  }
  @Post('apps/:id/sod')
  addSod(@Me() a: AdminActor, @Id() id: string, @Body(new Zod(z.object({ roleA: uuid, roleB: uuid }))) b: { roleA: string; roleB: string }) {
    return this.apps.addSod(a, id, b.roleA, b.roleB);
  }
  @Delete('apps/:id/sod/:ruleId') @HttpCode(204)
  removeSod(@Me() a: AdminActor, @Id() id: string, @Param('ruleId', ParseUUIDPipe) ruleId: string) {
    return this.apps.removeSod(a, id, ruleId);
  }

  // ---- settings and directory ----

  @Get('settings')
  settings() {
    return this.db.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
  }
  @Post('settings/branch-preview') @HttpCode(200)
  async preview(@Body(new Zod(settingsBody.pick({ branchSource: true, adBranchAttribute: true }))) b: { branchSource: 'AD' | 'LOCAL'; adBranchAttribute: string | null }) {
    if (b.branchSource === 'AD' && !b.adBranchAttribute) throw badRequest('Choose the AD attribute that holds the branch.');
    const rows = await this.branches.preview(b.branchSource, b.adBranchAttribute);
    return { matched: rows.filter((r) => r.matched).length, unmatched: rows.filter((r) => !r.matched).length, changed: rows.filter((r) => r.changed).length, rows: rows.filter((r) => r.changed || !r.matched).slice(0, 500) };
  }
  @Put('settings') @HttpCode(200)
  async saveSettings(@Me() a: AdminActor, @Body(new Zod(settingsBody)) b: z.infer<typeof settingsBody>) {
    if (b.branchSource === 'AD' && !b.adBranchAttribute) throw badRequest('Choose the AD attribute that holds the branch.');
    if (b.sessionIdleMinutes > b.sessionAbsoluteMinutes) throw badRequest('The idle timeout cannot be longer than the whole session.');
    if (b.accessTokenMinutes >= b.sessionIdleMinutes) throw badRequest('The access token must be shorter than the idle timeout, or active users would be signed out.');
    return this.db.locked('settings', async (tx) => {
      const old = await tx.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
      await tx.systemSettings.update({ where: { id: 1 }, data: { ...b, updatedBy: a.name } });
      const moved = old.branchSource !== b.branchSource || old.adBranchAttribute !== b.adBranchAttribute ? await this.branches.applySource(tx, a, b.branchSource, b.adBranchAttribute) : 0;
      const pick = ({ branchSource, adBranchAttribute, accessTokenMinutes, sessionIdleMinutes, sessionAbsoluteMinutes }: typeof old) => ({ branchSource, adBranchAttribute, accessTokenMinutes, sessionIdleMinutes, sessionAbsoluteMinutes });
      await this.audit.write(a, { action: 'SETTINGS_CHANGED', detail: { from: pick(old), to: b, usersMoved: moved } }, tx);
      return { usersMoved: moved };
    }, 120_000);
  }
  @Post('directory/sync') @HttpCode(202)
  async sync(@Me() a: AdminActor) {
    if ((await this.users.lastSync())?.running) throw conflict('A synchronisation is already running.');
    await this.audit.write(a, { action: 'DIRECTORY_SYNC_STARTED' });
    void this.users.sync();
    return { started: true };
  }
  @Get('directory/status')
  async directoryStatus() {
    return { reachable: await this.directory.ping().catch(() => false), lastSync: await this.users.lastSync(), canResetPasswords: this.directory.canResetPasswords };
  }

  // ---- sessions ----

  @Get('sessions')
  async listSessions(@Query(new Zod(z.object({ ...paging, search: text(100).optional() }))) q: { page: number; pageSize: number; search?: string }) {
    const where: Prisma.SessionWhereInput = { ...(await this.liveSessions()), ...(q.search ? { user: { OR: [{ username: { contains: q.search } }, { displayName: { contains: q.search } }] } } : {}) };
    const [total, rows] = await Promise.all([
      this.db.session.count({ where }),
      this.db.session.findMany({ where, orderBy: { lastActivityAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, select: { id: true, kind: true, amr: true, ip: true, userAgent: true, createdAt: true, lastActivityAt: true, expiresAt: true, user: { select: { id: true, username: true, displayName: true } } } }),
    ]);
    return { total, rows };
  }
  @Delete('sessions/:id') @HttpCode(204)
  async revokeSession(@Me() a: AdminActor, @Id() id: string) {
    const s = await this.db.session.findUnique({ where: { id }, include: { user: true } });
    if (!s) throw notFound('Session');
    if (s.userId !== a.id) await this.admin.target(a, s.userId);
    await this.sessions.revoke(id, 'Ended by an administrator');
    await this.audit.write(a, { action: 'SESSIONS_REVOKED', target: { id: s.userId, name: s.user.username }, detail: { session: id } });
  }

  // ---- audit and reports ----

  private auditWhere(q: z.infer<typeof auditQuery>): Prisma.AuditLogWhereInput {
    return {
      ...(q.action ? { action: q.action } : {}), ...(q.result ? { result: q.result } : {}), ...(q.targetId ? { targetId: q.targetId } : {}),
      ...(q.from || q.to ? { time: { ...(q.from ? { gte: q.from } : {}), ...(q.to ? { lt: q.to } : {}) } } : {}),
      ...(q.search ? { OR: [{ actor: { contains: q.search } }, { target: { contains: q.search } }, { ip: q.search }] } : {}),
    };
  }
  @Get('audit')
  async auditLog(@Query(new Zod(auditQuery)) q: z.infer<typeof auditQuery>) {
    const where = this.auditWhere(q);
    const [total, rows] = await Promise.all([this.db.auditLog.count({ where }), this.db.auditLog.findMany({ where, orderBy: { id: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize })]);
    return { total, rows: rows.map((r) => ({ ...r, id: String(r.id), detail: r.detail ? (JSON.parse(r.detail) as unknown) : null })) };
  }
  @Get('audit/actions')
  async auditActions() {
    return (await this.db.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } })).map((r) => r.action);
  }
  @Get('reports/audit.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="audit.csv"')
  async auditCsv(@Me() a: AdminActor, @Query(new Zod(auditQuery)) q: z.infer<typeof auditQuery>) {
    const rows = await this.db.auditLog.findMany({ where: this.auditWhere(q), orderBy: { id: 'desc' }, take: 50_000 });
    await this.audit.write(a, { action: 'REPORT_EXPORTED', detail: { report: 'audit', rows: rows.length } });
    return csv(['Time (UTC)', 'Actor', 'Action', 'Target', 'IP', 'Result', 'Detail'], rows.map((r) => [r.time, r.actor, r.action, r.target, r.ip, r.result, r.detail]));
  }
  /** Who can do what, for access reviews. */
  private async accessRows() {
    const users = await this.db.user.findMany({
      where: { applications: { some: { status: 'ACTIVE' } } }, orderBy: { username: 'asc' },
      select: { username: true, displayName: true, status: true, adDisabled: true, lastLoginAt: true, branches: { where: { validTo: null }, select: { branchCode: true } }, applications: { where: { status: 'ACTIVE' }, select: { appId: true, app: { select: { code: true } } } }, roles: { select: { scope: true, validFrom: true, validTo: true, grantedBy: true, role: { select: { code: true, appId: true, status: true } } } } },
    });
    return users.flatMap((u) =>
      u.applications.flatMap((g) => {
        const base = { username: u.username, name: u.displayName, state: u.adDisabled ? 'Disabled in AD' : u.status === 'BLOCKED' ? 'Blocked' : 'Active', branch: u.branches[0]?.branchCode ?? 'XXX', system: g.app.code, lastLogin: u.lastLoginAt };
        const roles = u.roles.filter((r) => r.role.appId === g.appId && r.role.status === 'ACTIVE');
        return roles.length ? roles.map((r) => ({ ...base, role: r.role.code, scope: r.scope, validFrom: r.validFrom, validTo: r.validTo, grantedBy: r.grantedBy })) : [{ ...base, role: '', scope: '', validFrom: null, validTo: null, grantedBy: null }];
      }),
    );
  }
  @Get('reports/access')
  async accessReport() {
    const rows = await this.accessRows();
    return { total: rows.length, rows: rows.slice(0, 1000) };
  }
  @Get('reports/access.csv')
  @Header('Content-Type', 'text/csv; charset=utf-8') @Header('Content-Disposition', 'attachment; filename="access.csv"')
  async accessCsv(@Me() a: AdminActor) {
    const rows = await this.accessRows();
    await this.audit.write(a, { action: 'REPORT_EXPORTED', detail: { report: 'access', rows: rows.length } });
    return csv(['Username', 'Name', 'State', 'Branch', 'System', 'Role', 'Scope', 'Valid from', 'Valid to', 'Granted by', 'Last sign-in'], rows.map((r) => [r.username, r.name, r.state, r.branch, r.system, r.role, r.scope, r.validFrom, r.validTo, r.grantedBy, r.lastLogin]));
  }
}
