import { Prisma } from '@prisma/client';
import { ExerciseContent } from '../lesson/exercise-content';
import { OptionKeys } from '../lesson/option-keys';
import { XpService } from '../xp/xp.service';
import { planQuestions, PUZZLE_ATTEMPT_STATUS, PUZZLE_STATUS, rngOf } from './puzzle-mix.rules';
import { formatTime, PuzzleMixService } from './puzzle-mix.service';

const SECRET = 'test-secret-test-secret-test-secret-1234';
let lessonExercises: ExerciseContent[] = [];
let lessonCategories: number[] | undefined;
jest.mock('../lesson/exercise-content', () => {
  const real = jest.requireActual('../lesson/exercise-content');
  return {
    ...real,
    loadLessonContent: jest.fn(async (_db: unknown, _lessonId: bigint, _lang: unknown, categories: number[]) => {
      lessonCategories = categories;
      return { lesson: { id: 42, name: 'L', unitId: 7, countryId: 1, gradeId: 3 }, microLessons: [], exercises: lessonExercises };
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

describe('the questions of a run', () => {
  it('10 at most, each Regular exercise once, shuffled, memory cards left out', () => {
    const plan = planQuestions([...Array.from({ length: 14 }, (_, i) => regular(i + 1)), memory(99)], rngOf(1));
    expect(plan).toHaveLength(10);
    expect(new Set(plan.map((p) => p.content.exerciseId)).size).toBe(10);
    expect(plan.some((p) => p.content.exerciseId === 99)).toBe(false);
    expect(plan.map((p) => p.content.exerciseId)).not.toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
    expect(plan.every((p) => p.generated === null)).toBe(true);
  });
  it('each exercise at most once (even a Template, even when duplicated in the input); a Template gets values for the run', () => {
    const plan = planQuestions([regular(1), template(2), template(2), template(3)], rngOf(2));
    expect(plan.map((p) => p.content.exerciseId).sort()).toEqual([1, 2, 3]);
    const asked = plan.filter((p) => p.generated).map((p) => p.generated!.question);
    expect(asked).toHaveLength(2);
    for (const q of asked) expect(q).toMatch(/^\d+ \+ \d+ = \?$/);
  });
  it('only Regular exercises and fewer than 10: the run is shorter', () => {
    expect(planQuestions([regular(1), regular(2), regular(3)], rngOf(3))).toHaveLength(3);
  });
  it('a broken Template is never asked', () => {
    const broken = { ...template(5), variables: [{ name: 'a', min: 1, max: 2 }, { name: 'b', min: 1, max: 2 }, { name: 'c', formula: 'a + b', min: 100 }] } as ExerciseContent;
    expect(planQuestions([broken, regular(1)], rngOf(4)).map((p) => p.content.exerciseId)).toEqual([1]);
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
  $queryRawUnsafe = async () => [{ ok: true }];
  $transaction = async (fn: (tx: any) => any) => fn(this);
  $executeRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));
  $queryRaw = async (s: TemplateStringsArray, ...v: unknown[]) => this.run(Prisma.sql(s, ...v));

  private run(q: Prisma.Sql): any {
    const t = q.text.replace(/\s+/g, ' ').trim();
    const v = q.values as any[];
    const session = (id: unknown) => this.sessions.find((s) => s.id === BigInt(id as any));
    if (t.includes('pg_advisory_xact_lock')) return 1;
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE account_id = $1 AND status = $2')) {
      return this.sessions.filter((s) => s.account_id === v[0] && s.status === v[1]).reverse();
    }
    if (t.startsWith('SELECT id, account_id, lesson_id, status') && t.includes('WHERE id = $1 AND account_id = $2')) {
      return this.sessions.filter((s) => s.id === v[0] && s.account_id === v[1]).map((s) => ({ ...s }));
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET status')) {
      const s = session(v[v.length - 1]);
      const reason = t.match(/ended_reason = '(\w+)'/)?.[1] ?? v[1];
      Object.assign(s, { status: v[0], ended_reason: reason, completed_at: new Date() });
      return 1;
    }
    if (t.startsWith('UPDATE puzzle_mix_sessions SET last_activity_at')) return 1;
    if (t.startsWith('UPDATE puzzle_mix_sessions SET total_questions')) return ((session(v[0]).total_questions += 1), 1);
    if (t.startsWith('UPDATE puzzle_mix_sessions SET shadow_unlocked')) return ((session(v[0]).shadow_unlocked = true), 1);
    if (t.includes('FROM accounts a LEFT JOIN LATERAL')) return [{ app_language_id: 1n, country_id: 1n }];
    if (t.startsWith('INSERT INTO puzzle_mix_sessions')) {
      const s = { id: BigInt(this.sessions.length + 100), account_id: v[0], lesson_id: v[1], status: v[2], started_at: new Date(), completed_at: null, total_questions: 0,
        shadow_unlocked: false, flow_version: v[3], language_id: v[4], ended_reason: null, target_correct: v[5], question_count: v[6] };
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
  lessonExercises = exercises;
  const db = new FakeDb();
  const versions = {
    idFor: async (_db: unknown, _k: string, id: number, _l: bigint, c: ExerciseContent) => (db.versions.set(String(id), c), BigInt(id)),
    get: async (_db: unknown, ids: bigint[]) => new Map(ids.map((i) => [String(i), db.versions.get(String(i))!])),
  };
  const storage = { urlsForBlobs: async () => new Map() };
  const service = new PuzzleMixService(db as any, versions as any, new XpService(), storage as any, { app: { jwtSecret: SECRET } } as any);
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
    service.act(7n, BigInt(sessionId), item(position), 'answer', { requestId, answer: { optionKeys: [key(position, right ? correctText(position).right : correctText(position).wrong)] }, timeSpentSeconds: 20 }) as Promise<any>;
  return { db, service, answer, rid, item };
};

describe('Puzzle Mix flow (service, fake database)', () => {
  it('starts with Challenge exercises, 10 questions, target 5; resumes the same run', async () => {
    const { service, db } = setup(Array.from({ length: 12 }, (_, i) => regular(i + 1)));
    const a = await service.start(7n, 42n, false);
    expect(lessonCategories).toEqual([1, 2]);
    expect(a.session).toMatchObject({ status: 'started', targetCorrect: 5, questionCount: 10, nextExerciseId: a.questions[0].exerciseId, resumed: false });
    expect(a.questions[0].position).toBe(1);
    expect(new Set(a.questions.map((q) => q.exerciseId)).size).toBe(10);
    expect(a.questions).toHaveLength(10);
    expect(JSON.stringify(a.questions[0].content)).not.toMatch(/isCorrect|"yes".*"correct"/);
    const b = await service.start(7n, 42n, false);
    expect(b.session).toMatchObject({ id: a.session.id, resumed: true });
    expect(db.sessions).toHaveLength(1);
  });

  it('one run at a time: starting another lesson ends the first as replaced; restart starts anew', async () => {
    const { service, db } = setup([regular(1), regular(2)]);
    const a = await service.start(7n, 42n, false);
    await service.start(7n, 43n, false);
    expect(db.sessions[0]).toMatchObject({ status: PUZZLE_STATUS.exited, ended_reason: 'replaced' });
    const c = await service.start(7n, 43n, true);
    expect(db.sessions[1]).toMatchObject({ status: PUZZLE_STATUS.exited, ended_reason: 'restarted' });
    expect(c.session.id).not.toBe(a.session.id);
  });

  it('10 XP first try, 5 after a wrong answer; Rails attempt rows and competition XP; completes at 5 correct', async () => {
    const { service, db, answer, item } = setup(Array.from({ length: 10 }, (_, i) => regular(i + 1)));
    const { session } = await service.start(7n, 42n, false);
    const r1 = await answer(session.id, 1, true);
    expect(r1).toMatchObject({ result: 'correct', xpAwarded: 10, question: { exerciseId: item(1), position: 1 }, session: { progress: { correct: 1 }, nextExerciseId: item(2) } });
    const w = await answer(session.id, 2, false);
    expect(w).toMatchObject({ result: 'wrong', xpAwarded: 0, question: { state: 'retrying', retryCount: 1 } });
    const hint = await service.act(7n, BigInt(session.id), item(2), 'hint', { requestId: 'aaaaaaaa-0000-4000-8000-000000000001' });
    expect(hint).toMatchObject({ result: 'hint', hint: 'H' });
    expect(await answer(session.id, 2, true)).toMatchObject({ result: 'correct', xpAwarded: 5 });
    for (const p of [3, 4]) await answer(session.id, p, true);
    const last = await answer(session.id, 5, true);
    expect(last.session).toMatchObject({ status: 'completed', endedReason: 'completed', nextExerciseId: null, xpEarned: 45, shadow: { canClaim: true } });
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
    await expect(answer(session.id, 6, true)).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('questions in order; Hint, Solution and Skip only after a wrong answer; solution and skip give 0 XP', async () => {
    const { service, answer, rid, db, item } = setup([regular(1), regular(2), regular(3)]);
    const { session } = await service.start(7n, 42n, false);
    await expect(answer(session.id, 2, true)).rejects.toMatchObject({ code: 'NOT_CURRENT_QUESTION' });
    await expect(service.act(7n, BigInt(session.id), item(1), 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'RETRY_REQUIRED' });
    await answer(session.id, 1, false);
    const s = (await service.act(7n, BigInt(session.id), item(1), 'solution', { requestId: rid() })) as any;
    expect(s).toMatchObject({ result: 'solution', xpAwarded: 0, solution: 'S' });
    expect(s.correctAnswer.optionKeys).toHaveLength(1);
    await answer(session.id, 2, false);
    await service.act(7n, BigInt(session.id), item(2), 'skip', { requestId: rid() });
    expect(db.attempts.map((a) => a.status)).toEqual([PUZZLE_ATTEMPT_STATUS.solution, PUZZLE_ATTEMPT_STATUS.skipped]);
  });

  it('a short lesson: target = all questions; used up without enough correct answers ends as out_of_questions', async () => {
    const { service, answer, rid, item } = setup([regular(1), regular(2), regular(3)]);
    const { session } = await service.start(7n, 42n, false);
    expect(session).toMatchObject({ targetCorrect: 3, questionCount: 3 });
    await answer(session.id, 1, true);
    await answer(session.id, 2, false);
    const sk = (await service.act(7n, BigInt(session.id), item(2), 'skip', { requestId: rid() })) as any;
    expect(sk.session.progress.stillPossible).toBe(false);
    const end = await answer(session.id, 3, true);
    expect(end.session).toMatchObject({ status: 'exited', endedReason: 'out_of_questions', shadow: { canClaim: false } });
  });

  it('a repeated requestId gives the first response back, even after the run ended', async () => {
    const { service, answer, db } = setup([regular(1)]);
    const { session } = await service.start(7n, 42n, false);
    const id = 'bbbbbbbb-0000-4000-8000-000000000001';
    const first = await answer(session.id, 1, true, id);
    const again = await answer(session.id, 1, true, id);
    expect(again).toEqual(first);
    expect(db.events).toHaveLength(1);
  });

  it('Shadow once per lesson: claimed after completion, refused for the same run and for a later run of the lesson', async () => {
    const { service, answer, db } = setup([regular(1)]);
    let { session } = await service.start(7n, 42n, false);
    await expect(service.claimShadow(7n, BigInt(session.id))).rejects.toMatchObject({ code: 'SESSION_NOT_COMPLETED' });
    await answer(session.id, 1, true);
    expect(await service.claimShadow(7n, BigInt(session.id))).toMatchObject({ reward: 'shadow', shadow: { id: 301, name: 'Bolt' } });
    await expect(service.claimShadow(7n, BigInt(session.id))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED' });
    ({ session } = await service.start(7n, 42n, false));
    const done = await answer(session.id, 1, true);
    expect(done.session).toMatchObject({ status: 'completed', shadow: { unlocked: false, lessonUnlocked: true, canClaim: false } });
    await expect(service.claimShadow(7n, BigInt(session.id))).rejects.toMatchObject({ code: 'SHADOW_ALREADY_UNLOCKED', errors: { reason: ['lesson'] } });
    expect(db.accountShadows).toHaveLength(1);
  });

  it('every Shadow already unlocked: 50 XP instead (as Rails)', async () => {
    const { service, answer, db } = setup([regular(1)]);
    db.accountShadows.push({ account_id: 7n, shadow_id: 301n });
    const { session } = await service.start(7n, 42n, false);
    await answer(session.id, 1, true);
    expect(await service.claimShadow(7n, BigInt(session.id))).toMatchObject({ reward: 'xp', xpAwarded: 50, totalXp: 60 });
  });

  it('Template questions are graded against the values of the run; Regular ones as saved', async () => {
    const { service, answer, db } = setup([template(1)]);
    const { session, questions } = await service.start(7n, 42n, false);
    expect(questions[0].template).toBe(true);
    expect((questions[0].content as any).question).toMatch(/^\d+ \+ \d+ = \?$/);
    expect(JSON.stringify(questions)).not.toMatch(/\{\{/);
    const r = await answer(session.id, 1, true);
    expect(r.result).toBe('correct');
    expect(db.attempts[0].snapshot.attributes.question).toMatch(/^\d+ \+ \d+ = \?$/);
  });

  it('no Challenge exercise in the lesson: PUZZLE_NOT_AVAILABLE', async () => {
    const { service } = setup([memory(1)]);
    await expect(service.start(7n, 42n, false)).rejects.toMatchObject({ code: 'PUZZLE_NOT_AVAILABLE' });
  });

  it('exit keeps the XP and ends the run; a second exit is refused', async () => {
    const { service, answer } = setup([regular(1), regular(2)]);
    const { session } = await service.start(7n, 42n, false);
    await answer(session.id, 1, true);
    expect(await service.exit(7n, BigInt(session.id))).toMatchObject({ status: 'exited', endedReason: 'exited', xpEarned: 10 });
    await expect(service.exit(7n, BigInt(session.id))).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('an exercise not in the run is not found; an exercise of an ended run answers SESSION_CLOSED', async () => {
    const { service, answer, rid } = setup([regular(1), regular(2)]);
    const first = await service.start(7n, 42n, false);
    const { session } = await service.start(7n, 43n, false);
    await expect(service.act(7n, BigInt(session.id), 99999, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.act(7n, BigInt(first.session.id), first.questions[0].exerciseId, 'skip', { requestId: rid() })).rejects.toMatchObject({ code: 'SESSION_CLOSED' });
    expect((await answer(session.id, 1, true)).result).toBe('correct');
  });

  it('another user cannot see or play the run', async () => {
    const { service } = setup([regular(1)]);
    const { session } = await service.start(7n, 42n, false);
    await expect(service.view(8n, BigInt(session.id))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
