import { z } from 'zod';
import { SHARE_FLOWS } from './sharing.rules';
import { EXERCISE_REASONS, FEEDBACK_TEXT_MAX, OTHER_TEXT_MAX, REPORT_REASONS, REPORT_TARGETS, REPORT_XP_DAILY_LIMIT, reasonsOf, SUMMARY_REASONS } from './student-feedback.rules';

const flow = z.enum(SHARE_FLOWS).meta({ description: 'The activity of the session', example: 'lesson' });
const sessionId = z.number().int().positive().meta({ description: 'The session id of that flow (`session.sessionId`)', example: 4001 });
const codes = (reasons: object) => Object.entries(reasons).map(([code, text]) => `\`${code}\` (${text})`).join(', ');

const item = {
  flow,
  target: z.enum(REPORT_TARGETS).meta({ description: '`EXERCISE`: an exercise of the session (any flow); `MICRO_LESSON_SUMMARY`: the summary of a micro lesson; `LESSON_SUMMARY`: the final summary of the lesson. The two summaries: flow `lesson` only', example: 'EXERCISE' }),
};
type Item = { flow: string; target: string; exerciseId?: number; microLessonId?: number };
/** Which id goes with which target. */
function checkItem(b: Item, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
  if (b.target !== 'EXERCISE' && b.flow !== 'lesson') issue('target', 'Only a lesson has summaries');
  if (b.target === 'EXERCISE' && b.exerciseId === undefined) issue('exerciseId', 'exerciseId is required for EXERCISE');
  if (b.target !== 'EXERCISE' && b.exerciseId !== undefined) issue('exerciseId', 'exerciseId is for EXERCISE only');
  if (b.target === 'MICRO_LESSON_SUMMARY' && b.microLessonId === undefined) issue('microLessonId', 'microLessonId is required for MICRO_LESSON_SUMMARY');
  if (b.target !== 'MICRO_LESSON_SUMMARY' && b.microLessonId !== undefined) issue('microLessonId', 'microLessonId is for MICRO_LESSON_SUMMARY only');
}
const EXERCISE_ID = { description: 'EXERCISE only (required there): an exercise of the session', example: 812 };
const MICRO_LESSON_ID = { description: 'MICRO_LESSON_SUMMARY only (required there): a micro lesson of the session', example: 77 };

export const reportSchema = z
  .object({
    ...item,
    sessionId,
    exerciseId: z.number().int().positive().optional().meta(EXERCISE_ID),
    microLessonId: z.number().int().positive().optional().meta(MICRO_LESSON_ID),
    reasons: z
      .array(z.enum(REPORT_REASONS))
      .min(1, 'Choose at least one reason')
      .meta({ description: `One or more, the full choice (it replaces the saved one). EXERCISE: ${codes(EXERCISE_REASONS)}. Summaries: ${codes(SUMMARY_REASONS)}`, example: ['HINT_UNCLEAR', 'OTHER'] }),
    otherText: z.string().trim().max(OTHER_TEXT_MAX, `otherText can have at most ${OTHER_TEXT_MAX} characters`).optional().meta({ description: 'With `OTHER` only (required there)', example: 'The drawing does not match the question' }),
  })
  .superRefine((b, ctx) => {
    checkItem(b, ctx);
    const allowed = reasonsOf(b.target);
    if (b.reasons.some((r) => !(r in allowed))) ctx.addIssue({ code: 'custom', path: ['reasons'], message: 'This reason does not belong to this target' });
    const other = b.reasons.includes('OTHER');
    if (other && !b.otherText) ctx.addIssue({ code: 'custom', path: ['otherText'], message: 'otherText is required for OTHER' });
    if (!other && b.otherText) ctx.addIssue({ code: 'custom', path: ['otherText'], message: 'otherText is for OTHER only' });
  });
export type ReportRequest = z.output<typeof reportSchema>;

const queryId = z.coerce.number().int().positive();
export const reportQuerySchema = z
  .object({
    ...item,
    sessionId: queryId.meta({ description: 'The session id of that flow', example: 4001 }),
    exerciseId: queryId.optional().meta(EXERCISE_ID),
    microLessonId: queryId.optional().meta(MICRO_LESSON_ID),
  })
  .superRefine(checkItem);
export type ReportQuery = z.output<typeof reportQuerySchema>;

export const ratingSchema = z.object({
  flow,
  sessionId,
  rate: z.number().int().min(1, 'rate must be from 1 to 5').max(5, 'rate must be from 1 to 5').meta({ description: 'Stars', example: 5 }),
});
export type RatingRequest = z.output<typeof ratingSchema>;

export const feedbackSchema = z.object({
  flow,
  sessionId,
  text: z.string().trim().min(1, 'text is required').max(FEEDBACK_TEXT_MAX, `text can have at most ${FEEDBACK_TEXT_MAX} characters`).meta({ example: 'I liked the examples with fractions' }),
});
export type FeedbackRequest = z.output<typeof feedbackSchema>;

const saved = {
  id: z.number().int().meta({ example: 41 }),
  created: z.boolean().meta({ description: 'false: the saved one was updated (or sent again unchanged)', example: true }),
  xpAwarded: z.number().int().meta({ description: 'XP of this call: 10, or 0', example: 10 }),
  alreadyRewarded: z.boolean().meta({ description: 'This item or activity earned its XP before: no XP this time', example: false }),
};
export const savedSchema = z.object(saved);
export const reportResultSchema = z.object({
  ...saved,
  dailyLimitReached: z.boolean().meta({ description: `A new report saved without XP: the student already earned XP for ${REPORT_XP_DAILY_LIMIT} other reports today (India time)`, example: false }),
});
export const savedReportSchema = z
  .object({ id: z.number().int(), reasons: z.array(z.enum(REPORT_REASONS)), otherText: z.string().nullable() })
  .nullable()
  .meta({ description: "The student's report of this item, or null" });
