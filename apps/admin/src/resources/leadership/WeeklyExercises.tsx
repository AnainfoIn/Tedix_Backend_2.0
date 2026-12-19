import RepeatIcon from '@mui/icons-material/Repeat';
import {
  Alert, Box, Chip, CircularProgress, FormControl, InputLabel, MenuItem, Radio, Select, Stack, Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useInput } from 'react-admin';
import { ApiError, apiFetch } from '../../api';
import { loadCurriculum, Named, useCountry } from '../../curriculum/api';
import { typeOf } from '../../workspace/exerciseModel';
import { Rec, Section, fmtDateTime } from './shared';
import { APP_TIME_ZONE } from '../../time';

/** Another weekly challenge (Draft, Published or Closed) an exercise is in: the "Also in" hint. */
export type Usage = { id: number; title: string; status: number; weekStartDate: string | null; weekEndDate: string | null };
/** What the API says of an exercise's state: no question blocks publishing, Needs review only warns. */
type Quality = { hasQuestion?: boolean; needsReview?: boolean; usedIn?: Usage[] };
/** An AHA exercise of a unit (GET /weekly-challenge-exercises/unit/:id). */
export type AhaExercise = {
  id: number; name: string; questionType: number | null; question: string | null;
  lessonId: number; lessonName: string; microLessonId: number; microLessonName: string;
} & Quality;
type Week = { start: string; end: string; taken: { id: number; title: string; status: number } | null };
type UnitData = {
  unit: { id: number; name: string; gradeId: number; gradeName: string | null };
  upcomingWeek: Week;
  /** The weeks that can be picked (upcoming first), each with the grade's challenge in it, if any. */
  weeks: Week[];
  exercises: AhaExercise[];
};
const STATUS_WORD = ['Draft', 'Published', 'Closed'];
const dayOf = (iso: string) => new Date(iso).toLocaleDateString(undefined, { timeZone: APP_TIME_ZONE, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
type UnitRow = { id: number; name: string; path: string; aha: number };

/** Form values kept next to exerciseIds (not sent to the API: see onlyChanged in weeklyChallenges.tsx). */
export const EX = {
  ids: 'exerciseIds',
  /** The challenge's saved exercises (edit), to send exerciseIds only when they changed. */
  before: '_exerciseIdsBefore',
  /** How many selected exercises have no question: Publishing is unavailable while it is above 0. */
  blank: '_exercisesWithoutQuestion',
} as const;

export const sameIds = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Number(x) === Number(b[i]));

export const plain = (html: string | null) => (html ? String(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : '');
const chip = (bg: string, fg: string) => ({ height: 22, fontSize: 11.5, fontWeight: 600, bgcolor: bg, color: fg });

const usageState = (u: Usage) =>
  u.status === 2 ? 'Closed' : u.status === 1 ? (u.weekEndDate && new Date(u.weekEndDate) <= new Date() ? 'Ended' : 'Published') : 'Draft';

/** "No question" (publishing is blocked) and "Needs review" (a warning) chips. */
export function QualityChips({ x }: { x: Quality }) {
  return (
    <>
      {x.hasQuestion === false && <Chip size="small" label="No question" title="Add the question in Lessons before publishing" sx={chip('#FDECEC', '#B3261E')} />}
      {x.needsReview && <Chip size="small" label="Needs review" title="Its question type still needs checking (Lessons > Check type)" sx={chip('#FFF4E0', '#8A4B00')} />}
    </>
  );
}

/** "Also in …": the other weekly challenges this exercise is in, any status. */
export function UsedIn({ usedIn }: { usedIn?: Usage[] }) {
  if (!usedIn?.length) return null;
  const [first, ...rest] = usedIn;
  return (
    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ minWidth: 0, color: 'text.secondary' }} title={usedIn.map((u) => `${u.title} (${usageState(u)})`).join('\n')}>
      <RepeatIcon sx={{ fontSize: 14, flexShrink: 0 }} aria-hidden />
      <Typography variant="caption" noWrap component="div">
        Also in {first.title} ({usageState(first)}){rest.length ? ` and ${rest.length} more` : ''}
      </Typography>
    </Stack>
  );
}

function TypeCode({ questionType }: { questionType: number | null }) {
  if (questionType == null) return <Typography variant="caption" color="text.secondary">—</Typography>;
  const t = typeOf(questionType);
  return (
    <Stack direction="row" spacing={0.75} alignItems="center" sx={{ minWidth: 0 }}>
      <Box component="span" sx={{ font: "500 11px 'Roboto Mono', ui-monospace, monospace", bgcolor: '#eceff1', color: '#263238', borderRadius: '3px', px: '5px', py: '1px' }}>{t.n}</Box>
      <Typography variant="caption" color="text.secondary" noWrap>{t.name}</Typography>
    </Stack>
  );
}

