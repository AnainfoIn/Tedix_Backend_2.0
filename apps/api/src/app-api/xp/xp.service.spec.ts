import { Prisma } from '@prisma/client';
import { BOOSTED_XP_KEYS, REWARD_XP_KEYS, XP_KEYS, XpService } from './xp.service';

/**
 * XpService against a fake database: every XP change is one history row and the same change of the balance; the active
 * Shield is the only multiplier (no booster query exists: the fake refuses any other SQL); rewards are never multiplied; a
 * missing reward event credits nothing.
 */
class FakeDb {
  events: Record<string, { id: bigint; xp: number }> = {
    [XP_KEYS.correctFirstAttempt]: { id: 1n, xp: 10 },
    week_of_inactivity: { id: 2n, xp: -100 },
    [REWARD_XP_KEYS.shadowFallback]: { id: 3n, xp: 50 },
    [REWARD_XP_KEYS.campaignPrize]: { id: 4n, xp: 0 },
    [REWARD_XP_KEYS.tipPrize]: { id: 5n, xp: 0 },
    [REWARD_XP_KEYS.monthlyPrize]: { id: 6n, xp: 0 },
  };
  totalXp = 0;
  premium = false;
  history: Array<{ eventId: bigint; xp: number; metadata: Record<string, unknown> }> = [];
  shield: { id: bigint; shield_id: bigint; multiplier: number } | null = null;

  $queryRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));
  $executeRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));

  private run(q: Prisma.Sql): any {
    const t = q.sql.replace(/\s+/g, ' ').trim();
    const v = q.values as any[];
    if (t.startsWith('SELECT id, xp, description FROM bx_block_educational_gamification_event_points')) {
      const e = this.events[v[0]];
      return e ? [{ id: e.id, xp: e.xp, description: String(v[0]) }] : [];
    }
    if (t.startsWith('SELECT total_xp FROM accounts')) return [{ total_xp: this.totalXp }];
    if (t.includes('account_shields')) return this.shield ? [this.shield] : [];
    if (t.startsWith('INSERT INTO bx_block_educational_gamification_accounts_event_points')) {
      this.history.push({ eventId: v[1], xp: v[2], metadata: JSON.parse(v[4]) });
      return [{ id: BigInt(this.history.length) }];
    }
    if (t.startsWith('UPDATE accounts SET')) {
      this.totalXp = Math.max(this.totalXp + v[0], 0);
      this.premium = this.totalXp >= 1000;
      return 1;
    }
    throw new Error(`unexpected SQL: ${t}`);
  }

  /** The XP history explains the balance exactly. */
  historyTotal() {
    return this.history.reduce((s, h) => s + h.xp, 0);
  }
}

const setup = () => ({ db: new FakeDb(), xp: new XpService() });

