import { Prisma } from '@prisma/client';
import { planQuestions, rngOf, usableExercises } from '../common/question-plan';
import { ExerciseContent } from '../lesson/exercise-content';
import { OptionKeys } from '../lesson/option-keys';
import { ShadowRewardService } from '../rewards/shadow-reward.service';
import { XpService } from '../xp/xp.service';
import { ARENA_ATTEMPT_STATUS, ARENA_STATUS } from './training-arena.rules';
import { TrainingArenaService } from './training-arena.service';

const SECRET = 'test-secret-test-secret-test-secret-1234';
/** Starts (or resumes) a run that must start: the unit is available. */
const startRun = async (service: TrainingArenaService, accountId: bigint, unitId: bigint, restart: boolean) => {
  const r = await service.start(accountId, unitId, restart);
  if (!r.session) throw new Error(`not started: ${r.availability.availability}`);
  return r as typeof r & { session: NonNullable<typeof r.session> };
};
/** Exercises per lesson id, and lesson ids per unit id (unit 7: lessons 41 and 42 by default). */
const byLesson = new Map<number, ExerciseContent[]>();
const byUnit = new Map<number, number[]>();
/** Exercises without the Challenge tick per lesson id (only their Templates are used, when the unit has no Challenge Template). */
const otherByLesson = new Map<number, ExerciseContent[]>();
let lessonCategories: number[] | undefined;
jest.mock('../lesson/exercise-content', () => {
  const real = jest.requireActual('../lesson/exercise-content');
  return {
    ...real,
    loadLessonContent: jest.fn(async (_db: unknown, lessonId: bigint, _lang: unknown, categories: number[]) => {
      const challenge = categories.includes(1);
      if (challenge) lessonCategories = categories;
      const exercises = (challenge ? byLesson : otherByLesson).get(Number(lessonId)) ?? [];
      return { lesson: { id: Number(lessonId), name: 'L', unitId: 7, countryId: 1, gradeId: 3 }, microLessons: [], exercises };
    }),
  };
});

let nextId = 1;
const choice = (exerciseId: number, microLessonId: number, correct: string, wrong: string[]): ExerciseContent =>
  ({
    format: 1, exerciseId, questionId: exerciseId * 10, microLessonId, name: `E${exerciseId}`, questionType: 2, questionbankType: 'regular',
    question: `Q${exerciseId}`, questionBody: null, hint: 'H', solution: 'S', images: [],
    groups: [{ key: 'g1', shapeType: null, options: [correct, ...wrong].map((t, i) => ({ key: `g1o${i + 1}`, optionId: nextId++, text: t, isCorrect: i === 0, sequenceNumber: null })) }],
  }) as ExerciseContent;
/** A Regular exercise of micro lesson `ml` (micro lessons 41x belong to lesson 41, 42x to lesson 42). */
const regular = (id: number, ml = 410) => choice(id, ml, 'yes', ['no']);
const template = (id: number, ml = 410): ExerciseContent =>
  ({
    ...choice(id, ml, '{{c}}', ['{{c + 1}}']),
    questionbankType: 'template',
    question: '{{a}} + {{b}} = ?',
    variables: [{ name: 'a', min: 1, max: 30 }, { name: 'b', min: 1, max: 30 }, { name: 'c', formula: 'a + b' }],
  }) as ExerciseContent;
const memory = (id: number, ml = 410) => ({ ...regular(id, ml), questionType: 9 }) as ExerciseContent;
const broken = (id: number, ml = 410) =>
  ({ ...template(id, ml), variables: [{ name: 'a', min: 1, max: 2 }, { name: 'b', min: 1, max: 2 }, { name: 'c', formula: 'a + b', min: 100 }] }) as ExerciseContent;
const regulars = (n: number, from: number, ml: number) => Array.from({ length: n }, (_, i) => regular(from + i, ml));

/** Unit 7 with two lessons: 41 (8 exercises, micro lessons 410 and 411) and 42 (`second` exercises): 16 by default. */
const twoLessons = (second = 8) => {
  byLesson.set(41, [...regulars(4, 1, 410), ...regulars(4, 5, 411)]);
  byLesson.set(42, regulars(second, 101, 420));
};

