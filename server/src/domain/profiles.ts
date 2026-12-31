import { Injectable } from '@nestjs/common';
import { Db } from '../core/db.js';
import { notFound } from '../core/errors.js';
import { rawValue } from '../directory/convert.js';

@Injectable()
export class Profiles {
  constructor(private readonly db: Db) {}

  async full(userId: string) {
    const u = await this.db.user.findUnique({ where: { id: userId }, include: { profile: true, branches: { where: { validTo: null }, include: { branch: true } } } });
    if (!u) throw notFound('User');
    const p = u.profile;
    return {
      id: u.id,
      username: u.username,
      display_name: u.displayName,
      email: u.email,
      auth_type: u.authType,
      branch: u.branches[0] ? { code: u.branches[0].branchCode, name: u.branches[0].branch.name, source: u.branches[0].source } : null,
      employee_id: p?.employeeId ?? null,
      title: p?.title ?? null,
      department: p?.department ?? null,
      company: p?.company ?? null,
      phone: p?.phone ?? null,
      mobile: p?.mobile ?? null,
      office: p?.office ?? null,
      manager: p?.managerDn ?? null,
      photo: p?.photo ? Buffer.from(p.photo).toString('base64') : null,
      synced_at: p?.syncedAt ?? null,
      attributes: p ? (JSON.parse(p.rawAttributes) as Record<string, unknown>) : {},
    };
  }

  /** Only the fields an administrator chose for this system. */
  async forApplication(userId: string, fields: string[]) {
    const f = await this.full(userId);
    const out: Record<string, unknown> = { sub: f.id, username: f.username, name: f.display_name, home_branch: f.branch?.code ?? null };
    const ad: Record<string, unknown> = {};
    for (const field of fields) {
      if (field.startsWith('ad:')) {
        const name = field.slice(3);
        const hit = Object.keys(f.attributes).find((k) => k.toLowerCase() === name.toLowerCase());
        ad[name] = hit ? f.attributes[hit] : rawValue(f.attributes, name);
      } else if (field === 'groups') out.groups = f.attributes.allGroups ?? [];
      else out[field] = f[field as keyof typeof f];
    }
    if (Object.keys(ad).length) out.attributes = ad;
    return out;
  }
}