describe('XpService', () => {
  it('rewards are never in the multiplied keys', () => {
    for (const key of Object.values(REWARD_XP_KEYS)) expect(BOOSTED_XP_KEYS.has(key)).toBe(false);
  });

  it('a learning award is multiplied by the active Shield only, recorded in the history row', async () => {
    const { db, xp } = setup();
    db.shield = { id: 31n, shield_id: 2n, multiplier: 3 };
    expect(await xp.award(db as any, 7n, XP_KEYS.correctFirstAttempt, { source_type: 'LessonAttempt' }, null)).toMatchObject({ baseXp: 10, creditedXp: 30 });
    expect(db.history[0]).toEqual({ eventId: 1n, xp: 30, metadata: { source_type: 'LessonAttempt', base_xp: 10, xp_multiplier: 3, boost: 'shield', shield_id: 2, account_shield_id: 31 } });
    // No Shield running: the event's XP, nothing about a boost in the row.
    db.shield = null;
    expect(await xp.award(db as any, 7n, XP_KEYS.correctFirstAttempt, {}, null)).toMatchObject({ baseXp: 10, creditedXp: 10 });
    expect(db.history[1]).toEqual({ eventId: 1n, xp: 10, metadata: {} });
    expect(db.historyTotal()).toBe(db.totalXp);
  });

  it('rewards: the prize amount (or the event XP), never multiplied, with the source in the history row', async () => {
    const { db, xp } = setup();
    db.shield = { id: 31n, shield_id: 2n, multiplier: 3 };
    expect(await xp.awardReward(db as any, 7n, REWARD_XP_KEYS.shadowFallback, { source: { type: 'PuzzleMixSession', id: 5n } })).toMatchObject({ baseXp: 50, creditedXp: 50 });
    expect(await xp.awardReward(db as any, 7n, REWARD_XP_KEYS.campaignPrize, { amount: 40, source: { type: 'CampaignRewardAllocation', id: 12n }, metadata: { campaign_id: 3 } })).toMatchObject({ creditedXp: 40 });
    expect(await xp.awardReward(db as any, 7n, REWARD_XP_KEYS.tipPrize, { amount: 920, source: { type: 'TipCompetitionRewardAllocation', id: 13n } })).toMatchObject({ creditedXp: 920 });
    expect(db.history).toEqual([
      { eventId: 3n, xp: 50, metadata: { source_type: 'PuzzleMixSession', source_id: 5, base_xp: 50 } },
      { eventId: 4n, xp: 40, metadata: { campaign_id: 3, source_type: 'CampaignRewardAllocation', source_id: 12, base_xp: 40 } },
      { eventId: 5n, xp: 920, metadata: { source_type: 'TipCompetitionRewardAllocation', source_id: 13, base_xp: 920 } },
    ]);
    // Balance and Learning premium (1000 XP) follow, from the history alone.
    expect([db.totalXp, db.premium, db.historyTotal()]).toEqual([1010, true, 1010]);
  });

  it('a reward whose event is missing (db change 023 not applied) credits nothing', async () => {
    const { db, xp } = setup();
    delete db.events[REWARD_XP_KEYS.campaignPrize];
    await expect(xp.awardReward(db as any, 7n, REWARD_XP_KEYS.campaignPrize, { amount: 40, source: { type: 'CampaignRewardAllocation', id: 1n } })).rejects.toMatchObject({ code: 'NEEDS_DB_CHANGE' });
    expect([db.history.length, db.totalXp]).toEqual([0, 0]);
  });

  it('a reward needs a positive whole amount: a 0-XP prize event without an amount, or a bad amount, credits nothing', async () => {
    const { db, xp } = setup();
    await expect(xp.awardReward(db as any, 7n, REWARD_XP_KEYS.monthlyPrize, { source: { type: 'MonthlyRewardAllocation', id: 1n } })).rejects.toThrow(/positive whole amount/);
    for (const amount of [0, -5, 2.5, Number.NaN]) {
      await expect(xp.awardReward(db as any, 7n, REWARD_XP_KEYS.tipPrize, { amount, source: { type: 'T', id: 1n } })).rejects.toThrow(/positive whole amount/);
    }
    expect([db.history.length, db.totalXp]).toEqual([0, 0]);
  });

  it('a multiplied key can not be credited as a reward', async () => {
    const { db, xp } = setup();
    await expect(xp.awardReward(db as any, 7n, XP_KEYS.correctFirstAttempt as any, { source: { type: 'T', id: 1n } })).rejects.toThrow(/multiplied/);
  });

  it('a penalty is capped at the balance, never multiplied; with nothing to take, no row', async () => {
    const { db, xp } = setup();
    db.shield = { id: 31n, shield_id: 2n, multiplier: 3 };
    db.totalXp = 30;
    expect(await xp.award(db as any, 7n, 'week_of_inactivity', { inactive_days: 9 }, null)).toMatchObject({ creditedXp: -30 });
    expect(db.history[0]).toEqual({ eventId: 2n, xp: -30, metadata: { inactive_days: 9, capped_from: -100 } });
    expect(await xp.award(db as any, 7n, 'week_of_inactivity', { inactive_days: 9 }, null)).toMatchObject({ creditedXp: 0, accountsEventPointId: null });
    expect([db.history.length, db.totalXp]).toEqual([1, 0]);
  });
});
