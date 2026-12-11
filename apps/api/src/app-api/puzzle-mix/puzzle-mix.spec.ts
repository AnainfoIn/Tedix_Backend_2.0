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

/** A fake database answering the SQL of the service, XP service included. */
class FakeDb {
  sessions: any[] = [];
  items: any[] = [];
  attempts: any[] = [];
  events: any[] = [];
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
    if (t.startsWith('SELECT account_id, status FROM puzzle_mix_sessions WHERE id =')) return [];
    if (t.startsWith('SELECT country_id FROM bx_block_profile_lessons WHERE id')) return v[0] === 999n ? [] : [{ country_id: 1n }];
    if (t.startsWith('SELECT country_id FROM bx_block_profile_profiles')) return [{ country_id: 1n }];
    if (t.startsWith('SELECT u.id, u.name FROM bx_block_profile_units')) return [{ id: BigInt(v[0]), name: 'Unit' }];
    if (t.startsWith('SELECT l.id, l.name, l.position')) return [...byLesson.keys()].map((id) => ({ id: BigInt(id), name: `L${id}`, position: id, shadow_unlocked: false, completed_runs: 0 }));
    if (t.startsWith('SELECT app_language_id FROM accounts')) return [{ app_language_id: 1n }];
    if (t.startsWith('SELECT id, lesson_id FROM puzzle_mix_sessions')) return [];
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE account_id = $1 AND lesson_id = $2 AND status = $3')) {
      return this.sessions.filter((s) => s.account_id === v[0] && s.lesson_id === v[1] && s.status === v[2]).reverse().map((s) => ({ ...s, gap_seconds: this.gap }));
    }
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE id = $1 AND account_id = $2')) {
      return this.sessions.filter((s) => s.id === v[0] && s.account_id === v[1]).map((s) => ({ ...s, gap_seconds: this.gap }));
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET status')) {
      const s = session(v[v.length - 1]);
      const reason = t.match(/ended_reason = '(\w+)'/)?.[1] ?? v[1];
      Object.assign(s, { status: v[0], ended_reason: reason, completed_at: new Date(), paused_at: null });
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
        shadow_unlocked: false, flow_version: v[3], language_id: v[4], ended_reason: null, paused_at: null };
      this.sessions.push(s);
      return [{ id: s.id }];
    }
    if (t.startsWith('INSERT INTO puzzle_mix_session_items')) {
      this.items.push({ id: BigInt(this.items.length + 1), puzzle_mix_session_id: v[0], position: v[1], micro_lesson_id: BigInt(v[2]), exercise_id: BigInt(v[3]),
        content_version_id: v[4], seed: v[5], generated: v[6] ? JSON.parse(v[6]) : null, state: 'pending', attempts: 0, retry_count: 0, hint_used: false,
        step_progress: null, final_answer: null, final_correct: null, xp_awarded: 0, time_spent_seconds: 0, last_request_id: null, last_response: null });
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
      return v[0] === 'competition_question_correct_first_attempt' ? [{ id: 71n, xp: 10, description: 'first' }] : v[0] === 'competition_question_correct_after_retry' ? [{ id: 72n, xp: 5, description: 'retry' }] : [];
    }
    if (t.startsWith('SELECT total_xp FROM accounts')) return [{ total_xp: this.totalXp }];
    if (t.startsWith('SELECT id FROM accounts')) return [{ id: 7n }];
    if (t.includes('accounts_boosters') || t.includes('account_shields')) return [];
    if (t.startsWith('INSERT INTO bx_block_educational_gamification_accounts_event_points')) {
      this.events.push({ key: v[1], xp: v[3], metadata: JSON.parse(v[5]) });
      return [{ id: BigInt(this.events.length + 900) }];
    }
    if (t.startsWith('UPDATE accounts SET')) return ((this.totalXp = Math.max(this.totalXp + v[0], 0)), 1);
    if (t.includes('shadow_unlocked = true AND id <>')) {
      return [{ found: this.sessions.some((s) => s.account_id === v[0] && s.lesson_id === v[1] && s.shadow_unlocked && s.id !== v[2]) }];
    }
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
  const db = new FakeDb();
  const versions = {
    idFor: async (_db: unknown, _k: string, id: number, _l: bigint, c: ExerciseContent) => (db.versions.set(String(id), c), BigInt(id)),
    get: async (_db: unknown, ids: bigint[]) => new Map(ids.map((i) => [String(i), db.versions.get(String(i))!])),
  };
  const storage = { urlsForBlobs: async () => new Map() };
  const service = new PuzzleMixService(db as any, versions as any, new XpService(), storage as any, new ShadowRewardService(db as any, storage as any), { app: { jwtSecret: SECRET } } as any);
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
      availability: { lessonId: 42, availability: 'NOT_ENOUGH_EXERCISES', available: false, challengeExercises: 9, fillTemplates: 0, fillFrom: null },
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

  it('Shadow once per lesson: claimed after completion, refused for the same run and for a later run of the lesson', async () => {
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
    await expect(service.claimShadow(7n, BigInt(session.sessionId))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['lesson'] } });
    expect(db.accountShadows).toHaveLength(1);
  });

  it('every Shadow already unlocked: 50 XP instead (as Rails)', async () => {
    const { service, db, win } = setup(regulars());
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    const { session } = await startRun(service, 7n, 42n, false);
    await win(session.sessionId);
    expect(await service.claimShadow(7n, BigInt(session.sessionId))).toMatchObject({ reward: 'xp', xpAwarded: 50, totalXp: 100 }); // 5 x 10 XP + 50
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
