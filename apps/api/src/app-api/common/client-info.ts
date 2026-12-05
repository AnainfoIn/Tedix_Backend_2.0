import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Request } from 'express';

export interface ClientInfo {
  /** Client IP. Behind a proxy, set TRUST_PROXY so this is the real client and not the proxy. */
  ip: string;
  userAgent: string | null;
  /** `platform` header sent by the app (web, android, ios), as in Rails. */
  platform: string | null;
}

export function clientInfo(req: Request): ClientInfo {
  const platform = String(req.headers['platform'] ?? '').trim().toLowerCase();
  const userAgent = String(req.headers['user-agent'] ?? '').slice(0, 255);
  return {
    ip: (req.ip ?? req.socket?.remoteAddress ?? 'unknown').slice(0, 64),
    userAgent: userAgent || null,
    platform: /^[a-z0-9_-]{1,20}$/.test(platform) ? platform : null,
  };
}

export const Client = createParamDecorator((_data: unknown, ctx: ExecutionContext): ClientInfo => clientInfo(ctx.switchToHttp().getRequest<Request>()));