/** A fake database answering the SQL of the service, XP and Shadow services included. */
class FakeDb {
  /** The student's running Shield, if any (what XpService reads). */
  shield: { id: bigint; shield_id: bigint; multiplier: number } | null = null;
  sessions: any[] = [];
  items: any[] = [];
  attempts: any[] = [];
  events: any[] = [];
  accountShadows: any[] = [];
  shadows = [{ id: 301n, name: 'Bolt', tagline: 't', content: 'c', shadow_category_id: 9n, category_name: 'Speed' }];
  versions = new Map<string, ExerciseContent>();
  totalXp = 0;
  /** The server clock as the database reports it: seconds since a run's time mark (5 per call keeps 15 questions within 5 minutes). */
  gap = 5;
  /** A run as the service reads it: its clock and its joining XP (from its XP event, as the SQL computes it). */
  read = (s: any) => ({
    ...s,
    gap_seconds: this.gap,
    entry_xp: this.events.filter((e) => e.key === 'training_competition_joined' && e.metadata.source_id === Number(s.id)).reduce((n, e) => n + (e.metadata.base_xp ?? e.xp), 0),
  });
  /** training_competition_joined events already given today (before the ones of this test). */
  entryToday = 0;
  eventKeys: Record<string, { id: bigint; xp: number }> = {
    training_competition_joined: { id: 15n, xp: 20 },
    competition_question_correct_first_attempt: { id: 28n, xp: 10 },
    competition_question_correct_after_retry: { id: 29n, xp: 5 },
    shadow_fallback_xp: { id: 30n, xp: 50 },
  };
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
    const training = (s: any) => s.arena_type === 0 && s.campaign_id == null;
    if (t.includes('pg_advisory_xact_lock')) return 1;
    // Subject tier after a session ends (common/subject-tier, covered by the e2e tests): savepoint, then the session's owner.
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) subject_tier$/.test(t)) return (t.startsWith('SAVEPOINT') && this.tierChecks++, 1);
    // The streak and daily goal check after a completed session (streak/streak.service.ts; the e2e tests cover it).
    if (/^(SAVEPOINT|RELEASE SAVEPOINT|ROLLBACK TO SAVEPOINT) streak_rewards$/.test(t)) return 1;
    if (t.includes('pg_advisory_xact_lock') && t.includes('streak')) return 1;
    if (t.startsWith('SELECT daily_goal, streak_goal FROM bx_block_profile_profiles')) return [];
    if (t.startsWith('SELECT table_name AS name FROM information_schema.tables')) return [];
    if (t.startsWith('SELECT COUNT(DISTINCT lesson_id)::int AS n FROM lesson_sessions')) return [{ n: 0 }];
    if (t.startsWith('SELECT account_id, status FROM arena_sessions WHERE id =')) return [];
    if (t.startsWith('SELECT country_id FROM bx_block_profile_profiles')) return [{ country_id: 1n }];
    if (t.startsWith('SELECT m.id, m.name FROM bx_block_profile_mains')) return v[0] === 5 ? [{ id: 5n, name: 'Main' }] : [];
    if (t.startsWith('SELECT u.id, u.name, u.position')) return [...byUnit.keys()].map((id) => ({ id: BigInt(id), name: `U${id}`, position: id, shadow_unlocked: false, completed_runs: 0 }));
    if (t.startsWith('SELECT u.id FROM bx_block_profile_units')) return v[0] === 999n ? [] : [{ id: v[0] }];
    if (t.startsWith('SELECT id FROM bx_block_profile_lessons WHERE unit_id')) return (byUnit.get(Number(v[0])) ?? [41, 42]).map((id) => ({ id: BigInt(id) }));
    if (t.startsWith('SELECT app_language_id FROM accounts')) return [{ app_language_id: 1n }];
    if (t.startsWith('SELECT id, unit_id FROM arena_sessions')) return this.sessions.filter((s) => training(s) && s.status === 0 && s.flow_version === 2);
    if (t.startsWith('SELECT id FROM arena_sessions WHERE account_id')) return this.sessions.filter((s) => s.account_id === v[0] && training(s) && s.flow_version === 2).reverse().slice(0, 1);
    if (t.startsWith('SELECT id, account_id, unit_id, status') && t.includes('WHERE account_id = $2 AND unit_id = $3 AND arena_type')) {
      return this.sessions.filter((s) => s.account_id === v[1] && s.unit_id === v[2] && training(s) && s.status === v[4]).reverse().map(this.read);
    }
    if (t.startsWith('SELECT id, account_id, unit_id, status') && t.includes('WHERE id = $2 AND account_id = $3')) {
      return this.sessions.filter((s) => s.id === v[1] && s.account_id === v[2] && training(s)).map(this.read);
    }
    if (t.startsWith('UPDATE arena_sessions SET status')) {
      // "... WHERE id = $n AND status = $m" (ends only a run still started) or "... WHERE id = $n".
      const guarded = /AND status = \$\d+$/.test(t);
      const s = session(v[v.length - (guarded ? 2 : 1)]);
      if (guarded && s.status !== v[v.length - 1]) return 0;
      const reason = t.match(/ended_reason = '(\w+)'/)?.[1] ?? v[1];
      Object.assign(s, { status: v[0], ended_reason: reason, completed_at: new Date(), paused_at: null });
      return 1;
    }
    if (t.startsWith('UPDATE arena_sessions SET paused_at = NULL')) return ((session(v[0]).paused_at = null), 1);
    if (t.startsWith('UPDATE arena_sessions SET paused_at')) return ((session(v[0]).paused_at = new Date()), 1);
    if (t.startsWith('UPDATE arena_session_items SET time_spent_seconds = time_spent_seconds +')) {
      const open = this.items.filter((i) => i.arena_session_id === v[1] && !['correct', 'solution', 'skipped'].includes(i.state)).sort((a, b) => a.position - b.position)[0];
      if (open) open.time_spent_seconds += v[0];
      return open ? 1 : 0;
    }
    if (t.startsWith('UPDATE arena_session_items SET time_spent_seconds = $1')) {
      const i = this.items.find((x) => x.id === v[3]);
      return (Object.assign(i, { time_spent_seconds: v[0], last_request_id: v[1], last_response: JSON.parse(v[2]) }), 1);
    }
    if (t.startsWith('UPDATE arena_sessions SET last_activity_at')) return 1;
    if (t.startsWith('UPDATE arena_sessions SET total_questions')) return ((session(v[0]).total_questions += 1), 1);
    if (t.startsWith('UPDATE arena_sessions SET shadow_unlocked')) return ((session(v[0]).shadow_unlocked = true), 1);
    if (t.includes('FROM accounts a LEFT JOIN LATERAL')) return [{ app_language_id: 1n, country_id: 1n }];
    if (t.startsWith('INSERT INTO arena_sessions')) {
      const s = { id: BigInt(this.sessions.length + 100), account_id: v[0], unit_id: v[1], arena_type: v[2], status: v[3], campaign_id: null, started_at: new Date(),
        completed_at: null, total_questions: 0, shadow_unlocked: false, flow_version: v[4], language_id: v[5], ended_reason: null, paused_at: null };
      this.sessions.push(s);
      return [{ id: s.id }];
    }
    if (t.startsWith('INSERT INTO arena_session_items')) {
      this.items.push({ id: BigInt(this.items.length + 1), arena_session_id: v[0], position: v[1], lesson_id: BigInt(v[2]), micro_lesson_id: BigInt(v[3]),
        exercise_id: BigInt(v[4]), content_version_id: v[5], seed: v[6], generated: v[7] ? JSON.parse(v[7]) : null, state: 'pending', attempts: 0, retry_count: 0,
        hint_used: false, step_progress: null, final_answer: null, final_correct: null, xp_awarded: 0, time_spent_seconds: 0, last_request_id: null, last_response: null });
      return 1;
    }
    if (t.includes('FROM arena_session_items WHERE arena_session_id = $1 AND exercise_id = $2')) {
      return this.items.filter((i) => i.arena_session_id === v[0] && Number(i.exercise_id) === Number(v[1])).map((i) => ({ ...i }));
    }
    if (t.includes('FROM arena_session_items WHERE arena_session_id = $1 ORDER BY position')) {
      return this.items.filter((i) => i.arena_session_id === v[0]).sort((a, b) => a.position - b.position).map((i) => ({ ...i }));
    }
    if (t.startsWith('UPDATE arena_session_items SET')) {
      const i = this.items.find((x) => x.id === v[v.length - 1]);
      const json = (x: unknown) => (x == null ? null : JSON.parse(x as string));
      Object.assign(i, { state: v[0], attempts: v[1], retry_count: v[2], hint_used: v[3], step_progress: json(v[4]), final_answer: json(v[5]), final_correct: v[6],
        xp_awarded: v[7], time_spent_seconds: v[10], last_request_id: v[13], last_response: json(v[14]) });
      return 1;
    }
    if (t.startsWith('SELECT sub_category_id FROM bx_block_profile_lessons')) return [{ sub_category_id: v[0] === 42n ? 13n : 12n }];
    if (t.startsWith('INSERT INTO arena_attempts')) {
      const a = { id: BigInt(this.attempts.length + 500), session_id: v[0], time: v[1], status: v[2], is_retry: v[3], retry_count: v[4], xp_earned: 0, snapshot: JSON.parse(v[5]) };
      this.attempts.push(a);
      return [{ id: a.id }];
    }
    if (t.startsWith('UPDATE arena_attempts SET xp_earned')) return ((this.attempts.find((a) => a.id === v[1]).xp_earned = v[0]), 1);
    if (t.startsWith('SELECT COUNT(*)::int AS n FROM bx_block_educational_gamification_accounts_event_points')) {
      return [{ n: this.entryToday + this.events.filter((e) => e.key === 'training_competition_joined').length }];
    }
    if (t.includes('FROM bx_block_educational_gamification_event_points WHERE key')) {
      const e = this.eventKeys[v[0]];
      return e ? [{ id: e.id, xp: e.xp, description: v[0] }] : [];
    }
    if (t.startsWith('SELECT total_xp FROM accounts')) return [{ total_xp: this.totalXp }];
    if (t.startsWith('SELECT id FROM accounts')) return [{ id: 7n }];
    if (t.includes('account_shields')) return this.shield ? [this.shield] : [];
    if (t.startsWith('INSERT INTO bx_block_educational_gamification_accounts_event_points')) {
      const key = Object.entries(this.eventKeys).find(([, e]) => e.id === v[1])![0];
      this.events.push({ key, xp: v[2], metadata: JSON.parse(v[4]) });
      return [{ id: BigInt(this.events.length + 900) }];
    }
    if (t.startsWith('UPDATE accounts SET')) return ((this.totalXp = Math.max(this.totalXp + v[0], 0)), 1);
    if (t.includes('shadow_unlocked = true AND id <>')) {
      return [{ found: this.sessions.some((s) => s.account_id === v[0] && s.unit_id === v[1] && training(s) && s.shadow_unlocked && s.id !== v[v.length - 1]) }];
    }
    if (t.startsWith('SELECT s.id, s.name, s.tagline')) return this.shadows.filter((s) => !this.accountShadows.some((a) => a.shadow_id === s.id));
    if (t.startsWith('INSERT INTO account_shadows')) return (this.accountShadows.push({ account_id: v[0], shadow_id: v[1] }), 1);
    if (t.startsWith('SELECT blob_id FROM active_storage_attachments')) return [];
    throw new Error(`unexpected SQL: ${t}`);
  }
}

