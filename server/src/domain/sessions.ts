import { Injectable } from '@nestjs/common';
import { Actor, Audit } from '../core/audit.js';
import { randomToken, sha256 } from '../core/crypto.js';
import { Db, Tx } from '../core/db.js';
import type { Session, User } from '../generated/prisma/client.js';
import { Settings } from './settings.js';

export const canSignIn = (u: { status: string; adDisabled: boolean }) => u.status === 'ACTIVE' && !u.adDisabled;

/** One session per login. Every system the user opens hangs off it, so ending it ends access everywhere. */
@Injectable()
export class Sessions {
  constructor(
    private readonly db: Db,
    private readonly settings: Settings,
    private readonly audit: Audit,
  ) {}

  async create(user: User, kind: 'WEB' | 'API', amr: string[], meta: { ip?: string; userAgent?: string }) {
    const s = await this.settings.get();
    const token = kind === 'WEB' ? randomToken() : null;
    const session = await this.db.session.create({
      data: {
        userId: user.id,
        kind,
        tokenHash: token && sha256(token),
        amr: amr.join(' '),
        ip: meta.ip ?? null,
        userAgent: meta.userAgent?.slice(0, 400) ?? null,
        expiresAt: new Date(Date.now() + s.sessionAbsoluteMinutes * 60_000),
      },
    });
    await this.db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    return { session, token };
  }

  private async live(session: (Session & { user: User }) | null, touch: boolean) {
    if (!session || session.revokedAt || session.expiresAt <= new Date() || !canSignIn(session.user)) return null;
    const { sessionIdleMinutes } = await this.settings.get();
    const idle = Date.now() - session.lastActivityAt.getTime();
    if (idle > sessionIdleMinutes * 60_000) return null;
    if (touch && idle > 30_000) await this.db.session.update({ where: { id: session.id }, data: { lastActivityAt: new Date() } });
    return session;
  }
  async byCookie(token: string | undefined, touch = true) {
    if (!token) return null;
    return this.live(await this.db.session.findFirst({ where: { tokenHash: sha256(token), kind: 'WEB' }, include: { user: true } }), touch);
  }
  async byId(id: string, touch = false) {
    return this.live(await this.db.session.findUnique({ where: { id }, include: { user: true } }), touch);
  }

  async revoke(id: string, reason: string, tx: Tx = this.db) {
    await tx.session.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date(), revokeReason: reason } });
  }
  async revokeAll(user: { id: string; username: string }, reason: string, actor: Actor, tx: Tx = this.db) {
    const { count } = await tx.session.updateMany({ where: { userId: user.id, revokedAt: null, expiresAt: { gt: new Date() } }, data: { revokedAt: new Date(), revokeReason: reason } });
    if (count) await this.audit.write(actor, { action: 'SESSIONS_REVOKED', target: { id: user.id, name: user.username }, detail: { count, reason } }, tx);
    return count;
  }
}
