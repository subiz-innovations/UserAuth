import { readFileSync } from 'node:fs';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Attribute, Change, Client, escapeFilter, InvalidCredentialsError, ResultCodeError, type Entry, type SearchOptions } from 'ldapts';
import { config } from '../core/config.js';
import { AppError } from '../core/errors.js';
import { BINARY, DirectoryUser, guidToFilter, isPrivilegedSid, sidToString, toDirectoryUser } from './convert.js';

/** Computed attributes that `*` does not include. */
const ATTRIBUTES = ['*', 'canonicalName', 'msDS-User-Account-Control-Computed', 'msDS-UserPasswordExpiryTimeComputed', 'msDS-PrincipalName'];
const PERSON = '(objectCategory=person)(objectClass=user)';

export type BindResult = 'ok' | 'bad_password' | 'must_change' | 'disabled' | 'expired' | 'locked';

export class DirectoryUnavailable extends AppError {
  constructor() {
    super(503, 'directory_unavailable', 'The domain controllers cannot be reached. Try again shortly.');
  }
}

@Injectable()
export class Directory implements OnModuleInit {
  private readonly log = new Logger('Directory');
  private readonly downUntil = new Map<string, number>();
  private readonly tls = {
    ca: config.LDAP_CA_FILE ? [readFileSync(config.LDAP_CA_FILE)] : undefined,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2' as const,
  };
  private lockout: { at: number; threshold: number } | null = null;

  async onModuleInit() {
    // A directory that is down at start must not stop userauth from starting.
    await this.maxFailures().catch(() => this.log.warn('Domain controllers not reachable at start'));
  }

  /** Connects and binds, trying each domain controller. Only connection problems move on to the next one. */
  private async connect(dn: string, password: string): Promise<Client> {
    const now = Date.now();
    const order = [...config.LDAP_URLS].sort((a, b) => Number((this.downUntil.get(a) ?? 0) > now) - Number((this.downUntil.get(b) ?? 0) > now));
    for (const url of order) {
      const client = new Client({ url, timeout: 8000, connectTimeout: 2500, tlsOptions: this.tls });
      try {
        await client.bind(dn, password);
        this.downUntil.delete(url);
        return client;
      } catch (e) {
        await client.unbind().catch(() => {});
        // 51 busy, 52 unavailable: this controller answered but cannot serve.
        if (e instanceof ResultCodeError && e.code !== 51 && e.code !== 52) throw e;
        this.log.warn(`${url}: ${(e as Error).message}`);
        this.downUntil.set(url, Date.now() + 30_000);
      }
    }
    throw new DirectoryUnavailable();
  }

  private async withClient<T>(dn: string, password: string, fn: (c: Client) => Promise<T>): Promise<T> {
    let client: Client;
    try {
      client = await this.connect(dn, password);
    } catch (e) {
      if (e instanceof InvalidCredentialsError) {
        this.log.error(`The directory refused the service account ${dn}. Check its password and status.`);
        throw new DirectoryUnavailable();
      }
      throw e;
    }
    try {
      return await fn(client);
    } finally {
      await client.unbind().catch(() => {});
    }
  }

  /** Reads are safe to repeat, so one that loses its connection is tried again on another controller. */
  private async read<T>(fn: (c: Client) => Promise<T>): Promise<T> {
    try {
      return await this.withClient(config.LDAP_BIND_DN, config.LDAP_BIND_PASSWORD, fn);
    } catch (e) {
      if (e instanceof AppError || e instanceof ResultCodeError) throw e;
      this.log.warn(`Read failed, trying again: ${(e as Error).message}`);
      return this.withClient(config.LDAP_BIND_DN, config.LDAP_BIND_PASSWORD, fn).catch((e2) => {
        if (e2 instanceof ResultCodeError) throw e2;
        throw new DirectoryUnavailable();
      });
    }
  }

  /** Failed logins allowed here: always below the domain's own lockout threshold. */
  async maxFailures(): Promise<number> {
    if (!this.lockout || Date.now() - this.lockout.at > 3_600_000) {
      const base = config.LDAP_SEARCH_BASES[0]!.split(',').filter((p) => /^\s*dc=/i.test(p)).join(',');
      const threshold = await this.read(async (c) => {
        const { searchEntries } = await c.search(base, { scope: 'base', attributes: ['lockoutThreshold'] });
        return Number(searchEntries[0]?.lockoutThreshold ?? 0);
      });
      this.lockout = { at: Date.now(), threshold };
      if (threshold && config.LOGIN_MAX_FAILURES >= threshold) this.log.warn(`LOGIN_MAX_FAILURES capped at ${Math.max(1, threshold - 1)}: the domain locks accounts after ${threshold} failures`);
    }
    const t = this.lockout.threshold;
    return t ? Math.max(1, Math.min(config.LOGIN_MAX_FAILURES, t - 1)) : config.LOGIN_MAX_FAILURES;
  }

