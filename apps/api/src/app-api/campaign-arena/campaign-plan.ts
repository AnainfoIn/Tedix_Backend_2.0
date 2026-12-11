import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { isTemplate, rngOf, templateCapacity, usableExercises } from '../common/question-plan';
import { CHALLENGE_CATEGORIES, ExerciseContent, loadLessonContent } from '../lesson/exercise-content';

type Db = Prisma.TransactionClient | PrismaService;

/** Questions of every Periodic / Special Arena session: the same 20 for every student of a campaign. */
export const CAMPAIGN_QUESTION_COUNT = 20;

/** A lesson the admin picked, with its exercises that have the Challenge tick (category_type challenge or both). */
export interface PlanLesson {
  lessonId: number;
  name: string;
  exercises: ExerciseContent[];
}

/** One of the campaign's questions. `template`: an extra question a Template makes (its values drawn per session). */
export interface PlanSlot {
  position: number;
  exerciseId: number;
  lessonId: number;
  microLessonId: number;
  source: 'challenge' | 'template';
}

/** What campaigns.question_plan holds (db/changes/014). */
export interface StoredPlan {
  version: 1;
  count: number;
  seed: number;
  slots: PlanSlot[];
}

export interface LessonBreakdown {
  lessonId: number;
  name: string;
  /** At least one Challenge exercise that can be asked: the lesson can be used. */
  eligible: boolean;
  /** Exercises with the Challenge tick. */
  challengeExercises: number;
  /** Of those, the ones a session can ask (a right answer; a Template that makes a question; not a memory card). */
  usable: number;
  regular: number;
  templates: number;
  /** Questions of the plan from this lesson: its Challenge exercises, and the extra Template questions. */
  questions: number;
  fromChallenge: number;
  fromTemplates: number;
}

export interface TemplateBreakdown {
  exerciseId: number;
  name: string;
  lessonId: number;
  /** Different questions its ranges allow, counted up to 20. */
  possible: number;
  /** Questions of the plan it makes: 1 as a Challenge exercise, plus `extra`. */
  questions: number;
  extra: number;
}

