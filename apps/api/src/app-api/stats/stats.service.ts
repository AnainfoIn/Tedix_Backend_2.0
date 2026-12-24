import { Injectable } from '@nestjs/common';
import { hasDbChange } from '../../common/db-changes';
import { dayOf, sqlDayEnd, sqlDayStart } from '../../common/time-zone';
import { PrismaService } from '../../prisma/prisma.service';
import { AppError } from '../common/app-error';
import { DayRange, firstDayOf, LessonDone, overviewStats, PeriodOutOfRange, periodStats, PeriodType, resolvePeriod, StatsHistory } from './stats.rules';
import { beatenPerDay, Has20, lessonsDone, secondsPerDay, STATS_SOURCES } from './stats.sources';

const XP_HISTORY = 'bx_block_educational_gamification_accounts_event_points';

/**
 * Profile > Collection > Stats. Read only: everything is counted from the sessions and the XP history when it is asked for (no
 * table, job or cache of its own), so it is always current and opening the screen changes nothing, not even the time spent.
 * Works without db change 029, which only makes the XP history faster to read.
 */
@Injectable()
export class StatsService {
  constructor(private readonly prisma: PrismaService) {}

  /** The Collection tab: the overall average grade against a month ago, and the totals. */
  async overview(accountId: bigint) {
    const has = await this.has20();
    const [lessons, beaten] = await Promise.all([this.lessons(accountId, has), this.beaten(accountId, has)]);
    return overviewStats({ lessons, beaten }, dayOf(new Date()));
  }

  /** "Detailed stats": one week, month or year. */
  async period(accountId: bigint, type: PeriodType, date?: string) {
    const today = dayOf(new Date());
    const has = await this.has20();
    const [lessons, beaten, seconds, start] = await Promise.all([
      this.lessons(accountId, has),
      this.beaten(accountId, has),
      this.prisma.$queryRaw<StatsHistory['seconds']>(secondsPerDay(accountId, has)),
      this.startOf(accountId),
    ]);
    const history = { lessons, beaten, seconds };
    const { period, inProgress, navigation } = this.resolve(type, date, firstDayOf(history, start.firstXpDay, start.accountDay, today), today);
    const { comparison, best, averageGrade, ...counts } = periodStats(type, period, history);
    return { period: { type, ...period, inProgress }, navigation, averageGrade, xpEarned: await this.xpEarned(accountId, period), ...counts, comparison, best };
  }

  private resolve(type: PeriodType, date: string | undefined, first: string, today: string) {
    try {
      return resolvePeriod(type, date, first, today);
    } catch (e) {
      if (!(e instanceof PeriodOutOfRange)) throw e;
      throw new AppError(422, 'PERIOD_OUT_OF_RANGE', e.message, { date: [e.message], allowedFrom: [e.allowed.from], allowedTo: [e.allowed.to] });
    }
  }

  private async has20(): Promise<Has20> {
    const found = await Promise.all(STATS_SOURCES.map((s) => hasDbChange(this.prisma, s.change)));
    return (s) => found[STATS_SOURCES.indexOf(s)];
  }

  private lessons(accountId: bigint, has: Has20) {
    return this.prisma.$queryRaw<LessonDone[]>(lessonsDone(accountId, has));
  }

  private beaten(accountId: bigint, has: Has20) {
    return this.prisma.$queryRaw<StatsHistory['beaten']>(beatenPerDay(accountId, has));
  }

  /** The days the account was created and first earned XP. */
  private async startOf(accountId: bigint): Promise<{ accountDay: string; firstXpDay: string | null }> {
    const [row] = await this.prisma.$queryRawUnsafe<{ createdAt: Date; firstXpAt: Date | null }[]>(
      `SELECT a.created_at AS "createdAt",
              (SELECT p.created_at FROM ${XP_HISTORY} p WHERE p.account_id = $1 AND p.xp > 0 ORDER BY p.created_at LIMIT 1) AS "firstXpAt"
         FROM accounts a WHERE a.id = $1`,
      accountId,
    );
    if (!row) throw new AppError(401, 'SESSION_REVOKED');
    return { accountDay: dayOf(row.createdAt), firstXpDay: row.firstXpAt ? dayOf(row.firstXpAt) : null };
  }

  /** The XP added in the period, as credited (Shield boost and rewards included); penalties are left out. */
  private async xpEarned(accountId: bigint, period: DayRange): Promise<number> {
    const [row] = await this.prisma.$queryRawUnsafe<{ xp: number }[]>(
      `SELECT COALESCE(SUM(xp), 0)::int AS xp FROM ${XP_HISTORY}
        WHERE account_id = $1 AND xp > 0 AND created_at >= ${sqlDayStart('$2')} AND created_at < ${sqlDayEnd('$3')}`,
      accountId,
      period.from,
      period.to,
    );
    return row?.xp ?? 0;
  }
}