/**
 * The weekly challenge's one AHA exercise and its week: the admin picks the Grade, then a Unit (only units with AHA
 * exercises), then one AHA exercise of the unit, and the week (Monday to Sunday, the upcoming one by default; weeks the
 * grade already has a challenge in cannot be picked). The API takes the challenge's lesson, unit and the rest from the
 * exercise and sets both dates from the week. An AHA exercise can be used again in another week ("Also in").
 */
export function AhaExerciseSection({ record, editable, lockedNote }: { record?: Rec; editable: boolean; lockedNote?: string }) {
  const { setValue } = useFormContext();
  const selected = (useWatch({ name: EX.ids }) as number[] | undefined) ?? [];
  const weekStart = useWatch({ name: 'weekStartDate' }) as string | undefined;
  const isNew = !record?.id;
  const { fieldState, formState } = useInput({
    source: EX.ids,
    validate: editable ? (v: unknown) => (Array.isArray(v) && v.length === 1 ? undefined : 'Choose the AHA exercise') : undefined,
  });
  const globalCountry = useCountry();
  const [grades, setGrades] = useState<Named[] | null>(null);
  const [grade, setGrade] = useState<number | null>(record?.categoryId ? Number(record.categoryId) : null);
  const [units, setUnits] = useState<UnitRow[] | null>(null);
  const [unit, setUnit] = useState<number | null>(record?.unitId ? Number(record.unitId) : null);
  const [data, setData] = useState<UnitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);

  // Edit: the saved exercise (older challenges may have several).
  useEffect(() => {
    if (isNew) return;
    apiFetch<Array<{ id: number }>>(`/weekly-challenge-exercises/${record!.id}`)
      .then((rows) => {
        const ids = rows.map((r) => r.id);
        setValue(EX.before, ids);
        setValue(EX.ids, ids);
      })
      .catch((e) => fail(e, 'Could not load the exercise of this challenge'));
  }, [isNew, record, setValue]);

  // The grades of the country picked in the top bar (else the first country).
  useEffect(() => {
    let live = true;
    loadCurriculum(globalCountry ? { country: globalCountry } : {})
      .then((d) => live && setGrades(d.grades))
      .catch((e) => live && fail(e, 'Could not load the grades'));
    return () => { live = false; };
  }, [globalCountry]);

  useEffect(() => {
    setUnits(null);
    if (!grade) return;
    let live = true;
    apiFetch<UnitRow[]>(`/weekly-challenge-exercises/units?gradeId=${grade}`)
      .then((d) => live && setUnits(d))
      .catch((e) => live && fail(e, 'Could not load the units'));
    return () => { live = false; };
  }, [grade]);

  useEffect(() => {
    setData(null);
    if (!unit) return;
    let live = true;
    apiFetch<UnitData>(`/weekly-challenge-exercises/unit/${unit}${record?.id ? `?exclude=${record.id}` : ''}`)
      .then((d) => live && setData(d))
      .catch((e) => live && fail(e, 'Could not load the unit’s AHA exercises'));
    return () => { live = false; };
  }, [unit, record?.id]);

  // Publishing is unavailable while the chosen exercise has no question.
  const picked = data?.exercises.find((x) => x.id === selected[0]);
  useEffect(() => {
    setValue(EX.blank, picked && picked.hasQuestion === false ? 1 : 0);
  }, [picked, setValue]);

  const pick = (id: number) => setValue(EX.ids, [id], { shouldDirty: true, shouldValidate: true, shouldTouch: true });
  const showError = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message;
  // The week: the saved one, else the first free week once the unit (and so the grade) is known.
  const weeks = data?.weeks ?? [];
  const saved = record?.weekStartDate ? new Date(String(record.weekStartDate)).toISOString() : null;
  const options = saved && !weeks.some((w) => new Date(w.start).toISOString() === saved)
    ? [{ start: saved, end: String(record!.weekEndDate), taken: null }, ...weeks]
    : weeks;
  const current = weekStart ? new Date(weekStart).toISOString() : '';
  useEffect(() => {
    if (!editable || current || !weeks.length) return;
    const free = weeks.find((w) => !w.taken);
    if (free) setValue('weekStartDate', new Date(free.start).toISOString(), { shouldDirty: true });
  }, [editable, current, weeks, setValue]);
  const chosen = options.find((w) => new Date(w.start).toISOString() === current);
  const allTaken = weeks.length > 0 && weeks.every((w) => w.taken);

  return (
    <Section title="AHA exercise" subtitle="Pick the grade and unit, then one AHA exercise. The lesson is the exercise’s own." id="exercises">
      {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
      {!editable && lockedNote && <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>{lockedNote}</Typography>}
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 1.5, sm: 2 }} sx={{ mb: 1.5 }}>
        <FormControl size="small" fullWidth disabled={!editable || !grades}>
          <InputLabel id="wc-grade">Grade</InputLabel>
          <Select labelId="wc-grade" label="Grade" value={grades?.some((g) => g.id === grade) ? grade : ''}
            onChange={(e) => { setGrade(Number(e.target.value) || null); setUnit(null); }}>
            {(grades ?? []).map((g) => <MenuItem key={g.id} value={g.id}>{g.name}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControl size="small" fullWidth disabled={!editable || !units}>
          <InputLabel id="wc-unit">Unit</InputLabel>
          <Select labelId="wc-unit" label="Unit" value={units?.some((u) => u.id === unit) ? unit : ''} onChange={(e) => setUnit(Number(e.target.value) || null)}>
            {(units ?? []).map((u) => (
              <MenuItem key={u.id} value={u.id}>
                <Box sx={{ minWidth: 0 }}>
                  <Typography variant="body2" noWrap>{u.name} · {u.aha} AHA</Typography>
                  <Typography variant="caption" color="text.secondary" noWrap component="div">{u.path}</Typography>
                </Box>
              </MenuItem>
            ))}
          </Select>
        </FormControl>
      </Stack>
      {grade && units && !units.length && <Typography variant="body2" color="text.secondary">No unit of this grade has an AHA exercise yet. Mark an exercise AHA in Lessons first.</Typography>}
      {allTaken && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>This grade already has a weekly challenge in each of the next {weeks.length} weeks. Only one weekly challenge per grade and week is allowed.</Alert>
      )}
      {unit && !data && !error && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">Loading…</Typography></Stack>}
      {data && !data.exercises.length && <Typography variant="body2" color="text.secondary">This unit has no AHA exercise.</Typography>}
      <Box role="radiogroup" aria-label="AHA exercise">
        {data?.exercises.map((x, i) => {
          const on = selected.length === 1 && selected[0] === x.id;
          return (
            <Stack key={x.id} direction="row" spacing={1.5} alignItems="center" component="label"
              sx={{ py: 0.75, borderTop: i ? '1px solid #F1F1EE' : 'none', cursor: editable ? 'pointer' : 'default' }}>
              <Radio size="small" checked={on} disabled={!editable} onChange={() => pick(x.id)} inputProps={{ 'aria-label': x.name }} />
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{x.name}</Typography>
                <Typography variant="caption" color="text.secondary" noWrap component="div">
                  {x.lessonName} · {x.microLessonName}{x.question ? ` · ${plain(x.question).slice(0, 80)}` : ''}
                </Typography>
                <UsedIn usedIn={x.usedIn} />
              </Box>
              <TypeCode questionType={x.questionType} />
              <Stack direction="row" spacing={0.5}><QualityChips x={x} /></Stack>
            </Stack>
          );
        })}
      </Box>
      {selected.length > 1 && (
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>
          Saved before the one-exercise rule with {selected.length} exercises: it keeps them unless you choose one AHA exercise.
        </Typography>
      )}
      {showError && <Typography sx={{ color: '#D32F2F', fontSize: 12, mt: 0.5 }}>{showError}</Typography>}
      {data && (
        <FormControl size="small" fullWidth disabled={!editable} sx={{ mt: 2 }}>
          <InputLabel id="wc-week">Week</InputLabel>
          <Select labelId="wc-week" label="Week" value={chosen ? current : ''}
            onChange={(e) => setValue('weekStartDate', String(e.target.value), { shouldDirty: true })}>
            {options.map((w) => {
              const iso = new Date(w.start).toISOString();
              return (
                <MenuItem key={iso} value={iso} disabled={!!w.taken}>
                  {dayOf(w.start)} → {dayOf(w.end)}
                  {w.taken ? ` · taken by “${w.taken.title}” (${STATUS_WORD[w.taken.status] ?? 'saved'})` : ''}
                </MenuItem>
              );
            })}
          </Select>
          <Typography variant="caption" color="text.secondary" sx={{ mt: 0.5, ml: 1.75 }}>
            {chosen ? `Monday 00:00 to Sunday 23:59, India time (${fmtDateTime(chosen.start)} → ${fmtDateTime(chosen.end)}). ` : ''}
            One weekly challenge per grade and week; a published or closed one keeps its week.
          </Typography>
        </FormControl>
      )}
    </Section>
  );
}
