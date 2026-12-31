import 'reflect-metadata';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ArgumentsHost, Catch, HttpException, Logger as NestLogger } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { config, secureCookies } from './core/config.js';

/** Unexpected errors are logged in full and answered without any detail. */
@Catch()
class Errors extends BaseExceptionFilter {
  private readonly log = new NestLogger('Errors');
  override catch(e: unknown, host: ArgumentsHost) {
    const http = e instanceof HttpException || (typeof (e as { status?: unknown })?.status === 'number' && (e as { status: number }).status < 500);
    if (http) {
      const status = e instanceof HttpException ? e.getStatus() : (e as { status: number }).status;
      const body = e instanceof HttpException ? e.getResponse() : null;
      const known = body && typeof body === 'object' && 'error' in body && !('statusCode' in body) ? body : { error: 'invalid_request', message: e instanceof HttpException ? e.message : 'The request could not be read.' };
      host.switchToHttp().getResponse<Response>().status(status).json(known);
      return;
    }
    this.log.error((e as Error)?.stack ?? String(e));
    host.switchToHttp().getResponse<Response>().status(500).json({ error: 'server_error', message: 'Something went wrong. The error was logged.' });
  }
}

const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
app.useLogger(app.get(Logger));
app.set('trust proxy', config.TRUST_PROXY);
app.set('query parser', 'simple');
app.useBodyParser('json', { limit: '1mb' });
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: false,
      // Ant Design adds its styles at run time, which needs 'unsafe-inline' for styles only.
      directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:'], fontSrc: ["'self'"], connectSrc: ["'self'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'self'"], objectSrc: ["'none'"] },
    },
    strictTransportSecurity: secureCookies ? { maxAge: 31_536_000 } : false,
    referrerPolicy: { policy: 'no-referrer' },
  }),
);
app.use('/api', (_: Request, res: Response, next: NextFunction) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const web = fileURLToPath(new URL('../../../web/dist', import.meta.url));
if (existsSync(web)) {
  app.useStaticAssets(web, { index: false, maxAge: '1h' });
  app.use((req: Request, res: Response, next: NextFunction) => {
    const page = req.method === 'GET' && !/^\/(api|\.well-known|healthz|readyz|assets)(\/|$)/.test(req.path);
    if (!page) return next();
    res.set('Cache-Control', 'no-cache').sendFile('index.html', { root: web });
  });
}
app.useGlobalFilters(new Errors(app.get(HttpAdapterHost).httpAdapter));
app.enableShutdownHooks();
await app.listen(config.PORT);
