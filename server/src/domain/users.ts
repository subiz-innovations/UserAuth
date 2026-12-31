import { Injectable, Logger } from '@nestjs/common';
import { Audit, SYSTEM } from '../core/audit.js';
import { Db } from '../core/db.js';
import { conflict } from '../core/errors.js';
import { RedisStore } from '../core/redis.js';
import type { DirectoryUser } from '../directory/convert.js';
import { Directory, DirectoryUnavailable } from '../directory/directory.js';
import type { User } from '../generated/prisma/client.js';
import { Branches } from './branches.js';
import { Sessions } from './sessions.js';
import { Settings } from './settings.js';

export interface SyncResult {
  startedAt: string;
  finishedAt?: string;
  running: boolean;
  seen: number;
  created: number;
  disabled: number;
  failed: number;
  error?: string;
}

@Injectable()
export class Users {
  private readonly log = new Logger('Users');
  private readonly checked = new Map<string, { at: number; ok: boolean }>();

  constructor(
    private readonly db: Db,
    private readonly directory: Directory,
    private readonly branches: Branches,
    private readonly sessions: Sessions,
    private readonly settings: Settings,
    private readonly audit: Audit,
    private readonly redis: RedisStore,
  ) {}

  /** Creates or refreshes the local record of an AD user. The objectGUID is the identity; names may change. */
  async upsertFromDirectory(d: DirectoryUser): Promise<{ user: User; created: boolean }> {
    return this.db.locked(`guid:${d.guid}`, async (tx) => {
      const settings = await this.settings.get(tx);
      const now = new Date();
      let user = await tx.user.findFirst({ where: { objectGuid: d.guid } });
      const created = !user;
      if (user) await this.db.lock(tx, `user:${user.id}`); // admin changes to this user take the same lock

      // AD may reuse a name after an account is deleted. The name then belongs to the new GUID.
      const holder = await tx.user.findUnique({ where: { username: d.username } });
      if (holder && holder.id !== user?.id) {
        if (holder.authType === 'LOCAL') throw conflict('This AD name is reserved for a local account.');
        const old = `${holder.username}~${holder.objectGuid!.slice(0, 8)}`;
        await tx.user.update({ where: { id: holder.id }, data: { username: old } });
        await this.audit.write(SYSTEM, { action: 'USER_RENAMED', target: { id: holder.id, name: old }, detail: { from: holder.username, reason: 'AD name now belongs to another account' } }, tx);
      }

      const base = { username: d.username, displayName: d.displayName.slice(0, 256), email: d.email?.slice(0, 320) ?? null, adDisabled: d.disabled, lastSyncAt: now };
      const wasDisabled = user?.adDisabled ?? false;
      if (!user) {
        user = await tx.user.create({ data: { authType: 'AD', objectGuid: d.guid, ...base } });
        const staff = await tx.role.findFirstOrThrow({ where: { appId: null, code: 'STAFF' } });
        await tx.userRole.create({ data: { userId: user.id, roleId: staff.id, grantedBy: 'system' } });
        await this.audit.write(SYSTEM, { action: 'USER_CREATED', target: { id: user.id, name: user.username }, detail: { roles: ['STAFF'] } }, tx);
      } else {
        user = await tx.user.update({ where: { id: user.id }, data: base });
      }

      const cut = (v: string | null, n = 256) => v?.slice(0, n) ?? null;
      const profile = {
        employeeId: cut(d.employeeId), title: cut(d.title), department: cut(d.department), company: cut(d.company), phone: cut(d.phone),
        mobile: cut(d.mobile), office: cut(d.office), managerDn: cut(d.managerDn, 1000), rawAttributes: JSON.stringify(d.raw),
        photo: d.photo ? new Uint8Array(d.photo) : null, syncedAt: now,
      };
      await tx.userDirectoryProfile.upsert({ where: { userId: user.id }, create: { userId: user.id, ...profile }, update: profile });
      await this.branches.applyDirectory(tx, user, d.raw, settings);

      if (d.disabled !== wasDisabled) {
        await this.audit.write(SYSTEM, { action: d.disabled ? 'USER_DISABLED_BY_AD' : 'USER_ENABLED_BY_AD', target: { id: user.id, name: user.username } }, tx);
        if (d.disabled) await this.sessions.revokeAll(user, 'Disabled in Active Directory', SYSTEM, tx);
      }
      return { user, created };
    });
  }

