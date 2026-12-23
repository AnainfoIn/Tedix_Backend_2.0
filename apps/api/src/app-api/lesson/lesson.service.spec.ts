import { Prisma } from '@prisma/client';
import { XpService } from '../xp/xp.service';
import { ContentVersionsService } from './content-versions.service';
import { ContentGroup, ExerciseContent } from './exercise-content';
import { LessonService } from './lesson.service';
import { OptionKeys } from './option-keys';

/**
 * The exercise actions through the real service, XP and content-version code, against a fake
 * database that answers the SQL they send and records what they write. Checks the order Rails needs
 * (lesson_attempts row, then the XP with its id), the Rails report math on what was written, and that
 * only opaque option keys go in and out.
 */
const SECRET = 'test-secret-test-secret-test-secret-1234';
const SEED = 424242;
const EVENTS: Record<string, { id: bigint; xp: number; description: string }> = {
  lesson_question_correct_first_attempt: { id: 61n, xp: 10, description: 'Correct Answer in Lesson Question (First Attempt)' },
  lesson_question_correct_after_retry: { id: 62n, xp: 5, description: 'Correct Answer in Lesson Question (Retry)' },
};

function ex(questionType: number, groups: Array<Array<[string, boolean, number | null]>>): ExerciseContent {
  const gs: ContentGroup[] = groups.map((options, gi) => ({
    key: `g${gi + 1}`,
    shapeType: null,
    options: options.map(([text, isCorrect, sequenceNumber], oi) => ({ key: `g${gi + 1}o${oi + 1}`, optionId: 100 * gi + oi, text, isCorrect, sequenceNumber })),
  }));
  return { format: 1, exerciseId: 812, questionId: 9001, microLessonId: 5, name: 'E', questionType, questionbankType: 'regular', question: 'Q', questionBody: null, hint: 'Think of primes', solution: 'Seven', groups: gs, images: [] } as ExerciseContent;
}
const MCQ = ex(0, [[['5', false, null], ['7', true, null], ['9', false, null]]]);
const PAIRS = ex(7, [[['1/2', false, null], ['0.5', false, null]], [['1/4', false, null], ['0.25', false, null]]]);
const MEMORY = ex(9, [[['Back', false, null]]]);

