import { z } from 'zod';
import * as L from '../lesson/lesson.schemas';
import { LESSON_EXAMPLES as LE } from '../lesson/lesson.examples';
import * as P from '../puzzle-mix/puzzle-mix.schemas';
import { PUZZLE_EXAMPLES as PE } from '../puzzle-mix/puzzle-mix.examples';
import * as T from '../training-arena/training-arena.schemas';
import { TRAINING_EXAMPLES as TE } from '../training-arena/training-arena.examples';
import { exerciseViewSchema } from './exercise-session.schemas';

/** Every Swagger example has exactly its schema's shape: no field missing, wrong or extra (zod drops unknown keys, so equality catches them). */
const cases: Array<[string, z.ZodType, unknown]> = [
  ['lesson view', L.sessionViewSchema, LE.view],
  ['lesson shown', L.shownSchema, LE.shown],
  ['lesson answer', L.actionResultSchema, LE.answer],
  ['lesson hint', L.actionResultSchema, LE.hint],
  ['lesson solution', L.actionResultSchema, LE.solution],
  ['lesson skip', L.actionResultSchema, LE.skip],
  ['lesson answer that completes', L.actionResultSchema, LE.answerCompletes],
  ['lesson memory card', L.actionResultSchema, LE.answerMemoryCard],
  ['lesson pause', L.sessionSummarySchema, LE.pause],
  ['lesson exit', L.exitSchema, LE.exit],
  ['exercise view', exerciseViewSchema, LE.view_exercise],
  ['puzzle lessons', P.lessonsSchema, PE.lessons],
  ['puzzle start', P.startResultSchema, PE.start],
  ['puzzle view', P.viewSchema, PE.view],
  ['puzzle answer', P.actionResultSchema, PE.answer],
  ['puzzle hint', P.actionResultSchema, PE.hint],
  ['puzzle solution', P.actionResultSchema, PE.solution],
  ['puzzle skip', P.actionResultSchema, PE.skip],
  ['puzzle pause', P.summarySchema, PE.pause],
  ['puzzle exit', P.summarySchema, PE.exit],
  ['puzzle shadow', P.shadowSchema, PE.shadow],
  ['training units', T.unitsSchema, TE.units],
  ['training start', T.startResultSchema, TE.start],
  ['training view', T.viewSchema, TE.view],
  ['training answer', T.actionResultSchema, TE.answer],
  ['training time up', T.actionResultSchema, TE.timeUp],
  ['training hint', T.actionResultSchema, TE.hint],
  ['training solution', T.actionResultSchema, TE.solution],
  ['training skip', T.actionResultSchema, TE.skip],
  ['training pause', T.summarySchema, TE.pause],
  ['training exit', T.summarySchema, TE.exit],
  ['training shadow', T.shadowSchema, TE.shadow],
];

describe('Swagger examples of the exercise flows', () => {
  it.each(cases)('%s matches its schema exactly', (_name, schema, example) => {
    expect(schema.parse(example)).toEqual(example);
  });

  it('the three flows share the same session and exercise fields', () => {
    const common = Object.keys(LE.pause).filter((k) => k in PE.pause && k in TE.pause);
    expect(common).toEqual(
      expect.arrayContaining(['sessionId', 'status', 'endedReason', 'paused', 'pausedAt', 'startedAt', 'completedAt', 'languageId', 'nextExerciseId', 'nextPosition', 'timeSpentSeconds', 'timeSpent', 'xpEarned', 'progress']),
    );
    for (const k of Object.keys(LE.answer.exercise)) expect(Object.keys(PE.answer.exercise)).toContain(k);
    expect(Object.keys(PE.answer.exercise)).toEqual(Object.keys(TE.answer.exercise));
  });
});
