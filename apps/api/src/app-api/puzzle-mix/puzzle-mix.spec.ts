import { Prisma } from '@prisma/client';
import { ExerciseContent } from '../lesson/exercise-content';
import { OptionKeys } from '../lesson/option-keys';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XpService } from '../xp/xp.service';
import { planQuestions, PUZZLE_ATTEMPT_STATUS, PUZZLE_STATUS, rngOf, usableExercises } from './puzzle-mix.rules';
import { formatTime, PuzzleMixService } from './puzzle-mix.service';

const SECRET = 'test-secret-test-secret-test-secret-1234';
/** Starts (or resumes) a run that must start: the lesson is available. */
const startRun = async (service: PuzzleMixService, accountId: bigint, lessonId: bigint, restart: boolean) => {
  const r = await service.start(accountId, lessonId, restart);
  if (!r.session) throw new Error(`not started: ${r.availability.availability}`);
  return r as typeof r & { session: NonNullable<typeof r.session> };
};
let lessonExercises: ExerciseContent[] = [];
/** Exercises per lesson id, when a test needs several lessons (else lessonExercises). */
const byLesson = new Map<number, ExerciseContent[]>();
/** Exercises without the Challenge tick per lesson id (only their Templates are used, when the lesson has no Challenge Template). */
const otherByLesson = new Map<number, ExerciseContent[]>();
/** Lessons in another unit than 7. */
const unitOf = new Map<number, number>();
let lessonCategories: number[] | undefined;
jest.mock('../lesson/exercise-content', () => {
  const real = jest.requireActual('../lesson/exercise-content');
  return {
    ...real,
    loadLessonContent: jest.fn(async (_db: unknown, lessonId: bigint, _lang: unknown, categories: number[]) => {
      const challenge = categories.includes(1);
      if (challenge) lessonCategories = categories;
      const exercises = challenge ? byLesson.get(Number(lessonId)) ?? lessonExercises : otherByLesson.get(Number(lessonId)) ?? [];
      return { lesson: { id: 42, name: 'L', unitId: 7, countryId: 1, gradeId: 3 }, microLessons: [], exercises };
    }),
  };
});

let nextId = 1;
const choice = (exerciseId: number, correct: string, wrong: string[], o: Partial<ExerciseContent> = {}): ExerciseContent =>
  ({
    format: 1, exerciseId, questionId: exerciseId * 10, microLessonId: 5, name: `E${exerciseId}`, questionType: 2, questionbankType: 'regular',
    question: `Q${exerciseId}`, questionBody: null, hint: 'H', solution: 'S', images: [],
    groups: [{ key: 'g1', shapeType: null, options: [correct, ...wrong].map((t, i) => ({ key: `g1o${i + 1}`, optionId: nextId++, text: t, isCorrect: i === 0, sequenceNumber: null })) }],
    ...o,
  }) as ExerciseContent;
const regular = (id: number) => choice(id, 'yes', ['no']);
const template = (id: number): ExerciseContent =>
  ({
    ...choice(id, '{{c}}', ['{{c + 1}}']),
    questionbankType: 'template',
    question: '{{a}} + {{b}} = ?',
    variables: [{ name: 'a', min: 1, max: 30 }, { name: 'b', min: 1, max: 30 }, { name: 'c', formula: 'a + b' }],
  }) as ExerciseContent;
const memory = (id: number) => ({ ...regular(id), questionType: 9 }) as ExerciseContent;
const broken = (id: number) =>
  ({ ...template(id), variables: [{ name: 'a', min: 1, max: 2 }, { name: 'b', min: 1, max: 2 }, { name: 'c', formula: 'a + b', min: 100 }] }) as ExerciseContent;
/** `n` Regular exercises, ids from `from` (10: the minimum for Puzzle Mix). */
const regulars = (n = 10, from = 1) => Array.from({ length: n }, (_, i) => regular(from + i));

describe('the questions of a run', () => {
  it('10 at most, each Regular exercise once, shuffled, memory cards left out', () => {
    const plan = planQuestions([...Array.from({ length: 14 }, (_, i) => regular(i + 1)), memory(99)], rngOf(1));
    expect(plan).toHaveLength(10);
    expect(new Set(plan.map((p) => p.content.exerciseId)).size).toBe(10);
    expect(plan.some((p) => p.content.exerciseId === 99)).toBe(false);
    expect(plan.map((p) => p.content.exerciseId)).not.toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(plan.every((p) => p.generated === null)).toBe(true);
  });
  it('fewer than 10: each exercise once, then the Templates make up the 10 with other values', () => {
    const plan = planQuestions([regular(1), template(2), template(2), template(3)], rngOf(2));
    expect(plan).toHaveLength(10);
    expect(plan.filter((p) => p.content.exerciseId === 1)).toHaveLength(1);
    const asked = plan.filter((p) => p.generated).map((p) => p.generated!.question);
    expect(asked).toHaveLength(9);
    expect(new Set(asked).size).toBe(9);
    for (const q of asked) expect(q).toMatch(/^\d+ \+ \d+ = \?$/);
  });
  it('only a few Regular exercises and no Template: the plan holds only them (the lesson is NOT_ENOUGH_EXERCISES)', () => {
    expect(planQuestions([regular(1), regular(2), regular(3)], rngOf(3))).toHaveLength(3);
  });
  it('a broken Template is never asked', () => {
    expect(planQuestions([broken(5), regular(1)], rngOf(4)).map((p) => p.content.exerciseId)).toEqual([1]);
  });
  it('usable exercises: each once, without memory cards and broken Templates (what GET puzzle-mix/lessons counts)', () => {
    expect(usableExercises([regular(1), regular(1), template(2), memory(3), broken(4)]).map((c) => c.exerciseId)).toEqual([1, 2]);
  });
  it('Rails time format', () => expect(formatTime(192)).toBe('3m 12s'));
});

/** The calendar day of a moment in India ("2026-12-16"), and the midnight that ends it: what the service asks Postgres. */
const dayIn = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const endOf = (day: string) => {
  let t = Date.parse(`${day}T00:00:00Z`);
  while (dayIn(new Date(t)) <= day) t += 1_800_000;
  return new Date(t);
};

