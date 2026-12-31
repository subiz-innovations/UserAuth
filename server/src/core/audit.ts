import { Injectable } from '@nestjs/common';
import { Db, Tx } from './db.js';

export interface Actor {
  id: string | null;
  name: string;
  ip?: string;
}
export const SYSTEM: Actor = { id: null, name: 'system' };

export interface AuditEntry {
  action: string;
  target?: { id?: string | null; name?: string | null };
  result?: 'SUCCESS' | 'FAILURE';
  /** Never put passwords, codes or tokens here. */
  detail?: Record<string, unknown>;
}

@Injectable()
export class Audit {
  constructor(private readonly db: Db) {}

  /** Pass the transaction of the change, so that a change is never saved without its record. */
  async write(actor: Actor, e: AuditEntry, tx: Tx = this.db) {
    await tx.auditLog.create({
      data: {
        actorId: actor.id,
        actor: actor.name.slice(0, 256),
        ip: actor.ip ?? null,
        action: e.action,
        targetId: e.target?.id ?? null,
        target: e.target?.name?.slice(0, 400) ?? null,
        result: e.result ?? 'SUCCESS',
        detail: e.detail ? JSON.stringify(e.detail) : null,
      },
    });
  }
}
