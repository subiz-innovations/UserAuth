import { Injectable } from '@nestjs/common';
import { AppError } from './errors.js';
import { RedisStore } from './redis.js';

@Injectable()
export class RateLimit {
  constructor(private readonly redis: RedisStore) {}

  /** Counts first and checks after, so parallel requests cannot slip past the limit. */
  async reserve(key: string, max: number, windowSeconds: number) {
    const n = await this.redis.run(async (r) => {
      const res = await r.multi().incr(`rl:${key}`).expire(`rl:${key}`, windowSeconds, 'NX').exec();
      return res![0]![1] as number;
    });
    if (n > max) throw new AppError(429, 'too_many_attempts', 'Too many attempts. Wait a while and try again.');
  }
  /** Gives back a reservation that turned out not to be a failure. */
  async release(key: string) {
    await this.redis.run((r) => r.eval("local v=redis.call('get',KEYS[1]); if v and tonumber(v)>0 then return redis.call('decr',KEYS[1]) end return 0", 1, `rl:${key}`));
  }
  async reset(key: string) {
    await this.redis.run((r) => r.del(`rl:${key}`));
  }
}
