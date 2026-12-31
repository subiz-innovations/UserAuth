import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaMssql } from '@prisma/adapter-mssql';
import { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { config } from './config.js';
import { conflict } from './errors.js';

export type Tx = Prisma.TransactionClient;

@Injectable()
export class Db extends PrismaClient implements OnModuleDestroy {
  constructor() {
    super({ adapter: new PrismaMssql(config.DATABASE_URL) });
  }
  async onModuleDestroy() {
    await this.$disconnect();
  }

  /** Runs `fn` in a transaction that holds a named lock across all instances. */
  async locked<T>(name: string, fn: (tx: Tx) => Promise<T>, timeoutMs = 20_000): Promise<T> {
    return this.$transaction(
      async (tx) => {
        await this.lock(tx, name);
        return fn(tx);
      },
      { timeout: timeoutMs, maxWait: 10_000 },
    );
  }
  /** Held until the transaction ends. */
  async lock(tx: Tx, name: string) {
    const rows = await tx.$queryRaw<{ r: number }[]>`
      DECLARE @r int; EXEC @r = sp_getapplock @Resource = ${name}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000; SELECT @r AS r;`;
    if (!rows[0] || rows[0].r < 0) throw conflict('Someone else is changing this. Try again.', 'busy');
  }
}

export const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
