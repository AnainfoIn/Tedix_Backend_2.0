/**
 * Reports, ratings and feedback of the six flows: what a student can pick, how it is stored, and what the XP is given for.
 * Rails' events and XP (10 each, philantropist): `report_a_problem`, `rate`, `feedback`. None is in BOOSTED_XP_KEYS, so a
 * Shield never multiplies them.
 */
export const FEEDBACK_XP_KEYS = { report: 'report_a_problem', rating: 'rate', feedback: 'feedback' } as const;

/** Different items a student can earn report XP for in one day (India time, as Rails REPORT_XP_DAILY_LIMIT). */
export const REPORT_XP_DAILY_LIMIT = 5;
export const OTHER_TEXT_MAX = 500;
export const FEEDBACK_TEXT_MAX = 1000;

export const REPORT_TARGETS = ['EXERCISE', 'MICRO_LESSON_SUMMARY', 'LESSON_SUMMARY'] as const;
export type ReportTarget = (typeof REPORT_TARGETS)[number];

/** The options for an exercise. The text is what Admin sees and what the `problem` column holds; the app shows its own translation. */
export const EXERCISE_REASONS = {
  QUESTION_UNCLEAR: 'The question is difficult to understand',
  CORRECT_ANSWER_MISSING: 'The correct answer is missing',
  MARKED_ANSWER_WRONG: 'The marked answer is wrong',
  SOLUTION_UNCLEAR: 'The solution is not clear',
  HINT_UNCLEAR: 'The hint is not clear',
  CONTENT_NOT_DISPLAYED: 'An image or formula is not displayed',
  OTHER: 'Other',
} as const;

/** The options for a summary video (of a micro lesson or of the lesson). */
export const SUMMARY_REASONS = {
  VIDEO_NOT_LOADING: 'The video is not loading',
  VIDEO_POOR_QUALITY: 'The video quality is poor',
  AUDIO_MISSING: 'The audio is missing',
  AUDIO_INCORRECT: "The audio doesn't sound correct",
  AUDIO_OUT_OF_SYNC: 'Video and audio are out of sync',
  DISPLAY_PROBLEM: 'Text or images are not displayed correctly',
  OTHER: 'Other',
} as const;

export type ReportReason = keyof typeof EXERCISE_REASONS | keyof typeof SUMMARY_REASONS;
export const REPORT_REASONS = [...new Set([...Object.keys(EXERCISE_REASONS), ...Object.keys(SUMMARY_REASONS)])] as [ReportReason, ...ReportReason[]];

export const reasonsOf = (target: ReportTarget): Partial<Record<ReportReason, string>> => (target === 'EXERCISE' ? EXERCISE_REASONS : SUMMARY_REASONS);

const OTHER_PREFIX = 'Other: ';

/** The stored text: one reason per line, in the order of the options, "Other: <text>" last. The same choice always gives the same text. */
export function problemText(target: ReportTarget, reasons: ReportReason[], otherText?: string | null): string {
  const picked = new Set(reasons);
  return (Object.entries(reasonsOf(target)) as [ReportReason, string][])
    .filter(([code]) => picked.has(code))
    .map(([code, text]) => (code === 'OTHER' ? OTHER_PREFIX + (otherText ?? '').replace(/\s+/g, ' ').trim() : text))
    .join('\n');
}

/** The choice back from the stored text (GET /reports). */
export function parseProblem(target: ReportTarget, problem: string | null): { reasons: ReportReason[]; otherText: string | null } {
  const byText = new Map((Object.entries(reasonsOf(target)) as [ReportReason, string][]).map(([code, text]) => [text, code]));
  const reasons: ReportReason[] = [];
  let otherText: string | null = null;
  for (const line of (problem ?? '').split('\n')) {
    if (line.startsWith(OTHER_PREFIX)) {
      reasons.push('OTHER');
      otherText = line.slice(OTHER_PREFIX.length);
    } else if (byText.has(line)) reasons.push(byText.get(line)!);
  }
  return { reasons, otherText };
}
