import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const SA_URL = process.env.TEST_SA_URL ?? 'sqlserver://localhost:14330;user=sa;password=Dev-Passw0rd!;encrypt=true;trustServerCertificate=true';
export const TEST_DB = 'userauth_test';
export const PORTS = [3101, 3102];
export const BASE = `http://localhost:${PORTS[0]}`;
export const SECOND = `http://localhost:${PORTS[1]}`;
export const SUPER = { username: 'superadmin', initial: 'Initial-Super-Pass-1', password: 'Correct-Horse-Battery-9' };
export const SPARE = { username: 'superadmin2', initial: 'Initial-Spare-Pass-2', password: 'Another-Horse-Staple-7' };
export const PASSWORD = 'Passw0rd!23';

const ca = process.env.TEST_AD_CA ?? fileURLToPath(new URL('../../../certs/ad-ca.pem', import.meta.url));
if (!existsSync(ca)) throw new Error(`Missing ${ca}. Start the services in dev/docker-compose.yml first.`);

export const testEnv: Record<string, string> = {
  NODE_ENV: 'test',
  LOG_LEVEL: process.env.TEST_LOG_LEVEL ?? 'error',
  PUBLIC_URL: BASE,
  DATABASE_URL: `${SA_URL};database=${TEST_DB}`,
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://localhost:6390/5',
  MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
  SUPER_ADMIN_USERNAME: SUPER.username,
  SUPER_ADMIN_INITIAL_PASSWORD: SUPER.initial,
  SUPER_ADMIN_2_USERNAME: SPARE.username,
  SUPER_ADMIN_2_INITIAL_PASSWORD: SPARE.initial,
  // Nothing listens on the first address: every test also proves that sign-in works with one domain controller down.
  LDAP_URLS: 'ldaps://localhost:6399,ldaps://localhost:6361',
  LDAP_CA_FILE: ca,
  LDAP_BIND_DN: 'CN=svc-userauth-read,OU=Service,DC=example,DC=test',
  LDAP_BIND_PASSWORD: 'Svc-Read-1234!',
  LDAP_RESET_BIND_DN: 'CN=svc-userauth-reset,OU=Service,DC=example,DC=test',
  LDAP_RESET_BIND_PASSWORD: 'Svc-Reset-1234!',
  LDAP_SEARCH_BASES: 'OU=Staff,DC=example,DC=test',
  LDAP_SYNC_CRON: '0 0 3 1 1 *',
  LOGIN_MAX_FAILURES: '10', // deliberately above the domain threshold of 5, to prove that it is capped
  IP_MAX_FAILURES: '1000',
};
for (const [k, v] of Object.entries(testEnv)) process.env[k] = v;
