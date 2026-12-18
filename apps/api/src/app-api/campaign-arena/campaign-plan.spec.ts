import { ExerciseContent } from '../lesson/exercise-content';
import { planSlots, rngOf, templateCapacity } from '../common/question-plan';
import { PlanLesson, planCampaign, readStoredPlan, storedPlanOf } from './campaign-plan';

let n = 1;
const choice = (id: number, correct: boolean[], o: Partial<ExerciseContent> = {}): ExerciseContent =>
  ({
    format: 1, exerciseId: id, questionId: id * 10, microLessonId: 500 + Math.floor(id / 100), name: `E${id}`, questionType: 2, questionbankType: 'regular',
    question: `Q${id}`, questionBody: null, hint: 'H', solution: 'S', images: [],
    groups: [{ key: 'g1', shapeType: null, options: correct.map((c, i) => ({ key: `g1o${i + 1}`, optionId: n++, text: `o${i}`, isCorrect: c, sequenceNumber: null })) }],
    ...o,
  }) as ExerciseContent;
const regular = (id: number) => choice(id, [true, false]);
const regulars = (count: number, from: number) => Array.from({ length: count }, (_, i) => regular(from + i));
/** A Template a + b with a, b in 1..max: max² different questions. */
const template = (id: number, max = 30): ExerciseContent =>
  ({
    ...choice(id, [true, false]),
    questionbankType: 'template',
    name: `T${id}`,
    question: `T${id}: {{a}} + {{b}} = ?`,
    groups: [{ key: 'g1', shapeType: null, options: [{ key: 'g1o1', optionId: n++, text: '{{c}}', isCorrect: true, sequenceNumber: null }, { key: 'g1o2', optionId: n++, text: '{{c + 1}}', isCorrect: false, sequenceNumber: null }] }],
    variables: [{ name: 'a', min: 1, max }, { name: 'b', min: 1, max }, { name: 'c', formula: 'a + b' }],
  }) as ExerciseContent;
const noAnswer = (id: number) => choice(id, [false, false]);
const lesson = (lessonId: number, exercises: ExerciseContent[]): PlanLesson => ({ lessonId, name: `Lesson ${lessonId}`, exercises });
const bySource = (p: ReturnType<typeof planCampaign>) => ({ challenge: p.slots.filter((s) => s.source === 'challenge').length, template: p.slots.filter((s) => s.source === 'template').length });

