import { bestOf, creditedOf, creditOf, leagueOf } from './campaign-arena.rules';
import { Candidate, chooseWinners, perMinute } from './campaign-results.rules';

describe('Arena attempts: score, league, XP', () => {
  it('league: 80 % of the maximum is Legend, 50 % Elite, below Challenger', () => {
    const name = (score: number, questions = 20) => leagueOf(score, questions).name;
    expect([0, 95, 98, 99].map((s) => name(s))).toEqual(['CHALLENGER', 'CHALLENGER', 'CHALLENGER', 'CHALLENGER']);
    expect([100, 155, 159].map((s) => name(s))).toEqual(['ELITE', 'ELITE', 'ELITE']);
    expect([160, 200].map((s) => name(s))).toEqual(['LEGEND', 'LEGEND']);
    expect([name(79, 10), name(80, 10), name(49, 10), name(50, 10)]).toEqual(['ELITE', 'LEGEND', 'CHALLENGER', 'ELITE']);
  });
  it('points to the next league', () => {
    expect(leagueOf(0, 20)).toEqual({ name: 'CHALLENGER', next: 'ELITE', pointsToNext: 100 });
    expect(leagueOf(140, 20)).toEqual({ name: 'ELITE', next: 'LEGEND', pointsToNext: 20 });
    expect(leagueOf(160, 20)).toEqual({ name: 'LEGEND', next: null, pointsToNext: null });
  });

  it('the best attempt: highest score, then lowest time, then the earlier one; one without a finished question only when alone', () => {
    const a = (attemptNumber: number, score: number, timeSeconds: number, finished = 10) => ({ attemptNumber, score, timeSeconds, finished });
    expect(bestOf([])).toBeNull();
    expect(bestOf([a(1, 90, 200), a(2, 140, 290), a(3, 120, 100)])!.attemptNumber).toBe(2);
    expect(bestOf([a(1, 140, 250), a(2, 140, 240), a(3, 100, 10)])!.attemptNumber).toBe(2);
    expect(bestOf([a(1, 140, 250), a(2, 140, 250)])!.attemptNumber).toBe(1);
    expect(bestOf([a(1, 0, 0, 0), a(2, 0, 100, 4)])!.attemptNumber).toBe(2);
    expect(bestOf([a(1, 0, 0, 0)])!.attemptNumber).toBe(1);
  });

  it('XP credited during play adds up to the best score, whatever the order of the scores', () => {
    const play = (answers: number[], earlier: number) => {
      let score = 0;
      let credited = 0;
      for (const xp of answers) {
        credited += creditOf(score, earlier)(xp);
        score += xp;
      }
      expect(credited).toBe(creditedOf(score, earlier));
      return { score, credited };
    };
    const runs = [
      [10, 10, 5, 10],
      [5, 5, 10, 10, 10, 10],
      [10, 10],
    ];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 0, 2], [0, 2, 1]]) {
      let best = 0;
      let total = 0;
      for (const i of order) {
        const r = play(runs[i], best);
        total += r.credited;
        best = Math.max(best, r.score);
      }
      expect(total).toBe(50);
    }
    // Half of an answer: 10 points that only go 5 past the earlier best.
    expect(creditOf(20, 25)(10)).toBe(5);
    expect(creditOf(20, 30)(10)).toBe(0);
    expect(creditOf(40, 30)(10)).toBe(10);
  });
});

describe('Arena winners', () => {
  const c = (id: number, o: Partial<Candidate> = {}): Candidate => ({ accountId: BigInt(id), rank: id, score: 100, timeSeconds: 200, completed: true, finished: 20, firstTry: 10, streak: 3, ...o });
  const r = (rewardType: number, winnerCount = 1) => ({ id: BigInt(rewardType + 1), rewardType, winnerCount });
  const won = (w: ReturnType<typeof chooseWinners>) => w.map((x) => [Number(x.rewardId), Number(x.accountId), x.rank, x.metricValue]);

  it('XP Ranking: the leaderboard order, score above 0', () => {
    expect(won(chooseWinners([r(0, 3)], [c(1, { score: 150 }), c(2, { score: 90 }), c(3, { score: 0 })]))).toEqual([[1, 1, 1, 150], [1, 2, 2, 90]]);
  });
  it('Quick Solver: completed with every answer right the first time, the lowest time', () => {
    const list = [c(1, { firstTry: 20, score: 200, timeSeconds: 250 }), c(2, { firstTry: 20, score: 200, timeSeconds: 260 }), c(3, { firstTry: 19, timeSeconds: 100 }), c(4, { firstTry: 5, finished: 5, completed: false, timeSeconds: 20 })];
    expect(won(chooseWinners([r(1, 5)], list))).toEqual([[2, 1, 1, 250], [2, 2, 2, 260]]);
  });
  it('Five in a Row: completed, the longest streak of at least 5, then the lowest time', () => {
    const list = [c(1, { streak: 4 }), c(2, { streak: 7, timeSeconds: 220 }), c(3, { streak: 7, timeSeconds: 210 }), c(4, { streak: 12, completed: false })];
    expect(won(chooseWinners([r(2, 3)], list))).toEqual([[3, 3, 1, 7], [3, 2, 2, 7]]);
  });
  it('Best per Minute: completed, at least 3 first-try answers, the highest rate', () => {
    const list = [c(1, { firstTry: 10, timeSeconds: 200 }), c(2, { firstTry: 12, timeSeconds: 180 }), c(3, { firstTry: 2, timeSeconds: 10 })];
    expect(perMinute(list[1])).toBe(4);
    expect(won(chooseWinners([r(3, 3)], list))).toEqual([[4, 2, 1, 4], [4, 1, 2, 3]]);
  });
  it('one prize per student: the place goes to the next eligible one, in the order of the reward types', () => {
    const top = c(1, { score: 200, firstTry: 20, streak: 20, timeSeconds: 150 });
    const second = c(2, { score: 200, firstTry: 20, streak: 20, timeSeconds: 160 });
    const third = c(3, { score: 120, firstTry: 12, streak: 8 });
    const fourth = c(4, { score: 60, firstTry: 6, streak: 2 });
    expect(won(chooseWinners([r(3), r(2), r(1), r(0)], [top, second, third, fourth])).map((w) => w.slice(0, 3))).toEqual([[1, 1, 1], [2, 2, 1], [3, 3, 1], [4, 4, 1]]);
  });
  it('someone who cannot win is passed over; places without an eligible student stay empty', () => {
    expect(won(chooseWinners([r(0, 2)], [c(1), c(2), c(3)], [1n]))).toEqual([[1, 2, 2, 100], [1, 3, 3, 100]]);
    expect(chooseWinners([r(0, 2), r(1, 2)], [])).toEqual([]);
  });
});