/** A fake database answering the SQL of the service, XP service included. */
class FakeDb {
  /** The student's running Shield, if any (what XpService reads). */
  shield: { id: bigint; shield_id: bigint; multiplier: number } | null = null;
  sessions: any[] = [];
  /** puzzle_mix_session_lessons. */
  lessons: any[] = [];
  now = new Date('2026-12-16T14:00:00Z');
  items: any[] = [];
  attempts: any[] = [];
  events: any[] = [];
  /** db change 023 not applied: no shadow_fallback_xp event. */
  noFallbackEvent = false;
  /** The event row's XP (changed outside the 2.0 Admin, e.g. in the old one): the credit stays the fixed 50. */
  fallbackEventXp = 50;
  accountShadows: any[] = [];
  shadows = [{ id: 301n, name: 'Bolt', tagline: 't', content: 'c', shadow_category_id: 9n, category_name: 'Speed' }];
  versions = new Map<string, ExerciseContent>();
  totalXp = 0;
  /** The server clock as the database reports it: seconds since a run's time mark. */
  gap = 20;
  $queryRawUnsafe = async () => [{ ok: true }];
  /** How many times a session end asked for the subject tier update. */
  tierChecks = 0;
  $transaction = async (fn: (tx: any) => any) => fn(this);
  $executeRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));
  $queryRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));

  private run(q: Prisma.Sql): any {
    const t = q.text.replace(/\s+/g, ' ').trim();
    const v = q.values as any[];
    const session = (id: unknown) => this.sessions.find((s) => s.id === BigInt(id as any));
    if (t.includes('pg_advisory_xact_lock')) return 1;
    // Subject tier after a session ends (common/subject-tier, covered by the e2e tests): savepoint, then the session's owner.
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) subject_tier$/.test(t)) return (t.startsWith('SAVEPOINT') && this.tierChecks++, 1);
    // The streak and daily goal check after a completed run (streak/streak.service.ts; the e2e tests cover it).
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) streak_rewards$/.test(t)) return 1;
    if (t.startsWith('SELECT daily_goal, streak_goal FROM bx_block_profile_profiles')) return [];
    if (t.startsWith('SELECT table_name AS name FROM information_schema.tables')) return [];
    if (t.startsWith('SELECT account_id, status FROM puzzle_mix_sessions WHERE id =')) return [];
    if (t.startsWith('SELECT id, country_id, unit_id FROM bx_block_profile_lessons WHERE id = ANY')) {
      return v[0].filter((id: bigint) => id !== 999n).map((id: bigint) => ({ id, country_id: id === 998n ? 2n : 1n, unit_id: BigInt(unitOf.get(Number(id)) ?? 7) }));
    }
    if (t.startsWith('SELECT name FROM bx_block_profile_lessons')) return [{ name: `L${v[0]}` }];
    if (t.startsWith('SELECT d.day::text AS day')) {
      const day = dayIn(session(v[v.findIndex((x: unknown) => x !== 'Asia/Kolkata')] ?? 0)?.completed_at ?? this.now);
      return [{ day, next_at: endOf(day), running: this.now < endOf(day) }];
    }
    if (t.startsWith('SELECT l.lesson_id FROM puzzle_mix_session_lessons l')) {
      const [account, day, ids, except] = v;
      const rows = this.lessons.filter((l) => l.account_id === account && l.shadow_day === day && ids.includes(l.lesson_id) && l.session_id !== except);
      const old = this.sessions.filter((x) => x.account_id === account && x.shadow_unlocked && ids.includes(x.lesson_id) && x.id !== except && x.completed_at && dayIn(x.completed_at) === day && !this.lessons.some((l) => l.session_id === x.id));
      return [...rows, ...old].map((x) => ({ lesson_id: x.lesson_id }));
    }
    if (t.startsWith('SELECT EXISTS (SELECT 1 FROM puzzle_mix_session_lessons WHERE')) return [{ taken: this.lessons.some((l) => l.account_id === v[0] && l.shadow_day === v[1] && l.shadow_reward === 'xp') }];
    if (t.startsWith('SELECT EXISTS (SELECT 1 FROM shadows s')) return [{ left: this.shadows.some((s) => !this.accountShadows.some((a) => a.shadow_id === s.id)) }];
    if (t.startsWith('SELECT x.lesson_id, l.name, x.planned_questions')) {
      return this.lessons.filter((l) => l.session_id === v[0]).sort((a, b) => a.position - b.position).map((l) => ({ ...l, name: `L${l.lesson_id}` }));
    }
    if (t.startsWith('INSERT INTO puzzle_mix_session_lessons')) {
      const row = { session_id: v[0], account_id: v[1], lesson_id: v[2], position: v[3], planned_questions: v[4], shadow_day: v[5] ?? null, shadow_reward: v[6] ?? null };
      // The unique index of change 017: one Shadow per student, lesson and day.
      if (row.shadow_day && this.lessons.some((l) => l.session_id !== row.session_id && l.account_id === row.account_id && l.lesson_id === row.lesson_id && l.shadow_day === row.shadow_day)) throw new Error('one_shadow_a_day');
      const mine = this.lessons.find((l) => l.session_id === row.session_id && l.lesson_id === row.lesson_id);
      if (mine) Object.assign(mine, { shadow_day: row.shadow_day, shadow_reward: row.shadow_reward });
      else this.lessons.push(row);
      return 1;
    }
    if (t.startsWith('SELECT country_id FROM bx_block_profile_profiles')) return [{ country_id: 1n }];
    if (t.startsWith('SELECT u.id, u.name FROM bx_block_profile_units')) return [{ id: BigInt(v[0]), name: 'Unit' }];
    if (t.startsWith('SELECT l.id, l.name, l.position')) return [...byLesson.keys()].map((id) => ({ id: BigInt(id), name: `L${id}`, position: id, shadow_unlocked: false, completed_runs: 0 }));
    if (t.startsWith('SELECT app_language_id FROM accounts')) return [{ app_language_id: 1n }];
    if (t.startsWith('SELECT id, lesson_id, lesson_set FROM puzzle_mix_sessions')) {
      return this.sessions.filter((s) => s.account_id === v[0] && s.status === 0 && s.flow_version === 2 && v[3].includes(s.lesson_id)).reverse();
    }
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE account_id = $1 AND status = $2 AND ((flow_version')) {
      const [account, status, , set, , ids] = v;
      return this.sessions
        .filter((s) => s.account_id === account && s.status === status && (s.flow_version === 2 ? (s.lesson_set ?? String(s.lesson_id)) === set : ids.includes(s.lesson_id)))
        .reverse().map((s) => ({ ...s, gap_seconds: this.gap }));
    }
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE id = $1 AND account_id = $2')) {
      return this.sessions.filter((s) => s.id === v[0] && s.account_id === v[1]).map((s) => ({ ...s, gap_seconds: this.gap }));
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET status')) {
      const s = session(v[v.length - 1]);
      const reason = t.match(/ended_reason = '(\w+)'/)?.[1] ?? v[1];
      Object.assign(s, { status: v[0], ended_reason: reason, completed_at: this.now, paused_at: null });
      return 1;
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET paused_at = NULL')) return ((session(v[0]).paused_at = null), 1);
    if (t.startsWith('UPDATE puzzle_mix_sessions SET paused_at')) return ((session(v[0]).paused_at = new Date()), 1);
    if (t.startsWith('UPDATE puzzle_mix_session_items SET time_spent_seconds = time_spent_seconds +')) {
      const open = this.items.filter((i) => i.puzzle_mix_session_id === v[1] && !['correct', 'solution', 'skipped'].includes(i.state)).sort((a, b) => a.position - b.position)[0];
      if (open) open.time_spent_seconds += v[0];
      return open ? 1 : 0;
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET last_activity_at')) return 1;
    if (t.startsWith('UPDATE puzzle_mix_sessions SET total_questions')) return ((session(v[0]).total_questions += 1), 1);
    if (t.startsWith('UPDATE puzzle_mix_sessions SET shadow_unlocked')) return ((session(v[0]).shadow_unlocked = true), 1);
    if (t.includes('FROM accounts a LEFT JOIN LATERAL')) return [{ app_language_id: 1n, country_id: 1n }];
    if (t.startsWith('INSERT INTO puzzle_mix_sessions')) {
      const s = { id: BigInt(this.sessions.length + 100), account_id: v[0], lesson_id: v[1], status: v[2], started_at: new Date(), completed_at: null, total_questions: 0,
        shadow_unlocked: false, flow_version: v[3], language_id: v[4], ended_reason: null, paused_at: null, lesson_set: v[5] };
      this.sessions.push(s);
      return [{ id: s.id }];
    }
    if (t.startsWith('INSERT INTO puzzle_mix_session_items')) {
      this.items.push({ id: BigInt(this.items.length + 1), puzzle_mix_session_id: v[0], position: v[1], micro_lesson_id: BigInt(v[2]), exercise_id: BigInt(v[3]),
        content_version_id: v[4], seed: v[5], generated: v[6] ? JSON.parse(v[6]) : null, state: 'pending', attempts: 0, retry_count: 0, hint_used: false,
        step_progress: null, final_answer: null, final_correct: null, xp_awarded: 0, time_spent_seconds: 0, last_request_id: null, last_response: null, lesson_id: v[7] });
      return 1;
    }
    if (t.includes('FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = $1 AND exercise_id = $2')) {
      return this.items.filter((i) => i.puzzle_mix_session_id === v[0] && Number(i.exercise_id) === Number(v[1])).map((i) => ({ ...i }));
    }
    if (t.includes('FROM puzzle_mix_session_items WHERE puzzle_mix_session_id = $1 ORDER BY position')) {
      return this.items.filter((i) => i.puzzle_mix_session_id === v[0]).sort((a, b) => a.position - b.position).map((i) => ({ ...i }));
    }
    if (t.startsWith('UPDATE puzzle_mix_session_items SET')) {
      const i = this.items.find((x) => x.id === v[v.length - 1]);
      const json = (x: unknown) => (x == null ? null : JSON.parse(x as string));
      Object.assign(i, { state: v[0], attempts: v[1], retry_count: v[2], hint_used: v[3], step_progress: json(v[4]), final_answer: json(v[5]), final_correct: v[6],
        xp_awarded: v[7], time_spent_seconds: v[10], last_request_id: v[13], last_response: json(v[14]) });
      return 1;
    }
    if (t.startsWith('SELECT sub_category_id FROM bx_block_profile_lessons')) return [{ sub_category_id: 12n }];
    if (t.startsWith('INSERT INTO puzzle_mix_attempts')) {
      const a = { id: BigInt(this.attempts.length + 500), session_id: v[0], time: v[1], status: v[2], is_retry: v[3], retry_count: v[4], xp_earned: 0, snapshot: JSON.parse(v[5]) };
      this.attempts.push(a);
      return [{ id: a.id }];
    }
    if (t.startsWith('UPDATE puzzle_mix_attempts SET xp_earned')) return ((this.attempts.find((a) => a.id === v[1]).xp_earned = v[0]), 1);
    if (t.includes('FROM bx_block_educational_gamification_event_points WHERE key')) {
      if (v[0] === 'shadow_fallback_xp') return this.noFallbackEvent ? [] : [{ id: 73n, xp: this.fallbackEventXp, description: 'fallback' }];
      return v[0] === 'competition_question_correct_first_attempt' ? [{ id: 71n, xp: 10, description: 'first' }] : v[0] === 'competition_question_correct_after_retry' ? [{ id: 72n, xp: 5, description: 'retry' }] : [];
    }
    if (t.startsWith('SELECT total_xp FROM accounts')) return [{ total_xp: this.totalXp }];
    if (t.startsWith('SELECT id FROM accounts')) return [{ id: 7n }];
    if (t.includes('account_shields')) return this.shield ? [this.shield] : [];
    if (t.startsWith('INSERT INTO bx_block_educational_gamification_accounts_event_points')) {
      this.events.push({ key: v[1], xp: v[2], metadata: JSON.parse(v[4]) });
      return [{ id: BigInt(this.events.length + 900) }];
    }
    if (t.startsWith('UPDATE accounts SET')) return ((this.totalXp = Math.max(this.totalXp + v[0], 0)), 1);
    if (t.startsWith('SELECT s.id, s.name, s.tagline')) return this.shadows.filter((s) => !this.accountShadows.some((a) => a.shadow_id === s.id));
    if (t.startsWith('INSERT INTO account_shadows')) return (this.accountShadows.push({ account_id: v[0], shadow_id: v[1] }), 1);
    if (t.startsWith('SELECT blob_id FROM active_storage_attachments')) return [];
    throw new Error(`unexpected SQL: ${t}`);
  }
}

