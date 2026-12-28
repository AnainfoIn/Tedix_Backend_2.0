import { BOOSTED_XP_KEYS } from '../xp/xp.service';
import { EXERCISE_REASONS, FEEDBACK_XP_KEYS, parseProblem, problemText, REPORT_TARGETS, ReportReason, reasonsOf } from './student-feedback.rules';
import { reportQuerySchema, reportSchema } from './student-feedback.schemas';

describe('reports, ratings and feedback: rules', () => {
  it('a Shield never multiplies their XP', () => {
    for (const key of Object.values(FEEDBACK_XP_KEYS)) expect(BOOSTED_XP_KEYS.has(key)).toBe(false);
  });

  it('the stored text is the same for the same choice, whatever its order, and gives the choice back', () => {
    const text = problemText('EXERCISE', ['OTHER', 'HINT_UNCLEAR', 'QUESTION_UNCLEAR', 'HINT_UNCLEAR'], ' two\n lines ');
    expect(text).toBe('The question is difficult to understand\nThe hint is not clear\nOther: two lines');
    expect(problemText('EXERCISE', ['QUESTION_UNCLEAR', 'HINT_UNCLEAR', 'OTHER'], 'two lines')).toBe(text);
    expect(parseProblem('EXERCISE', text)).toEqual({ reasons: ['QUESTION_UNCLEAR', 'HINT_UNCLEAR', 'OTHER'], otherText: 'two lines' });
    for (const target of REPORT_TARGETS) {
      const all = Object.keys(reasonsOf(target)) as ReportReason[];
      expect(parseProblem(target, problemText(target, all, 'x'))).toEqual({ reasons: all, otherText: 'x' });
    }
  });

  it("the student's text cannot pass for another reason", () => {
    const text = problemText('EXERCISE', ['OTHER'], `x\n${EXERCISE_REASONS.SOLUTION_UNCLEAR}\nOther: y`);
    expect(parseProblem('EXERCISE', text)).toEqual({ reasons: ['OTHER'], otherText: `x ${EXERCISE_REASONS.SOLUTION_UNCLEAR} Other: y` });
  });

  it('each target has its own id; query values are numbers', () => {
    const base = { flow: 'lesson', sessionId: 5, reasons: ['VIDEO_NOT_LOADING'] };
    expect(reportSchema.safeParse({ ...base, target: 'LESSON_SUMMARY' }).success).toBe(true);
    expect(reportSchema.safeParse({ ...base, target: 'LESSON_SUMMARY', microLessonId: 1 }).success).toBe(false);
    expect(reportSchema.safeParse({ ...base, target: 'MICRO_LESSON_SUMMARY' }).success).toBe(false);
    expect(reportSchema.safeParse({ ...base, target: 'EXERCISE', exerciseId: 1 }).success).toBe(false);
    expect(reportQuerySchema.parse({ flow: 'puzzle_mix', sessionId: '5', target: 'EXERCISE', exerciseId: '7' })).toEqual({ flow: 'puzzle_mix', sessionId: 5, target: 'EXERCISE', exerciseId: 7 });
  });
});
