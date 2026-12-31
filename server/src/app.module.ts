import { Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { LoggerModule } from 'nestjs-pino';
import { Audit } from './core/audit.js';
import { config } from './core/config.js';
import { Db } from './core/db.js';
import { Notify } from './core/notify.js';
import { RateLimit } from './core/ratelimit.js';
import { RedisStore } from './core/redis.js';
import { Directory } from './directory/directory.js';
import { Access } from './domain/access.js';
import { Applications } from './domain/applications.js';
import { Bootstrap } from './domain/bootstrap.js';
import { Branches } from './domain/branches.js';
import { Jobs } from './domain/jobs.js';
import { Keys } from './domain/keys.js';
import { Login } from './domain/login.js';
import { Mfa } from './domain/mfa.js';
import { Profiles } from './domain/profiles.js';
import { Sessions } from './domain/sessions.js';
import { Settings } from './domain/settings.js';
import { Tokens } from './domain/tokens.js';
import { UserAdmin } from './domain/user-admin.js';
import { Users } from './domain/users.js';
import { AdminController } from './http/admin.js';
import { ApiMeController, ApiV1Controller, WellKnownController } from './http/api-v1.js';
import { HealthController } from './http/health.js';
import { PortalAuthController, PortalController } from './http/portal.js';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    LoggerModule.forRoot({
      pinoHttp: {
        level: config.LOG_LEVEL,
        // Method, path without its query, status and time. Never bodies, headers or codes.
        serializers: {
          req: (r: { id: unknown; method: string; url: string; remoteAddress: string }) => ({ id: r.id, method: r.method, path: r.url.split('?')[0], ip: r.remoteAddress }),
          res: (r: { statusCode: number }) => ({ status: r.statusCode }),
        },
        autoLogging: { ignore: (req) => ['/healthz', '/readyz'].includes(req.url ?? '') },
      },
    }),
  ],
  controllers: [HealthController, WellKnownController, ApiMeController, ApiV1Controller, PortalAuthController, PortalController, AdminController],
  providers: [Db, RedisStore, RateLimit, Audit, Notify, Directory, Settings, Branches, Access, Sessions, Users, Keys, Tokens, Mfa, Login, Profiles, UserAdmin, Applications, Bootstrap, Jobs],
})
export class AppModule {}
