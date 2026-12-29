/** Reads and checks the environment once at startup. */
export interface AppEnv {
  port: number;
  adminJwtSecret: string;
  adminJwtTtlHours: number;
  corsOrigins: string[];
  admin2faIssuer: string;
  /** App API (/api/v1). Without the secret, the sign-in endpoints answer 503 (master data still works). */
  app: {
    jwtSecret: string | null;
    /**
     * Web app (FE) address used in email links (never taken from the request). APP_WEB_URL;
     * falls back to the Dev FE (DEFAULT_APP_WEB_URL) when unset. Production: https://tedix.eu
     */
    webUrl: string;
    /** This API's public address, for share links (API_PUBLIC_URL). Null: the address of the request. Set it only where the proxy does not pass the host on. */
    apiPublicUrl: string | null;
    /**
     * DEV ONLY (APP_EXPOSE_VERIFICATION_TOKEN=true): POST /signup/complete also answers the email
     * verification token, for testing without SMTP. Refused at startup unless APP_WEB_URL is a Dev
     * or local FE, so it can never be on in Production.
     */
    exposeVerificationToken: boolean;
    defaultCountryAlpha2: string;
    defaultLanguageName: string;
    /** Pages of the web app that email links open (?token=... is added). */
    verifyEmailPath: string;
    resetPasswordPath: string;
    /** The page that confirms a login email change (APP_EMAIL_CHANGE_PATH). */
    emailChangePath: string;
    /** The page of the web app Stripe returns to after a payment (APP_CHECKOUT_PATH); ?checkout=<id>&result=success|cancelled is added. */
    checkoutPath: string;
    /** The page a parent opens from the consent email (APP_PARENT_CONSENT_PATH). */
    parentConsentPath: string;
    /**
     * Google sign-in: the OAuth Web client ID (GOOGLE_CLIENT_ID), the only audience accepted in Google
     * ID tokens. Not a secret. Without it the Google endpoints answer 503.
     */
    googleClientId: string | null;
  };
  billing: {
    /** Buying is possible only with BILLING_CHECKOUT_ENABLED=true (and the Stripe key, the signing secret and the db changes). Off by default. */
    checkoutEnabled: boolean;
  };
  mail: {
    /** smtp: send; log: write emails to the server log (development); memory: kept for tests. */
    transport: 'smtp' | 'log' | 'memory';
    from: string;
    smtp: { host: string; port: number; user?: string; password?: string; secure: boolean };
    /**
     * Local testing only: every email goes to this address instead (the subject shows the real
     * recipient). Ignored when NODE_ENV=production.
     */
    redirectAllTo: string | null;
    footerAddress: string;
    social: { tiktok?: string; x?: string; instagram?: string };
  };
}

let warnedNoDb = false;
let warnedNoWebUrl = false;

/** Dev FE: the safe fallback for email links while APP_WEB_URL is not set. */
export const DEFAULT_APP_WEB_URL = 'https://tedix-fe-dev.anainfo.ai';

export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  if (!source.ADMIN_JWT_SECRET) {
    throw new Error('Missing required environment variable: ADMIN_JWT_SECRET');
  }
  if (!source.DATABASE_URL && !warnedNoDb) {
    warnedNoDb = true;
    console.warn('DATABASE_URL is not set: the API starts, but every database request will fail until it is set.');
  }
  const secret = source.ADMIN_JWT_SECRET as string;
  if (source.NODE_ENV === 'production' && secret.length < 32) {
    throw new Error('ADMIN_JWT_SECRET must be at least 32 characters in production');
  }
  const webUrl = appWebUrl(source);
  return {
    port: Number(source.PORT ?? 4000),
    adminJwtSecret: secret,
    adminJwtTtlHours: Number(source.ADMIN_JWT_TTL_HOURS ?? 12),
    corsOrigins: (source.CORS_ORIGINS ?? '')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    admin2faIssuer: source.ADMIN_2FA_ISSUER ?? 'Tedix Admin',
    app: {
      jwtSecret: appSecret(source),
      webUrl,
      apiPublicUrl: apiPublicUrl(source),
      exposeVerificationToken: exposeVerificationToken(source, webUrl),
      defaultCountryAlpha2: (source.APP_DEFAULT_COUNTRY ?? 'RO').trim().toUpperCase(),
      defaultLanguageName: (source.APP_DEFAULT_LANGUAGE ?? 'Romanian').trim(),
      verifyEmailPath: appPath(source.APP_VERIFY_EMAIL_PATH, '/EmailLogin'),
      resetPasswordPath: appPath(source.APP_RESET_PASSWORD_PATH, '/CreateNewPassword'),
      emailChangePath: appPath(source.APP_EMAIL_CHANGE_PATH, '/ConfirmEmailChange'),
      checkoutPath: appPath(source.APP_CHECKOUT_PATH, '/Subscription'),
      parentConsentPath: appPath(source.APP_PARENT_CONSENT_PATH, '/ParentConsent'),
      googleClientId: googleClientId(source),
    },
    billing: { checkoutEnabled: onOff(source.BILLING_CHECKOUT_ENABLED, 'BILLING_CHECKOUT_ENABLED') },
    mail: {
      transport: mailTransport(source),
      from: source.MAIL_FROM ?? 'Tedix <hello@tedix.eu>',
      smtp: {
        host: source.SMTP_ADDRESS ?? '',
        port: Number(source.SMTP_PORT ?? 587),
        user: source.SMTP_USERNAME || undefined,
        password: source.SMTP_PASSWORD || undefined,
        secure: Number(source.SMTP_PORT ?? 587) === 465,
      },
      redirectAllTo: source.MAIL_REDIRECT_ALL_TO?.trim().toLowerCase() || null,
      footerAddress: source.MAIL_FOOTER_ADDRESS?.trim() || 'Tedix',
      social: {
        tiktok: httpsUrl(source.MAIL_TIKTOK_URL, 'MAIL_TIKTOK_URL'),
        x: httpsUrl(source.MAIL_X_URL, 'MAIL_X_URL'),
        instagram: httpsUrl(source.MAIL_INSTAGRAM_URL, 'MAIL_INSTAGRAM_URL'),
      },
    },
  };
}