class FakeDb {
  /** The student's running Shield, if any (what XpService reads). */
  shield: { id: bigint; shield_id: bigint; multiplier: number } | null = null;
  item: Record<string, any>;
  attempts: Array<{ id: bigint; status: number; is_retry: boolean; retry_count: number; xp_earned: number; snapshot: any; time: number }> = [];
  events: Array<{ id: bigint; event_point_id: bigint; xp: number; description: string; metadata: any }> = [];
  log: string[] = [];
  totalXp = 0;
  /** The server clock as the database reports it: seconds since the session's time mark, and its pause. */
  gap = 20;
  /** Times the session was set completed (automatic completion). */
  completedCalls = 0;
  /** One start time per session (each read must give the same session). */
  startedAt = new Date();
  /** current: the user has no 2.0 Lesson session. */
  noSessions = false;
  pausedAt: Date | null = null;
  constructor(readonly content: ExerciseContent) {
    this.item = {
      id: 31n, position: 1, micro_lesson_id: 5n, exercise_id: 812n, content_version_id: 77n, seed: SEED, generated: null, gradable: content.questionType !== 9,
      state: 'pending', attempts: 0, retry_count: 0, hint_used: false, step_progress: null, final_answer: null, final_correct: null, xp_awarded: 0,
      time_spent_seconds: 0, last_request_id: null, last_response: null,
    };
  }
  session = () => ({
    id: 1n, account_id: 7n, lesson_id: 42n, status: 0, started_at: this.startedAt, completed_at: null, language_id: 1n, last_activity_at: new Date(),
    flow_version: 2, micro_lesson_versions: { '5': '78' }, summary_video_xp: 0, lesson_total_questions: 1, paused_at: this.pausedAt, gap_seconds: this.gap,
  });
  $queryRawUnsafe = async () => [{ ok: true }];
  $transaction = async (fn: (tx: any) => any) => fn(this);
  $executeRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));
  $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => this.run(Prisma.sql(strings, ...values));

  private run(q: Prisma.Sql): any {
    const t = q.text.replace(/\s+/g, ' ').trim();
    const v = q.values as any[];
    const op = (name: string, out: any) => (this.log.push(name), out);
    if (t.startsWith('SELECT') && t.includes('FROM lesson_sessions WHERE id =')) return [this.session()];
    if (t.startsWith('SELECT id FROM lesson_sessions WHERE account_id')) return this.noSessions ? [] : [{ id: 1n }];
    if (t.includes('FROM lesson_session_items WHERE lesson_session_id =') && t.includes('AND exercise_id =')) return Number(v[v.length - 1]) === Number(this.item.exercise_id) ? [{ ...this.item }] : [];
    if (t.includes('FROM lesson_session_items WHERE lesson_session_id =')) return [{ ...this.item }];
    if (t.includes('FROM content_versions')) return [{ id: 77n, content: this.content }];
    if (t.includes('FROM bx_block_educational_gamification_event_points WHERE key =')) {
      const e = EVENTS[v[0]];
      return e ? [{ id: e.id, xp: e.xp, description: e.description }] : [];
    }
    if (t.startsWith('SELECT total_xp FROM accounts')) return [{ total_xp: this.totalXp }];
    if (t.includes('account_shields')) return this.shield ? [this.shield] : [];
    if (t.startsWith('INSERT INTO lesson_attempts')) {
      const id = 500n + BigInt(this.attempts.length);
      this.attempts.push({ id, time: v[1], snapshot: JSON.parse(v[2]), status: v[3], is_retry: v[4], retry_count: v[5], xp_earned: v[6] });
      return op('insert lesson_attempts', [{ id }]);
    }
    if (t.startsWith('UPDATE lesson_sessions SET total_questions')) return op('count total_questions', 1);
    if (t.startsWith('INSERT INTO bx_block_educational_gamification_accounts_event_points')) {
      const id = 900n + BigInt(this.events.length);
      this.events.push({ id, event_point_id: v[1], xp: v[2], description: v[3], metadata: JSON.parse(v[4]) });
      return op('insert accounts_event_points', [{ id }]);
    }
    if (t.startsWith('UPDATE accounts SET')) return ((this.totalXp = Math.max(this.totalXp + v[0], 0)), op('update accounts total_xp', 1));
    if (t.startsWith('UPDATE lesson_attempts SET xp_earned')) {
      this.attempts.find((a) => a.id === v[1])!.xp_earned = v[0];
      return op('set lesson_attempts.xp_earned', 1);
    }
    if (t.startsWith('UPDATE lesson_session_items SET time_spent_seconds = time_spent_seconds +')) {
      this.item.time_spent_seconds += v[0];
      return op('credit time', 1);
    }
    if (t.startsWith('UPDATE lesson_session_items SET')) {
      const cols: Record<string, unknown> = {};
      for (const m of t.matchAll(/(\w+) = (?:COALESCE\(|CASE WHEN )?\$(\d+)/g)) cols[m[1]] = v[Number(m[2]) - 1];
      const json = (x: unknown) => (x == null ? null : JSON.parse(x as string));
      Object.assign(this.item, {
        state: cols.state, attempts: cols.attempts, retry_count: cols.retry_count, hint_used: cols.hint_used, step_progress: json(cols.step_progress),
        final_answer: json(cols.final_answer), final_correct: cols.final_correct, xp_awarded: cols.xp_awarded, time_spent_seconds: cols.time_spent_seconds,
        last_request_id: cols.last_request_id, last_response: json(cols.last_response),
      });
      return op('update lesson_session_items', 1);
    }
    // Completing returns the session's account (then the streak check runs, see below).
    if (t.startsWith('UPDATE lesson_sessions SET status')) return ((this.completedCalls += 1), [{ account_id: 7n }]);
    // The banana after a completed session (banana-rewards/banana-draw.ts; the e2e tests cover it): an account without a profile.
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) banana_reward$/.test(t)) return 1;
    if (t.startsWith('SELECT (a.activated IS TRUE')) return [{ ok: false }];
    if (t.startsWith('UPDATE banana_rewards SET expired_at')) return 0;
    // The streak and daily goal check after a completed session (streak/streak.service.ts; the e2e tests cover it).
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) streak_rewards$/.test(t)) return 1;
    if (t.includes('pg_advisory_xact_lock') && t.includes('streak')) return 1;
    if (t.startsWith('SELECT daily_goal, streak_goal FROM bx_block_profile_profiles')) return [];
    if (t.startsWith('SELECT table_name AS name FROM information_schema.tables')) return [];
    if (t.startsWith('SELECT COUNT(DISTINCT lesson_id)::int AS n FROM lesson_sessions')) return [{ n: 0 }];
    if (t.startsWith('UPDATE lesson_sessions SET') || t.startsWith('UPDATE bx_block_educational_gamification_lesson_progresses')) return 1;
    throw new Error(`unexpected SQL: ${t}`);
  }

  /** Rails LessonFlowReport.answers_xp_by_session for session 1. */
  railsAnswersXp = () => this.events.filter((e) => e.metadata.source_type === 'LessonAttempt' && e.metadata.session_id === 1).reduce((s, e) => s + e.xp, 0);
  /** Rails FIRST_TRY_SOLVED_SQL. */
  railsFirstTry = () => new Set(this.attempts.filter((a) => a.status === 0 && !a.is_retry).map((a) => a.snapshot.id)).size;
}