const setup = (exercises: ExerciseContent[]) => {
  otherByLesson.clear();
  lessonExercises = exercises;
  byLesson.clear();
  unitOf.clear();
  const db = new FakeDb();
  const versions = {
    idFor: async (_db: unknown, _k: string, id: number, _l: bigint, c: ExerciseContent) => (db.versions.set(String(id), c), BigInt(id)),
    get: async (_db: unknown, ids: bigint[]) => new Map(ids.map((i) => [String(i), db.versions.get(String(i))!])),
  };
  const storage = { urlsForBlobs: async () => new Map() };
  const service = new PuzzleMixService(db as any, versions as any, new XpService(), storage as any, new ShadowRewardService(db as any, storage as any, new XpService()), { app: { jwtSecret: SECRET } } as any);
  let n = 0;
  const rid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  /** The option key of a text in the question at `position` (what the app sends). */
  const key = (position: number, text: string) => {
    const i = db.items.find((x) => x.position === position && x.puzzle_mix_session_id === db.sessions.at(-1).id)!;
    const content: ExerciseContent = i.generated ?? db.versions.get(String(i.exercise_id))!;
    return new OptionKeys(content, SECRET, i.seed).pub(content.groups[0].options.find((o) => o.text === text)!.key);
  };
  const correctText = (position: number) => {
    const i = db.items.find((x) => x.position === position && x.puzzle_mix_session_id === db.sessions.at(-1).id)!;
    const content: ExerciseContent = i.generated ?? db.versions.get(String(i.exercise_id))!;
    return { right: content.groups[0].options.find((o) => o.isCorrect)!.text, wrong: content.groups[0].options.find((o) => !o.isCorrect)!.text };
  };
  /** The exercise id of the question at `position` in the latest run (what the app gets as `exerciseId`). */
  const item = (position: number) => Number(db.items.find((x) => x.position === position && x.puzzle_mix_session_id === db.sessions.at(-1).id)!.exercise_id);
  const answer = (sessionId: number, position: number, right: boolean, requestId = rid()) =>
    service.act(7n, BigInt(sessionId), item(position), 'answer', { requestId, answer: { optionKeys: [key(position, right ? correctText(position).right : correctText(position).wrong)] } }) as Promise<any>;
  /** Answers the first 5 questions right: the run completes. */
  const win = async (sessionId: number) => {
    let r: any;
    for (const p of [1, 2, 3, 4, 5]) r = await answer(sessionId, p, true);
    return r;
  };
  return { db, service, answer, rid, item, win };
};

