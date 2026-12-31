import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { Redis } from 'ioredis';
import { BASE, PASSWORD, PORTS, SA_URL, SECOND, SPARE, SUPER, TEST_DB, testEnv } from './env.js';
import { Browser, enroll, findUser, setAd, setAdPassword, setUpSuper } from './helpers.js';

declare global {
  var servers: ChildProcess[];
}

/** A fresh database, then two instances of the real server, so tests also cover running behind a load balancer. */
export default async function setup() {
  const { PrismaMssql } = await import('@prisma/adapter-mssql');
  const { PrismaClient } = await import('../src/generated/prisma/client.js');
  const sa = new PrismaClient({ adapter: new PrismaMssql(`${SA_URL};database=master`) });
  await sa.$executeRawUnsafe(`IF DB_ID('${TEST_DB}') IS NOT NULL BEGIN ALTER DATABASE ${TEST_DB} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${TEST_DB}; END`);
  await sa.$executeRawUnsafe(`CREATE DATABASE ${TEST_DB}`);
  await sa.$executeRawUnsafe(`ALTER DATABASE ${TEST_DB} SET READ_COMMITTED_SNAPSHOT ON`);
  await sa.$disconnect();
  execFileSync('npx', ['prisma', 'migrate', 'deploy'], { env: { ...process.env, MIGRATION_DATABASE_URL: `${SA_URL};database=${TEST_DB}` }, stdio: 'pipe' });
  const redis = new Redis(testEnv.REDIS_URL!);
  await redis.flushdb();
  redis.disconnect();

  globalThis.servers = PORTS.map((port) => spawn(process.execPath, ['dist/src/main.js'], { env: { ...process.env, ...testEnv, NODE_OPTIONS: '', PORT: String(port) }, stdio: ['ignore', 'inherit', 'inherit'] }));
  for (const url of [BASE, SECOND]) {
    for (let i = 0; ; i++) {
      const ok = await fetch(`${url}/readyz`).then((r) => r.ok, () => false);
      if (ok) break;
      if (i > 150) throw new Error(`${url} did not start`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  // Bring the shared test directory back to a known state.
  for (const u of ['reset1', 'rate1', 'mfa1', 'temp1', 'jdoe']) await setAdPassword(u, PASSWORD);
  for (const u of ['temp1', 'maker', 'reset1']) await setAd(u, 'userAccountControl', ['512']);
  await setAd('nobranch', 'physicalDeliveryOfficeName', ['Nowhere']);

  // Two super admins finish their first sign-in, then together appoint two ADMINs.
  const superAdmin = await setUpSuper(SUPER);
  const spare = await setUpSuper(SPARE);
  const cookies: Record<string, string> = { super: superAdmin.cookie, spare: spare.cookie };
  for (const name of ['admin1', 'admin2']) {
    const first = await new Browser().login(name, PASSWORD);
    if (first.body.status !== 'ok') throw new Error(`${name}: ${JSON.stringify(first.body)}`);
    const { id } = await findUser(superAdmin, name);
    const req = await superAdmin.admin('POST', `/users/${id}/admin`, { reason: 'Runs the test suite' });
    const ok = await spare.admin('POST', `/requests/${req.body.requestId}/decide`, { approve: true });
    if (ok.status !== 204) throw new Error(JSON.stringify(ok.body));
    const b = new Browser();
    const again = await b.login(name, PASSWORD);
    if (again.body.status !== 'enroll') throw new Error(`A new ADMIN must set up MFA, got ${JSON.stringify(again.body)}`);
    await enroll(b, again.body.token);
    cookies[name] = b.cookie;
  }
  process.env.TEST_COOKIES = JSON.stringify(cookies);
}