function onOff(value: string | undefined, name: string): boolean {
  const v = (value ?? '').trim().toLowerCase();
  if (!v || v === 'false') return false;
  if (v !== 'true') throw new Error(`${name} must be true or false`);
  return true;
}

function appSecret(source: NodeJS.ProcessEnv): string | null {
  const secret = source.APP_JWT_SECRET?.trim();
  if (!secret) return null;
  if (secret.length < 32) throw new Error('APP_JWT_SECRET must be at least 32 characters');
  if (secret === source.ADMIN_JWT_SECRET) throw new Error('APP_JWT_SECRET must differ from ADMIN_JWT_SECRET');
  return secret;
}

/** The Google OAuth Web client ID, like 123-abc.apps.googleusercontent.com (one ID: the web app). */
function googleClientId(source: NodeJS.ProcessEnv): string | null {
  const value = source.GOOGLE_CLIENT_ID?.trim();
  if (!value) return null;
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(value)) {
    throw new Error(`GOOGLE_CLIENT_ID must be a Google OAuth client ID, like 123-abc.apps.googleusercontent.com (got "${value}")`);
  }
  return value;
}

function appWebUrl(source: NodeJS.ProcessEnv): string {
  const value = (source.APP_WEB_URL ?? '').trim().replace(/\/+$/, '');
  if (!value) {
    if (!warnedNoWebUrl && source.NODE_ENV !== 'test') {
      warnedNoWebUrl = true;
      console.warn(`APP_WEB_URL is not set: email links use the Dev web app ${DEFAULT_APP_WEB_URL}. Set APP_WEB_URL=https://tedix.eu in Production.`);
    }
    return DEFAULT_APP_WEB_URL;
  }
  if (!/^https?:\/\/[^\s/?#"'<>]+$/.test(value)) throw new Error(`APP_WEB_URL must be the web app address, like https://tedix.eu (got "${value}")`);
  return value;
}

function apiPublicUrl(source: NodeJS.ProcessEnv): string | null {
  const value = (source.API_PUBLIC_URL ?? '').trim().replace(/\/+$/, '');
  if (!value) return null;
  if (!/^https?:\/\/[^\s/?#"'<>]+$/.test(value)) throw new Error(`API_PUBLIC_URL must be the API address, like https://api.tedix.eu (got "${value}")`);
  return value;
}

/** Hosts where the Dev-only verification token may be answered: the Dev FE (*.anainfo.ai) and local. */
const DEV_WEB_HOST = /^(localhost|127\.0\.0\.1|([a-z0-9-]+\.)*anainfo\.ai)(:\d+)?$/i;

function exposeVerificationToken(source: NodeJS.ProcessEnv, webUrl: string): boolean {
  const value = (source.APP_EXPOSE_VERIFICATION_TOKEN ?? '').trim().toLowerCase();
  if (!value || value === 'false') return false;
  if (value !== 'true') throw new Error('APP_EXPOSE_VERIFICATION_TOKEN must be true or false');
  const host = webUrl.replace(/^https?:\/\//, '');
  if (!DEV_WEB_HOST.test(host)) {
    throw new Error(`APP_EXPOSE_VERIFICATION_TOKEN=true is only allowed on Dev (APP_WEB_URL is ${webUrl}). Remove it.`);
  }
  if (source.NODE_ENV !== 'test') console.warn('APP_EXPOSE_VERIFICATION_TOKEN=true: sign-up answers include the email verification token (Dev only).');
  return true;
}

function httpsUrl(value: string | undefined, name: string): string | undefined {
  const url = value?.trim();
  if (!url) return undefined;
  if (!/^https:\/\/[^\s"'<>]+$/.test(url)) throw new Error(`${name} must be an https:// link`);
  return url;
}

function appPath(value: string | undefined, fallback: string): string {
  const path = (value ?? '').trim() || fallback;
  if (!/^\/[A-Za-z0-9/_-]*$/.test(path)) throw new Error(`App link path must look like /PageName, got "${path}"`);
  return path;
}

function mailTransport(source: NodeJS.ProcessEnv): 'smtp' | 'log' | 'memory' {
  const value = (source.MAIL_TRANSPORT ?? '').trim().toLowerCase();
  if (value === 'smtp' || value === 'log' || value === 'memory') return value;
  if (value) throw new Error('MAIL_TRANSPORT must be smtp, log or memory');
  return source.SMTP_ADDRESS ? 'smtp' : 'log';
}
