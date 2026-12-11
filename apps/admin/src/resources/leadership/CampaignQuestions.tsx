import { Alert, AlertTitle, Box, Chip, LinearProgress, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { useEffect, useRef, useState } from 'react';
import { useWatch } from 'react-hook-form';
import { apiFetch } from '../../api';
import { Rec, Section, fmtDateTime, uniq } from './shared';

/**
 * The 20 questions of a Periodic / Special Arena campaign (the API's campaign-plan): the same for every student. Shown in
 * the form (live, as the lessons change) and on the campaign page (the frozen ones). The server checks the same rules on
 * save: a lesson without Challenge exercises, or a selection that cannot make 20, is never saved.
 */

export const QUESTION_COUNT = 20;

/** A lesson as the picker lists it (GET /campaign-plan/lessons). */
export interface PlanLessonOption {
  id: number;
  name: string;
  unitId: number | null;
  unitName: string | null;
  startDate: string | null;
  endDate: string | null;
  challengeExercises: number;
  eligible: boolean;
}

export const fetchPlanLessons = (query: { unitIds?: unknown[]; ids?: unknown[] }) => {
  const params = new URLSearchParams();
  if (query.unitIds?.length) params.set('unitIds', uniq(query.unitIds).join(','));
  if (query.ids?.length) params.set('ids', uniq(query.ids).join(','));
  return apiFetch<PlanLessonOption[]>(`/campaign-plan/lessons?${params}`);
};

/** How a lesson reads in the picker: its Challenge exercises, or why it can't be picked. */
export const eligibilityText = (o: Pick<PlanLessonOption, 'challengeExercises'>) =>
  o.challengeExercises > 0 ? `${o.challengeExercises} Challenge exercise${o.challengeExercises === 1 ? '' : 's'}` : 'not eligible: no Challenge exercises';

interface Slot { position: number; exerciseId: number; lessonId: number; source: 'challenge' | 'template'; exerciseName: string; lessonName: string }
interface Plan {
  ok: boolean;
  count: number;
  slots: Slot[];
  lessons: Array<{ lessonId: number; name: string; eligible: boolean; challengeExercises: number; usable: number; regular: number; templates: number; questions: number; fromChallenge: number; fromTemplates: number }>;
  templates: Array<{ exerciseId: number; name: string; lessonId: number; possible: number; questions: number; extra: number }>;
  totals: { challengeExercises: number; fromChallenge: number; fromTemplates: number; possible: number };
  problems: string[];
  notes: string[];
}

function Breakdown({ plan }: { plan: Plan }) {
  const lessonName = new Map(plan.lessons.map((l) => [l.lessonId, l.name]));
  return (
    <>
      <Typography variant="subtitle2" sx={{ mt: 1 }}>By lesson</Typography>
      <Table size="small">
        <TableHead>
          <TableRow>
            <TableCell sx={{ pl: 0 }}>Lesson</TableCell>
            <TableCell align="right">Challenge exercises</TableCell>
            <TableCell align="right">Usable (Regular + Template)</TableCell>
            <TableCell align="right">Questions</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {plan.lessons.map((l) => (
            <TableRow key={l.lessonId}>
              <TableCell sx={{ pl: 0 }}>
                {l.name} {!l.eligible && <Chip size="small" color="error" variant="outlined" label="Not eligible" sx={{ ml: 0.5 }} />}
              </TableCell>
              <TableCell align="right">{l.challengeExercises}</TableCell>
              <TableCell align="right">{l.usable} ({l.regular} + {l.templates})</TableCell>
              <TableCell align="right">
                <b>{l.questions}</b>
                {l.fromTemplates > 0 && <Typography component="span" variant="caption" color="text.secondary"> ({l.fromChallenge} + {l.fromTemplates} from Templates)</Typography>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {plan.templates.length > 0 && (
        <>
          <Typography variant="subtitle2" sx={{ mt: 2 }}>Templates</Typography>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell sx={{ pl: 0 }}>Template</TableCell>
                <TableCell>Lesson</TableCell>
                <TableCell align="right">Different questions possible</TableCell>
                <TableCell align="right">Questions used</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {plan.templates.map((t) => (
                <TableRow key={t.exerciseId}>
                  <TableCell sx={{ pl: 0 }}>{t.name}</TableCell>
                  <TableCell>{lessonName.get(t.lessonId) ?? `#${t.lessonId}`}</TableCell>
                  <TableCell align="right">{t.possible >= plan.count ? `${plan.count}+` : t.possible}</TableCell>
                  <TableCell align="right">{t.questions}{t.extra > 0 && <Typography component="span" variant="caption" color="text.secondary"> (1 + {t.extra} generated)</Typography>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </>
  );
}

/** Form: the 20 questions the selected lessons make, recalculated when they change (nothing is saved here). */
export function QuestionPlanPreview({ locked }: { locked: boolean }) {
  const lessonIds = ((useWatch({ name: 'lessonIds' }) as unknown[] | undefined) ?? []).map(Number).filter(Boolean);
  const key = JSON.stringify(uniq(lessonIds));
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (!lessonIds.length) {
      setPlan(null);
      return;
    }
    const mine = ++seq.current;
    setBusy(true);
    const t = setTimeout(() => {
      apiFetch<Plan>('/campaign-plan/preview', { method: 'POST', body: JSON.stringify({ lessonIds: uniq(lessonIds) }) })
        .then((p) => mine === seq.current && (setPlan(p), setError(null)))
        .catch((e) => mine === seq.current && setError((e as Error).message))
        .finally(() => mine === seq.current && setBusy(false));
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return (
    <Box sx={{ mt: 2, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 2 }}>
      <Typography variant="subtitle1">Questions ({QUESTION_COUNT} per session, the same for every student)</Typography>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
        Only exercises with the Challenge tick are used. With fewer than {QUESTION_COUNT}, the Templates among them generate the rest, each within the different
        questions its ranges allow. {locked ? 'The lessons are locked: the questions are frozen.' : 'Saved with the campaign; frozen once it is live.'}
      </Typography>
      {busy && <LinearProgress sx={{ mb: 1 }} />}
      {!lessonIds.length && <Typography variant="body2" color="text.secondary">Pick lessons to see the questions they make.</Typography>}
      {error && <Alert severity="error">{error}</Alert>}
      {plan && lessonIds.length > 0 && (
        <>
          {plan.ok ? (
            <Alert severity="success" sx={{ mb: 1 }}>
              <AlertTitle>{plan.count} questions ready</AlertTitle>
              {plan.totals.fromChallenge} Challenge exercise{plan.totals.fromChallenge === 1 ? '' : 's'}
              {plan.totals.fromTemplates > 0 ? ` + ${plan.totals.fromTemplates} generated from Templates` : ''}
              {plan.totals.challengeExercises > plan.count ? ` (${plan.count} of ${plan.totals.challengeExercises} available, spread over the lessons)` : ''}.
            </Alert>
          ) : (
            <Alert severity="error" sx={{ mb: 1 }}>
              <AlertTitle>This selection cannot be saved</AlertTitle>
              {plan.problems.map((p) => <div key={p}>{p}</div>)}
            </Alert>
          )}
          {plan.notes.map((n) => <Typography key={n} variant="caption" color="text.secondary" component="div">{n}</Typography>)}
          <Breakdown plan={plan} />
        </>
      )}
    </Box>
  );
}

/** Campaign page: the frozen questions, in the order students get them. */
export function FrozenQuestions({ record }: { record: Rec }) {
  const [data, setData] = useState<{ available: boolean; frozenAt: string | null; plan: { slots: Slot[] } | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<typeof data>(`/campaign-plan/${record.id}`).then(setData).catch((e) => setError((e as Error).message));
  }, [record.id, record.updatedAt]);
  const slots = data?.plan?.slots ?? [];
  const byLesson = new Map<string, number>();
  for (const s of slots) byLesson.set(s.lessonName, (byLesson.get(s.lessonName) ?? 0) + 1);
  return (
    <Section title={`Questions (${QUESTION_COUNT})`} subtitle="The same questions, in the same order, for every student. A Template's values are drawn per session.">
      {error && <Alert severity="error">{error}</Alert>}
      {data && !data.available && <Alert severity="info">Needs database change 014 to freeze the questions.</Alert>}
      {data?.available && !slots.length && (
        <Alert severity="info">Not frozen yet: they are frozen when the lessons are saved or the campaign is published (or at the first student's start for a campaign made in the old admin).</Alert>
      )}
      {slots.length > 0 && (
        <>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap sx={{ mb: 1 }}>
            {[...byLesson.entries()].map(([name, n]) => <Chip key={name} size="small" label={`${name}: ${n}`} />)}
            <Chip size="small" variant="outlined" label={`${slots.filter((s) => s.source === 'template').length} generated from Templates`} />
          </Stack>
          <Table size="small">
            <TableBody>
              {slots.map((s) => (
                <TableRow key={s.position}>
                  <TableCell sx={{ pl: 0, width: 32, color: 'text.secondary' }}>{s.position}</TableCell>
                  <TableCell>{s.exerciseName}</TableCell>
                  <TableCell sx={{ color: 'text.secondary' }}>{s.lessonName}</TableCell>
                  <TableCell align="right">{s.source === 'template' ? <Chip size="small" variant="outlined" label="Template question" /> : <Chip size="small" label="Challenge" />}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {data?.frozenAt && <Typography variant="caption" color="text.secondary">Frozen {fmtDateTime(data.frozenAt)}</Typography>}
        </>
      )}
    </Section>
  );
}
