import { AppEnv } from '../../config/env';
import { AppError } from './app-error';

/** Link to a page of the web app with a token, always built from APP_WEB_URL (never from request headers). */
export function appLink(env: AppEnv, path: string, token: string): string {
  if (!env.app.webUrl) throw new AppError(503, 'SERVICE_NOT_CONFIGURED', 'Email links are not configured on the server (APP_WEB_URL).');
  return `${env.app.webUrl}${path}?token=${encodeURIComponent(token)}`;
}

export function requireWebUrl(env: AppEnv): void {
  appLink(env, '/', 'x');
}
