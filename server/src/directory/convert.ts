import type { Entry } from 'ldapts';

/** Never read, store or show these, even if the service account can see them. */
const SECRET =
  /^(unicodePwd|userPassword|unixUserPassword|orclCommonAttribute|dBCSPwd|(nt|lm)PwdHistory|supplementalCredentials|ms-?Mcs-?AdmPwd.*|msLAPS-.*|msFVE-.*|msTPM-.*|msDS-ManagedPassword.*|msDS-GroupMSAMembership|msDS-KeyCredentialLink.*|msDS-ExecuteScriptPassword|userPKCS12|userSMIMECertificate|userCertificate|userCert|msPKI.*|currentValue|priorValue|trustAuth.*|initialAuth.*)$/i;
export const isSecretAttribute = (name: string) => SECRET.test(name.split(';')[0]!);

export const BINARY = ['objectGUID', 'objectSid', 'thumbnailPhoto', 'jpegPhoto', 'photo', 'tokenGroups', 'sIDHistory', 'mS-DS-ConsistencyGuid', 'msExchMailboxGuid', 'logonHours', 'userParameters'];

const bin = (v: unknown) => (Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'binary'));

export function guidToString(v: Buffer): string {
  const h = (b: Buffer) => b.toString('hex');
  const rev = (a: number, b: number) => h(Buffer.from(v.subarray(a, b)).reverse());
  return `${rev(0, 4)}-${rev(4, 6)}-${rev(6, 8)}-${h(v.subarray(8, 10))}-${h(v.subarray(10, 16))}`;
}

/** objectGUID as an LDAP filter value (every byte escaped). */
export function guidToFilter(guid: string): string {
  const p = guid.split('-').map((x) => Buffer.from(x, 'hex'));
  const buf = Buffer.concat([p[0]!.reverse(), p[1]!.reverse(), p[2]!.reverse(), p[3]!, p[4]!]);
  return [...buf].map((b) => `\\${b.toString(16).padStart(2, '0')}`).join('');
}

export function sidToString(v: Buffer): string {
  const subs = Array.from({ length: v[1]! }, (_, i) => v.readUInt32LE(8 + i * 4));
  return `S-${v[0]}-${v.readUIntBE(2, 6)}${subs.map((s) => `-${s}`).join('')}`;
}

/** Windows FILETIME (100 ns since 1601) to ISO; 0 and the maximum value mean "never". */
export function fileTime(v: string): string | null {
  const n = BigInt(v);
  if (n <= 0n || n >= 0x7fffffffffffffffn) return null;
  const ms = Number(n / 10_000n) - 11_644_473_600_000;
  return Number.isFinite(ms) && Math.abs(ms) < 8.64e15 ? new Date(ms).toISOString() : null;
}

