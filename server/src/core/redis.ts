import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import { config } from './config.js';
import { AppError } from './errors.js';

/**
 * Holds only short-lived data: failure counters, one-time codes, half-finished sign-ins.
 * Losing it interrupts new sign-ins; token refresh, live checks and JWKS do not use it.
 */
@Injectable()
export class RedisStore implements OnModuleDestroy {
  private readonly log = new Logger('Redis');
  readonly client: Redis;

  constructor() {
    const common = { password: config.REDIS_PASSWORD, keyPrefix: 'userauth:', maxRetriesPerRequest: 2, commandTimeout: 2000 };
    this.client = config.REDIS_SENTINELS.length
      ? new Redis({
          ...common,
          name: config.REDIS_SENTINEL_NAME,
          sentinels: config.REDIS_SENTINELS.map((s) => {
            const [host, port] = s.split(':');
            return { host: host!, port: Number(port ?? 26379) };
          }),
        })
      : new Redis(config.REDIS_URL, common);
    this.client.on('error', (e) => this.log.error(e.message));
  }

  async run<T>(fn: (r: Redis) => Promise<T>): Promise<T> {
    try {
      return await fn(this.client);
    } catch (e) {
      this.log.error((e as Error).message);
      throw new AppError(503, 'temporarily_unavailable', 'Sign-in is temporarily unavailable. Try again shortly.');
    }
  }

  setJson(key: string, value: unknown, ttlSeconds: number) {
    return this.run((r) => r.set(key, JSON.stringify(value), 'EX', ttlSeconds));
  }
  async getJson<T>(key: string): Promise<T | null> {
    const v = await this.run((r) => r.get(key));
    return v ? (JSON.parse(v) as T) : null;
  }
  /** Atomic read-and-delete: a one-time code can be taken once, whichever instance is asked. */
  async takeJson<T>(key: string): Promise<T | null> {
    const v = await this.run((r) => r.getdel(key));
    return v ? (JSON.parse(v) as T) : null;
  }
  onModuleDestroy() {
    this.client.disconnect();
  }
}
