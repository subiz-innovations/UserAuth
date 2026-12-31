import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, importJWK, type CryptoKey, type JWK } from 'jose';
import { Audit, SYSTEM } from '../core/audit.js';
import { config } from '../core/config.js';
import { decrypt, encrypt } from '../core/crypto.js';
import { Db, Tx } from '../core/db.js';

export const ALG = 'RS256';
const DAY = 86_400_000;

interface Loaded {
  kid: string;
  status: string;
  publicJwk: JWK;
  privateKey: CryptoKey;
}

/**
 * Signing keys live in the database, encrypted with MASTER_KEY, so every instance signs with the same one.
 * Rotation: NEXT is published for a day before it is used, and RETIRED stays published for a day after,
 * so no system ever meets a token whose key it cannot find.
 */
@Injectable()
export class Keys implements OnModuleDestroy {
  private readonly log = new Logger('Keys');
  private keys: Loaded[] = [];
  private loadedAt = 0;
  private readonly timer = setInterval(() => void this.load().catch((e) => this.log.error(e.message)), 60_000).unref();

  constructor(
    private readonly db: Db,
    private readonly audit: Audit,
  ) {}
  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async create(tx: Tx, status: string) {
    const { privateKey } = await generateKeyPair(ALG, { modulusLength: 3072, extractable: true });
    const jwk = await exportJWK(privateKey);
    const kid = await calculateJwkThumbprint(jwk);
    await tx.signingKey.create({ data: { kid, status, jwkEncrypted: encrypt(JSON.stringify(jwk), `key:${kid}`) } });
    return kid;
  }

  /** Creates the first key, and moves rotation one step forward when it is due. */
  async maintain(force = false, now = Date.now()): Promise<string[]> {
    const done = await this.db.locked('signing-keys', async (tx) => {
      const out: string[] = [];
      const rows = await tx.signingKey.findMany();
      const active = rows.find((r) => r.status === 'ACTIVE');
      const next = rows.find((r) => r.status === 'NEXT');
      const age = (r: { changedAt: Date }) => now - r.changedAt.getTime();
      if (!active) {
        out.push(`created ${await this.create(tx, 'ACTIVE')}`);
      } else if (next && age(next) >= DAY) {
        await tx.signingKey.update({ where: { kid: active.kid }, data: { status: 'RETIRED', changedAt: new Date(now) } });
        await tx.signingKey.update({ where: { kid: next.kid }, data: { status: 'ACTIVE', changedAt: new Date(now) } });
        out.push(`activated ${next.kid}`, `retired ${active.kid}`);
      } else if (!next && (force || age(active) >= config.SIGNING_KEY_ROTATION_DAYS * DAY)) {
        out.push(`published ${await this.create(tx, 'NEXT')}`);
      }
      for (const r of rows.filter((x) => x.status === 'RETIRED' && age(x) >= DAY)) {
        await tx.signingKey.delete({ where: { kid: r.kid } });
        out.push(`removed ${r.kid}`);
      }
      if (out.length) await this.audit.write(SYSTEM, { action: 'SIGNING_KEY_ROTATION', detail: { steps: out } }, tx);
      return out;
    });
    await this.load();
    return done;
  }

  /** For a leaked key: replaces it at once. Tokens signed with it stop working. */
  async replaceNow() {
    await this.db.locked('signing-keys', async (tx) => {
      await tx.signingKey.deleteMany();
      const kid = await this.create(tx, 'ACTIVE');
      await this.audit.write(SYSTEM, { action: 'SIGNING_KEY_REPLACED', detail: { kid } }, tx);
    });
    await this.load();
  }

  async load() {
    const rows = await this.db.signingKey.findMany();
    this.keys = await Promise.all(
      rows.map(async (r) => {
        const jwk = JSON.parse(decrypt(r.jwkEncrypted, `key:${r.kid}`)) as JWK;
        return { kid: r.kid, status: r.status, publicJwk: { kty: jwk.kty, n: jwk.n, e: jwk.e, kid: r.kid, use: 'sig', alg: ALG }, privateKey: (await importJWK(jwk, ALG)) as CryptoKey };
      }),
    );
    this.loadedAt = Date.now();
  }

  signer(): Loaded {
    const k = this.keys.find((x) => x.status === 'ACTIVE');
    if (!k) throw new Error('No active signing key');
    return k;
  }
  jwks() {
    return { keys: this.keys.map((k) => k.publicJwk) };
  }
  async publicKey(kid: string | undefined) {
    let k = this.keys.find((x) => x.kid === kid);
    if (!k && Date.now() - this.loadedAt > 5_000) {
      await this.load();
      k = this.keys.find((x) => x.kid === kid);
    }
    if (!k) throw new Error('Unknown signing key');
    return importJWK(k.publicJwk, ALG);
  }
}