export interface CampaignPlan {
  ok: boolean;
  count: number;
  /** The questions (empty when not ok). */
  slots: PlanSlot[];
  lessons: LessonBreakdown[];
  templates: TemplateBreakdown[];
  totals: {
    /** Usable Challenge exercises of the selected lessons (each once). */
    challengeExercises: number;
    /** Of the 20, how many are Challenge exercises and how many extra Template questions. */
    fromChallenge: number;
    fromTemplates: number;
    /** The most questions these lessons can make: Challenge exercises + every Template's extra questions (up to 20). */
    possible: number;
  };
  /** Why the campaign cannot use this selection (empty when ok). */
  problems: string[];
  /** Notes that do not block (exercises left out, more exercises than needed). */
  notes: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The questions of a campaign from the lessons the admin picked (pure; `seed` makes it repeatable):
 * 1. a lesson with no Challenge exercise that can be asked is not eligible: the selection is refused;
 * 2. 20 or more usable Challenge exercises: 20 of them, spread over the lessons in turn (each lesson as evenly as it can),
 *    each once (a Template counts once, its values drawn per session);
 * 3. fewer: all of them, and the Templates among them make the rest, in turn (the one with the fewest extra questions
 *    first, then the lesson with the fewest questions), each never past the different questions its ranges allow;
 * 4. still short of 20 (no Template, or their ranges are too narrow): refused, with how many can be made;
 * 5. the 20 in a shuffled order, the same for every student.
 */
export function planCampaign(lessons: PlanLesson[], seed: number, count = CAMPAIGN_QUESTION_COUNT): CampaignPlan {
  const random = rngOf(seed);
  const shuffle = <T>(xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const problems: string[] = [];
  const notes: string[] = [];
  const seen = new Set<number>();
  const usableOf = new Map<number, ExerciseContent[]>();
  for (const l of lessons) {
    const own = l.exercises.filter((c) => !seen.has(c.exerciseId));
    const usable = usableExercises(own);
    usable.forEach((c) => seen.add(c.exerciseId));
    usableOf.set(l.lessonId, usable);
  }
  const capacity = new Map<number, number>();
  for (const list of usableOf.values()) for (const c of list) if (isTemplate(c)) capacity.set(c.exerciseId, Math.max(1, templateCapacity(c, count)));

  if (!lessons.length) problems.push('Pick at least one lesson.');
  for (const l of lessons) {
    const usable = usableOf.get(l.lessonId)!;
    if (!l.exercises.length) problems.push(`“${l.name}” has no Challenge exercise, so it is not eligible: remove it or tick exercises as Challenge.`);
    else if (!usable.length) problems.push(`“${l.name}” has ${plural(l.exercises.length, 'Challenge exercise')}, but none can be asked (no right answer marked, memory cards, or a Template that makes no question): it is not eligible.`);
    else if (usable.length < l.exercises.length) notes.push(`“${l.name}”: ${plural(l.exercises.length - usable.length, 'Challenge exercise')} left out (no right answer marked, memory cards, or a Template that makes no question).`);
  }

  // Pick the Challenge exercises: all of them, or `count` spread over the lessons in turn.
  const queues = lessons.map((l) => ({ lessonId: l.lessonId, left: shuffle(usableOf.get(l.lessonId)!) }));
  const total = queues.reduce((n, q) => n + q.left.length, 0);
  const picked: Array<{ c: ExerciseContent; lessonId: number }> = [];
  while (picked.length < Math.min(count, total)) {
    for (const q of queues) {
      if (picked.length >= count) break;
      const c = q.left.shift();
      if (c) picked.push({ c, lessonId: q.lessonId });
    }
  }
  if (total > count) notes.push(`${total} Challenge exercises are available: ${count} of them are used, spread over the lessons.`);

  // Make up the rest with the Templates among them, never past what each can make.
  const extra = new Map<number, number>();
  const perLesson = new Map<number, number>(lessons.map((l) => [l.lessonId, 0]));
  for (const p of picked) perLesson.set(p.lessonId, perLesson.get(p.lessonId)! + 1);
  const templates = picked.filter((p) => isTemplate(p.c));
  let missing = count - picked.length;
  while (missing > 0) {
    const open = templates.filter((t) => (extra.get(t.c.exerciseId) ?? 0) + 1 < capacity.get(t.c.exerciseId)!);
    if (!open.length) break;
    open.sort(
      (a, b) =>
        (extra.get(a.c.exerciseId) ?? 0) - (extra.get(b.c.exerciseId) ?? 0) ||
        perLesson.get(a.lessonId)! - perLesson.get(b.lessonId)! ||
        templates.indexOf(a) - templates.indexOf(b),
    );
    const t = open[0];
    extra.set(t.c.exerciseId, (extra.get(t.c.exerciseId) ?? 0) + 1);
    perLesson.set(t.lessonId, perLesson.get(t.lessonId)! + 1);
    missing--;
  }

  const possible = Math.min(count, total + templates.reduce((n, t) => n + capacity.get(t.c.exerciseId)! - 1, 0));
  if (lessons.length && total > 0 && possible < count) {
    const templateText = templates.length
      ? `${plural(templates.length, 'Template')} can make ${possible - total} more (${templates.map((t) => `“${t.c.name}” up to ${capacity.get(t.c.exerciseId)}`).join(', ')})`
      : 'there is no Template among them to make more questions';
    problems.push(
      `Only ${possible} of the ${count} questions can be made: ${plural(total, 'usable Challenge exercise')}, and ${templateText}. ` +
        'Add lessons, tick more exercises as Challenge, add a Template, or widen a Template\'s ranges.',
    );
  }

  const ok = problems.length === 0;
  const flat: Array<Omit<PlanSlot, 'position'>> = [];
  for (const p of picked) flat.push({ exerciseId: p.c.exerciseId, lessonId: p.lessonId, microLessonId: p.c.microLessonId, source: 'challenge' });
  for (const t of templates) {
    for (let i = 0; i < (extra.get(t.c.exerciseId) ?? 0); i++) flat.push({ exerciseId: t.c.exerciseId, lessonId: t.lessonId, microLessonId: t.c.microLessonId, source: 'template' });
  }
  const slots = ok ? shuffle(flat).map((s, i) => ({ position: i + 1, ...s })) : [];

  const fromChallenge = picked.length;
  const fromTemplates = flat.length - picked.length;
  return {
    ok,
    count,
    slots,
    lessons: lessons.map((l) => {
      const usable = usableOf.get(l.lessonId)!;
      const ch = picked.filter((p) => p.lessonId === l.lessonId).length;
      const tq = templates.filter((t) => t.lessonId === l.lessonId).reduce((n, t) => n + (extra.get(t.c.exerciseId) ?? 0), 0);
      return {
        lessonId: l.lessonId,
        name: l.name,
        eligible: usable.length > 0,
        challengeExercises: l.exercises.length,
        usable: usable.length,
        regular: usable.filter((c) => !isTemplate(c)).length,
        templates: usable.filter(isTemplate).length,
        questions: ch + tq,
        fromChallenge: ch,
        fromTemplates: tq,
      };
    }),
    templates: lessons.flatMap((l) =>
      usableOf.get(l.lessonId)!.filter(isTemplate).map((c) => {
        const used = picked.some((p) => p.c.exerciseId === c.exerciseId);
        const e = extra.get(c.exerciseId) ?? 0;
        return { exerciseId: c.exerciseId, name: c.name, lessonId: l.lessonId, possible: capacity.get(c.exerciseId)!, questions: (used ? 1 : 0) + e, extra: e };
      }),
    ),
    totals: { challengeExercises: total, fromChallenge, fromTemplates, possible: Math.max(0, possible) },
    problems,
    notes,
  };
}

/** The selected lessons with their Challenge exercises, in the order given (lessons that no longer exist are reported). */
export async function loadPlanLessons(db: Db, lessonIds: number[], languageId: bigint | null = null): Promise<{ lessons: PlanLesson[]; missing: number[] }> {
  const lessons: PlanLesson[] = [];
  const missing: number[] = [];
  for (const id of [...new Set(lessonIds)]) {
    const content = await loadLessonContent(db, BigInt(id), languageId, CHALLENGE_CATEGORIES);
    if (!content) missing.push(id);
    else lessons.push({ lessonId: id, name: content.lesson.name, exercises: content.exercises });
  }
  return { lessons, missing };
}

/** The plan of these lessons, as the admin and the API both compute it. */
export async function campaignPlanOf(db: Db, lessonIds: number[], seed: number): Promise<CampaignPlan> {
  const { lessons, missing } = await loadPlanLessons(db, lessonIds);
  const plan = planCampaign(lessons, seed);
  if (missing.length) {
    plan.problems.unshift(`${plural(missing.length, 'selected lesson')} no longer exist${missing.length === 1 ? 's' : ''} (#${missing.join(', #')}).`);
    plan.ok = false;
    plan.slots = [];
  }
  return plan;
}

export const storedPlanOf = (plan: CampaignPlan, seed: number): StoredPlan => ({ version: 1, count: plan.count, seed, slots: plan.slots });

/** A stored plan read back (null when missing or not in the expected shape). */
export function readStoredPlan(value: unknown): StoredPlan | null {
  const v = (typeof value === 'string' ? JSON.parse(value) : value) as StoredPlan | null;
  if (!v || v.version !== 1 || !Array.isArray(v.slots) || !v.slots.length) return null;
  return v;
}
