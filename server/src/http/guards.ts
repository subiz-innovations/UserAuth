import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { AppError, forbidden } from '../core/errors.js';
import { Access } from '../domain/access.js';
import { Applications } from '../domain/applications.js';
import { Sessions } from '../domain/sessions.js';
import type { AdminActor } from '../domain/user-admin.js';
import type { Application, Session, User } from '../generated/prisma/client.js';
import { assertSameOrigin, readCookie } from './util.js';

export interface PortalRequest extends Request {
  session: Session & { user: User };
  actor: AdminActor;
  app_: Application;
}
const ADMIN = 'admin-only';
export const AdminOnly = () => SetMetadata(ADMIN, true);
export const Me = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<PortalRequest>().actor);
export const CurrentSession = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<PortalRequest>().session);
export const CallingApp = createParamDecorator((_: unknown, c: ExecutionContext) => c.switchToHttp().getRequest<PortalRequest>().app_);

/** Browser session. On admin controllers it also needs ADMIN or SUPER_ADMIN, read fresh each time, and MFA. */
@Injectable()
export class PortalGuard implements CanActivate {
  constructor(
    private readonly sessions: Sessions,
    private readonly access: Access,
    private readonly reflector: Reflector,
  ) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<PortalRequest>();
    assertSameOrigin(req);
    const session = await this.sessions.byCookie(readCookie(req));
    if (!session) throw new AppError(401, 'not_signed_in', 'Sign in to continue.');
    const roles = await this.access.globalRoles(session.userId);
    const superAdmin = roles.includes('SUPER_ADMIN');
    if (this.reflector.getAllAndOverride<boolean>(ADMIN, [ctx.getHandler(), ctx.getClass()])) {
      if (!superAdmin && !roles.includes('ADMIN')) throw forbidden('Administrators only.');
      if (!session.amr.split(' ').includes('otp')) throw forbidden('Sign in again with your authenticator app.', 'mfa_needed');
    }
    req.session = session;
    req.actor = { id: session.userId, name: session.user.username, ip: req.ip, superAdmin };
    return true;
  }
}

/** A registered system, proven by its client ID and secret. */
@Injectable()
export class ClientGuard implements CanActivate {
  constructor(private readonly apps: Applications) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<PortalRequest>();
    req.app_ = await this.apps.authenticate(req.get('authorization'), req.body as Record<string, unknown> | undefined);
    return true;
  }
}