export function generalizedTime(v: string): string | null {
  const m = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.\d+)?Z$/.exec(v);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z` : null;
}

const FLAGS: [number, string][] = [
  [0x2, 'DISABLED'], [0x10, 'LOCKED'], [0x20, 'PASSWORD_NOT_REQUIRED'], [0x40, 'CANNOT_CHANGE_PASSWORD'], [0x200, 'NORMAL_ACCOUNT'],
  [0x10000, 'PASSWORD_NEVER_EXPIRES'], [0x40000, 'SMARTCARD_REQUIRED'], [0x80000, 'TRUSTED_FOR_DELEGATION'],
  [0x100000, 'NOT_DELEGATED'], [0x400000, 'NO_PREAUTH_REQUIRED'], [0x800000, 'PASSWORD_EXPIRED'],
];
export const accountFlags = (uac: number) => FLAGS.filter(([bit]) => uac & bit).map(([, n]) => n);

const FILETIMES = new Set(['accountexpires', 'pwdlastset', 'lastlogon', 'lastlogontimestamp', 'lastlogoff', 'badpasswordtime', 'lockouttime', 'msds-userpasswordexpirytimecomputed']);
const GUIDS = new Set(['objectguid', 'ms-ds-consistencyguid', 'msexchmailboxguid']);
const SIDS = new Set(['objectsid', 'sidhistory', 'tokengroups']);

export interface DirectoryUser {
  guid: string;
  dn: string;
  username: string;
  upn: string | null;
  displayName: string;
  email: string | null;
  employeeId: string | null;
  title: string | null;
  department: string | null;
  company: string | null;
  phone: string | null;
  mobile: string | null;
  office: string | null;
  managerDn: string | null;
  photo: Buffer | null;
  /** Disabled or expired in AD. A lockout is temporary, so it is reported separately. */
  disabled: boolean;
  locked: boolean;
  mustChangePassword: boolean;
  /** Everything AD returned except secrets and the photo, in readable form. */
  raw: Record<string, unknown>;
}

export function toDirectoryUser(e: Entry): DirectoryUser {
  const raw: Record<string, unknown> = {};
  let photo: Buffer | null = null;
  for (const [name, value] of Object.entries(e)) {
    if (name === 'dn' || isSecretAttribute(name)) continue;
    const lower = name.toLowerCase();
    const values = (Array.isArray(value) ? value : [value]) as (string | Buffer)[];
    if (values.length === 0) continue;
    if (lower === 'thumbnailphoto') {
      photo = bin(values[0]);
      continue;
    }
    const conv = values.map((v) => {
      if (GUIDS.has(lower)) return guidToString(bin(v));
      if (SIDS.has(lower)) return sidToString(bin(v));
      if (Buffer.isBuffer(v)) return `base64:${v.toString('base64')}`;
      if (FILETIMES.has(lower)) return fileTime(v) ?? 'never';
      if (/^\d{14}(\.\d+)?Z$/.test(v)) return generalizedTime(v) ?? v;
      if (v.includes('\uFFFD')) return '(binary value)';
      return v;
    });
    raw[name] = conv.length === 1 ? conv[0] : conv;
  }
  const byLower = new Map(Object.entries(raw).map(([k, v]) => [k.toLowerCase(), v]));
  const str = (n: string) => {
    const v = byLower.get(n.toLowerCase());
    const s = Array.isArray(v) ? v[0] : v;
    return typeof s === 'string' && s !== '' ? s : null;
  };
  const uac = Number(str('userAccountControl') ?? 0);
  const computed = Number(str('msDS-User-Account-Control-Computed') ?? 0);
  raw.accountFlags = accountFlags(uac | computed);
  const expires = str('accountExpires');
  const guid = str('objectGUID');
  const username = str('sAMAccountName');
  if (!guid || !username) throw new Error(`Directory entry ${e.dn} has no objectGUID or sAMAccountName`);
  return {
    guid,
    dn: e.dn,
    username: username.toLowerCase(),
    upn: str('userPrincipalName'),
    displayName: str('displayName') ?? ([str('givenName'), str('sn')].filter(Boolean).join(' ') || username),
    email: str('mail'),
    employeeId: str('employeeID') ?? str('employeeNumber'),
    title: str('title'),
    department: str('department'),
    company: str('company'),
    phone: str('telephoneNumber'),
    mobile: str('mobile'),
    office: str('physicalDeliveryOfficeName'),
    managerDn: str('manager'),
    photo,
    disabled: (uac & 0x2) !== 0 || (!!expires && expires !== 'never' && Date.parse(expires) <= Date.now()),
    locked: (computed & 0x10) !== 0,
    mustChangePassword: byLower.get('pwdlastset') === 'never',
    raw,
  };
}

/** Case-insensitive lookup of the first value of a stored attribute. */
export function rawValue(raw: Record<string, unknown>, attribute: string): string | null {
  const hit = Object.entries(raw).find(([k]) => k.toLowerCase() === attribute.toLowerCase())?.[1];
  const v = Array.isArray(hit) ? hit[0] : hit;
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** RIDs and well-known SIDs whose members are never touched by password reset. */
export function isPrivilegedSid(sid: string): boolean {
  if (/^S-1-5-32-(544|548|549|550|551|552|557|569|578|580)$/.test(sid)) return true;
  return /^S-1-5-21-.*-(498|500|502|512|516|517|518|519|520|521|526|527)$/.test(sid);
}
