import { join } from 'path';

/** The server's output, with the emails it "sent". */
export const MAIL_LOG = join(__dirname, '..', '..', 'reports', 'playwright', 'server.log');

/**
 * TEST_DATABASE_URL, only when its database is named as a test one: everything in it is deleted.
 */
export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('Set TEST_DATABASE_URL to a throwaway Postgres database, e.g. postgresql://postgres@localhost:5432/tedix_test');
  const name = new URL(url).pathname.slice(1);
  if (!/(^|[_-])(test|playwright)([_-]|$)/i.test(name)) {
    throw new Error(`TEST_DATABASE_URL points at "${name}". Its tables are deleted, so its name must contain "test", like tedix_test.`);
  }
  return url;
}