  private async markGone(user: User) {
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.user.updateMany({ where: { id: user.id, adDisabled: false }, data: { adDisabled: true } });
      if (!count) return;
      await this.audit.write(SYSTEM, { action: 'USER_DISABLED_BY_AD', target: { id: user.id, name: user.username }, detail: { reason: 'Not found in the configured OUs or group' } }, tx);
      await this.sessions.revokeAll(user, 'Not found in Active Directory', SYSTEM, tx);
    });
  }

  /**
   * Asks AD whether the account is still enabled. Used before a token is renewed and in live checks.
   * If no domain controller answers, the last synchronised state decides, so running systems keep working.
   */
  async stillEnabled(user: User, maxAgeMs = 30_000): Promise<boolean> {
    if (user.authType !== 'AD') return true;
    const hit = this.checked.get(user.id);
    if (hit && Date.now() - hit.at < maxAgeMs) return hit.ok;
    try {
      const d = await this.directory.findByGuid(user.objectGuid!, false);
      const ok = !!d && !d.disabled;
      if (!d) await this.markGone(user);
      else if (d.disabled !== user.adDisabled) {
        const full = await this.directory.findByGuid(user.objectGuid!);
        if (full) await this.upsertFromDirectory(full);
      }
      if (this.checked.size > 20_000) this.checked.clear();
      this.checked.set(user.id, { at: Date.now(), ok });
      return ok;
    } catch (e) {
      if (!(e instanceof DirectoryUnavailable)) throw e;
      this.log.warn(`Using the last synchronised state of ${user.id}: the directory is unavailable`);
      return !user.adDisabled;
    }
  }

  lastSync() {
    return this.redis.getJson<SyncResult>('sync:last');
  }

  /** Full synchronisation. Only one instance runs it at a time. */
  async sync(): Promise<SyncResult | null> {
    const lock = await this.redis.run((r) => r.set('sync:lock', '1', 'EX', 3600, 'NX'));
    if (!lock) return null;
    const res: SyncResult = { startedAt: new Date().toISOString(), running: true, seen: 0, created: 0, disabled: 0, failed: 0 };
    try {
      await this.redis.setJson('sync:last', res, 7 * 86400);
      const seen = new Set<string>();
      await this.directory.forEachUser(async (d) => {
        seen.add(d.guid);
        res.seen++;
        try {
          if ((await this.upsertFromDirectory(d)).created) res.created++;
        } catch (e) {
          res.failed++;
          this.log.error(`Sync of ${d.guid} failed: ${(e as Error).message}`);
        }
      });
      const active = await this.db.user.findMany({ where: { authType: 'AD', adDisabled: false } });
      const missing = active.filter((u) => !seen.has(u.objectGuid!));
      // A wrong OU or group setting would look like everybody left. Refuse to act on that.
      if (missing.length > 5 && missing.length > active.length * 0.2) {
        res.error = `${missing.length} of ${active.length} users were not found in AD. Nobody was disabled. Check the OU and group settings.`;
      } else {
        for (const u of missing) await this.markGone(u);
        res.disabled = missing.length;
      }
    } catch (e) {
      res.error = (e as Error).message;
    }
    res.running = false;
    res.finishedAt = new Date().toISOString();
    try {
      await this.audit.write(SYSTEM, { action: 'DIRECTORY_SYNC', result: res.error ? 'FAILURE' : 'SUCCESS', detail: { ...res } });
      await this.redis.setJson('sync:last', res, 7 * 86400);
    } finally {
      await this.redis.run((r) => r.del('sync:lock'));
    }
    if (res.error) this.log.error(res.error);
    return res;
  }
}