  private filter(inner: string) {
    const group = config.LDAP_REQUIRED_GROUP_DN ? escapeFilter`(memberOf:1.2.840.113556.1.4.1941:=${config.LDAP_REQUIRED_GROUP_DN})` : '';
    return `(&${PERSON}${group}${inner})`;
  }

  private async find(inner: string, full = true): Promise<DirectoryUser | null> {
    return this.read(async (c) => {
      const found = new Map<string, Entry>();
      for (const base of config.LDAP_SEARCH_BASES) {
        const { searchEntries } = await c.search(base, this.options(this.filter(inner)));
        for (const e of searchEntries) found.set(e.dn, e);
      }
      if (found.size > 1) this.log.warn('More than one directory entry matches a sign-in name; refusing it');
      if (found.size !== 1) return null;
      return this.complete(c, [...found.values()][0]!, full);
    });
  }
  private options(filter: string): SearchOptions {
    return { scope: 'sub', filter, attributes: ATTRIBUTES, explicitBufferAttributes: BINARY };
  }

  /** Accepts jdoe, DOMAIN\jdoe or jdoe@domain. */
  findByLogin(login: string) {
    const name = login.trim().replace(/^[^\\]*\\/, '');
    return this.find(name.includes('@') ? escapeFilter`(userPrincipalName=${name})` : escapeFilter`(sAMAccountName=${name})`);
  }
  findByGuid(guid: string, full = true) {
    return this.find(`(objectGUID=${guidToFilter(guid)})`, full);
  }

  /** Fetches what one search leaves out: long multi-valued attributes and nested groups. */
  private async complete(c: Client, entry: Entry, nested: boolean): Promise<DirectoryUser> {
    await completeRanges(entry, async (attribute) => {
      const { searchEntries } = await c.search(entry.dn, { scope: 'base', attributes: [attribute] });
      return searchEntries[0];
    });
    const user = toDirectoryUser(entry);
    if (nested) {
      const groups: string[] = [];
      const base = config.LDAP_SEARCH_BASES[0]!.split(',').filter((p) => /^\s*dc=/i.test(p)).join(',');
      for await (const page of c.searchPaginated(base, { scope: 'sub', filter: escapeFilter`(member:1.2.840.113556.1.4.1941:=${user.dn})`, attributes: ['distinguishedName'], paged: { pageSize: 500 } })) {
        groups.push(...page.searchEntries.map((g) => g.dn));
      }
      user.raw.allGroups = groups.sort();
    }
    return user;
  }

  /** All users in scope, page by page. */
  async forEachUser(fn: (u: DirectoryUser) => Promise<void>): Promise<void> {
    await this.withClient(config.LDAP_BIND_DN, config.LDAP_BIND_PASSWORD, async (c) => {
      const seen = new Set<string>();
      for (const base of config.LDAP_SEARCH_BASES) {
        for await (const page of c.searchPaginated(base, { ...this.options(this.filter('')), paged: { pageSize: 200 } })) {
          for (const e of page.searchEntries) {
            const user = await this.complete(c, e, true);
            if (!seen.has(user.guid)) await fn(user);
            seen.add(user.guid);
          }
        }
      }
    });
  }

  /** Checks a password by binding as the user. */
  async verifyPassword(dn: string, password: string): Promise<BindResult> {
    if (!password) return 'bad_password'; // an empty password would be an anonymous bind, which succeeds
    try {
      const c = await this.connect(dn, password);
      await c.unbind().catch(() => {});
      return 'ok';
    } catch (e) {
      if (!(e instanceof ResultCodeError)) throw e;
      if (!(e instanceof InvalidCredentialsError)) {
        this.log.warn(`Unexpected bind answer: ${e.message}`);
        return 'bad_password';
      }
      // AD explains the refusal in the message, for example "... data 773, v4563".
      const code = /data ([0-9a-f]+)/i.exec(e.message)?.[1]?.toLowerCase();
      if (code === '773' || code === '532') return 'must_change';
      if (code === '533') return 'disabled';
      if (code === '701') return 'expired';
      if (code === '775') return 'locked';
      return 'bad_password';
    }
  }

