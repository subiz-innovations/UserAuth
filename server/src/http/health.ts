import { Controller, Get, HttpCode, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Db } from '../core/db.js';
import { RedisStore } from '../core/redis.js';

@Controller()
export class HealthController {
  constructor(
    private readonly db: Db,
    private readonly redis: RedisStore,
  ) {}
  /** The process runs. */
  @Get('healthz') @HttpCode(200)
  live() {
    return { status: 'ok' };
  }
  /** For the load balancer. Redis is reported but does not take the instance out: refresh and live checks work without it. */
  @Get('readyz')
  async ready(@Res({ passthrough: true }) res: Response) {
    const [database, redis] = await Promise.all([
      this.db.$queryRaw`SELECT 1 AS ok`.then(() => true, () => false),
      this.redis.client.ping().then(() => true, () => false),
    ]);
    if (!database) res.status(503);
    return { status: database ? (redis ? 'ok' : 'degraded') : 'down', database, redis };
  }
}
