import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Audit, SYSTEM } from '../core/audit.js';
import { config } from '../core/config.js';
import { Db } from '../core/db.js';
import { NO_BRANCH } from './branches.js';
import { Keys } from './keys.js';
import { hashPassword } from './login.js';

/** Creates what userauth cannot run without. Safe to run on every start and on several instances at once. */
@Injectable()
export class Bootstrap implements OnApplicationBootstrap {
  private readonly log = new Logger('Bootstrap');
  constructor(
    private readonly db: Db,
    private readonly keys: Keys,
    private readonly audit: Audit,
  ) {}

  async onApplicationBootstrap() {
    await this.db.locked(
      'bootstrap',
      async (tx) => {
        if (!(await tx.systemSettings.findUnique({ where: { id: 1 } }))) await tx.systemSettings.create({ data: { id: 1 } });
        if (!(await tx.branch.findUnique({ where: { code: NO_BRANCH } }))) await tx.branch.create({ data: { code: NO_BRANCH, name: 'No branch assigned' } });
        const roles = [
          { code: 'STAFF', name: 'Staff', description: 'Sign in and view own profile only.', isDefault: true },
          { code: 'ADMIN', name: 'Administrator', description: 'Manage users, branches, systems and access.' },
          { code: 'SUPER_ADMIN', name: 'Super administrator', description: 'Everything ADMIN can do, and grants or removes ADMIN.' },
        ];
        for (const r of roles) if (!(await tx.role.findFirst({ where: { appId: null, code: r.code } }))) await tx.role.create({ data: r });
        const superRole = await tx.role.findFirstOrThrow({ where: { appId: null, code: 'SUPER_ADMIN' } });
        const accounts = [
          { username: config.SUPER_ADMIN_USERNAME, password: config.SUPER_ADMIN_INITIAL_PASSWORD, displayName: 'Super admin' },
          { username: config.SUPER_ADMIN_2_USERNAME, password: config.SUPER_ADMIN_2_INITIAL_PASSWORD, displayName: 'Super admin (sealed spare)' },
        ];
        for (const a of accounts) {
          const username = a.username.toLowerCase();
          if (await tx.user.findUnique({ where: { username } })) {
            if (a.password) this.log.warn(`${username} already exists. Remove its initial password from the environment.`);
            continue;
          }
          if (!a.password) {
            this.log.warn(`No initial password set for ${username}; the account was not created.`);
            continue;
          }
          const u = await tx.user.create({ data: { authType: 'LOCAL', username, displayName: a.displayName, passwordHash: await hashPassword(a.password), mustChangePassword: true } });
          await tx.userRole.create({ data: { userId: u.id, roleId: superRole.id, scope: 'ALL', grantedBy: 'system' } });
          await this.audit.write(SYSTEM, { action: 'SUPER_ADMIN_CREATED', target: { id: u.id, name: username } }, tx);
          this.log.log(`Created local super admin ${username}`);
        }
      },
      60_000,
    );
    await this.keys.maintain();
  }
}