  /** True for domain admins and other protected accounts, including through nested groups. */
  async isPrivileged(dn: string): Promise<boolean> {
    return this.read(async (c) => {
      const { searchEntries } = await c.search(dn, { scope: 'base', attributes: ['adminCount', 'objectSid', 'tokenGroups', 'servicePrincipalName'], explicitBufferAttributes: BINARY });
      const e = searchEntries[0];
      if (!e) return true; // cannot tell, so refuse
      const arr = (v: unknown) => (Array.isArray(v) ? v : v === undefined ? [] : [v]);
      const sids = [...arr(e.objectSid), ...arr(e.tokenGroups)].filter(Buffer.isBuffer).map(sidToString);
      if (sids.length < 2) return true; // tokenGroups not readable, so refuse
      return Number(e.adminCount ?? 0) > 0 || sids.some(isPrivilegedSid);
    });
  }

  get canResetPasswords() {
    return Boolean(config.LDAP_RESET_BIND_DN && config.LDAP_RESET_BIND_PASSWORD);
  }

  /**
   * Sets a temporary password, unlocks the account and then forces a change at the next Windows logon.
   * The flag goes second, because setting a password clears it. Returns false if Windows will not ask for the change.
   */
  async resetPassword(dn: string, temporary: string): Promise<boolean> {
    if (!this.canResetPasswords) throw new AppError(501, 'not_configured', 'Password reset is not set up. Configure the delegated reset account.');
    const replace = (type: string, values: (string | Buffer)[]) => new Change({ operation: 'replace', modification: new Attribute({ type, values: values as string[] }) });
    try {
      return await this.withClient(config.LDAP_RESET_BIND_DN!, config.LDAP_RESET_BIND_PASSWORD!, async (c) => {
        await c.modify(dn, [replace('unicodePwd', [Buffer.from(`"${temporary}"`, 'utf16le')]), replace('lockoutTime', ['0'])]);
        try {
          await c.modify(dn, replace('pwdLastSet', ['0']));
          const { searchEntries } = await c.search(dn, { scope: 'base', attributes: ['pwdLastSet', 'userAccountControl'] });
          const e = searchEntries[0];
          // Windows ignores the flag on accounts marked "password never expires".
          return e?.pwdLastSet === '0' && (Number(e.userAccountControl) & 0x10000) === 0;
        } catch (e) {
          this.log.error(`The password was set, but "change at next logon" was not: ${(e as Error).message}`);
          return false;
        }
      });
    } catch (e) {
      if (!(e instanceof ResultCodeError)) throw e;
      this.log.warn(`Password reset refused by the directory with code ${e.code}`);
      if (e.code === 19 || e.code === 53) throw new AppError(422, 'password_rejected', 'Active Directory rejected this password. It does not meet the domain password policy (length, complexity or history).');
      if (e.code === 50) throw new AppError(403, 'directory_denied', 'Active Directory refused: the reset account has no rights on this user.');
      throw new AppError(502, 'directory_error', `Active Directory refused the change (code ${e.code}).`);
    }
  }

  async ping(): Promise<boolean> {
    return this.read(async (c) => (await c.search('', { scope: 'base', attributes: ['defaultNamingContext'] })).searchEntries.length > 0);
  }
}

/** AD returns at most 1500 values at a time as `member;range=0-1499`. Fetches the rest and joins them. */
export async function completeRanges(entry: Entry, fetch: (attribute: string) => Promise<Entry | undefined>): Promise<void> {
  for (const key of Object.keys(entry)) {
    const m = /^(.+);range=(\d+)-(\d+|\*)$/i.exec(key);
    if (!m) continue;
    const name = m[1]!;
    const all = [entry[key]].flat() as string[];
    delete entry[key];
    let end = m[3]!;
    while (end !== '*') {
      const next = await fetch(`${name};range=${Number(end) + 1}-*`);
      const k = next && Object.keys(next).find((x) => x.toLowerCase().startsWith(`${name.toLowerCase()};range=`));
      if (!next || !k) break;
      all.push(...([next[k]].flat() as string[]));
      end = k.slice(k.lastIndexOf('-') + 1);
    }
    entry[name] = all;
  }
}
