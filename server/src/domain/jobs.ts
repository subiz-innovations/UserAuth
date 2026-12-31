import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { config } from '../core/config.js';
import { Db } from '../core/db.js';
import { Keys } from './keys.js';
import { Users } from './users.js';

@Injectable()
export class Jobs {
  private readonly log = new Logger('Jobs');
  constructor(
    private readonly users: Users,
    private readonly keys: Keys,
    private readonly db: Db,
  ) {}

  @Cron(config.LDAP_SYNC_CRON)
  async sync() {
    await this.users.sync().catch((e: Error) => this.log.error(`Sync failed: ${e.message}`));
  }
  @Cron('0 17 * * * *')
  async rotateKeys() {
    await this.keys.maintain().catch((e: Error) => this.log.error(`Key rotation failed: ${e.message}`));
  }
  /** Refresh tokens are useless once their session has ended; sessions stay a year for investigations. */
  @Cron('0 40 2 * * *')
  async cleanUp() {
    const old = (days: number) => new Date(Date.now() - days * 86_400_000);
    await this.db.refreshToken.deleteMany({ where: { expiresAt: { lt: old(30) } } });
    await this.db.session.deleteMany({ where: { expiresAt: { lt: old(365) }, refreshTokens: { none: {} } } });
  }
}