describe('campaign plan: the same 20 questions for every student', () => {
  it('20 or more Challenge exercises: 20 of them, spread evenly over the lessons, each once, positions 1..20', () => {
    const p = planCampaign([lesson(1, regulars(30, 100)), lesson(2, regulars(4, 200)), lesson(3, regulars(30, 300))], 7);
    expect(p.ok).toBe(true);
    expect(p.slots).toHaveLength(20);
    expect(p.slots.map((s) => s.position)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(new Set(p.slots.map((s) => s.exerciseId)).size).toBe(20);
    // Lesson 2 has only 4: they are all used; the other 16 are shared by lessons 1 and 3.
    expect(p.lessons.map((l) => l.questions)).toEqual([8, 4, 8]);
    expect(bySource(p)).toEqual({ challenge: 20, template: 0 });
    expect(p.totals).toEqual({ challengeExercises: 64, fromChallenge: 20, fromTemplates: 0, possible: 20 });
    expect(p.notes.join(' ')).toMatch(/64 Challenge exercises are available: 20 of them are used/);
  });

  it('the same seed gives the same plan; another seed another order', () => {
    const lessons = [lesson(1, regulars(30, 100))];
    expect(planCampaign(lessons, 3).slots).toEqual(planCampaign(lessons, 3).slots);
    expect(planCampaign(lessons, 3).slots).not.toEqual(planCampaign(lessons, 4).slots);
  });

  it('fewer Challenge exercises: all of them, the Templates make the rest, taking turns', () => {
    const p = planCampaign([lesson(1, [...regulars(5, 100), template(150)]), lesson(2, [...regulars(4, 200), template(250)])], 1);
    expect(p.ok).toBe(true);
    expect(p.slots).toHaveLength(20);
    expect(bySource(p)).toEqual({ challenge: 11, template: 9 });
    const t = Object.fromEntries(p.templates.map((x) => [x.exerciseId, x]));
    // 9 extra questions shared as evenly as possible: 5 and 4 (or 4 and 5).
    expect([t[150].extra, t[250].extra].sort()).toEqual([4, 5]);
    expect(t[150].questions).toBe(t[150].extra + 1);
    expect(p.lessons.map((l) => l.fromChallenge)).toEqual([6, 5]);
    expect(p.lessons.reduce((s, l) => s + l.questions, 0)).toBe(20);
  });

  it('a single Template makes all the missing questions when its range allows it', () => {
    const p = planCampaign([lesson(1, [regular(100), template(150)])], 1);
    expect(p.ok).toBe(true);
    expect(p.templates[0]).toMatchObject({ exerciseId: 150, possible: 20, questions: 19, extra: 18 });
  });

  it('a Template never makes more than its range allows: the others make up the rest', () => {
    // T150: a, b in 1..2 = 4 different questions at most; T250 has room for the rest.
    const p = planCampaign([lesson(1, [...regulars(3, 100), template(150, 2)]), lesson(2, [template(250)])], 2);
    expect(p.ok).toBe(true);
    const t = Object.fromEntries(p.templates.map((x) => [x.exerciseId, x]));
    expect(t[150]).toMatchObject({ possible: 4, questions: 4, extra: 3 });
    expect(t[250].questions).toBe(20 - 3 - 4);
  });

  it('20 cannot be made: refused, with how many can and why', () => {
    const narrow = planCampaign([lesson(1, [...regulars(3, 100), template(150, 2)])], 1);
    expect(narrow.ok).toBe(false);
    expect(narrow.slots).toEqual([]);
    expect(narrow.totals.possible).toBe(7);
    expect(narrow.problems.join(' ')).toMatch(/Only 7 of the 20 questions can be made: 4 usable Challenge exercises, and 1 Template can make 3 more \(“T150” up to 4\)/);

    const noTemplate = planCampaign([lesson(1, regulars(12, 100))], 1);
    expect(noTemplate.ok).toBe(false);
    expect(noTemplate.problems.join(' ')).toMatch(/Only 12 of the 20 .* there is no Template among them/);
  });

  it('a lesson without Challenge exercises (or none that can be asked) is not eligible and blocks the selection', () => {
    const p = planCampaign([lesson(1, regulars(25, 100)), lesson(2, []), lesson(3, [noAnswer(300)])], 1);
    expect(p.ok).toBe(false);
    expect(p.lessons.map((l) => l.eligible)).toEqual([true, false, false]);
    expect(p.problems).toHaveLength(2);
    expect(p.problems[0]).toMatch(/“Lesson 2” has no Challenge exercise, so it is not eligible/);
    expect(p.problems[1]).toMatch(/“Lesson 3” has 1 Challenge exercise, but none can be asked/);
    expect(planCampaign([], 1).problems).toEqual(['Pick at least one lesson.']);
  });

  it('an exercise in two selected lessons counts once; unusable ones are noted', () => {
    const shared = regulars(15, 100);
    const p = planCampaign([lesson(1, [...shared, noAnswer(199)]), lesson(2, [...shared, ...regulars(5, 200)])], 1);
    expect(p.ok).toBe(true);
    expect(new Set(p.slots.map((s) => s.exerciseId)).size).toBe(20);
    expect(p.notes.join(' ')).toMatch(/“Lesson 1”: 1 Challenge exercise left out/);
  });

  it('stored and read back; a session makes different questions for each slot of a Template', () => {
    const t = template(150);
    const p = planCampaign([lesson(1, [regular(100), t])], 9);
    const stored = readStoredPlan(JSON.stringify(storedPlanOf(p, 9)))!;
    expect(stored.slots).toEqual(p.slots);
    const content = new Map<number, ExerciseContent>([[100, regular(100)], [150, t]]);
    const run = planSlots(stored.slots.map((s) => content.get(s.exerciseId)!), rngOf(5));
    expect(run).toHaveLength(20);
    const asked = run.filter((q) => q.generated).map((q) => q.generated!.question);
    expect(asked).toHaveLength(19);
    expect(new Set(asked).size).toBe(19);
    expect(readStoredPlan(null)).toBeNull();
    expect(readStoredPlan({ version: 1, slots: [] })).toBeNull();
  });

  it('a next attempt: the same exercises in the same order, Template questions not seen before; seen ones again only when the range is used up', () => {
    const key = (q: { generated: ExerciseContent | null }) => q.generated!.question;
    const wide = [regular(100), template(1, 9), template(1, 9)];
    const narrow = [template(1, 2), template(1, 2), template(1, 2)]; // 4 different questions in all
    const attempts = (slots: ExerciseContent[]) => {
      const seen = new Map<number, ExerciseContent[]>();
      return [11, 12, 13].map((seed) => {
        const run = planSlots(slots, rngOf(seed), seen);
        for (const q of run) if (q.generated) seen.set(q.content.exerciseId, [...(seen.get(q.content.exerciseId) ?? []), q.generated]);
        return run;
      });
    };
    const w = attempts(wide);
    for (const run of w) expect(run.map((q) => q.content.exerciseId)).toEqual(wide.map((c) => c.exerciseId));
    expect(new Set(w.flatMap((run) => run.filter((q) => q.generated).map(key))).size).toBe(6);
    const n = attempts(narrow);
    for (const run of n) expect(new Set(run.map(key)).size).toBe(3); // never twice in one attempt
    expect(new Set([...n[0], ...n[1]].map(key)).size).toBe(4); // the one left is asked before any repeats
  });

  it('templateCapacity counts the different questions a range allows', () => {
    expect(templateCapacity(template(1, 2), 20)).toBe(4);
    expect(templateCapacity(template(2, 30), 20)).toBe(20);
    expect(templateCapacity(regular(3), 20)).toBe(0);
  });
});