const setup = (content: ExerciseContent) => {
  const db = new FakeDb(content);
  const storage = { urlsForBlobs: async () => new Map() };
  const service = new LessonService(db as any, new ContentVersionsService(), new XpService(), storage as any, { app: { jwtSecret: SECRET } } as any);
  const keys = new OptionKeys(content, SECRET, SEED);
  const key = (text: string) => keys.pub(content.groups.flatMap((g) => g.options).find((o) => o.text === text)!.key);
  let n = 0;
  const rid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const act = (action: 'answer' | 'hint' | 'solution' | 'skip', answer?: unknown, requestId = rid()) =>
    service.act(7n, 1n, 812, action, { requestId, answer }) as Promise<any>;
  return { db, act, key, rid };
};
const NO_INTERNAL_KEYS = /\bg\d+o\d+\b/;

describe('lesson session actions (service, fake database)', () => {
  it('an active Shield multiplies the XP credited, not the XP of the attempt; a repeated request is not credited again', async () => {
    const { db, act, key, rid } = setup(MCQ);
    db.shield = { id: 31n, shield_id: 2n, multiplier: 3 };
    const before = db.totalXp;
    const id = rid();
    const r = await act('answer', { optionKeys: [key('7')] }, id);
    await act('answer', { optionKeys: [key('7')] }, id);
    expect(r).toMatchObject({ result: 'correct', xpAwarded: 10, xpCredited: 30 });
    expect(db.attempts.map((a) => a.xp_earned)).toEqual([10]);
    expect(db.events).toHaveLength(1);
    expect(db.events[0]).toMatchObject({ xp: 30, metadata: { session_id: 1, base_xp: 10, xp_multiplier: 3, boost: 'shield', shield_id: 2, account_shield_id: 31 } });
    expect(db.totalXp - before).toBe(30);
  });

  it('correct first time: 10 XP; lesson_attempts row, then XP with Rails metadata, then xp_earned', async () => {
    const { db, act, key } = setup(MCQ);
    const r = await act('answer', { optionKeys: [key('7')] });
    expect(r).toMatchObject({ result: 'correct', xpAwarded: 10, xpCredited: 10, exercise: { state: 'correct', retryCount: 0, xpAwarded: 10 } });
    expect(db.log.filter((l) => l !== 'count total_questions' && l !== 'update accounts total_xp')).toEqual([
      'insert lesson_attempts', 'insert accounts_event_points', 'set lesson_attempts.xp_earned', 'update lesson_session_items',
    ]);
    expect(db.events[0]).toMatchObject({
      event_point_id: 61n, xp: 10, description: 'Correct Answer in Lesson Question (First Attempt)',
      metadata: { source_type: 'LessonAttempt', source_id: 500, session_id: 1, lesson_id: 42, is_retry: false, source: 'app_v2', exercise_id: 812 },
    });
    expect(db.attempts[0]).toMatchObject({ status: 0, is_retry: false, retry_count: 0, xp_earned: 10, time: 20 });
    expect(db.attempts[0].snapshot.id).toBe('9001');
    expect(db.railsAnswersXp()).toBe(10);
    expect(db.railsFirstTry()).toBe(1);
    expect(db.totalXp).toBe(10);
  });

  it('Hint, Solution and Skip need a wrong answer first', async () => {
    const { act } = setup(MCQ);
    for (const a of ['hint', 'solution', 'skip'] as const) await expect(act(a)).rejects.toMatchObject({ code: 'RETRY_REQUIRED' });
  });

  it('wrong, hint, right: retry counted, 5 XP, status hint, is_retry in row and metadata', async () => {
    const { db, act, key } = setup(MCQ);
    const w = await act('answer', { optionKeys: [key('5')] });
    expect(w).toMatchObject({ result: 'wrong', xpAwarded: 0, exercise: { state: 'retrying', retryCount: 1, attempts: 1 } });
    expect(db.attempts).toHaveLength(0);
    const h = await act('hint');
    expect(h).toMatchObject({ result: 'hint', hint: 'Think of primes', exercise: { hintUsed: true, state: 'retrying' } });
    const r = await act('answer', { optionKeys: [key('7')] });
    expect(r).toMatchObject({ result: 'correct', xpAwarded: 5, exercise: { state: 'correct', retryCount: 1, attempts: 2, xpAwarded: 5 } });
    expect(db.attempts).toEqual([expect.objectContaining({ status: 1, is_retry: true, retry_count: 1, xp_earned: 5, time: 60 })]);
    expect(db.events).toEqual([expect.objectContaining({ event_point_id: 62n, xp: 5, description: 'Correct Answer in Lesson Question (Retry)', metadata: expect.objectContaining({ source_type: 'LessonAttempt', source_id: 500, session_id: 1, is_retry: true }) })]);
    expect(db.railsAnswersXp()).toBe(5);
    expect(db.railsFirstTry()).toBe(0);
    await expect(act('answer', { optionKeys: [key('7')] })).rejects.toMatchObject({ code: 'EXERCISE_CLOSED' });
  });

  it('wrong, right (no hint): 5 XP, status attempted with is_retry', async () => {
    const { db, act, key } = setup(MCQ);
    await act('answer', { optionKeys: [key('9')] });
    await act('answer', { optionKeys: [key('7')] });
    expect(db.attempts[0]).toMatchObject({ status: 0, is_retry: true, xp_earned: 5 });
    expect(db.railsFirstTry()).toBe(0);
  });

  it('wrong, solution: 0 XP, no XP row, status solution, correct answer with opaque keys', async () => {
    const { db, act, key } = setup(MCQ);
    await act('answer', { optionKeys: [key('5')] });
    const s = await act('solution');
    expect(s).toMatchObject({ result: 'solution', xpAwarded: 0, solution: 'Seven', correctAnswer: { optionKeys: [key('7')] }, exercise: { state: 'solution' } });
    expect(db.events).toHaveLength(0);
    expect(db.attempts[0]).toMatchObject({ status: 2, xp_earned: 0, is_retry: true });
    expect(db.railsAnswersXp()).toBe(0);
  });

  it('wrong, skip: 0 XP, status skipped', async () => {
    const { db, act, key } = setup(MCQ);
    await act('answer', { optionKeys: [key('5')] });
    expect(await act('skip')).toMatchObject({ result: 'skipped', xpAwarded: 0, exercise: { state: 'skipped' } });
    expect(db.events).toHaveLength(0);
    expect(db.attempts[0]).toMatchObject({ status: 3, xp_earned: 0 });
  });

  it('refuses internal keys without counting an attempt', async () => {
    const { db, act } = setup(MCQ);
    await expect(act('answer', { optionKeys: ['g1o2'] })).rejects.toMatchObject({ status: 422, code: 'VALIDATION_FAILED' });
    expect(db.item.attempts).toBe(0);
  });

  it('a repeated requestId returns the first result and changes nothing; reused for another answer: 409', async () => {
    const { db, act, key, rid } = setup(MCQ);
    const id = rid();
    const first = await act('answer', { optionKeys: [key('7')] }, id);
    const again = await act('answer', { optionKeys: [key('7')] }, id);
    expect(again).toEqual(first);
    expect(db.events).toHaveLength(1);
    expect(db.attempts).toHaveLength(1);
    await expect(act('answer', { optionKeys: [key('5')] }, id)).rejects.toMatchObject({ code: 'REQUEST_ID_REUSED' });
  });

  it('Tap and Pair through the service: opaque steps, a wrong pair is a retry, finished after retry: 5 XP', async () => {
    const { db, act, key } = setup(PAIRS);
    expect(await act('answer', { pair: [key('1/2'), key('1/4')] })).toMatchObject({ result: 'wrong', exercise: { state: 'retrying', retryCount: 1 } });
    const s1 = await act('answer', { pair: [key('0.5'), key('1/2')] });
    expect(s1).toMatchObject({ result: 'step_correct', xpAwarded: 0, exercise: { state: 'retrying', steps: { matchedPairs: [[key('1/2'), key('0.5')]] } } });
    expect(JSON.stringify(s1)).not.toMatch(NO_INTERNAL_KEYS);
    const done = await act('answer', { pair: [key('1/4'), key('0.25')] });
    expect(done).toMatchObject({ result: 'correct', xpAwarded: 5, exercise: { state: 'correct', steps: { matchedPairs: [[key('1/2'), key('0.5')], [key('1/4'), key('0.25')]] } } });
    expect(db.item.final_answer).toEqual({ matched: ['g1', 'g2'] }); // stored internally; mapped to card keys on the way out
    expect(db.attempts[0]).toMatchObject({ status: 0, is_retry: true, xp_earned: 5 });
    expect(db.railsAnswersXp()).toBe(5);
  });

  it('memory card: answered with { reveal: true }, shows the back, 0 XP, no Rails rows; any other answer is refused', async () => {
    const { db, act } = setup(MEMORY);
    await expect(act('answer', {})).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(act('answer', { optionKeys: ['x'] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await act('answer', { reveal: true })).toMatchObject({ result: 'revealed', back: 'Back', xpAwarded: 0, exercise: { state: 'revealed' } });
    expect(db.attempts).toHaveLength(0);
    expect(db.events).toHaveLength(0);
  });

  it('a graded exercise answered with { reveal: true } is refused (422)', async () => {
    const { act } = setup(MCQ);
    await expect(act('answer', { reveal: true })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('the last exercise finished completes the Lesson: status completed, grade and minutes for the result screen', async () => {
    const { db, act, key } = setup(MCQ);
    const r = await act('answer', { optionKeys: [key('7')] });
    expect(r.session).toMatchObject({ status: 'completed', endedReason: 'completed', nextExerciseId: null, grade: 10, minutes: 0 });
    expect(db.completedCalls).toBe(1);
  });

  it('nothing the app receives holds an internal key', async () => {
    const { db, act, key } = setup(MCQ);
    const out = [await act('answer', { optionKeys: [key('5')] }), await act('hint'), await act('solution')];
    expect(JSON.stringify(out)).not.toMatch(NO_INTERNAL_KEYS);
    expect(db.item.state).toBe('solution');
  });

  it('time is the server\'s: the stretch since the last call, 300 at most; seconds from the app are ignored', async () => {
    const { db, key } = setup(MCQ);
    const service = new LessonService(db as any, new ContentVersionsService(), new XpService(), { urlsForBlobs: async () => new Map() } as any, { app: { jwtSecret: SECRET } } as any);
    db.gap = 3600;
    const r: any = await service.act(7n, 1n, 812, 'answer', { requestId: '00000000-0000-4000-8000-000000000999', answer: { optionKeys: [key('7')] }, timeSpentSeconds: 9999 });
    expect(r.result).toBe('correct');
    expect(db.attempts[0].time).toBe(300);
    expect(db.item.time_spent_seconds).toBe(300);
  });

  it('paused: actions answer SESSION_PAUSED; pause again changes nothing; pause names what was on screen', async () => {
    const { db, act, key } = setup(MCQ);
    const service = new LessonService(db as any, new ContentVersionsService(), new XpService(), { urlsForBlobs: async () => new Map() } as any, { app: { jwtSecret: SECRET } } as any);
    db.gap = 40;
    const p: any = await service.pause(7n, 1n, { exerciseId: 812 });
    expect(db.item.time_spent_seconds).toBe(40);
    expect(db.log).toContain('credit time');
    db.pausedAt = new Date();
    await expect(act('answer', { optionKeys: [key('7')] })).rejects.toMatchObject({ code: 'SESSION_PAUSED' });
    db.log = [];
    const again: any = await service.pause(7n, 1n);
    expect(again.paused).toBe(true);
    expect(db.log).not.toContain('credit time');
    expect(p.status).toBe('started');
  });

  it('only exercises are timed: pause on theory (no exerciseId) credits nothing; shown starts the clock without crediting', async () => {
    const { db } = setup(MCQ);
    const service = new LessonService(db as any, new ContentVersionsService(), new XpService(), { urlsForBlobs: async () => new Map() } as any, { app: { jwtSecret: SECRET } } as any);
    db.gap = 90;
    expect(await service.shown(7n, 1n, 812)).toEqual({ exerciseId: 812, timeSpentSeconds: 0 });
    const p: any = await service.pause(7n, 1n, {});
    expect(p.timeSpentSeconds).toBe(0);
    expect(db.log).not.toContain('credit time');
    await expect(service.shown(7n, 1n, 99999)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('current: the latest Lesson in the shape of GET .../{sessionId}, or null', async () => {
    const { db } = setup(MCQ);
    const service = new LessonService(db as any, new ContentVersionsService(), new XpService(), { urlsForBlobs: async () => new Map() } as any, { app: { jwtSecret: SECRET } } as any);
    const latest: any = await service.current(7n);
    const byId: any = await service.view(7n, 1n);
    expect(Object.keys(latest)).toEqual(['session', 'microLessons']);
    expect(latest).toEqual(byId);
    db.noSessions = true;
    expect(await service.current(7n)).toBeNull();
  });
});
