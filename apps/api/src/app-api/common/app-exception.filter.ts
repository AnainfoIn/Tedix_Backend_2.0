import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpServer, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';

/** Same as APP_API_PREFIX (kept here to avoid an import cycle with the decorators). */
const APP_PATH = 'api/v1';
import { AppError, AppErrorBody, ErrorCode } from './app-error';

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: 'INVALID_REQUEST',
  401: 'UNAUTHORIZED',
  404: 'NOT_FOUND',
  413: 'INVALID_REQUEST',
  422: 'VALIDATION_FAILED',
  429: 'RATE_LIMITED',
};

/**
 * Turns every exception thrown by an app API route into `{ statusCode, code, message, errors? }`.
 * Unexpected errors are logged and answered with a generic 500 (no internal details leak).
 */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('AppApi');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const body = this.toBody(exception);
    if (body.retryAfterSeconds) res.setHeader('Retry-After', String(body.retryAfterSeconds));
    res.status(body.statusCode).json(body);
  }

  private toBody(exception: unknown): AppErrorBody {
    if (exception instanceof AppError) return exception.body();
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse() as { message?: unknown } | string;
      // Body parser errors (malformed JSON, too large) and unknown routes.
      const raw = typeof response === 'string' ? response : response?.message;
      const message = Array.isArray(raw) ? raw.join(', ') : typeof raw === 'string' ? raw : exception.message;
      if (status >= 500) this.logger.error(exception.message, exception.stack);
      return { statusCode: status, code: CODE_BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'INVALID_REQUEST'), message };
    }
    this.logger.error(exception instanceof Error ? exception.message : String(exception), exception instanceof Error ? exception.stack : undefined);
    return { statusCode: HttpStatus.INTERNAL_SERVER_ERROR, code: 'INTERNAL_ERROR', message: 'Something went wrong on our side. Please try again.' };
  }
}

/**
 * Global filter: errors that happen before a route is matched (malformed JSON, body too large,
 * unknown /api/v1 address) get the app format on /api/v1 paths. Every other path keeps the existing
 * handling (the database filter for Prisma errors, Nest's default for the rest).
 */
@Catch()
export class AppPathAwareFilter extends BaseExceptionFilter {
  private readonly app = new AppExceptionFilter();

  constructor(
    adapter: HttpServer,
    private readonly prismaFilter: ExceptionFilter,
  ) {
    super(adapter);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<Request>();
    const path = String(req?.originalUrl ?? req?.url ?? '');
    if (path === `/${APP_PATH}` || path.startsWith(`/${APP_PATH}/`) || path.startsWith(`/${APP_PATH}?`)) return this.app.catch(exception, host);
    if (exception instanceof Prisma.PrismaClientKnownRequestError) return this.prismaFilter.catch(exception, host);
    return super.catch(exception, host);
  }
}
