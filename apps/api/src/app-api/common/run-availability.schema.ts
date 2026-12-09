import { z } from 'zod';

/** Shared by Puzzle Mix (a lesson, 10 questions) and Training Arena (a unit, 15 questions): see common/question-plan. */
export const runAvailability = z.enum(['AVAILABLE', 'CHALLENGE_EXERCISES_NOT_AVAILABLE', 'NOT_ENOUGH_EXERCISES']).meta({
  description:
    '`AVAILABLE`: a full run can be made (Challenge exercises, Templates making up the rest). ' +
    '`CHALLENGE_EXERCISES_NOT_AVAILABLE`: no Challenge exercise and no Template: show a message, keep the curriculum as it is. ' +
    '`NOT_ENOUGH_EXERCISES`: a few Regular Challenge exercises and no Template to make up the run: same handling. Never an error.',
  example: 'AVAILABLE',
});

export const runPoolFields = {
  challengeExercises: z.number().int().nullable().meta({
    description: 'Usable Challenge exercises (all micro lessons; memory cards, AHA and questions with no right answer left out). null when a run in progress was resumed',
  }),
  fillTemplates: z.number().int().nullable().meta({ description: 'Templates that make up the run when there are fewer Challenge exercises than it needs. null when resumed' }),
  fillFrom: z.enum(['challenge', 'lesson']).nullable().meta({
    description: '`challenge`: Templates with the Challenge tick; `lesson`: none has it, so the lesson\'s or unit\'s other Templates are used; null: no Template',
  }),
};