const setup = () => {
  byLesson.clear();
  otherByLesson.clear();
  byUnit.clear();
  twoLessons();
  const db = new FakeDb();
  const versions = {
    idFor: async (_db: unknown, _k: string, id: number, _l: bigint, c: ExerciseContent) => (db.versions.set(String(id), c), BigInt(id)),
    get: async (_db: unknown, ids: bigint[]) => new Map(ids.map((i) => [String(i), db.versions.get(String(i))!])),
  };
  const storage = { urlsForBlobs: async () => new Map() };
  const service = new TrainingArenaService(
    db as any,
    versions as any,
    new XpService(),
    storage as any,
    new ShadowRewardService(db as any, storage as any, new XpService()),
    { app: { jwtSecret: SECRET } } as any,
  );
  let n = 0;
  const rid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const itemAt = (position: number) => db.items.find((x) => x.position === position && x.arena_session_id === db.sessions.at(-1).id)!;
  const contentAt = (position: number): ExerciseContent => itemAt(position).generated ?? db.versions.get(String(itemAt(position).exercise_id))!;
  const key = (position: number, right: boolean) => {
    const c = contentAt(position);
    return new OptionKeys(c, SECRET, itemAt(position).seed).pub(c.groups[0].options.find((o) => o.isCorrect === right)!.key);
  };
  /** The exercise id of the question at `position` in the latest run (what the app gets as `exerciseId`). */
  const item = (position: number) => Number(itemAt(position).exercise_id);
  const answer = (sessionId: number, position: number, right: boolean, requestId = rid()) =>
    service.act(7n, BigInt(sessionId), item(position), 'answer', { requestId, answer: { optionKeys: [key(position, right)] } }) as Promise<any>;
  const skip = async (sessionId: number, position: number) => {
    await answer(sessionId, position, false);
    return service.act(7n, BigInt(sessionId), item(position), 'skip', { requestId: rid() }) as Promise<any>;
  };
  /** Plays the 15 questions: the first `right` answered right first time, the others wrong then skipped. */
  const play = async (sessionId: number, right: number) => {
    let r: any;
    for (let p = 1; p <= 15; p++) r = p <= right ? await answer(sessionId, p, true) : await skip(sessionId, p);
    return r;
  };
  return { db, service, answer, skip, play, rid, item };
};

