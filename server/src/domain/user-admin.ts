import { Injectable } from '@nestjs/common';
import { Actor, Audit } from '../core/audit.js';
import { Db, Tx } from '../core/db.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../core/errors.js';
import { Notify } from '../core/notify.js';
import { Directory } from '../directory/directory.js';
import type { ChangeRequest, User } from '../generated/prisma/client.js';
import { Access, SCOPE_TEXT, type Scope } from './access.js';
import { Sessions } from './sessions.js';

export interface AdminActor extends Actor {
  id: string;
  superAdmin: boolean;
}
export interface RoleGrant {
  roleId: string;
  scope: string;
  validFrom: string | null;
  validTo: string | null;
}
const DAY = 86_400_000;
const REQUEST_DAYS = 7;

/** Everything an administrator can do to a user, with the rules on who may do it to whom. */
@Injectable()
export class UserAdmin {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
    private readonly access: Access,
    private readonly sessions: Sessions,
    private readonly directory: Directory,
    private readonly notify: Notify,
  ) {}

  /** Nobody changes their own access, and only a SUPER_ADMIN changes another administrator. */
  async target(actor: AdminActor, userId: string, tx: Tx = this.db): Promise<User> {
    const user = await tx.user.findUnique({ where: { id: userId } });
    if (!user) throw notFound('User');
    if (user.id === actor.id) throw forbidden('You cannot change your own access.', 'self_change');
    if (!actor.superAdmin && (await this.access.isAdmin(userId, tx))) throw forbidden('Only a SUPER_ADMIN can change another administrator.', 'admin_target');
    return user;
  }
  private locked<T>(userId: string, fn: (tx: Tx) => Promise<T>) {
    return this.db.locked(`user:${userId}`, fn);
  }

  async setBlocked(actor: AdminActor, userId: string, blocked: boolean, reason: string) {
    await this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      if (user.authType === 'LOCAL') throw forbidden('Local super admin accounts cannot be blocked here.');
      if ((user.status === 'BLOCKED') === blocked) return;
      await tx.user.update({ where: { id: userId }, data: { status: blocked ? 'BLOCKED' : 'ACTIVE' } });
      await this.audit.write(actor, { action: blocked ? 'USER_BLOCKED' : 'USER_UNBLOCKED', target: { id: userId, name: user.username }, detail: { reason } }, tx);
      if (blocked) await this.sessions.revokeAll(user, 'Blocked by an administrator', actor, tx);
    });
  }

  // ---- MFA ----

  async setMfa(actor: AdminActor, userId: string, required: boolean) {
    await this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      if (!required && (await this.access.isAdmin(userId, tx))) throw forbidden('MFA is mandatory for administrators.');
      const cur = await tx.userMfa.findUnique({ where: { userId } });
      if ((cur?.required ?? false) === required) return;
      if (!required) await this.assertNotBothFactors(tx, actor, userId, 'PASSWORD_RESET');
      const off = { required: false, secretEncrypted: null, enrolledAt: null, recoveryCodeHashes: '[]' };
      await tx.userMfa.upsert({ where: { userId }, create: { userId, required }, update: required ? { required } : off });
      await this.audit.write(actor, { action: required ? 'MFA_ENABLED' : 'MFA_DISABLED', target: { id: userId, name: user.username } }, tx);
      if (required) await this.sessions.revokeAll(user, 'MFA turned on', actor, tx);
    });
  }

  async resetMfa(actor: AdminActor, userId: string, reason: string) {
    const user = await this.locked(userId, async (tx) => {
      const u = await this.target(actor, userId, tx);
      const cur = await tx.userMfa.findUnique({ where: { userId } });
      if (!cur?.secretEncrypted) throw badRequest('This user has no authenticator app set up.');
      await this.assertNotBothFactors(tx, actor, userId, 'PASSWORD_RESET');
      await tx.userMfa.update({ where: { userId }, data: { secretEncrypted: null, enrolledAt: null, recoveryCodeHashes: '[]' } });
      await this.audit.write(actor, { action: 'MFA_RESET', target: { id: userId, name: u.username }, detail: { reason } }, tx);
      await this.sessions.revokeAll(u, 'MFA reset', actor, tx);
      return u;
    });
    await this.notify.user(user, 'An administrator reset your authenticator app. You will set it up again when you next sign in.');
  }

  /** One admin may not take over an account by resetting its password and its MFA. */
  private async assertNotBothFactors(tx: Tx, actor: AdminActor, userId: string, other: 'PASSWORD_RESET' | 'MFA') {
    const actions = other === 'MFA' ? ['MFA_RESET', 'MFA_DISABLED'] : ['PASSWORD_RESET'];
    const hit = await tx.auditLog.findFirst({ where: { actorId: actor.id, targetId: userId, action: { in: actions }, result: 'SUCCESS', time: { gt: new Date(Date.now() - DAY) } } });
    if (hit) throw forbidden('You already reset the other sign-in factor of this user in the last 24 hours. Another administrator must do this.', 'both_factors');
  }

  // ---- access ----

  async setApplication(actor: AdminActor, userId: string, appId: string, granted: boolean) {
    await this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      const app = await tx.application.findUnique({ where: { id: appId } });
      if (!app) throw notFound('System');
      if (granted && app.status !== 'ACTIVE') throw badRequest('This system is not active.');
      const status = granted ? 'ACTIVE' : 'REVOKED';
      await tx.userApplication.upsert({ where: { userId_appId: { userId, appId } }, create: { userId, appId, status, grantedBy: actor.name }, update: { status, grantedBy: actor.name } });
      const detail: Record<string, unknown> = { application: app.code };
      if (!granted) {
        const roles = await tx.userRole.findMany({ where: { userId, role: { appId } }, include: { role: true } });
        detail.removedRoles = roles.map((r) => r.role.code);
        await tx.userRole.deleteMany({ where: { id: { in: roles.map((r) => r.id) } } });
        await tx.changeRequest.updateMany({ where: { targetUserId: userId, type: 'ASSIGN_ROLE', status: 'PENDING', payload: { contains: appId } }, data: { status: 'CANCELLED', decisionNote: 'Access to the system was removed' } });
      }
      await this.audit.write(actor, { action: granted ? 'APPLICATION_GRANTED' : 'APPLICATION_REVOKED', target: { id: userId, name: user.username }, detail }, tx);
    });
  }

  private async validateRole(tx: Tx, userId: string, g: RoleGrant) {
    const role = await tx.role.findUnique({ where: { id: g.roleId }, include: { app: true } });
    if (!role?.app) throw notFound('Role');
    if (role.status !== 'ACTIVE' || role.app.status !== 'ACTIVE') throw badRequest('This role is not active.');
    if (g.validFrom && g.validTo && g.validFrom >= g.validTo) throw badRequest('The end date must be after the start date.');
    if (g.validTo && new Date(g.validTo) <= new Date()) throw badRequest('The end date has passed.');
    const access = await tx.userApplication.findUnique({ where: { userId_appId: { userId, appId: role.app.id } } });
    if (access?.status !== 'ACTIVE') throw badRequest(`Grant access to ${role.app.name} first.`);
    const held = await tx.userRole.findMany({ where: { userId, roleId: { not: role.id }, OR: [{ validTo: null }, { validTo: { gt: new Date() } }] }, include: { role: true } });
    const rules = await tx.sodRule.findMany({ where: { OR: [{ roleA: role.id }, { roleB: role.id }] } });
    const clash = held.find((h) => rules.some((r) => r.roleA === h.roleId || r.roleB === h.roleId));
    if (clash) throw conflict(`Segregation of duties: ${role.code} cannot be combined with ${clash.role.code}, which this user already has.`, 'sod_conflict');
    return { role, app: role.app };
  }
  private async saveRole(tx: Tx, actor: Actor, user: User, g: RoleGrant, extra: Record<string, unknown>) {
    const { role, app } = await this.validateRole(tx, user.id, g);
    const data = { scope: g.scope, validFrom: g.validFrom ? new Date(g.validFrom) : null, validTo: g.validTo ? new Date(g.validTo) : null, grantedBy: actor.name };
    await tx.userRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: role.id } }, create: { userId: user.id, roleId: role.id, ...data }, update: data });
    await this.audit.write(actor, { action: 'ROLE_ASSIGNED', target: { id: user.id, name: user.username }, detail: { role: `${app.code}:${role.code}`, scope: g.scope, validFrom: g.validFrom, validTo: g.validTo, ...extra } }, tx);
  }

  /** Assigns a role, or asks for a second approver when the role is marked sensitive. */
  async assignRole(actor: AdminActor, userId: string, g: RoleGrant, reason?: string): Promise<{ pending: boolean; requestId?: string }> {
    return this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      const { role, app } = await this.validateRole(tx, userId, g);
      if (!role.sensitive) {
        await this.saveRole(tx, actor, user, g, { reason });
        return { pending: false };
      }
      const id = await this.request(tx, actor, 'ASSIGN_ROLE', user, { ...g, appId: app.id }, `Give ${user.displayName} the role ${role.name} in ${app.name}, for ${SCOPE_TEXT[g.scope as Scope]}`, reason);
      return { pending: true, requestId: id };
    });
  }

  async removeRole(actor: AdminActor, userId: string, roleId: string) {
    await this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      const row = await tx.userRole.findUnique({ where: { userId_roleId: { userId, roleId } }, include: { role: { include: { app: true } } } });
      if (!row) throw notFound('Role assignment');
      if (!row.role.app) throw badRequest('This role is managed separately.');
      await tx.userRole.delete({ where: { id: row.id } });
      await this.audit.write(actor, { action: 'ROLE_REMOVED', target: { id: userId, name: user.username }, detail: { role: `${row.role.app.code}:${row.role.code}` } }, tx);
    });
  }

  // ---- ADMIN role ----

  private assertSuper(actor: AdminActor) {
    if (!actor.superAdmin) throw forbidden('Only a SUPER_ADMIN can grant or remove ADMIN.', 'super_admin_only');
  }
  async requestAdmin(actor: AdminActor, userId: string, reason: string) {
    this.assertSuper(actor);
    return this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      if (await this.access.isAdmin(userId, tx)) throw conflict('This user is already an administrator.');
      return this.request(tx, actor, 'GRANT_ADMIN', user, {}, `Make ${user.displayName} an ADMIN`, reason);
    });
  }
  async removeAdmin(actor: AdminActor, userId: string) {
    this.assertSuper(actor);
    await this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      const { count } = await tx.userRole.deleteMany({ where: { userId, role: { appId: null, code: 'ADMIN' } } });
      if (!count) throw badRequest('This user is not an ADMIN.');
      await this.audit.write(actor, { action: 'ADMIN_REMOVED', target: { id: userId, name: user.username } }, tx);
      await this.sessions.revokeAll(user, 'ADMIN removed', actor, tx);
    });
  }

  // ---- password reset in AD ----

  private async assertResettable(tx: Tx, actor: AdminActor, user: User): Promise<string> {
    if (user.authType !== 'AD') throw forbidden('Super admin passwords are changed locally, not here.', 'local_account');
    if (await this.access.isAdmin(user.id, tx)) throw forbidden('The password of an administrator cannot be reset here.', 'admin_target');
    await this.assertNotBothFactors(tx, actor, user.id, 'MFA');
    const d = await this.directory.findByGuid(user.objectGuid!, false);
    if (!d) throw notFound('Active Directory account');
    if (await this.directory.isPrivileged(d.dn)) throw forbidden('This is a privileged Active Directory account. Its password cannot be reset here.', 'privileged_account');
    return d.dn;
  }
  async requestPasswordReset(actor: AdminActor, userId: string, reason: string) {
    if (!this.directory.canResetPasswords) throw new AppError(501, 'not_configured', 'Password reset is not set up. Configure the delegated reset account.');
    return this.locked(userId, async (tx) => {
      const user = await this.target(actor, userId, tx);
      await this.assertResettable(tx, actor, user);
      return this.request(tx, actor, 'PASSWORD_RESET', user, {}, `Reset the Windows password of ${user.displayName}`, reason);
    });
  }

  /** The requester sets the temporary password after approval, so it is never stored and the approver never sees it. */
  async completePasswordReset(actor: AdminActor, requestId: string, temporary: string) {
    const cr = await this.db.changeRequest.findUnique({ where: { id: requestId } });
    if (!cr || cr.type !== 'PASSWORD_RESET') throw notFound('Request');
    if (cr.requestedBy !== actor.id) throw forbidden('Only the administrator who asked for this reset can complete it.');
    if (cr.status !== 'APPROVED' || cr.expiresAt <= new Date()) throw conflict('This request is not approved, or its approval has expired.', 'not_approved');
    const { user, changeForced } = await this.db.locked(
      `user:${cr.targetUserId}`,
      async (tx) => {
        const u = await this.target(actor, cr.targetUserId, tx);
        const dn = await this.assertResettable(tx, actor, u);
        const { count } = await tx.changeRequest.updateMany({ where: { id: cr.id, status: 'APPROVED' }, data: { status: 'DONE' } });
        if (!count) throw conflict('This request was already used.');
        await this.audit.write(actor, { action: 'PASSWORD_RESET', target: { id: u.id, name: u.username }, detail: { reason: cr.reason, approvedBy: cr.decider, request: cr.id } }, tx);
        await this.sessions.revokeAll(u, 'Password reset', actor, tx);
        // Last, so that a refusal by AD undoes everything above.
        return { user: u, changeForced: await this.directory.resetPassword(dn, temporary) };
      },
      40_000,
    ).catch(async (e) => {
      if (e instanceof AppError) await this.audit.write(actor, { action: 'PASSWORD_RESET', target: { id: cr.targetUserId }, result: 'FAILURE', detail: { reason: e.code, request: cr.id } });
      throw e;
    });
    await this.notify.user(user, 'An administrator reset your Windows password. You must change it when you next sign in to Windows.');
    if (!changeForced) await this.audit.write(actor, { action: 'PASSWORD_CHANGE_NOT_FORCED', target: { id: user.id, name: user.username }, result: 'FAILURE', detail: { request: cr.id } });
    return { changeForced };
  }

  // ---- second approver ----

  private async request(tx: Tx, actor: AdminActor, type: string, user: User, payload: object, summary: string, reason?: string) {
    if (!reason?.trim()) throw badRequest('Give a reason. A second administrator will read it.', 'reason_required');
    const json = JSON.stringify(payload);
    const same = await tx.changeRequest.findFirst({ where: { type, targetUserId: user.id, payload: json, status: { in: ['PENDING', 'APPROVED'] }, expiresAt: { gt: new Date() } } });
    if (same) throw conflict('The same change is already waiting for approval.', 'already_requested');
    const cr = await tx.changeRequest.create({ data: { type, targetUserId: user.id, payload: json, summary: summary.slice(0, 500), reason: reason.trim(), requestedBy: actor.id, requester: actor.name, expiresAt: new Date(Date.now() + REQUEST_DAYS * DAY) } });
    await this.audit.write(actor, { action: 'CHANGE_REQUESTED', target: { id: user.id, name: user.username }, detail: { type, request: cr.id, summary, reason } }, tx);
    return cr.id;
  }

  async decide(actor: AdminActor, id: string, approve: boolean, note?: string) {
    const cr = await this.db.changeRequest.findUnique({ where: { id } });
    if (!cr) throw notFound('Request');
    if (cr.targetUserId === actor.id) throw forbidden('You cannot decide on a change to your own account.', 'self_change');
    if (cr.requestedBy === actor.id && approve) throw forbidden('A different administrator must approve this.', 'second_person');
    await this.locked(cr.targetUserId, async (tx) => {
      const cancelled = cr.requestedBy === actor.id;
      const status = approve ? (cr.type === 'PASSWORD_RESET' ? 'APPROVED' : 'DONE') : cancelled ? 'CANCELLED' : 'REJECTED';
      const { count } = await tx.changeRequest.updateMany({
        where: { id, status: 'PENDING', expiresAt: { gt: new Date() } },
        data: { status, decidedBy: actor.id, decider: actor.name, decidedAt: new Date(), decisionNote: note ?? null, ...(status === 'APPROVED' ? { expiresAt: new Date(Date.now() + DAY) } : {}) },
      });
      if (!count) throw conflict('This request was already decided or has expired.', 'already_decided');
      const user = await tx.user.findUniqueOrThrow({ where: { id: cr.targetUserId } });
      const verb = approve ? 'CHANGE_APPROVED' : cancelled ? 'CHANGE_CANCELLED' : 'CHANGE_REJECTED';
      await this.audit.write(actor, { action: verb, target: { id: user.id, name: user.username }, detail: { type: cr.type, request: cr.id, summary: cr.summary, requestedBy: cr.requester, note } }, tx);
      if (approve) await this.execute(tx, cr, user, actor);
    });
  }

  /** Applies an approved change. Everything is checked again: the world may have changed since the request. */
  private async execute(tx: Tx, cr: ChangeRequest, user: User, approver: AdminActor) {
    const requester = await tx.user.findUniqueOrThrow({ where: { id: cr.requestedBy } });
    const roles = await this.access.globalRoles(requester.id, tx);
    const superAdmin = roles.includes('SUPER_ADMIN');
    if (requester.status !== 'ACTIVE' || requester.adDisabled || !(superAdmin || roles.includes('ADMIN'))) throw conflict('The person who asked for this is no longer an administrator.');
    const actor: AdminActor = { id: requester.id, name: requester.username, ip: approver.ip, superAdmin };
    await this.target(actor, user.id, tx);
    const extra = { approvedBy: approver.name, request: cr.id, reason: cr.reason };
    if (cr.type === 'ASSIGN_ROLE') {
      await this.saveRole(tx, actor, user, JSON.parse(cr.payload) as RoleGrant, extra);
    } else if (cr.type === 'GRANT_ADMIN') {
      this.assertSuper(actor);
      const admin = await tx.role.findFirstOrThrow({ where: { appId: null, code: 'ADMIN' } });
      await tx.userRole.upsert({ where: { userId_roleId: { userId: user.id, roleId: admin.id } }, create: { userId: user.id, roleId: admin.id, scope: 'ALL', grantedBy: actor.name }, update: {} });
      await this.audit.write(actor, { action: 'ADMIN_GRANTED', target: { id: user.id, name: user.username }, detail: extra }, tx);
      // Administrators need MFA, so the next sign-in asks for it.
      await this.sessions.revokeAll(user, 'ADMIN granted; MFA is now required', actor, tx);
    }
  }
}
