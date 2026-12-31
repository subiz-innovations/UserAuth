import { completeRanges } from '../src/directory/directory.js';
import { fileTime, guidToFilter, guidToString, isPrivilegedSid, isSecretAttribute, sidToString, toDirectoryUser } from '../src/directory/convert.js';
import { mergeModule } from '../src/domain/access.js';
import { checkPng, checkUrl } from '../src/domain/applications.js';
import { branchFromDirectory } from '../src/domain/branches.js';
import { decrypt, encrypt } from '../src/core/crypto.js';
import { csv } from '../src/http/util.js';

describe('reading Active Directory values', () => {
  const guid = Buffer.from('33221100554477668899aabbccddeeff', 'hex');
  test('objectGUID', () => {
    expect(guidToString(guid)).toBe('00112233-4455-6677-8899-aabbccddeeff');
    expect(guidToFilter('00112233-4455-6677-8899-aabbccddeeff')).toBe('\\33\\22\\11\\00\\55\\44\\77\\66\\88\\99\\aa\\bb\\cc\\dd\\ee\\ff');
  });
  test('objectSid', () => expect(sidToString(Buffer.from('010500000000000515000000010000000200000003000000f4010000', 'hex'))).toBe('S-1-5-21-1-2-3-500'));
  test('Windows time', () => {
    expect(fileTime('116444736000000000')).toBe('1970-01-01T00:00:00.000Z');
    expect(fileTime('0')).toBeNull();
    expect(fileTime('9223372036854775807')).toBeNull();
  });
  test.each(['unicodePwd', 'ms-Mcs-AdmPwd', 'msLAPS-Password', 'msLAPS-EncryptedPassword', 'msFVE-RecoveryPassword', 'supplementalCredentials', 'msDS-ManagedPassword', 'USERPASSWORD', 'userPKCS12'])('%s is treated as a secret', (n) => expect(isSecretAttribute(n)).toBe(true));
  test('pwdLastSet and ordinary attributes are not secrets', () => expect(['pwdLastSet', 'mail', 'title'].some(isSecretAttribute)).toBe(false));
  test('secrets never reach the profile; flags and custom fields do', () => {
    const u = toDirectoryUser({ dn: 'CN=a', objectGUID: guid, sAMAccountName: 'ADoe', userAccountControl: '514', 'ms-Mcs-AdmPwd': 'x', customField: 'kept', accountExpires: '0', pwdLastSet: '0' });
    expect(u).toMatchObject({ username: 'adoe', disabled: true, mustChangePassword: true });
    expect(u.raw).toMatchObject({ customField: 'kept', accountFlags: ['DISABLED', 'NORMAL_ACCOUNT'], accountExpires: 'never' });
    expect(JSON.stringify(u.raw)).not.toContain('AdmPwd');
  });
  test('an account past its expiry date counts as disabled', () => expect(toDirectoryUser({ dn: 'CN=a', objectGUID: guid, sAMAccountName: 'a', userAccountControl: '512', accountExpires: '130000000000000000' }).disabled).toBe(true));
  test('long attributes are fetched range by range', async () => {
    const all = Array.from({ length: 3500 }, (_, i) => `v${i}`);
    const entry: any = { dn: 'x', 'member;range=0-1499': all.slice(0, 1500) };
    const asked: string[] = [];
    await completeRanges(entry, async (a) => {
      asked.push(a);
      const from = Number(/range=(\d+)/.exec(a)![1]);
      return { dn: 'x', [from === 3000 ? 'member;range=3000-*' : `member;range=${from}-${from + 1499}`]: all.slice(from, from + 1500) };
    });
    expect(entry.member).toEqual(all);
    expect(asked).toEqual(['member;range=1500-*', 'member;range=3000-*']);
  });
  test('privileged groups', () => {
    expect(['S-1-5-32-544', 'S-1-5-21-1-2-3-512', 'S-1-5-21-1-2-3-519'].every(isPrivilegedSid)).toBe(true);
    expect(['S-1-5-32-545', 'S-1-5-21-1-2-3-513', 'S-1-5-21-1-2-3-1512'].some(isPrivilegedSid)).toBe(false);
  });
});

describe('branch from AD', () => {
  const branches = [
    { code: '001', adValue: 'Head Office', status: 'ACTIVE' },
    { code: '002', adValue: null, status: 'ACTIVE' },
    { code: '003', adValue: null, status: 'INACTIVE' },
    { code: 'XXX', adValue: null, status: 'ACTIVE' },
  ];
  test.each([
    ['mapped value', 'head office', null, '001', 'AD'],
    ['branch code', ' 002 ', null, '002', 'AD'],
    ['nothing in AD', null, null, 'XXX', 'DEFAULT'],
    ['unknown value', 'Mars', null, 'XXX', 'DEFAULT'],
    ['inactive branch', '003', null, 'XXX', 'DEFAULT'],
    ['the text XXX in AD', 'xxx', null, 'XXX', 'DEFAULT'],
    ['admin choice survives an empty AD value', null, { branchCode: '002', source: 'ADMIN' }, '002', 'ADMIN'],
    ['a real AD value replaces the admin choice', '001', { branchCode: '002', source: 'ADMIN' }, '001', 'AD'],
    ['a real AD value replaces XXX', '001', { branchCode: 'XXX', source: 'DEFAULT' }, '001', 'AD'],
    ['an AD value that disappears leaves XXX', null, { branchCode: '001', source: 'AD' }, 'XXX', 'DEFAULT'],
  ])('%s', (_n, value, current, code, source) => expect(branchFromDirectory(value, branches, current)).toEqual({ code, source }));
});

test('a permission gets the widest scope among the roles that give it', () => {
  const m = mergeModule([
    { code: 'A', scope: 'OWN_BRANCH', permissions: ['c.x', 'c.y'] },
    { code: 'B', scope: 'ALL', permissions: ['c.y'] },
  ]);
  expect(m).toEqual({ roles: ['A', 'B'], permissions: ['c.x', 'c.y'], scope: { A: 'OWN_BRANCH', B: 'ALL' }, permission_scope: { 'c.x': 'OWN_BRANCH', 'c.y': 'ALL' } });
});

test('ciphertext is bound to its owner', () => {
  const c = encrypt('secret', 'mfa:1');
  expect(decrypt(c, 'mfa:1')).toBe('secret');
  expect(() => decrypt(c, 'mfa:2')).toThrow();
});

test.each(['http://evil.example.org/x', 'https://a.example.org/*', 'https://a.example.org/#f', 'javascript:alert(1)', 'https://u:p@a.example.org/', 'nonsense'])('redirect address %s is refused', (u) => expect(() => checkUrl(u)).toThrow());
test('icons must really be PNG', () => {
  expect(() => checkPng(Buffer.from('<svg onload=alert(1)>'.padEnd(50)))).toThrow();
  expect(() => checkPng(Buffer.alloc(200_000))).toThrow();
});
test('exported cells cannot run as formulas', () => expect(csv(['a'], [['=HYPERLINK("x")'], ['a,b']])).toBe('\uFEFFa\r\n"\'=HYPERLINK(""x"")"\r\n"a,b"'));