describe('the questions of a training run', () => {
  it('15 from all the unit\'s exercises, each once; memory cards and broken Templates are not usable', () => {
    const pool = [...regulars(18, 1, 410), regular(1, 410), memory(90), broken(91), template(92)];
    expect(usableExercises(pool)).toHaveLength(19);
    const plan = planQuestions(usableExercises(pool), rngOf(5), 15);
    expect(plan).toHaveLength(15);
    expect(new Set(plan.map((p) => p.content.exerciseId)).size).toBe(15);
  });
});

describe('Training Arena flow (service, fake database)', () => {
  it('an active Shield multiplies the joining and the answer XP credited; the session shows the base XP', async () => {
    const { service, db, answer } = setup();
    db.shield = { id: 31n, shield_id: 2n, multiplier: 2 };
    const before = db.totalXp;
    const { session } = await startRun(service, 7n, 7n, false);
    const r = await answer(session.sessionId, 1, true);
    expect(r).toMatchObject({ xpAwarded: 10, xpCredited: 20, session: { xp: { entry: 20, answers: 10, total: 30 } } });
    expect(db.events.map((e: any) => e.xp)).toEqual([40, 20]);
    expect(db.totalXp - before).toBe(60);
  });

  it('starts with 15 Challenge questions from all the unit\'s lessons, target 10, joining XP 20; resumes the same run', async () => {
    const { service, db } = setup();
    const a = await startRun(service, 7n, 7n, false);
    expect(lessonCategories).toEqual([1, 2]);
    expect(a.session).toMatchObject({ status: 'started', unitId: 7, targetCorrect: 10, progress: { total: 15 }, resumed: false, nextExerciseId: a.exercises[0].exerciseId, xp: { entry: 20, answers: 0, total: 20 } });
    expect(a.exercises).toHaveLength(15);
    expect(new Set(a.exercises.map((q) => q.exerciseId)).size).toBe(15);
    expect(new Set(a.exercises.map((q) => q.lessonId))).toEqual(new Set([41, 42]));
    for (const q of a.exercises) expect(q.lessonId).toBe(q.microLessonId >= 420 ? 42 : 41);
    expect(db.sessions[0]).toMatchObject({ arena_type: 0, campaign_id: null, unit_id: 7n, flow_version: 2, paused_at: null });
    expect(db.sessions[0]).not.toHaveProperty('target_correct');
    expect(db.events).toEqual([
      { key: 'training_competition_joined', xp: 20, metadata: { source_type: 'ArenaSession', source_id: 100, competition_type: 'training', unit_id: 7, source: 'app_v2' } },
    ]);
    const b = await startRun(service, 7n, 7n, false);
    expect(b.session).toMatchObject({ sessionId: a.session.sessionId, resumed: true });
    expect(db.sessions).toHaveLength(1);
    expect(db.events).toHaveLength(1);
  });

  it('a unit where no run can be made: a status, never an error; nothing started or ended, no XP', async () => {
    const { service, db } = setup();
    byUnit.set(8, [41, 42]);
    const other = await startRun(service, 7n, 8n, false); // a run of another unit in progress
    byLesson.set(42, [...regulars(6, 101, 420), memory(150, 420), broken(151, 420)]); // 8 + 6 usable = 14, no Template
    const r = await service.start(7n, 7n, false);
    expect(r).toEqual({
      availability: { unitId: 7, availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 14, fillTemplates: 0, fillFrom: null },
      session: null,
      exercises: [],
    });
    byLesson.set(41, [memory(160, 410)]);
    byLesson.set(42, []);
    expect((await service.start(7n, 7n, true)).availability).toMatchObject({ availability: 'CHALLENGE_EXERCISES_NOT_AVAILABLE', available: false });
    expect(db.sessions).toHaveLength(1);
    expect(db.sessions[0]).toMatchObject({ id: BigInt(other.session.sessionId), status: ARENA_STATUS.started });
    expect(db.events).toHaveLength(1); // only the other run's joining XP
    await expect(service.start(7n, 999n, false)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('fewer than 15 Challenge exercises in the unit: Templates make up the 15; with none, the unit\'s other Templates do', async () => {
    const { service } = setup();
    byLesson.set(42, [...regulars(3, 101, 420), template(130, 421)]); // 8 + 4
    const a = await startRun(service, 7n, 7n, false);
    expect(a.availability).toMatchObject({ availability: 'AVAILABLE', challengeExercises: 12, fillTemplates: 1, fillFrom: 'challenge' });
    expect(a.exercises).toHaveLength(15);
    expect(a.exercises.filter((q) => q.exerciseId === 130)).toHaveLength(4);
    for (const q of a.exercises.filter((x) => x.exerciseId === 130)) expect(q.lessonId).toBe(42);
    expect(new Set(a.exercises.filter((q) => q.exerciseId === 130).map((q) => (q.content as any).question)).size).toBe(4);

    byUnit.set(8, [41, 42]);
    byLesson.set(42, regulars(2, 101, 420)); // 8 + 2, no Challenge Template
    otherByLesson.set(41, [template(170, 411), regular(171, 411)]);
    const b = await startRun(service, 7n, 8n, false);
    expect(b.availability).toMatchObject({ challengeExercises: 10, fillTemplates: 1, fillFrom: 'lesson' });
    expect(b.exercises.filter((q) => q.exerciseId === 170)).toHaveLength(5);
    expect(b.exercises.some((q) => q.exerciseId === 171)).toBe(false);
  });

  it('more than 15: a random 15, each once; one Template only: 15 different questions of it, played by exerciseId in order', async () => {
    const { service, play } = setup();
    byLesson.set(42, regulars(20, 101, 420)); // 28 in all
    const a = await startRun(service, 7n, 7n, false);
    expect(new Set(a.exercises.map((q) => q.exerciseId)).size).toBe(15);
    byUnit.set(9, [61]);
    byLesson.set(61, [template(180, 610)]);
    const b = await startRun(service, 7n, 9n, false);
    expect(b.exercises.map((q) => q.exerciseId)).toEqual(Array(15).fill(180));
    expect(new Set(b.exercises.map((q) => (q.content as any).question)).size).toBe(15);
    const end = await play(b.session.sessionId, 10);
    expect(end.session).toMatchObject({ status: 'completed', progress: { correct: 10, skipped: 5 }, shadow: { earned: true, canClaim: true } });
  });

  it('frozen: a run in progress resumes with its own questions after the unit changes, even when it is no longer available', async () => {
    const { service, answer } = setup();
    const a = await startRun(service, 7n, 7n, false);
    await answer(a.session.sessionId, 1, true);
    byLesson.set(41, []);
    byLesson.set(42, []);
    const b = await startRun(service, 7n, 7n, false);
    expect(b.session).toMatchObject({ sessionId: a.session.sessionId, resumed: true, progress: { correct: 1 } });
    expect(b.exercises.map((q) => q.exerciseId)).toEqual(a.exercises.map((q) => q.exerciseId));
    const r = await service.start(7n, 7n, true);
    expect(r).toMatchObject({ availability: { availability: 'CHALLENGE_EXERCISES_NOT_AVAILABLE' }, session: null });
    expect((await startRun(service, 7n, 7n, false)).session).toMatchObject({ sessionId: a.session.sessionId, resumed: true });
  });

  it('joining XP twice a day at most (as Rails)', async () => {
    const { service, db } = setup();
    db.entryToday = 2;
    const { session } = await startRun(service, 7n, 7n, false);
    expect(session.xp.entry).toBe(0);
    expect(db.events).toHaveLength(0);
  });

  it('10 XP first try, 5 after a retry; Rails arena_attempts and competition XP; all 15 asked; each question counts once', async () => {
    const { service, db, answer, item, rid } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    const r1 = await answer(session.sessionId, 1, true);
    expect(r1).toMatchObject({ result: 'correct', xpAwarded: 10, session: { progress: { correct: 1 }, nextExerciseId: item(2) } });
    await expect(answer(session.sessionId, 1, true)).rejects.toMatchObject({ code: 'EXERCISE_CLOSED' });
    expect(await answer(session.sessionId, 2, false)).toMatchObject({ result: 'wrong', exercise: { state: 'retrying', retryCount: 1 } });
    await service.act(7n, BigInt(session.sessionId), item(2), 'hint', { requestId: rid() });
    expect(await answer(session.sessionId, 2, true)).toMatchObject({ result: 'correct', xpAwarded: 5, session: { progress: { correct: 2, correctAfterRetry: 1 } } });
    let r: any;
    for (let p = 3; p <= 10; p++) r = await answer(session.sessionId, p, true);
    // 10 correct: the run goes on to the 15th question.
    expect(r.session).toMatchObject({ status: 'started', progress: { correct: 10, remaining: 5 }, shadow: { earned: false, canClaim: false } });
    for (let p = 11; p <= 14; p++) await answer(session.sessionId, p, true);
    const last = await answer(session.sessionId, 15, true);
    expect(last.session).toMatchObject({
      status: 'completed', endedReason: 'completed', nextExerciseId: null, progress: { correct: 15, correctFirstTry: 14, correctAfterRetry: 1 },
      xp: { entry: 20, answers: 145, total: 165 }, timeSpentSeconds: 85, timeSpent: '1m 25s', shadow: { earned: true, canClaim: true },
    });
    expect(db.attempts).toHaveLength(15);
    expect(db.attempts.slice(0, 2).map((a) => [a.status, a.is_retry, a.retry_count, a.xp_earned])).toEqual([
      [ARENA_ATTEMPT_STATUS.attempted, false, 0, 10],
      [ARENA_ATTEMPT_STATUS.hint, true, 1, 5],
    ]);
    expect(db.attempts.every((a) => typeof a.time === 'number' && a.time <= 300)).toBe(true);
    const lessonOfAttempt = db.attempts.map((a) => [a.snapshot.attributes.lesson_id, a.snapshot.attributes.sub_category_id]);
    for (const [lesson, sub] of lessonOfAttempt) expect(sub).toBe(lesson === 42 ? 13 : 12);
    const answers = db.events.filter((e) => e.key !== 'training_competition_joined');
    expect(answers).toHaveLength(15);
    expect(answers.every((e) => e.metadata.competition_type === 'training' && e.metadata.source_type === 'ArenaSession' && e.metadata.source_id === session.sessionId)).toBe(true);
    expect(answers[1]).toMatchObject({ key: 'competition_question_correct_after_retry', metadata: { is_retry: true, attempt_id: 501, unit_id: 7, exercise_id: item(2), position: 2 } });
    expect(db.sessions[0]).toMatchObject({ status: ARENA_STATUS.completed, total_questions: 15 });
    expect(db.totalXp).toBe(165);
    await expect(answer(session.sessionId, 15, true)).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('fewer than 10 correct: completed (XP kept for the monthly rewards) but no Shadow', async () => {
    const { service, play, db } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    expect(db.tierChecks).toBe(0);
    const end = await play(session.sessionId, 9);
    // The run ended: the subject tier is updated once (Rails SessionTierUpdateWorker on finalize).
    expect(db.tierChecks).toBe(1);
    expect(end.session).toMatchObject({ status: 'completed', progress: { correct: 9, skipped: 6 }, xp: { answers: 90 }, shadow: { earned: false, canClaim: false } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_NOT_EARNED' });
  });

  it('Shadow once per unit: claimed with 10 correct, refused for the same run, a later run and after a Rails run of the unit', async () => {
    const { service, db, play, answer } = setup();
    let { session } = await startRun(service, 7n, 7n, false);
    await answer(session.sessionId, 1, true);
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SESSION_NOT_COMPLETED' });
    for (let p = 2; p <= 15; p++) await answer(session.sessionId, p, true);
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'shadow', shadow: { id: 301, name: 'Bolt' } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['session'] } });
    ({ session } = await startRun(service, 7n, 7n, false));
    const done = await play(session.sessionId, 12);
    expect(done.session).toMatchObject({ status: 'completed', shadow: { earned: true, unlocked: false, unitUnlocked: true, canClaim: false } });
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['unit'] } });
    expect(db.accountShadows).toHaveLength(1);

    // A Rails training run of unit 8 that already gave the Shadow blocks it too.
    byUnit.set(8, [41, 42]);
    db.sessions.unshift({ id: 50n, account_id: 7n, unit_id: 8n, arena_type: 0, campaign_id: null, status: 1, shadow_unlocked: true, flow_version: null });
    ({ session } = await startRun(service, 7n, 8n, false));
    const other = await play(session.sessionId, 10);
    expect(other.session.shadow).toMatchObject({ earned: true, unitUnlocked: true, canClaim: false });
  });

  it('every Shadow already unlocked: 50 XP instead (as Rails)', async () => {
    const { service, db, play } = setup();
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    const { session } = await startRun(service, 7n, 7n, false);
    await play(session.sessionId, 10);
    db.shield = { id: 31n, shield_id: 2n, multiplier: 2 };
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'xp', xpAwarded: 50, totalXp: 20 + 100 + 50 });
    // Tracked, never multiplied (a Shield running at the claim).
    expect(db.events.at(-1)).toEqual({ key: 'shadow_fallback_xp', xp: 50, metadata: { source: 'app_v2', source_type: 'ArenaSession', source_id: Number(session.sessionId), base_xp: 50 } });
    expect(db.events.reduce((s: number, e: any) => s + e.xp, 0)).toBe(db.totalXp);
  });

  it('questions in order; Hint, Solution and Skip only after a wrong answer; Solution and Skip give 0 XP and do not count', async () => {
    const { service, answer, rid, db, item } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    await expect(answer(session.sessionId, 2, true)).rejects.toMatchObject({ code: 'NOT_CURRENT_EXERCISE' });
    await expect(service.act(7n, BigInt(session.sessionId), item(1), 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'RETRY_REQUIRED' });
    await answer(session.sessionId, 1, false);
    const s = (await service.act(7n, BigInt(session.sessionId), item(1), 'solution', { requestId: rid() })) as any;
    expect(s).toMatchObject({ result: 'solution', xpAwarded: 0, solution: 'S', session: { progress: { correct: 0, solutionViewed: 1 } } });
    expect(db.attempts.map((a) => [a.status, a.is_retry])).toEqual([[ARENA_ATTEMPT_STATUS.solution, true]]);
  });

  it('one run in progress per unit: several units keep theirs, starting a unit again resumes it; restart; old Rails run of the unit replaced; campaigns untouched', async () => {
    const { service, db, answer } = setup();
    byUnit.set(7, [41, 42]);
    byUnit.set(8, [41, 42]);
    db.sessions.push({ id: 60n, account_id: 7n, unit_id: null, arena_type: 1, campaign_id: 3n, status: 0, flow_version: null });
    db.sessions.push({ id: 61n, account_id: 7n, unit_id: 8n, arena_type: 0, campaign_id: null, status: 0, flow_version: null });
    const a = await startRun(service, 7n, 7n, false);
    await answer(a.session.sessionId, 1, true);
    const b = await startRun(service, 7n, 8n, false);
    // Unit 7 is still in progress; unit 8's old Rails run was ended.
    expect(db.sessions.find((s) => s.id === BigInt(a.session.sessionId))).toMatchObject({ status: ARENA_STATUS.started });
    expect(db.sessions.find((s) => s.id === 61n)).toMatchObject({ status: ARENA_STATUS.exited, ended_reason: 'replaced' });
    const again = await startRun(service, 7n, 7n, false);
    expect(again.session).toMatchObject({ sessionId: a.session.sessionId, resumed: true, progress: { correct: 1 }, nextExerciseId: again.exercises[1].exerciseId });
    expect((await startRun(service, 7n, 8n, false)).session).toMatchObject({ sessionId: b.session.sessionId, resumed: true });
    const units = await service.units(7n, 5);
    expect(units.units.map((u) => [u.id, u.activeSessionId])).toEqual([
      [7, a.session.sessionId],
      [8, b.session.sessionId],
    ]);
    const c = await startRun(service, 7n, 8n, true);
    expect(db.sessions.find((s) => s.id === BigInt(b.session.sessionId))).toMatchObject({ status: ARENA_STATUS.exited, ended_reason: 'restarted' });
    expect(c.session.sessionId).not.toBe(b.session.sessionId);
    expect(db.sessions.find((s) => s.id === BigInt(a.session.sessionId))).toMatchObject({ status: ARENA_STATUS.started });
    expect(db.sessions.find((s) => s.id === 60n)).toMatchObject({ status: 0 });
    expect(c.session.xp.entry).toBe(0); // third run of the day
    expect(db.sessions.filter((s) => s.flow_version === 2)).toHaveLength(3);
  });

  it('time: the server counts it (seconds from the app ignored), 300 at most per stretch; remainingSeconds of the 5 minutes', async () => {
    const { service, db, item, rid } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    expect(session).toMatchObject({ timeLimitSeconds: 300, remainingSeconds: 295, paused: false }); // 5 s open since the start
    const c = db.versions.get(String(item(1)))!;
    const keyOf = (right: boolean) => new OptionKeys(c, SECRET, db.items[0].seed).pub(c.groups[0].options.find((o) => o.isCorrect === right)!.key);
    db.gap = 100;
    await service.act(7n, BigInt(session.sessionId), item(1), 'answer', { requestId: rid(), answer: { optionKeys: [keyOf(false)] }, timeSpentSeconds: 9999 });
    const r: any = await service.act(7n, BigInt(session.sessionId), item(1), 'answer', { requestId: rid(), answer: { optionKeys: [keyOf(true)] }, timeSpentSeconds: 1 });
    expect(db.items[0].time_spent_seconds).toBe(200);
    expect(r.session).toMatchObject({ timeSpentSeconds: 200, remainingSeconds: 100, status: 'started' });
    expect(db.attempts[0].time).toBe(200);
  });

  it('pause keeps the time left; paused runs refuse actions; resume counts no paused time and 60 s at most of a lost pause; used up: time_up, timeout, never resumed', async () => {
    const { service, db, item, rid, answer } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    db.gap = 200;
    await answer(session.sessionId, 1, true);
    db.gap = 30;
    const p: any = await service.pause(7n, BigInt(session.sessionId));
    expect(p).toMatchObject({ status: 'started', paused: true, timeSpentSeconds: 230, remainingSeconds: 70 });
    await expect(answer(session.sessionId, 2, true)).rejects.toMatchObject({ code: 'SESSION_PAUSED' });
    db.gap = 99999;
    expect(await service.pause(7n, BigInt(session.sessionId))).toMatchObject({ paused: true, remainingSeconds: 70 });
    // Resumed after a day: the time away is not counted, 70 seconds are left.
    const back = await startRun(service, 7n, 7n, false);
    expect(back.session).toMatchObject({ sessionId: session.sessionId, resumed: true, paused: false, timeSpentSeconds: 230 });
    // Left active without a pause call (app killed), then opened again: 60 s of the gap at most is counted.
    const again = await startRun(service, 7n, 7n, false);
    expect(again.session).toMatchObject({ sessionId: session.sessionId, resumed: true, timeSpentSeconds: 290 });
    // 80 seconds on question 2: the 10 left run out before the answer, which is not taken.
    db.gap = 80;
    const requestId = rid();
    const up: any = await answer(session.sessionId, 2, true, requestId);
    expect(up).toMatchObject({ result: 'time_up', xpAwarded: 0, session: { status: 'timeout', endedReason: 'time_limit', remainingSeconds: 0, timeSpentSeconds: 300 } });
    expect(up.exercise.state).toBe('pending');
    expect(db.attempts).toHaveLength(1);
    expect(db.sessions[0]).toMatchObject({ status: ARENA_STATUS.timeout, ended_reason: 'time_limit' });
    expect((await answer(session.sessionId, 2, true, requestId)).result).toBe('time_up'); // the same response again
    await expect(answer(session.sessionId, 2, true)).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    // A timed-out run is never resumed: starting the unit again begins a new run.
    db.gap = 5;
    const next = await startRun(service, 7n, 7n, false);
    expect(next.session).toMatchObject({ resumed: false, status: 'started', remainingSeconds: 295 });
    expect(next.session.sessionId).not.toBe(session.sessionId);
    void item;
  });

  it('a pause or exit whose stretch uses up the 5 minutes ends the run as timeout', async () => {
    const { service, db, answer } = setup();
    const a = await startRun(service, 7n, 7n, false);
    db.gap = 250;
    await answer(a.session.sessionId, 1, true);
    db.gap = 200; // capped stretch (300 max) > 50 left
    expect(await service.pause(7n, BigInt(a.session.sessionId))).toMatchObject({ status: 'timeout', endedReason: 'time_limit', timeSpentSeconds: 300 });
    db.gap = 5;
    const b = await startRun(service, 7n, 7n, false);
    db.gap = 299;
    await answer(b.session.sessionId, 1, true);
    db.gap = 10;
    expect(await service.exit(7n, BigInt(b.session.sessionId))).toMatchObject({ status: 'timeout', endedReason: 'time_limit' });
  });

  it('units of a main: availability of each across its lessons (Templates make up the 15; a status for the others)', async () => {
    const { service } = setup();
    byLesson.set(51, regulars(9, 201, 510));
    byLesson.set(52, [...regulars(5, 301, 520), memory(390, 520)]);
    byLesson.set(53, [template(400, 530)]);
    byLesson.set(54, [memory(410, 540)]);
    otherByLesson.set(55, [template(420, 550)]);
    byUnit.set(7, [41, 42]); // 16
    byUnit.set(8, [51, 52]); // 14, no Template
    byUnit.set(9, [51, 53]); // 9 + a Template
    byUnit.set(10, [54]); // nothing
    byUnit.set(11, [55]); // a Template without the Challenge tick
    const r = await service.units(7n, 5);
    expect(r).toMatchObject({ main: { id: 5, name: 'Main' }, exerciseCount: 15 });
    expect(r.units.map((u) => [u.id, u.availability, u.available, u.challengeExercises, u.fillFrom])).toEqual([
      [7, 'AVAILABLE', true, 16, null],
      [8, 'NOT_ENOUGH_EXERCISES', false, 14, null],
      [9, 'AVAILABLE', true, 10, 'challenge'],
      [10, 'CHALLENGE_EXERCISES_NOT_AVAILABLE', false, 0, null],
      [11, 'AVAILABLE', true, 0, 'lesson'],
    ]);
    await expect(service.units(7n, 6)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('exit keeps the XP; a repeated requestId gives the first response back; other users and unknown exercises get 404', async () => {
    const { service, answer, db, rid } = setup();
    const { session } = await startRun(service, 7n, 7n, false);
    const id = 'bbbbbbbb-0000-4000-8000-000000000001';
    const first = await answer(session.sessionId, 1, true, id);
    expect(await answer(session.sessionId, 1, true, id)).toEqual(first);
    expect(db.events).toHaveLength(2);
    await expect(service.view(8n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.act(7n, BigInt(session.sessionId), 99999, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await service.exit(7n, BigInt(session.sessionId))).toMatchObject({ status: 'exited', endedReason: 'exited', xp: { entry: 20, answers: 10 }, shadow: { canClaim: false } });
    await expect(service.exit(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect((await service.current(7n))!.session).toMatchObject({ sessionId: session.sessionId, status: 'exited' });
  });

  it('Template questions are graded against the values of the run', async () => {
    const { service, answer, db } = setup();
    byLesson.set(41, Array.from({ length: 8 }, (_, i) => template(i + 1, 410)));
    byLesson.set(42, regulars(7, 101, 420)); // 15 in all: every one is asked
    const { session, exercises: questions } = await startRun(service, 7n, 7n, false);
    const t = questions.find((q) => q.template)!;
    expect((t.content as any).question).toMatch(/^\d+ \+ \d+ = \?$/);
    expect(JSON.stringify(questions)).not.toMatch(/\{\{/);
    for (let p = 1; p <= 15; p++) expect((await answer(session.sessionId, p, true)).result).toBe('correct');
    expect(db.attempts.filter((a) => /^\d+ \+ \d+ = \?$/.test(a.snapshot.attributes.question))).toHaveLength(8);
  });
});
