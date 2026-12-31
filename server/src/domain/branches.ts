import { Injectable } from '@nestjs/common';
import { Actor, Audit, SYSTEM } from '../core/audit.js';
import { Db, Tx } from '../core/db.js';
import { badRequest, conflict, notFound } from '../core/errors.js';
import { rawValue } from '../directory/convert.js';
import type { SystemSettings } from '../generated/prisma/client.js';

/** The dummy branch. It never grants access to branch data. */
export const NO_BRANCH = 'XXX';

type Source = 'AD' | 'ADMIN' | 'DEFAULT';
interface Current {
  branchCode: string;
  source: string;
}

/**
 * Decides a user's branch from AD data.
 * - A match in AD always wins.
 * - No match: a branch set by an admin stays; anything else becomes XXX.
 */
export function branchFromDirectory(value: string | null, branches: { code: string; adValue: string | null; status: string }[], current: Current | null): { code: string; source: Source } {
  const v = value?.trim().toLowerCase();
  const active = branches.filter((b) => b.status === 'ACTIVE' && b.code !== NO_BRANCH);
  const hit = v ? (active.find((b) => b.adValue?.trim().toLowerCase() === v) ?? active.find((b) => b.code.toLowerCase() === v)) : undefined;
  if (hit) return { code: hit.code, source: 'AD' };
  if (current?.source === 'ADMIN' && current.branchCode !== NO_BRANCH) return { code: current.branchCode, source: 'ADMIN' };
  return { code: NO_BRANCH, source: 'DEFAULT' };
}

@Injectable()
export class Branches {
  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}

  current(userId: string, tx: Tx = this.db) {
    return tx.userBranch.findFirst({ where: { userId, validTo: null } });
  }

  /** Closes the open assignment and opens a new one, so the history stays complete. */
  private async set(tx: Tx, user: { id: string; username: string }, code: string, source: Source, actor: Actor, reason?: string) {
    const cur = await this.current(user.id, tx);
    if (cur?.branchCode === code && cur.source === source) return false;
    const now = new Date();
    if (cur) await tx.userBranch.update({ where: { id: cur.id }, data: { validTo: now } });
    await tx.userBranch.create({ data: { userId: user.id, branchCode: code, source, validFrom: now, assignedBy: actor.name, reason: reason ?? null } });
    if (cur?.branchCode !== code) {
      await this.audit.write(actor, { action: 'USER_BRANCH_CHANGED', target: { id: user.id, name: user.username }, detail: { from: cur?.branchCode ?? null, to: code, source, reason } }, tx);
    }
    return true;
  }

  /** Called at login and at sync, inside the lock on the user. */
  async applyDirectory(tx: Tx, user: { id: string; username: string }, raw: Record<string, unknown>, settings: SystemSettings) {
    const cur = await this.current(user.id, tx);
    if (settings.branchSource !== 'AD' || !settings.adBranchAttribute) {
      if (!cur) await this.set(tx, user, NO_BRANCH, 'DEFAULT', SYSTEM);
      return;
    }
    const next = branchFromDirectory(rawValue(raw, settings.adBranchAttribute), await tx.branch.findMany(), cur);
    await this.set(tx, user, next.code, next.source, SYSTEM);
  }

  async assign(actor: Actor, userId: string, code: string, reason?: string) {
    await this.db.locked(`user:${userId}`, async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId } });
      if (!user) throw notFound('User');
      const branch = await tx.branch.findUnique({ where: { code } });
      if (!branch || branch.status !== 'ACTIVE') throw badRequest('Choose an active branch.');
      const settings = await tx.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
      const cur = await this.current(userId, tx);
      if (settings.branchSource === 'AD' && cur?.source === 'AD') {
        throw conflict('This branch comes from Active Directory. Change it there.', 'branch_managed_by_ad');
      }
      await this.set(tx, user, code, 'ADMIN', actor, reason);
    });
  }

  /** What would change for every AD user if these settings were applied. */
  async preview(branchSource: string, attribute: string | null, tx: Tx = this.db) {
    const [branches, users] = await Promise.all([
      tx.branch.findMany(),
      tx.user.findMany({ where: { authType: 'AD' }, select: { id: true, username: true, displayName: true, profile: { select: { rawAttributes: true } }, branches: { where: { validTo: null } } }, orderBy: { username: 'asc' } }),
    ]);
    return users.map((u) => {
      const cur = u.branches[0] ?? null;
      const value = attribute && u.profile ? rawValue(JSON.parse(u.profile.rawAttributes), attribute) : null;
      const next = branchSource === 'AD' ? branchFromDirectory(value, branches, cur) : { code: cur?.branchCode ?? NO_BRANCH, source: (cur?.source === 'AD' ? 'ADMIN' : (cur?.source ?? 'DEFAULT')) as Source };
      return { id: u.id, username: u.username, displayName: u.displayName, adValue: value, from: cur?.branchCode ?? null, to: next.code, source: next.source, matched: next.source === 'AD', changed: cur?.branchCode !== next.code };
    });
  }

  /** Applies a new branch source to all users, in the same transaction as the setting. */
  async applySource(tx: Tx, actor: Actor, branchSource: string, attribute: string | null) {
    const rows = await this.preview(branchSource, attribute, tx);
    for (const r of rows) await this.set(tx, r, r.to, r.source, actor, 'Branch source changed');
    return rows.filter((r) => r.changed).length;
  }

  async save(actor: Actor, code: string, data: { name: string; parentCode: string | null; adValue: string | null; status: string }, mode: 'create' | 'update' | 'upsert') {
    if (code === NO_BRANCH) throw badRequest(`${NO_BRANCH} is built in and cannot be changed.`);
    return this.db.locked('branches', async (tx) => {
      const old = await tx.branch.findUnique({ where: { code } });
      if (mode === 'create' && old) throw conflict(`Branch ${code} already exists.`);
      if (mode === 'update' && !old) throw notFound('Branch');
      const all = new Map((await tx.branch.findMany()).map((b) => [b.code, b]));
      if (data.parentCode) {
        if (!all.has(data.parentCode) || data.parentCode === NO_BRANCH) throw badRequest(`Parent branch ${data.parentCode} does not exist.`);
        for (let p: string | null | undefined = data.parentCode; p; p = all.get(p)?.parentCode) {
          if (p === code) throw badRequest('A branch cannot be placed under itself.');
        }
      }
      if (data.adValue && [...all.values()].some((b) => b.code !== code && b.adValue?.toLowerCase() === data.adValue!.toLowerCase())) {
        throw conflict('Another branch already uses this AD value.');
      }
      if (old?.status === 'ACTIVE' && data.status !== 'ACTIVE') {
        const n = await tx.userBranch.count({ where: { branchCode: code, validTo: null } });
        if (n) throw conflict(`${n} user(s) still belong to this branch. Move them first.`, 'branch_in_use');
      }
      const row = await tx.branch.upsert({ where: { code }, create: { code, ...data }, update: data });
      await this.audit.write(actor, { action: old ? 'BRANCH_UPDATED' : 'BRANCH_CREATED', target: { id: code, name: data.name }, detail: { ...data } }, tx);
      return row;
    });
  }
}
