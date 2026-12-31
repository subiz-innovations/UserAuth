import { HttpException } from '@nestjs/common';

/** Every API error has the shape { error, message, ...extra }. */
export class AppError extends HttpException {
  constructor(status: number, readonly code: string, message: string, extra: Record<string, unknown> = {}) {
    super({ error: code, message, ...extra }, status);
  }
}
export const badRequest = (m: string, code = 'invalid_request') => new AppError(400, code, m);
export const forbidden = (m: string, code = 'forbidden') => new AppError(403, code, m);
export const notFound = (what: string) => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (m: string, code = 'conflict') => new AppError(409, code, m);
/** One generic answer for every kind of failed sign-in. */
export const badCredentials = () => new AppError(401, 'invalid_credentials', 'Incorrect username or password.');
