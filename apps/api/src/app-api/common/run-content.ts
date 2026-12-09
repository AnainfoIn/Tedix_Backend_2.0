import { PrismaService } from '../../prisma/prisma.service';
import { Prisma } from '@prisma/client';
import { CHALLENGE_CATEGORIES, ExerciseContent, loadLessonContent } from '../lesson/exercise-content';
import { EXERCISE_ONLY_CATEGORIES, needsOtherTemplates, poolOf, RunPool, usableExercises } from './question-plan';

type Db = Prisma.TransactionClient | PrismaService;

/**
 * The pool of a competition run, read from the lessons given (Puzzle Mix: one lesson; Training Arena: every
 * lesson of the unit), from all their micro lessons: the Challenge exercises, and the lessons' other Templates
 * only when they are needed to make up the run (see poolOf). `lessonOf`: the lesson of each micro lesson.
 */
export async function loadRunPool(db: Db, lessonIds: bigint[], languageId: bigint | null, count: number): Promise<{ pool: RunPool; lessonOf: Map<number, number> }> {
  const lessonOf = new Map<number, number>();
  const load = async (categories: number[]) => {
    const all: ExerciseContent[] = [];
    for (const id of lessonIds) {
      const content = await loadLessonContent(db, id, languageId, categories);
      if (!content) continue;
      for (const e of content.exercises) lessonOf.set(e.microLessonId, Number(id));
      all.push(...content.exercises);
    }
    return all;
  };
  const challenge = await load(CHALLENGE_CATEGORIES);
  const other = needsOtherTemplates(usableExercises(challenge), count) ? await load(EXERCISE_ONLY_CATEGORIES) : [];
  return { pool: poolOf(challenge, other), lessonOf };
}
