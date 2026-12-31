import { Injectable } from '@nestjs/common';
import { generateSecret, generateURI, verify } from 'otplib';
import QRCode from 'qrcode';
import { decrypt, encrypt, normaliseRecoveryCode, recoveryCode, sha256 } from '../core/crypto.js';
import { Db } from '../core/db.js';
import { RateLimit } from '../core/ratelimit.js';
import { Access } from './access.js';

@Injectable()
export class Mfa {
  constructor(
    private readonly db: Db,
    private readonly access: Access,
    private readonly limit: RateLimit,
  ) {}

  /** Admins always need MFA; for others an admin decides. */
  async state(userId: string) {
    const [row, admin] = await Promise.all([this.db.userMfa.findUnique({ where: { userId } }), this.access.isAdmin(userId)]);
    return { required: admin || (row?.required ?? false), enrolled: Boolean(row?.secretEncrypted), mandatory: admin };
  }

  async newEnrolment(username: string) {
    const secret = generateSecret();
    const uri = generateURI({ issuer: 'userauth', label: username, secret });
    return { secret, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) };
  }

  /** The time step of a valid code that is newer than `after`, or null. One step of clock drift is accepted. */
  private async step(secret: string, code: string, after: number): Promise<number | null> {
    if (!/^\d{6}$/.test(code)) return null;
    const r = await verify({ secret, token: code, epochTolerance: 30, ...(after > 0 ? { afterTimeStep: after } : {}) });
    return r.valid && 'timeStep' in r ? r.timeStep : null;
  }

  async confirmEnrolment(userId: string, secret: string, code: string): Promise<string[] | null> {
    await this.limit.reserve(`mfa:${userId}`, 10, 900);
    const step = await this.step(secret, code, 0);
    if (step === null) return null;
    const codes = Array.from({ length: 10 }, recoveryCode);
    const data = {
      required: true,
      secretEncrypted: encrypt(secret, `mfa:${userId}`),
      enrolledAt: new Date(),
      lastUsedStep: step,
      recoveryCodeHashes: JSON.stringify(codes.map((c) => sha256(normaliseRecoveryCode(c)))),
    };
    await this.db.locked(`user:${userId}`, (tx) => tx.userMfa.upsert({ where: { userId }, create: { userId, ...data }, update: data }));
    await this.limit.reset(`mfa:${userId}`);
    return codes;
  }

  /** Accepts a current authenticator code or an unused recovery code. Each works once. */
  async verify(userId: string, input: string): Promise<{ ok: boolean; method?: 'otp' | 'recovery'; left?: number }> {
    await this.limit.reserve(`mfa:${userId}`, 10, 900);
    const row = await this.db.userMfa.findUnique({ where: { userId } });
    if (!row?.secretEncrypted) return { ok: false };
    const code = input.replace(/\s/g, '');
    const step = await this.step(decrypt(row.secretEncrypted, `mfa:${userId}`), code, row.lastUsedStep);
    if (step !== null) {
      // The condition stops the same code being accepted twice by parallel requests.
      const { count } = await this.db.userMfa.updateMany({ where: { userId, lastUsedStep: { lt: step } }, data: { lastUsedStep: step } });
      if (count !== 1) return { ok: false };
      await this.limit.reset(`mfa:${userId}`);
      return { ok: true, method: 'otp' };
    }
    const hashes = JSON.parse(row.recoveryCodeHashes) as string[];
    const h = sha256(normaliseRecoveryCode(code));
    if (hashes.includes(h)) {
      const rest = hashes.filter((x) => x !== h);
      const { count } = await this.db.userMfa.updateMany({ where: { userId, recoveryCodeHashes: row.recoveryCodeHashes }, data: { recoveryCodeHashes: JSON.stringify(rest) } });
      if (count === 1) {
        await this.limit.reset(`mfa:${userId}`);
        return { ok: true, method: 'recovery', left: rest.length };
      }
    }
    return { ok: false };
  }
}
