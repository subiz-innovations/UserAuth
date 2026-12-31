import { Injectable } from '@nestjs/common';
import { Actor, Audit } from '../core/audit.js';
import { config } from '../core/config.js';
import { randomToken, safeEqual, sha256 } from '../core/crypto.js';
import { Db, isUniqueViolation, Tx } from '../core/db.js';
import { AppError, badRequest, conflict, notFound } from '../core/errors.js';
import type { Application } from '../generated/prisma/client.js';

/** What a system can be allowed to see of a user. Anything else is an AD attribute, written `ad:attributeName`. */
export const PROFILE_FIELDS = ['email', 'employee_id', 'department', 'title', 'company', 'phone', 'mobile', 'office', 'manager', 'photo', 'groups'] as const;
export const DEFAULT_FIELDS = ['email', 'employee_id', 'department', 'title'];

export const ROLE_TEMPLATES = [
  { code: 'MAKER', name: 'Maker', description: 'Create and edit requests, submit. Cannot check or approve own request.' },
  { code: 'CHECKER', name: 'Checker', description: 'Verify, return or reject. Cannot edit the data or check own entry.' },
  { code: 'APPROVER', name: 'Approver', description: 'Give final approval or reject. Cannot approve a request they made or checked.', sensitive: true },
  { code: 'VIEWER', name: 'Viewer', description: 'Read and report. Cannot change anything.' },
  { code: 'APP_ADMIN', name: 'Application admin', description: 'Configure the application. Does not approve business transactions by default.' },
];

export function checkUrl(u: string): string {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    throw badRequest(`"${u}" is not a valid address.`);
  }
  const local = ['localhost', '127.0.0.1'].includes(url.hostname) && config.NODE_ENV !== 'production';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw badRequest(`${u}: use https.`);
  if (url.hash || url.username || url.password || u.includes('*')) throw badRequest(`${u}: no fragments, credentials or wildcards.`);
  return url.href;
}

export function checkPng(b: Buffer): Buffer {
  if (b.length > 100 * 1024) throw badRequest('The icon must be at most 100 KB.');
  if (b.length < 33 || !b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) || b.toString('latin1', 12, 16) !== 'IHDR') throw badRequest('The icon must be a PNG image.');
  if (b.readUInt32BE(16) > 1024 || b.readUInt32BE(20) > 1024) throw badRequest('The icon must be at most 1024 by 1024 pixels.');
  return b;
}

export interface ApplicationInput {
  name: string;
  launchUrl: string;
  redirectUris: string[];
  profileFields: string[];
  receiveAllModules: boolean;
  approvalLevels: number;
  displayOrder: number;
  status: string;
}

