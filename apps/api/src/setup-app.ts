import { INestApplication } from '@nestjs/common';
import { raw } from 'express';
import helmet from 'helmet';
import { serveAdminPanel } from './admin-static';
import { enableBigIntJson } from './common/bigint-json';
import { loadEnv } from './config/env';
import { MissingTableFilter } from './common/missing-table.filter';
import { STRIPE_WEBHOOK_PATH } from './app-api/billing/stripe-webhook.controller';
import { AppPathAwareFilter } from './app-api/common/app-exception.filter';

/** Shared by main.ts and the e2e tests so both run the same middleware. */
export function setupApp(app: INestApplication, options: { serveAdmin?: boolean } = {}): void {
  enableBigIntJson();
  const env = loadEnv();
  // Behind a proxy (nginx), TRUST_PROXY lets rate limits see the real client IP (e.g. "1" for one proxy, or "loopback").
  const trustProxy = process.env.TRUST_PROXY?.trim();
  if (trustProxy) {
    (app.getHttpAdapter().getInstance() as { set(key: string, value: unknown): void }).set('trust proxy', /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
  }
  // Admin paths: database errors as before. App paths (/api/v1): the app error format, also for errors before routing.
  app.useGlobalFilters(new AppPathAwareFilter(app.getHttpAdapter(), new MissingTableFilter()));
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          // MUI injects styles at runtime; the QR code is inline SVG.
          'style-src': ["'self'", "'unsafe-inline'"],
          'img-src': ["'self'", 'data:', ...storageOrigin()],
          'media-src': ["'self'", ...storageOrigin()],
        },
      },
    }),
  );
  // Stripe signs the exact bytes it sends: this one path keeps them. Before Nest's JSON parser, which then leaves the body alone.
  app.use(STRIPE_WEBHOOK_PATH, raw({ type: () => true, limit: '1mb' }));
  app.enableCors({
    origin: env.corsOrigins.length ? env.corsOrigins : false,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // Content-Range: admin lists; X-Guest-Remaining-Seconds: the guest's 3 minutes, on every guest answer (app-api/guest).
    exposedHeaders: ['Content-Range', 'X-Guest-Remaining-Seconds'],
  });
  if (options.serveAdmin !== false) serveAdminPanel(app);
  app.enableShutdownHooks();
}

/** Icons and videos are shown straight from the file storage bucket (signed links). */
function storageOrigin(): string[] {
  try {
    return process.env.STORAGE_ENDPOINT ? [new URL(process.env.STORAGE_ENDPOINT).origin] : [];
  } catch {
    return [];
  }
}
