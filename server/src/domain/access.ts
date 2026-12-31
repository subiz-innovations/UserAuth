import { Injectable } from '@nestjs/common';
import { Db, Tx } from '../core/db.js';
import { NO_BRANCH } from './branches.js';

export const SCOPES = ['OWN_BRANCH', 'BRANCH_AND_CHILDREN', 'ALL'] as const;
export type Scope = (typeof SCOPES)[number];
export const SCOPE_TEXT: Record<Scope, string> = { OWN_BRANCH: 'their own branch', BRANCH_AND_CHILDREN: 'their branch and those below it', ALL: 'all branches' };

export interface ModuleAccess {
  roles: string[];
  permissions: string[];
  /** Role code to scope. */
  scope: Record<string, Scope>;
  /** Permission to the widest scope any of the user's roles gives it. This is what a system should enforce. */
  permission_scope: Record<string, Scope>;
}

export const activeNow = (at = new Date()) => ({
  AND: [{ OR: [{ validFrom: null }, { validFrom: { lte: at } }] }, { OR: [{ validTo: null }, { validTo: { gt: at } }] }],
});

export function mergeModule(roles: { code: string; scope: string; permissions: string[] }[]): ModuleAccess {
  const m: ModuleAccess = { roles: [], permissions: [], scope: {}, permission_scope: {} };
  for (const r of roles) {
    const scope = r.scope as Scope;
    m.roles.push(r.code);
    m.scope[r.code] = scope;
    for (const p of r.permissions) {
      const had = m.permission_scope[p];
      if (!had || SCOPES.indexOf(scope) > SCOPES.indexOf(had)) m.permission_scope[p] = scope;
    }
  }
  m.roles.sort();
  m.permissions = Object.keys(m.permission_scope).sort();
  return m;
}

@Injectable()
export class Access {
  constructor(private readonly db: Db) {}

  async globalRoles(userId: string, tx: Tx = this.db): Promise<string[]> {
    const rows = await tx.userRole.findMany({ where: { userId, role: { appId: null, status: 'ACTIVE' }, ...activeNow() }, select: { role: { select: { code: true } } } });
    return rows.map((r) => r.role.code).sort();
  }
  async isAdmin(userId: string, tx: Tx = this.db) {
    const roles = await this.globalRoles(userId, tx);
    return roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
  }

  /** Everything here is read fresh from the database, so a change counts from the next token or live check. */
  async forUser(userId: string, app: { id: string; code: string; receiveAllModules: boolean }) {
    const [globalRoles, branch, grants, roleRows] = await Promise.all([
      this.globalRoles(userId),
      this.db.userBranch.findFirst({ where: { userId, validTo: null }, select: { branchCode: true } }),
      this.db.userApplication.findMany({ where: { userId, status: 'ACTIVE', app: { status: 'ACTIVE' }, ...(app.receiveAllModules ? {} : { appId: app.id }) }, select: { app: { select: { id: true, code: true } } } }),
      this.db.userRole.findMany({
        where: { userId, role: { status: 'ACTIVE', appId: app.receiveAllModules ? { not: null } : app.id }, ...activeNow() },
        select: { scope: true, role: { select: { code: true, appId: true, permissions: { where: { permission: { status: 'ACTIVE' } }, select: { permission: { select: { code: true } } } } } } },
      }),
    ]);
    const home = branch?.branchCode ?? NO_BRANCH;
    const modules: Record<string, ModuleAccess> = {};
    for (const g of grants) {
      modules[g.app.code] = mergeModule(roleRows.filter((r) => r.role.appId === g.app.id).map((r) => ({ code: r.role.code, scope: r.scope, permissions: r.role.permissions.map((p) => p.permission.code) })));
    }
    return { home_branch: home, branches: home === NO_BRANCH ? [] : [home], global_roles: globalRoles, modules, granted: grants.some((g) => g.app.id === app.id) };
  }

  /** Active branches at or below `code`. */
  async withChildren(code: string): Promise<string[]> {
    const all = await this.db.branch.findMany({ select: { code: true, parentCode: true, status: true } });
    const out: string[] = [];
    const walk = (c: string) => {
      if (out.includes(c)) return;
      if (all.find((b) => b.code === c)?.status === 'ACTIVE') out.push(c);
      for (const b of all) if (b.parentCode === c) walk(b.code);
    };
    walk(code);
    return out;
  }

  /** The same rule the client library applies, evaluated on live data. */
  async allows(access: { branches: string[]; modules: Record<string, ModuleAccess> }, appCode: string, permission: string, branch?: string): Promise<boolean> {
    const scope = access.modules[appCode]?.permission_scope[permission];
    if (!scope) return false;
    if (branch === undefined) return true;
    const own = access.branches[0];
    if (!own || branch === NO_BRANCH) return false; // XXX sees no branch data, whatever the role says
    if (scope === 'ALL') return true;
    if (scope === 'OWN_BRANCH') return branch === own;
    return (await this.withChildren(own)).includes(branch);
  }
}
