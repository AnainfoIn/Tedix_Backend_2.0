import { Prisma } from '@prisma/client';
import { SignupService } from './signup.service';

const LEADERBOARD = 'bx_block_educational_gamification_main_leaderboards';

/** The SQL with every parenthesised part (subqueries, function arguments) removed: what the outer SELECT itself does. */
const topLevel = (sql: string) => {
  let out = '';
  let depth = 0;
  for (const ch of sql) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0) out += ch;
  }
  return out.replace(/\s+/g, ' ');
};

/**
 * A transaction for SignupService.updatePending with a leaderboard that behaves like Postgres:
 * an INSERT ... SELECT whose outer SELECT aggregates (MAX without GROUP BY) always produces one row,
 * even when its WHERE filters out every row; otherwise the outer WHERE NOT EXISTS decides. The
 * unique index on account_id (Rails index_main_leaderboards_on_account_id) rejects a second row.
 */
class FakeTx {
  leaderboard = new Map<string, number>();
  leaderboardStatements: string[] = [];

  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));
  $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));

  private run(q: Prisma.Sql): any {
    const text = q.text.replace(/\s+/g, ' ').trim();
    if (text.startsWith(`INSERT INTO ${LEADERBOARD}`)) {
      this.leaderboardStatements.push(text);
      const accountId = String(q.values[0]);
      const outer = topLevel(text.slice(text.indexOf('SELECT')));
      const aggregates = /\b(MAX|MIN|COUNT|SUM|COALESCE)\b/i.test(outer) && /\bFROM\b/i.test(outer);
      const exists = this.leaderboard.has(accountId);
      const produces = aggregates || !(/WHERE NOT EXISTS/i.test(outer) && exists);
      if (!produces) return 0;
      if (exists) {
        throw Object.assign(new Error(`duplicate key value violates unique constraint "index_main_leaderboards_on_account_id" Key (account_id)=(${accountId}) already exists.`), { code: 'P2010', meta: { code: '23505' } });
      }
      this.leaderboard.set(accountId, Math.max(0, ...this.leaderboard.values()) + 1);
      return 1;
    }
    if (text.startsWith('SELECT id, unitid FROM bx_block_profile_profiles')) return [{ id: 60n, unitid: '7' }];
    if (text.startsWith('UPDATE accounts SET') || text.startsWith('UPDATE bx_block_profile_profiles SET')) return 1;
    throw new Error(`unexpected SQL: ${text}`);
  }
}

const setup = () => {
  const tokens = { revokeOpen: jest.fn(), revokeAllSessions: jest.fn() };
  const defaultUnit = { apply: jest.fn() };
  const none = {} as any;
  const service = new SignupService(none, none, tokens as any, none, none, none, none, defaultUnit as any, none, none, none, none, none);
  const input = { userName: 'test2', parentEmail: 'asdf@yopmail.com', teacherEmail: 'ewr@fdg.dfg', notificationsAllowed: true } as any;
  const refs = { roleId: 4n, country: { id: 138n, name: 'Romania' }, grade: { id: 1n, name: 'Grade 1' }, city: { id: 16n, name: 'Cluj' }, school: null, languageId: 4n };
  const client = { ip: '127.0.0.1', userAgent: 'jest', platform: null } as any;
  const updatePending = (tx: FakeTx, accountId: bigint) =>
    (service as any).updatePending(tx, { id: accountId } as any, 'new-hash', input, refs, client) as Promise<bigint>;
  return { tokens, updatePending };
};

describe('SignupService.updatePending (signing up again before verifying)', () => {
  it('keeps the existing leaderboard row: no duplicate insert (was 23505 on account_id)', async () => {
    const { tokens, updatePending } = setup();
    const tx = new FakeTx();
    tx.leaderboard.set('128', 2);
    await expect(updatePending(tx, 128n)).resolves.toBe(128n);
    expect(tx.leaderboard.get('128')).toBe(2);
    expect(tx.leaderboard.size).toBe(1);
    expect(tokens.revokeOpen).toHaveBeenCalledWith(tx, 128n, 'email_verification', 'resignup');
    expect(tokens.revokeAllSessions).toHaveBeenCalledWith(tx, 128n, 'resignup');
  });

  it('adds the leaderboard row, ranked last, when the pending account has none', async () => {
    const { updatePending } = setup();
    const tx = new FakeTx();
    tx.leaderboard.set('127', 1);
    tx.leaderboard.set('128', 2);
    await updatePending(tx, 129n);
    expect(tx.leaderboard.get('129')).toBe(3);
  });

  it('checks for the row outside the aggregate (the statement shape that caused the bug)', async () => {
    const { updatePending } = setup();
    const tx = new FakeTx();
    await updatePending(tx, 130n);
    const outer = topLevel(tx.leaderboardStatements[0].slice(tx.leaderboardStatements[0].indexOf('SELECT')));
    expect(outer).toMatch(/WHERE NOT EXISTS/);
    expect(outer).not.toMatch(/MAX|COALESCE/);
    expect(outer).not.toMatch(new RegExp(`FROM ${LEADERBOARD}`));
  });

  it('the fake rejects the previous statement exactly as Postgres did on Dev', async () => {
    const tx = new FakeTx();
    tx.leaderboard.set('128', 2);
    const old = (strings: TemplateStringsArray, ...v: unknown[]) => tx.$executeRaw(strings, ...v);
    await expect(old`
      INSERT INTO bx_block_educational_gamification_main_leaderboards (account_id, ranking, created_at, updated_at)
      SELECT ${128n}, COALESCE(MAX(ranking), 0) + 1, now(), now() FROM bx_block_educational_gamification_main_leaderboards
      WHERE NOT EXISTS (SELECT 1 FROM bx_block_educational_gamification_main_leaderboards WHERE account_id = ${128n})`).rejects.toThrow('Key (account_id)=(128) already exists');
  });
});
