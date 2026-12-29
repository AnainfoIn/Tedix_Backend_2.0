/**
 * Starts the API for the Playwright tests: recreates the database of TEST_DATABASE_URL, fills it with a small curriculum
 * and accounts, then runs the built server (dist/main.js) with test settings. Emails go to a file the tests read.
 */
import { mkdirSync, writeFileSync, appendFileSync } from 'fs';
import { dirname, join } from 'path';
import { MAIL_LOG, testDatabaseUrl } from './environment';
import { prepareDatabase } from './database';

async function main() {
  const url = testDatabaseUrl();
  await prepareDatabase(url);

  Object.assign(process.env, {
    DATABASE_URL: url,
    NODE_ENV: 'test',
    ADMIN_JWT_SECRET: 'playwright-admin-secret-playwright-admin-secret',
    APP_JWT_SECRET: 'playwright-app-secret-playwright-app-secret',
    APP_WEB_URL: 'http://localhost:5173',
    MAIL_TRANSPORT: 'log',
    STORAGE_SERVICE: 'memory',
    SWAGGER_ENABLED: 'true',
    // Every test sends its own X-Forwarded-For, so the limits per IP count for one test only.
    TRUST_PROXY: 'loopback',
  });
  // Never the real services, whatever apps/api/.env says.
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'ANTHROPIC_API_KEY', 'SMTP_ADDRESS', 'BILLING_CHECKOUT_ENABLED', 'MAIL_REDIRECT_ALL_TO']) process.env[name] = '';

  // The "log" mail transport writes each email to the server's output: kept in a file for the tests.
  mkdirSync(dirname(MAIL_LOG), { recursive: true });
  writeFileSync(MAIL_LOG, '');
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    appendFileSync(MAIL_LOG, chunk);
    return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;

  require(join(__dirname, '..', '..', 'dist', 'main.js'));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