@Injectable()
export class Applications {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}

  private normalise(i: ApplicationInput) {
    const redirectUris = [...new Set(i.redirectUris.map(checkUrl))];
    const launchUrl = checkUrl(i.launchUrl);
    if (!redirectUris.includes(launchUrl)) throw badRequest('The launch address must be one of the allowed redirect addresses, because the one-time code is sent there.');
    for (const f of i.profileFields) {
      if (!(PROFILE_FIELDS as readonly string[]).includes(f) && !/^ad:[A-Za-z][A-Za-z0-9-]{0,127}$/.test(f)) throw badRequest(`Unknown profile field ${f}.`);
    }
    return { ...i, launchUrl, redirectUris: JSON.stringify(redirectUris), profileFields: JSON.stringify([...new Set(i.profileFields)]) };
  }

  async create(actor: Actor, code: string, input: ApplicationInput, withTemplates: boolean) {
    if (code === 'userauth') throw badRequest('This code is reserved.');
    const clientId = `${code}-${randomToken(9)}`;
    const secret = randomToken();
    try {
      return await this.db.$transaction(async (tx) => {
        const app = await tx.application.create({ data: { code, clientId, secretHash: sha256(secret), ...this.normalise(input) } });
        if (withTemplates) {
          for (const t of ROLE_TEMPLATES) if (t.code !== 'APPROVER' || input.approvalLevels === 3) await tx.role.create({ data: { appId: app.id, ...t } });
        }
        await this.audit.write(actor, { action: 'APPLICATION_CREATED', target: { id: app.id, name: code }, detail: { ...input } }, tx);
        return { id: app.id, clientId, clientSecret: secret };
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict(`The code ${code} is already used.`);
      throw e;
    }
  }

  async get(id: string, tx: Tx = this.db) {
    const app = await tx.application.findUnique({ where: { id } });
    if (!app) throw notFound('System');
    return app;
  }

  async update(actor: Actor, id: string, input: ApplicationInput) {
    await this.db.$transaction(async (tx) => {
      const old = await this.get(id, tx);
      const data = this.normalise(input);
      await tx.application.update({ where: { id }, data });
      const changed = Object.fromEntries(Object.entries(data).filter(([k, v]) => old[k as keyof Application] !== v).map(([k, v]) => [k, { from: old[k as keyof Application], to: v }]));
      if (Object.keys(changed).length) await this.audit.write(actor, { action: 'APPLICATION_UPDATED', target: { id, name: old.code }, detail: changed }, tx);
    });
  }

  async setIcon(actor: Actor, id: string, png: Buffer) {
    const icon = new Uint8Array(checkPng(png));
    await this.db.$transaction(async (tx) => {
      const app = await this.get(id, tx);
      await tx.application.update({ where: { id }, data: { icon } });
      await this.audit.write(actor, { action: 'APPLICATION_ICON_CHANGED', target: { id, name: app.code } }, tx);
    });
  }

  async rotateSecret(actor: Actor, id: string) {
    const secret = randomToken();
    return this.db.$transaction(async (tx) => {
      const app = await this.get(id, tx);
      await tx.application.update({ where: { id }, data: { secretHash: sha256(secret) } });
      await this.audit.write(actor, { action: 'APPLICATION_SECRET_ROTATED', target: { id, name: app.code } }, tx);
      return { clientId: app.clientId, clientSecret: secret };
    });
  }

  /** Deletes a system nobody ever used. One in use is deactivated instead, so its history stays. */
  async remove(actor: Actor, id: string) {
    return this.db.$transaction(async (tx) => {
      const app = await this.get(id, tx);
      const used = (await tx.userApplication.count({ where: { appId: id } })) + (await tx.refreshToken.count({ where: { appId: id } }));
      if (used) {
        await tx.application.update({ where: { id }, data: { status: 'INACTIVE' } });
      } else {
        await tx.sodRule.deleteMany({ where: { appId: id } });
        await tx.rolePermission.deleteMany({ where: { role: { appId: id } } });
        await tx.role.deleteMany({ where: { appId: id } });
        await tx.permission.deleteMany({ where: { appId: id } });
        await tx.application.delete({ where: { id } });
      }
      await this.audit.write(actor, { action: used ? 'APPLICATION_DEACTIVATED' : 'APPLICATION_DELETED', target: { id, name: app.code } }, tx);
      return { deleted: !used };
    });
  }

  // ---- permissions ----

  async savePermissions(actor: Actor, appId: string, items: { code: string; description?: string | null; status?: string }[]) {
    return this.db.locked(`app:${appId}`, async (tx) => {
      const app = await this.get(appId, tx);
      const existing = new Map((await tx.permission.findMany({ where: { appId } })).map((p) => [p.code, p]));
      const changed: string[] = [];
      for (const i of items) {
        if (!i.code.startsWith(`${app.code}.`) || !/^[a-z0-9-]+(\.[a-z0-9_-]+)+$/.test(i.code)) throw badRequest(`Permission "${i.code}" must look like ${app.code}.item.action.`);
        const old = existing.get(i.code);
        const data = { description: i.description ?? old?.description ?? null, status: i.status ?? old?.status ?? 'ACTIVE' };
        if (old && old.description === data.description && old.status === data.status) continue;
        await tx.permission.upsert({ where: { appId_code: { appId, code: i.code } }, create: { appId, code: i.code, ...data }, update: data });
        changed.push(`${i.code} (${data.status})`);
      }
      if (changed.length) await this.audit.write(actor, { action: 'PERMISSIONS_SAVED', target: { id: appId, name: app.code }, detail: { changed } }, tx);
      return { changed: changed.length };
    });
  }

  // ---- roles ----

  async saveRole(actor: Actor, appId: string, roleId: string | null, i: { code: string; name: string; description: string | null; sensitive: boolean; status: string; permissionIds: string[] }) {
    return this.db.locked(`app:${appId}`, async (tx) => {
      const app = await this.get(appId, tx);
      const old = roleId ? await tx.role.findFirst({ where: { id: roleId, appId }, include: { permissions: true } }) : null;
      if (roleId && !old) throw notFound('Role');
      if (old && old.code !== i.code) throw badRequest('The code of a role cannot change. Rename it instead.');
      if (old?.sensitive && !i.sensitive) throw badRequest('A role that needs a second approver keeps that rule. Create another role instead.');
      if (!old && (await tx.role.findFirst({ where: { appId, code: i.code } }))) throw conflict(`Role ${i.code} already exists.`);
      const perms = await tx.permission.findMany({ where: { appId, id: { in: i.permissionIds } } });
      if (perms.length !== new Set(i.permissionIds).size) throw badRequest('Unknown permission.');
      const data = { name: i.name, description: i.description, sensitive: i.sensitive || i.code === 'APPROVER', status: i.status };
      const role = old ? await tx.role.update({ where: { id: old.id }, data }) : await tx.role.create({ data: { appId, code: i.code, ...data } });
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      if (perms.length) await tx.rolePermission.createMany({ data: perms.map((p) => ({ roleId: role.id, permissionId: p.id })) });
      await this.audit.write(actor, { action: old ? 'ROLE_UPDATED' : 'ROLE_CREATED', target: { id: role.id, name: `${app.code}:${role.code}` }, detail: { ...data, permissions: perms.map((p) => p.code) } }, tx);
      return { id: role.id };
    });
  }

  async removeRole(actor: Actor, appId: string, roleId: string) {
    return this.db.locked(`app:${appId}`, async (tx) => {
      const role = await tx.role.findFirst({ where: { id: roleId, appId }, include: { app: true } });
      if (!role) throw notFound('Role');
      const used = (await tx.userRole.count({ where: { roleId } })) + (await tx.auditLog.count({ where: { action: 'ROLE_ASSIGNED', detail: { contains: `"${role.app!.code}:${role.code}"` } } }));
      if (used) {
        await tx.role.update({ where: { id: roleId }, data: { status: 'INACTIVE' } });
      } else {
        await tx.sodRule.deleteMany({ where: { OR: [{ roleA: roleId }, { roleB: roleId }] } });
        await tx.rolePermission.deleteMany({ where: { roleId } });
        await tx.role.delete({ where: { id: roleId } });
      }
      await this.audit.write(actor, { action: used ? 'ROLE_DEACTIVATED' : 'ROLE_DELETED', target: { id: roleId, name: `${role.app!.code}:${role.code}` } }, tx);
      return { deleted: !used };
    });
  }

  // ---- segregation of duties ----

  /** Adds a rule and reports who already breaks it. Their access is left for the admin to correct. */
  async addSod(actor: Actor, appId: string, x: string, y: string) {
    const [a, b] = [x, y].sort() as [string, string];
    if (a === b) throw badRequest('Choose two different roles.');
    return this.db.locked(`app:${appId}`, async (tx) => {
      const roles = await tx.role.findMany({ where: { appId, id: { in: [a, b] } }, include: { app: true } });
      if (roles.length !== 2) throw notFound('Role');
      if (await tx.sodRule.findFirst({ where: { roleA: a, roleB: b } })) throw conflict('This rule already exists.');
      await tx.sodRule.create({ data: { appId, roleA: a, roleB: b } });
      const users = await tx.user.findMany({ where: { AND: [{ roles: { some: { roleId: a } } }, { roles: { some: { roleId: b } } }] }, select: { username: true } });
      await this.audit.write(actor, { action: 'SOD_RULE_ADDED', target: { id: appId, name: roles[0]!.app!.code }, detail: { roles: roles.map((r) => r.code), alreadyBroken: users.length } }, tx);
      return { violations: users.map((u) => u.username) };
    });
  }
  async removeSod(actor: Actor, appId: string, id: string) {
    await this.db.$transaction(async (tx) => {
      const r = await tx.sodRule.findFirst({ where: { id, appId }, include: { a: true, b: true, app: true } });
      if (!r) throw notFound('Rule');
      await tx.sodRule.delete({ where: { id } });
      await this.audit.write(actor, { action: 'SOD_RULE_REMOVED', target: { id: appId, name: r.app.code }, detail: { roles: [r.a.code, r.b.code] } }, tx);
    });
  }

  // ---- the calling system ----

  /** A system proves itself with HTTP Basic, or client_id and client_secret in the body. */
  async authenticate(authorization: string | undefined, body: Record<string, unknown> | undefined): Promise<Application> {
    let id = body?.client_id;
    let secret = body?.client_secret;
    if (authorization?.startsWith('Basic ')) {
      const s = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
      const i = s.indexOf(':');
      id = s.slice(0, i);
      secret = s.slice(i + 1);
    }
    const app = typeof id === 'string' && id.length <= 64 ? await this.db.application.findUnique({ where: { clientId: id } }) : null;
    if (typeof secret !== 'string' || !safeEqual(sha256(secret), app?.secretHash ?? '') || app?.status !== 'ACTIVE') throw new AppError(401, 'invalid_client', 'Unknown system or wrong client secret.');
    return app;
  }
}
