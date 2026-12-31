import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { z } from 'zod';

const list = (sep: string) => z.string().default('').transform((s) => s.split(sep).map((x) => x.trim()).filter(Boolean));

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().default(3000),
    PUBLIC_URL: z.url().transform((u) => u.replace(/\/+$/, '')),
    TRUST_PROXY: z.coerce.number().int().min(0).default(0),
    LOG_LEVEL: z.string().default('info'),
    DATABASE_URL: z.string().min(1),
    REDIS_URL: z.string().default('redis://localhost:6379'),
    REDIS_SENTINELS: list(','),
    REDIS_SENTINEL_NAME: z.string().default('userauth'),
    REDIS_PASSWORD: z.string().optional(),
    MASTER_KEY: z.string().refine((s) => Buffer.from(s, 'base64').length === 32, 'must be 32 bytes, base64 encoded'),
    SIGNING_KEY_ROTATION_DAYS: z.coerce.number().positive().default(90),
    SUPER_ADMIN_USERNAME: z.string().default('superadmin'),
    SUPER_ADMIN_INITIAL_PASSWORD: z.string().optional(),
    SUPER_ADMIN_2_USERNAME: z.string().default('superadmin2'),
    SUPER_ADMIN_2_INITIAL_PASSWORD: z.string().optional(),
    LDAP_URLS: list(',').refine((u) => u.length > 0 && u.every((x) => x.startsWith('ldaps://')), 'must list ldaps:// addresses'),
    LDAP_CA_FILE: z.string().optional(),
    LDAP_BIND_DN: z.string().min(1),
    LDAP_BIND_PASSWORD: z.string().min(1),
    LDAP_RESET_BIND_DN: z.string().optional(),
    LDAP_RESET_BIND_PASSWORD: z.string().optional(),
    LDAP_SEARCH_BASES: list(';').refine((b) => b.length > 0, 'must list at least one OU'),
    LDAP_REQUIRED_GROUP_DN: z.string().optional(),
    LDAP_SYNC_CRON: z.string().default('0 */30 * * * *'),
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(1).default(3),
    LOGIN_WINDOW_MINUTES: z.coerce.number().positive().default(30),
    IP_MAX_FAILURES: z.coerce.number().int().min(1).default(50),
    CLIENT_MAX_FAILURES_PER_MINUTE: z.coerce.number().int().min(1).default(100),
    SMTP_URL: z.string().optional(),
    MAIL_FROM: z.string().default('userauth@localhost'),
  })
  .superRefine((c, ctx) => {
    if (c.NODE_ENV === 'production' && !c.PUBLIC_URL.startsWith('https://')) {
      ctx.addIssue({ code: 'custom', message: 'PUBLIC_URL must be https in production' });
    }
  });

export type Config = z.infer<typeof schema>;

/** Reads the environment. NAME_FILE=/path is accepted for any NAME, so secrets can come from a mounted vault. */
function load(): Config {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v) env[k] = v;
  for (const key of Object.keys(schema.shape)) {
    const file = process.env[`${key}_FILE`];
    if (file && !env[key]) env[key] = readFileSync(file, 'utf8').trim();
  }
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    // Names and reasons only: never echo a value, it may be a secret.
    const lines = parsed.error.issues.map((i) => `  ${i.path.join('.') || 'config'}: ${i.message}`);
    throw new Error(`Invalid configuration:\n${lines.join('\n')}`);
  }
  return parsed.data;
}

export const config = load();
export const secureCookies = config.PUBLIC_URL.startsWith('https://');