describe('Puzzle Mix flow (service, fake database)', () => {
  it('an active Shield multiplies the XP credited of each answer; the attempts keep the base XP', async () => {
    const { service, db, win } = setup(regulars());
    db.shield = { id: 31n, shield_id: 2n, multiplier: 2 };
    const before = db.totalXp;
    const { session } = await startRun(service, 7n, 42n, false);
    const last = await win(session.sessionId);
    expect(last).toMatchObject({ xpAwarded: 10, xpCredited: 20, session: { status: 'completed', xpEarned: 50 } });
    expect(db.attempts.map((a: any) => a.xp_earned)).toEqual([10, 10, 10, 10, 10]);
    expect(db.events.map((e: any) => [e.xp, e.metadata.base_xp])).toEqual(Array(5).fill([20, 10]));
    expect(db.totalXp - before).toBe(100);
  });

  it('starts with Challenge exercises, 10 questions, target 5; resumes the same run', async () => {
    const { service, db } = setup(Array.from({ length: 12 }, (_, i) => regular(i + 1)));
    const a = await startRun(service, 7n, 42n, false);
    expect(lessonCategories).toEqual([1, 2]);
    expect(a.session).toMatchObject({ status: 'started', targetCorrect: 5, progress: { total: 10 }, nextExerciseId: a.exercises[0].exerciseId, resumed: false });
    expect(a.exercises[0].position).toBe(1);
    expect(new Set(a.exercises.map((q) => q.exerciseId)).size).toBe(10);
    expect(a.exercises).toHaveLength(10);
    expect(JSON.stringify(a.exercises[0].content)).not.toMatch(/isCorrect|"yes".*"correct"/);
    const b = await startRun(service, 7n, 42n, false);
    expect(b.session).toMatchObject({ sessionId: a.session.sessionId, resumed: true });
    expect(db.sessions).toHaveLength(1);
  });

  it('one run per lesson: another lesson keeps the first run open; each resumes; restart starts anew', async () => {
    const { service, db } = setup(regulars());
    const a = await startRun(service, 7n, 42n, false);
    const b = await startRun(service, 7n, 43n, false);
    expect(db.sessions[0]).toMatchObject({ status: PUZZLE_STATUS.started, ended_reason: null });
    expect((await startRun(service, 7n, 42n, false)).session).toMatchObject({ sessionId: a.session.sessionId, resumed: true });
    expect((await startRun(service, 7n, 43n, false)).session).toMatchObject({ sessionId: b.session.sessionId, resumed: true });
    const c = await startRun(service, 7n, 43n, true);
    expect(db.sessions[1]).toMatchObject({ status: PUZZLE_STATUS.exited, ended_reason: 'restarted' });
    expect(db.sessions[0].status).toBe(PUZZLE_STATUS.started);
    expect(c.session.sessionId).not.toBe(b.session.sessionId);
  });

  it('server time: the stretch since the last call, 300 at most; paused runs refuse actions; resume credits 60 at most of a lost pause', async () => {
    const { service, db, answer } = setup(regulars());
    const a = await startRun(service, 7n, 42n, false);
    db.gap = 4000;
    await answer(a.session.sessionId, 1, true);
    expect(db.items[0].time_spent_seconds).toBe(300);
    expect(db.attempts[0].time).toBe(300);
    db.gap = 30;
    const p: any = await service.pause(7n, BigInt(a.session.sessionId));
    expect(p).toMatchObject({ paused: true, status: 'started', timeSpentSeconds: 330 });
    expect(db.items[1].time_spent_seconds).toBe(30);
    await expect(answer(a.session.sessionId, 2, true)).rejects.toMatchObject({ code: 'SESSION_PAUSED' });
    db.gap = 9999;
    expect((await service.pause(7n, BigInt(a.session.sessionId))).timeSpentSeconds).toBe(330);
    // Resumed after a real pause: the time away is not counted.
    const r = await startRun(service, 7n, 42n, false);
    expect(r.session).toMatchObject({ resumed: true, paused: false, timeSpentSeconds: 330 });
    // Left active (the pause call never arrived), then opened again: 60 seconds of the gap at most.
    const again = await startRun(service, 7n, 42n, false);
    expect(again.session.timeSpentSeconds).toBe(390);
  });

  it('10 XP first try, 5 after a wrong answer; Rails attempt rows and competition XP; completes at 5 correct', async () => {
    const { service, db, answer, item } = setup(Array.from({ length: 10 }, (_, i) => regular(i + 1)));
    const { session } = await startRun(service, 7n, 42n, false);
    const r1 = await answer(session.sessionId, 1, true);
    expect(r1).toMatchObject({ result: 'correct', xpAwarded: 10, exercise: { exerciseId: item(1), position: 1 }, session: { progress: { correct: 1 }, nextExerciseId: item(2) } });
    // Each question counts once: a correct question cannot be answered again.
    await expect(answer(session.sessionId, 1, true)).rejects.toMatchObject({ code: 'EXERCISE_CLOSED' });
    const w = await answer(session.sessionId, 2, false);
    expect(w).toMatchObject({ result: 'wrong', xpAwarded: 0, exercise: { state: 'retrying', retryCount: 1 } });
    const hint = await service.act(7n, BigInt(session.sessionId), item(2), 'hint', { requestId: 'aaaaaaaa-0000-4000-8000-000000000001' });
    expect(hint).toMatchObject({ result: 'hint', hint: 'H' });
    expect(await answer(session.sessionId, 2, true)).toMatchObject({ result: 'correct', xpAwarded: 5, session: { progress: { correct: 2, correctAfterRetry: 1 } } });
    for (const p of [3, 4]) await answer(session.sessionId, p, true);
    const last = await answer(session.sessionId, 5, true);
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', nextExerciseId: null, xpEarned: 45, shadow: { canClaim: true } });
    // The run ended: the subject tier is updated once (Rails SessionTierUpdateWorker on finalize).
    expect(db.tierChecks).toBe(1);
    expect(db.attempts.map((a) => [a.status, a.is_retry, a.xp_earned])).toEqual([
      [PUZZLE_ATTEMPT_STATUS.attempted, false, 10],
      [PUZZLE_ATTEMPT_STATUS.hint, true, 5],
      [0, false, 10],
      [0, false, 10],
      [0, false, 10],
    ]);
    expect(db.attempts[0].snapshot.attributes.sub_category_id).toBe(12);
    expect(db.events.map((e) => e.metadata.competition_type)).toEqual(Array(5).fill('puzzle_mix'));
    expect(db.events[1].metadata).toMatchObject({ source_type: 'PuzzleMixAttempt', source_id: 501, is_retry: true, lesson_id: 42, exercise_id: item(2), position: 2 });
    expect(db.sessions[0].total_questions).toBe(5);
    expect(db.totalXp).toBe(45);
    await expect(answer(session.sessionId, 6, true)).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('questions in order; Hint, Solution and Skip only after a wrong answer; solution and skip give 0 XP', async () => {
    const { service, answer, rid, db, item } = setup(regulars());
    const { session } = await startRun(service, 7n, 42n, false);
    await expect(answer(session.sessionId, 2, true)).rejects.toMatchObject({ code: 'NOT_CURRENT_EXERCISE' });
    await expect(service.act(7n, BigInt(session.sessionId), item(1), 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'RETRY_REQUIRED' });
    await answer(session.sessionId, 1, false);
    const s = (await service.act(7n, BigInt(session.sessionId), item(1), 'solution', { requestId: rid() })) as any;
    expect(s).toMatchObject({ result: 'solution', xpAwarded: 0, solution: 'S' });
    expect(s.correctAnswer.optionKeys).toHaveLength(1);
    await answer(session.sessionId, 2, false);
    await service.act(7n, BigInt(session.sessionId), item(2), 'skip', { requestId: rid() });
    expect(db.attempts.map((a) => a.status)).toEqual([PUZZLE_ATTEMPT_STATUS.solution, PUZZLE_ATTEMPT_STATUS.skipped]);
  });

  it('a lesson where no run can be made: a status, never an error; nothing started or ended', async () => {
    const { service, db } = setup([...regulars(9), memory(50), broken(51), regular(1)]);
    byLesson.set(43, regulars(10));
    const other = await startRun(service, 7n, 43n, false); // a run of another lesson in progress
    const r = await service.start(7n, 42n, false);
    expect(r).toEqual({
      availability: { lessonId: 42, availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 9, fillTemplates: 0, fillFrom: null,
        lessons: [{ lessonId: 42, planned: 0, challengeExercises: 9, fillTemplates: 0, fillFrom: null }] },
      session: null,
      exercises: [],
    });
    byLesson.set(44, [memory(1), broken(2)]);
    expect((await service.start(7n, 44n, true)).availability).toMatchObject({ lessonId: 44, availability: 'CHALLENGE_EXERCISES_NOT_AVAILABLE', available: false });
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0]).toMatchObject({ id: BigInt(other.session.sessionId), status: PUZZLE_STATUS.started });
    await expect(service.start(7n, 999n, false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('fewer than 10 Challenge exercises: Templates make up the 10; with none, the lesson\'s other Templates do', async () => {
    const { service } = setup([...regulars(6), template(30)]);
    const a = await startRun(service, 7n, 42n, false);
    expect(a.availability).toMatchObject({ availability: 'AVAILABLE', challengeExercises: 7, fillTemplates: 1, fillFrom: 'challenge' });
    expect(a.exercises).toHaveLength(10);
    expect(a.exercises.filter((q) => q.exerciseId === 30)).toHaveLength(4);
    expect(a.session).toMatchObject({ progress: { total: 10 }, targetCorrect: 5 });

    byLesson.set(43, regulars(3, 100));
    otherByLesson.set(43, [regular(140), template(141)]);
    const b = await startRun(service, 7n, 43n, false);
    expect(b.availability).toMatchObject({ challengeExercises: 3, fillTemplates: 1, fillFrom: 'lesson' });
    expect(b.exercises.filter((q) => q.exerciseId === 141)).toHaveLength(7);
    expect(b.exercises.some((q) => q.exerciseId === 140)).toBe(false);
  });

  it('one Template asked several times: exerciseId is the current question; earlier ones closed, later ones not current; retries replayed', async () => {
    const { service, answer, rid, db } = setup([template(5)]);
    const { session, exercises: questions } = await startRun(service, 7n, 42n, false);
    expect(questions.map((q) => [q.position, q.exerciseId])).toEqual(Array.from({ length: 10 }, (_, i) => [i + 1, 5]));
    expect(new Set(questions.map((q) => (q.content as any).question)).size).toBe(10);
    const first = await answer(session.sessionId, 1, true, 'cccccccc-0000-4000-8000-000000000001');
    expect(first).toMatchObject({ result: 'correct', exercise: { position: 1 }, session: { nextExerciseId: 5, nextPosition: 2 } });
    const w = await answer(session.sessionId, 2, false);
    expect(w).toMatchObject({ result: 'wrong', exercise: { position: 2, retryCount: 1 } });
    // The first request again: its own response, for question 1 (not the current question 2).
    expect(await answer(session.sessionId, 1, true, 'cccccccc-0000-4000-8000-000000000001')).toEqual(first);
    const r = await service.act(7n, BigInt(session.sessionId), 5, 'skip', { requestId: rid() });
    expect(r).toMatchObject({ result: 'skipped', exercise: { position: 2 } });
    for (const p of [3, 4, 5]) await answer(session.sessionId, p, true);
    const fifth = await answer(session.sessionId, 6, true);
    expect(fifth.session).toMatchObject({ status: 'completed', progress: { correct: 5 }, shadow: { canClaim: true } });
    await expect(service.act(7n, BigInt(session.sessionId), 5, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect(db.attempts.map((a) => a.snapshot.attributes.exercise_id)).toEqual(Array(6).fill(5));
    expect(new Set(db.attempts.map((a) => a.snapshot.attributes.question)).size).toBe(6);
  });

  it('frozen: a run in progress resumes with its own questions after the lesson changes, even when it is no longer available', async () => {
    const { service, answer } = setup([...regulars(6), template(30)]);
    const a = await startRun(service, 7n, 42n, false);
    await answer(a.session.sessionId, 1, true);
    lessonExercises = [memory(1)]; // the Challenge ticks were removed
    const b = await startRun(service, 7n, 42n, false);
    expect(b.session).toMatchObject({ sessionId: a.session.sessionId, resumed: true, progress: { correct: 1 } });
    expect(b.availability).toMatchObject({ lessonId: 42, availability: 'AVAILABLE', challengeExercises: null });
    expect(b.exercises.map((q) => [q.exerciseId, (q.content as any).question])).toEqual(a.exercises.map((q) => [q.exerciseId, (q.content as any).question]));
    // Restarting a lesson that is no longer available keeps the run in progress.
    const r = await service.start(7n, 42n, true);
    expect(r).toMatchObject({ availability: { availability: 'CHALLENGE_EXERCISES_NOT_AVAILABLE' }, session: null });
    expect((await startRun(service, 7n, 42n, false)).session).toMatchObject({ sessionId: a.session.sessionId, resumed: true });
  });

  it('the 10 questions used without 5 correct answers: out_of_questions, no Shadow (target stays 5)', async () => {
    const { service, answer, rid, item } = setup(regulars());
    const { session } = await startRun(service, 7n, 42n, false);
    expect(session).toMatchObject({ targetCorrect: 5, progress: { total: 10 } });
    let sk: any;
    for (const p of [1, 2, 3, 4, 5, 6]) {
      await answer(session.sessionId, p, false);
      sk = await service.act(7n, BigInt(session.sessionId), item(p), 'skip', { requestId: rid() });
    }
    expect(sk.session.progress).toMatchObject({ remaining: 4, stillPossible: false });
    let end: any;
    for (const p of [7, 8, 9, 10]) end = await answer(session.sessionId, p, true);
    expect(end.session).toMatchObject({ status: 'exited', endedReason: 'out_of_questions', targetCorrect: 5, progress: { correct: 4 }, shadow: { canClaim: false } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SESSION_NOT_COMPLETED' });
  });

  it('lessons of a unit: availability of each (Templates make up the 10; a status for the others)', async () => {
    const { service } = setup([]);
    byLesson.set(1, regulars(12));
    byLesson.set(2, [...regulars(9), memory(60), broken(61)]);
    byLesson.set(3, [...regulars(4), template(70)]);
    byLesson.set(4, [memory(80)]);
    byLesson.set(5, []);
    otherByLesson.set(5, [template(90)]);
    const r = await service.lessons(7n, 7);
    expect(r.exerciseCount).toBe(10);
    expect(r.lessons.map((l) => [l.id, l.availability, l.available, l.challengeExercises, l.fillTemplates, l.fillFrom])).toEqual([
      [1, 'AVAILABLE', true, 12, 0, null],
      [2, 'NOT_ENOUGH_EXERCISES', false, 9, 0, null],
      [3, 'AVAILABLE', true, 5, 1, 'challenge'],
      [4, 'CHALLENGE_EXERCISES_NOT_AVAILABLE', false, 0, 0, null],
      [5, 'AVAILABLE', true, 0, 1, 'lesson'],
    ]);
  });

  it('a repeated requestId gives the first response back, even after the run ended', async () => {
    const { service, answer, db } = setup(regulars());
    const { session } = await startRun(service, 7n, 42n, false);
    const id = 'bbbbbbbb-0000-4000-8000-000000000001';
    const first = await answer(session.sessionId, 1, true, id);
    const again = await answer(session.sessionId, 1, true, id);
    expect(again).toEqual(first);
    expect(db.events).toHaveLength(1);
  });

  it('Shadow once per lesson and day: claimed after completion, refused for the same run and for a later run of the lesson that day', async () => {
    const { service, answer, db, win } = setup(regulars());
    let { session } = await startRun(service, 7n, 42n, false);
    for (const p of [1, 2, 3, 4]) await answer(session.sessionId, p, true);
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SESSION_NOT_COMPLETED' });
    await answer(session.sessionId, 5, true);
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'shadow', shadow: { id: 301, name: 'Bolt' } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED' });
    ({ session } = await startRun(service, 7n, 42n, false));
    const done = await win(session.sessionId);
    expect(done.session).toMatchObject({ status: 'completed', shadow: { unlocked: false, lessonUnlocked: true, canClaim: false } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['lesson_today'], shadowAvailableAt: ['2026-12-16T18:30:00.000Z'] } });
    expect(db.accountShadows).toHaveLength(1);
  });

  it('every Shadow already unlocked: 50 XP instead (as Rails)', async () => {
    const { service, db, win } = setup(regulars());
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    const { session } = await startRun(service, 7n, 42n, false);
    await win(session.sessionId);
    // A Shield running at the claim: the 50 XP are a reward, never multiplied.
    db.shield = { id: 31n, shield_id: 2n, multiplier: 2 };
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'xp', xpAwarded: 50, totalXp: 100 }); // 5 x 10 XP + 50
    // Tracked: one XP history row for the 50 XP, with the session it came from.
    expect(db.events.at(-1)).toEqual({ key: 73n, xp: 50, metadata: { source: 'app_v2', source_type: 'PuzzleMixSession', source_id: Number(session.sessionId), base_xp: 50 } });
    expect(db.events.reduce((s: number, e: any) => s + e.xp, 0)).toBe(db.totalXp);
  });

  it('the 50 XP instead of a Shadow are fixed: an event row edited elsewhere (0 here) changes nothing', async () => {
    const { service, db, win } = setup(regulars());
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    db.fallbackEventXp = 0;
    const { session } = await startRun(service, 7n, 42n, false);
    await win(session.sessionId);
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'xp', xpAwarded: 50, totalXp: 100 });
    expect(db.events.at(-1)).toMatchObject({ key: 73n, xp: 50, metadata: { base_xp: 50 } });
  });

  it('every Shadow already unlocked and the XP event missing (db change 023 not applied): nothing is credited', async () => {
    const { service, db, win } = setup(regulars());
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    const { session } = await startRun(service, 7n, 42n, false);
    await win(session.sessionId);
    const before = { xp: db.totalXp, events: db.events.length };
    db.noFallbackEvent = true;
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'NEEDS_DB_CHANGE' });
    expect({ xp: db.totalXp, events: db.events.length }).toEqual(before);
  });

  it('Template questions are graded against the values of the run; Regular ones as saved', async () => {
    const { service, answer, db } = setup(Array.from({ length: 10 }, (_, i) => template(i + 1)));
    const { session, exercises: questions } = await startRun(service, 7n, 42n, false);
    expect(questions[0].template).toBe(true);
    expect((questions[0].content as any).question).toMatch(/^\d+ \+ \d+ = \?$/);
    expect(JSON.stringify(questions)).not.toMatch(/\{\{/);
    const r = await answer(session.sessionId, 1, true);
    expect(r.result).toBe('correct');
    expect(db.attempts[0].snapshot.attributes.question).toMatch(/^\d+ \+ \d+ = \?$/);
  });

  it('exit keeps the XP and ends the run; a second exit is refused', async () => {
    const { service, answer } = setup(regulars());
    const { session } = await startRun(service, 7n, 42n, false);
    await answer(session.sessionId, 1, true);
    expect(await service.exit(7n, BigInt(session.sessionId))).toMatchObject({ status: 'exited', endedReason: 'exited', xpEarned: 10 });
    await expect(service.exit(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('an exercise not in the run is not found; an exercise of an ended run answers SESSION_CLOSED', async () => {
    const { service, answer, rid } = setup(regulars());
    const first = await startRun(service, 7n, 42n, false);
    await service.exit(7n, BigInt(first.session.sessionId));
    const { session } = await startRun(service, 7n, 43n, false);
    await expect(service.act(7n, BigInt(session.sessionId), 99999, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.act(7n, BigInt(first.session.sessionId), first.exercises[0].exerciseId, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect((await answer(session.sessionId, 1, true)).result).toBe('correct');
  });

  it('another user cannot see or play the run', async () => {
    const { service } = setup(regulars());
    const { session } = await startRun(service, 7n, 42n, false);
    await expect(service.view(8n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('several lessons in one run (service, fake database)', () => {
  /** Lessons 41 to 45, 12 Regular exercises each (lesson 41: 4101, 4102...). */
  const mix = () => {
    const t = setup([]);
    for (const l of [41, 42, 43, 44, 45, 46]) byLesson.set(l, regulars(12, l * 100 + 1));
    const start = async (ids: number[], restart = false) => {
      const r = await t.service.startMix(7n, ids.map(BigInt), restart);
      if (!r.session) throw new Error(`not started: ${r.availability.availability}`);
      return r as typeof r & { session: NonNullable<typeof r.session> };
    };
    const claim = (sessionId: number) => t.service.claimShadow(7n, BigInt(sessionId)) as Promise<any>;
    /** Plays a selection to 5 correct answers (the latest run). */
    const play = async (ids: number[]) => {
      const { session } = await start(ids);
      return (await t.win(session.sessionId)).session;
    };
    t.db.shadows = Array.from({ length: 20 }, (_, i) => ({ id: BigInt(301 + i), name: `S${i}`, tagline: 't', content: 'c', shadow_category_id: 9n, category_name: 'Speed' }));
    return { ...t, start, claim, play };
  };

  it('splits the 10 questions equally, says the lesson of each, and gives the result per lesson', async () => {
    const { start, answer, db } = mix();
    const r = await start([43, 41, 42]);
    expect(r.session).toMatchObject({ lessonId: 41, lessonIds: [41, 42, 43], targetCorrect: 5, progress: { total: 10 }, resumed: false });
    expect(r.session.lessons.map((l) => [l.lessonId, l.planned, l.answered, l.correct])).toEqual([[41, 4, 0, 0], [42, 3, 0, 0], [43, 3, 0, 0]]);
    expect(r.availability.lessons.map((l) => [l.lessonId, l.planned, l.challengeExercises])).toEqual([[41, 4, 12], [42, 3, 12], [43, 3, 12]]);
    for (const e of r.exercises) expect(Math.floor(e.exerciseId / 100)).toBe(e.lessonId);
    // Turns: the first 3 questions are of 3 different lessons.
    expect(new Set(r.exercises.slice(0, 3).map((e) => e.lessonId)).size).toBe(3);
    const a = await answer(r.session.sessionId, 1, true);
    const asked = r.exercises[0].lessonId;
    expect(a.session.lessons.find((l: any) => l.lessonId === asked)).toMatchObject({ answered: 1, correct: 1 });
    // The XP event and the Rails attempt say the lesson of the question, not the first one of the run.
    await answer(r.session.sessionId, 2, true);
    await answer(r.session.sessionId, 3, true);
    expect(db.events.map((e) => e.metadata.lesson_id)).toEqual(r.exercises.slice(0, 3).map((e) => e.lessonId));
    expect(db.attempts.map((x) => x.snapshot.attributes.lesson_id)).toEqual(r.exercises.slice(0, 3).map((e) => e.lessonId));
  });

  it('refuses no lesson, more than 5, other units, unknown lessons and lessons of another country; the same id twice counts once', async () => {
    const { service, start, db } = mix();
    await expect(service.startMix(7n, [], false)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(service.startMix(7n, [41n, 42n, 43n, 44n, 45n, 46n], false)).rejects.toMatchObject({ code: 'VALIDATION_FAILED', errors: { lessonIds: ['Choose at most 5 lessons'] } });
    unitOf.set(42, 8);
    await expect(service.startMix(7n, [41n, 42n], false)).rejects.toMatchObject({ code: 'VALIDATION_FAILED', errors: { lessonIds: ['Choose lessons of the same unit'] } });
    await expect(service.startMix(7n, [41n, 999n], false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.startMix(7n, [41n, 998n], false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(db.sessions).toHaveLength(0);
    expect((await start([41, 41, 41, 43, 43, 41])).session.lessonIds).toEqual([41, 43]);
    expect((await start([41, 43, 44, 45, 46])).session.lessons.map((l) => l.planned)).toEqual([2, 2, 2, 2, 2]);
  });

  it('a lesson with nothing to ask is left out: the app is told, and a Shadow does not use it up', async () => {
    const { start, win, claim, db } = mix();
    byLesson.set(41, [memory(1)]);
    const r = await start([41, 42, 43]);
    expect(r.session).toMatchObject({ lessonId: 42, lessonIds: [41, 42, 43] });
    expect(r.session.lessons.map((l) => l.planned)).toEqual([0, 5, 5]);
    await win(r.session.sessionId);
    expect(await claim(r.session.sessionId)).toMatchObject({ reward: 'shadow' });
    expect(db.lessons.map((l) => [Number(l.lesson_id), l.shadow_day])).toEqual([[41, null], [42, '2026-12-16'], [43, '2026-12-16']]);
  });

  it('two lessons that cannot run alone can run together; too few together: a status, nothing started', async () => {
    const { start, service, db } = mix();
    byLesson.set(41, regulars(4, 4101));
    byLesson.set(42, regulars(6, 4201));
    expect((await start([41, 42])).session.lessons.map((l) => l.planned)).toEqual([4, 6]);
    byLesson.set(43, regulars(3, 4301));
    const r = await service.startMix(7n, [41n, 43n], false);
    expect(r).toMatchObject({ session: null, exercises: [], availability: { availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 7, lessons: [{ lessonId: 41, planned: 0 }, { lessonId: 43, planned: 0 }] } });
    expect(db.sessions).toHaveLength(1);
  });

  it('one open run per selection: any order resumes it; other selections stay open; restart ends only its own', async () => {
    const { start, db } = mix();
    const one = await start([41]);
    const two = await start([41, 42]);
    const again = await start([42, 41]);
    expect(again.session).toMatchObject({ sessionId: two.session.sessionId, resumed: true });
    expect(again.exercises.map((e) => e.exerciseId)).toEqual(two.exercises.map((e) => e.exerciseId));
    expect(again.availability).toMatchObject({ availability: 'AVAILABLE', challengeExercises: null, lessons: [{ lessonId: 41, planned: 5 }, { lessonId: 42, planned: 5 }] });
    const fresh = await start([41, 42], true);
    expect(fresh.session.sessionId).not.toBe(two.session.sessionId);
    expect(db.sessions.map((s) => [s.status, s.ended_reason])).toEqual([[0, null], [PUZZLE_STATUS.exited, 'restarted'], [0, null]]);
    expect((await start([41])).session).toMatchObject({ sessionId: one.session.sessionId, resumed: true });
  });

  it('an open Rails run of a selected lesson is ended (replaced)', async () => {
    const { start, db } = mix();
    db.sessions.push({ id: 90n, account_id: 7n, lesson_id: 42n, status: 0, flow_version: null, shadow_unlocked: false, started_at: new Date(), completed_at: null });
    await start([41, 42]);
    expect(db.sessions[0]).toMatchObject({ status: PUZZLE_STATUS.exited, ended_reason: 'replaced' });
  });

  it('the list: lessons that can be picked, used today, and every open run', async () => {
    const { service, start, play, claim } = mix();
    byLesson.set(44, regulars(4, 4401));
    byLesson.set(45, [memory(1)]);
    const done = await play([41]);
    await claim(done.sessionId);
    const a = await start([42]);
    const b = await start([42, 43]);
    const r = await service.lessons(7n, 7);
    expect(r).toMatchObject({ maxLessons: 5, activeSessions: [{ sessionId: b.session.sessionId, lessonIds: [42, 43] }, { sessionId: a.session.sessionId, lessonIds: [42] }] });
    expect(r.lessons.map((l) => [l.id, l.available, l.selectable, l.shadowUsedToday, l.shadowAvailableAt, l.activeSessionId])).toEqual([
      [41, true, true, true, '2026-12-16T18:30:00.000Z', null],
      [42, true, true, false, null, a.session.sessionId],
      [43, true, true, false, null, null],
      [44, false, true, false, null, null],
      [45, false, false, false, null, null],
      [46, true, true, false, null, null],
    ]);
  });

  it('the daily Shadow, as the plan\'s example: used lessons, an unused one, 4 correct, the next day, past midnight', async () => {
    const { play, claim, start, answer, service, rid, item, db } = mix();
    db.now = new Date('2026-12-14T10:30:00Z'); // Monday 16:00 in India
    expect(await claim((await play([41, 42])).sessionId)).toMatchObject({ reward: 'shadow' });
    const second = await play([41]);
    expect(second.shadow).toEqual({
      earned: true, unlocked: false, canClaim: false, lessonUnlocked: true, blockedReason: 'lesson_today', lessonsUsedToday: [41], availableAt: '2026-12-14T18:30:00.000Z',
    });
    await expect(claim(second.sessionId)).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED' });
    const third = await play([42, 43]);
    expect(third.shadow).toMatchObject({ canClaim: true, lessonsUsedToday: [42], blockedReason: null, availableAt: null });
    expect(await claim(third.sessionId)).toMatchObject({ reward: 'shadow' });
    expect(db.lessons.filter((l) => l.shadow_day).map((l) => [Number(l.session_id), Number(l.lesson_id)])).toEqual([[100, 41], [100, 42], [102, 43]]);
    // 4 correct only: not completed, nothing to claim and nothing used.
    const four = (await start([44])).session;
    for (const p of [1, 2, 3, 4]) await answer(four.sessionId, p, true);
    let last: any;
    for (const p of [5, 6, 7, 8, 9, 10]) {
      await answer(four.sessionId, p, false);
      last = await service.act(7n, BigInt(four.sessionId), item(p), 'skip', { requestId: rid() });
    }
    expect(last.session).toMatchObject({ endedReason: 'out_of_questions', shadow: { canClaim: false, blockedReason: null } });
    await expect(claim(four.sessionId)).rejects.toMatchObject({ code: 'SESSION_NOT_COMPLETED' });
    // Tuesday: 1.1 again, and the next Shadow, not the same one.
    db.now = new Date('2026-12-15T06:00:00Z');
    expect(await claim((await play([41])).sessionId)).toMatchObject({ reward: 'shadow', shadow: { id: 303 } });
    // Started Tuesday 23:50, completed Wednesday 00:10: Wednesday's.
    db.now = new Date('2026-12-15T18:20:00Z');
    const night = (await start([44])).session;
    db.now = new Date('2026-12-15T18:40:00Z');
    for (const p of [1, 2, 3, 4, 5]) await answer(night.sessionId, p, true);
    await claim(night.sessionId);
    expect(db.lessons.filter((l) => l.shadow_day).at(-1)).toMatchObject({ lesson_id: 44n, shadow_day: '2026-12-16' });
  });

  it('an unused lesson needs a correct answer: skipping its questions earns nothing', async () => {
    const { play, claim, start, answer, service, rid, item, db } = mix();
    await claim((await play([41])).sessionId);
    const r = await start([41, 42]);
    let last: any;
    for (const e of r.exercises) {
      last = await answer(r.session.sessionId, e.position, e.lessonId === 41);
      if (e.lessonId === 42) last = await service.act(7n, BigInt(r.session.sessionId), item(e.position), 'skip', { requestId: rid() });
      if (last.session.status === 'completed') break;
    }
    expect(last.session).toMatchObject({ status: 'completed', shadow: { canClaim: false, blockedReason: 'no_correct_answer', lessonsUsedToday: [41] } });
    await expect(claim(r.session.sessionId)).rejects.toMatchObject({ code: 'SHADOW_NOT_EARNED', errors: { reason: ['no_correct_answer'] } });
    expect(db.accountShadows).toHaveLength(1);
  });

  it('late claims count for the day the run was completed: one Shadow of that day, and today\'s stays', async () => {
    const { play, claim, db } = mix();
    db.now = new Date('2026-12-14T10:00:00Z');
    const a = await play([41]);
    const b = await play([41]); // a second completed run the same day, neither claimed
    const c = await play([41, 42]);
    db.now = new Date('2026-12-15T10:00:00Z');
    await claim(a.sessionId);
    await expect(claim(b.sessionId)).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['lesson_today'] } });
    expect(await claim(c.sessionId)).toMatchObject({ reward: 'shadow' }); // 1.2 was still unused on Monday
    expect(await claim((await play([41])).sessionId)).toMatchObject({ reward: 'shadow' });
    expect(db.lessons.filter((l) => l.shadow_day).map((l) => [Number(l.lesson_id), l.shadow_day])).toEqual([[41, '2026-12-14'], [42, '2026-12-14'], [41, '2026-12-15']]);
  });

  it('a Shadow given by a run without rows in the new table (the code before 017) uses its lesson up that day', async () => {
    const { play, db } = mix();
    db.sessions.push({ id: 90n, account_id: 7n, lesson_id: 41n, status: 1, flow_version: 2, shadow_unlocked: true, completed_at: new Date('2026-12-16T08:00:00Z') });
    expect((await play([41])).shadow).toMatchObject({ canClaim: false, blockedReason: 'lesson_today' });
    db.now = new Date('2026-12-17T08:00:00Z');
    expect((await play([41])).shadow).toMatchObject({ canClaim: true });
  });

  it('an open run made before 017 is resumed and played as its one lesson', async () => {
    const { start, db, win, claim } = mix();
    const { session } = await start([41]);
    db.lessons.length = 0;
    db.sessions[0].lesson_set = null;
    db.items.forEach((i) => (i.lesson_id = null));
    const again = await start([41]);
    expect(again.session).toMatchObject({ sessionId: session.sessionId, resumed: true, lessonIds: [41], lessons: [{ lessonId: 41, planned: 10 }] });
    expect(again.exercises.every((e) => e.lessonId === 41)).toBe(true);
    await win(session.sessionId);
    expect(await claim(session.sessionId)).toMatchObject({ reward: 'shadow' });
    expect(db.lessons).toMatchObject([{ lesson_id: 41n, position: 1, planned_questions: 10, shadow_day: '2026-12-16' }]);
  });

  it('every Shadow unlocked: 50 XP once a day, whatever the lesson; again the next day', async () => {
    const { play, claim, db } = mix();
    db.shadows = [];
    expect(await claim((await play([41])).sessionId)).toMatchObject({ reward: 'xp', xpAwarded: 50 });
    const other = await play([42]);
    expect(other.shadow).toMatchObject({ canClaim: false, blockedReason: 'daily_xp', lessonUnlocked: false, availableAt: '2026-12-16T18:30:00.000Z' });
    const xp = db.totalXp;
    await expect(claim(other.sessionId)).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['daily_xp'] } });
    expect(db.totalXp).toBe(xp);
    db.now = new Date('2026-12-17T09:00:00Z');
    expect(await claim((await play([42])).sessionId)).toMatchObject({ reward: 'xp' });
  });
});
