import 'reflect-metadata';
import { createInterface } from 'node:readline/promises';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { Audit } from './core/audit.js';
import { Db } from './core/db.js';
import { Keys } from './domain/keys.js';
import { checkLocalPassword, hashPassword } from './domain/login.js';
import { Sessions } from './domain/sessions.js';

const HELP = `Server-side maintenance. Every command is audited.

  bootstrap                      create missing built-in data, then exit
  reset-super-admin <username>   set a temporary password (read from standard input) and clear MFA
  rotate-key                     publish the next signing key; it takes over after a day
  replace-key-now                for a leaked key: replace it at once, which invalidates current access tokens
`;
const [command, arg] = process.argv.slice(2);
if (!['bootstrap', 'reset-super-admin', 'rotate-key', 'replace-key-now'].includes(command ?? '')) {
  console.log(HELP);
  process.exit(command ? 1 : 0);
}
const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
await app.init();
const actor = { id: null, name: `server console (${process.env.SUDO_USER ?? process.env.USER ?? 'unknown'})` };
let code = 0;
try {
  if (command === 'reset-super-admin') {
    const db = app.get(Db);
    const user = await db.user.findFirst({ where: { username: arg?.toLowerCase() ?? '', authType: 'LOCAL' } });
    if (!user) throw new Error('No such local account.');
    const rl = createInterface({ input: process.stdin });
    console.log('Temporary password:');
    const password = (await rl.question('')).trim();
    rl.close();
    checkLocalPassword(password, user.username);
    const passwordHash = await hashPassword(password);
    await db.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash, mustChangePassword: true, status: 'ACTIVE' } });
      await tx.userMfa.deleteMany({ where: { userId: user.id } });
      await app.get(Audit).write(actor, { action: 'SUPER_ADMIN_RESET', target: { id: user.id, name: user.username } }, tx);
      await app.get(Sessions).revokeAll(user, 'Reset from the server', actor, tx);
    });
    console.log(`${user.username} was reset. It must choose a new password and set up MFA at the next sign-in.`);
  } else if (command === 'rotate-key') {
    console.log((await app.get(Keys).maintain(true)).join('\n') || 'A rotation is already in progress.');
  } else if (command === 'replace-key-now') {
    await app.get(Keys).replaceNow();
    console.log('Replaced. Systems pick up the new key within a minute or on the next unknown key.');
  }
} catch (e) {
  console.error((e as Error).message);
  code = 1;
}
await app.close();
process.exit(code);
