import { createParamDecorator, ExecutionContext, Injectable, PipeTransform } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ZodType } from 'zod';
import { config, secureCookies } from '../core/config.js';
import { AppError } from '../core/errors.js';
import type { RequestMeta } from '../domain/login.js';

@Injectable()
export class Zod<T> implements PipeTransform {
  constructor(private readonly schema: ZodType<T>) {}
  transform(value: unknown): T {
    const r = this.schema.safeParse(value ?? {});
    if (r.success) return r.data;
    const i = r.error.issues[0]!;
    throw new AppError(400, 'invalid_request', `${i.path.join('.') || 'request'}: ${i.message}`);
  }
}

export const Meta = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestMeta => {
  const req = ctx.switchToHttp().getRequest<Request>();
  return { ip: req.ip, userAgent: req.get('user-agent') };
});

// The __Host- prefix makes browsers refuse the cookie without Secure, Path=/ and an exact host.
export const COOKIE = secureCookies ? '__Host-userauth' : 'userauth';
const cookieOptions = { httpOnly: true, secure: secureCookies, sameSite: 'lax' as const, path: '/' };
export const setSession = (res: Response, token: string) => res.cookie(COOKIE, token, cookieOptions);
export const clearSession = (res: Response) => res.clearCookie(COOKIE, cookieOptions);
export function readCookie(req: Request): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (part.slice(0, i).trim() === COOKIE) return part.slice(i + 1).trim();
  }
  return undefined;
}

/** Browser requests that change something must come from our own pages. */
export function assertSameOrigin(req: Request) {
  if (['GET', 'HEAD'].includes(req.method)) return;
  const origin = req.get('origin');
  if (req.get('x-requested-with') !== 'userauth' || (origin && origin !== new URL(config.PUBLIC_URL).origin)) {
    throw new AppError(403, 'bad_origin', 'This request did not come from the userauth portal.');
  }
}

/** Spreadsheets run cells that start with these characters as formulas, so they are quoted. */
export function csv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return '\uFEFF' + [header, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
