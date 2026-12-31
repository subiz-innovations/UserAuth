import { Injectable } from '@nestjs/common';
import { Db, Tx } from '../core/db.js';

@Injectable()
export class Settings {
  constructor(private readonly db: Db) {}
  get(tx: Tx = this.db) {
    return tx.systemSettings.findUniqueOrThrow({ where: { id: 1 } });
  }
}
