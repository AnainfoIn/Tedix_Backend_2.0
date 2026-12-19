import RepeatIcon from '@mui/icons-material/Repeat';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import {
  Alert, Box, ButtonBase, Chip, CircularProgress, Dialog, FormControl, IconButton, InputLabel, MenuItem, Select, Stack, TextField, Typography,
} from '@mui/material';
import { ReactNode, useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useInput } from 'react-admin';
import { ApiError, apiFetch } from '../../api';
import { Curriculum, loadCurriculum, Named, Path, PATH_KEYS, PathKey, pathFromServer, useCountry } from '../../curriculum/api';
import { C } from '../../theme';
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

type Choice = { id: number; name: string; microLessonName: string; lessonName?: string; questionType?: number | null; question?: string | null } & Quality;

/**
 * Choose AHA exercise: the Lessons menu's chooser (Grade and Subject, then Master › Main › Unit › Lesson columns, the
 * curriculum of the country in the top bar), with the chosen lesson's AHA exercises below. Picking one closes it.
 */
function ChooseAhaExercise({ start, selectedId, exclude, onClose, onPick }: {
  start: Path; selectedId: number | null; exclude?: number; onClose: () => void; onPick: (x: AhaExercise, unitId: number, path: Path) => void;
}) {
  const [path, setPath] = useState<Path>(start);
  const [tree, setTree] = useState<Curriculum | null>(null);
  const [ahaByUnit, setAhaByUnit] = useState<Map<number, number> | null>(null);
  const [data, setData] = useState<UnitData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);

  // The curriculum lists of the path (the first item of each level is filled in by the server, as in the Lessons menu).
  useEffect(() => {
    let live = true;
    loadCurriculum(path)
      .then((d) => { if (live) { setTree(d); setError(null); } })
      .catch((e) => live && fail(e, 'Could not load the curriculum'));
    return () => { live = false; };
  }, [JSON.stringify(path)]);
  const resolved: Path = tree ? pathFromServer(tree.path) : path;
  const grade = resolved.grade ?? null;
  const unit = resolved.unit ?? null;
  // A lesson counts only once the admin has clicked it (the server's first lesson is not a choice).
  const lesson = path.lesson ?? null;

  // How many AHA exercises each unit of the grade has (the Unit column).
  useEffect(() => {
    setAhaByUnit(null);
    if (!grade) return;
    let live = true;
    apiFetch<UnitRow[]>(`/weekly-challenge-exercises/units?gradeId=${grade}`)
      .then((d) => live && setAhaByUnit(new Map(d.map((u) => [u.id, u.aha]))))
      .catch((e) => live && fail(e, 'Could not load the units'));
    return () => { live = false; };
  }, [grade]);

  // The unit's AHA exercises (counted per lesson in the Lesson column).
  useEffect(() => {
    setData(null);
    if (!unit) return;
    let live = true;
    apiFetch<UnitData>(`/weekly-challenge-exercises/unit/${unit}${exclude ? `?exclude=${exclude}` : ''}`)
      .then((d) => live && setData(d))
      .catch((e) => live && fail(e, 'Could not load the unit’s AHA exercises'));
    return () => { live = false; };
  }, [unit, exclude]);
  const ahaInLesson = (id: number) => (data ? data.exercises.filter((x) => x.lessonId === id).length : null);
  const exercises = lesson && data ? data.exercises.filter((x) => x.lessonId === lesson) : [];
  const ahaText = (n: number | null | undefined) => (n == null ? '' : `${n} AHA exercise${n === 1 ? '' : 's'}`);

  /** The path down to `k` = id (deeper levels cleared, so the server fills in their first items again). */
  const below = (k: PathKey, id: number): Path => {
    const p: Path = {};
    for (const key of PATH_KEYS) {
      if (key === k) { p[key] = id; break; }
      p[key] = resolved[key];
    }
    return p;
  };
  const sel = (label: string, k: 'grade' | 'subject', rows: Named[]) => (
    <TextField select size="small" label={label} value={resolved[k] ?? ''} onChange={(e) => setPath(below(k, Number(e.target.value)))}
      slotProps={{ select: { native: true } }} sx={{ width: 180 }}>
      {!rows.length && <option value="">None</option>}
      {rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
    </TextField>
  );
  const col = (title: string, k: PathKey, rows: Named[], meta?: (r: Named) => string, leaf?: boolean): ReactNode => (
    <Box key={k} sx={{ border: `1px solid ${C.line}`, borderRadius: 3, overflow: 'hidden', minWidth: 0 }}>
      <Typography sx={{ px: 1.5, py: 1.25, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted, bgcolor: '#FAFAF8', borderBottom: `1px solid ${C.line}` }}>{title}</Typography>
      <Box sx={{ maxHeight: 260, overflowY: 'auto' }}>
        {rows.map((r) => {
          const on = leaf ? r.id === lesson : r.id === resolved[k];
          return (
            <ButtonBase key={r.id} onClick={() => setPath(below(k, r.id))} aria-pressed={on}
              sx={{ width: '100%', display: 'block', textAlign: 'left', px: 1.5, py: 1.25, minHeight: 44, borderBottom: '1px solid #F4F4F1',
                bgcolor: on ? C.blueSoft : C.panel, color: on ? C.blueDark : C.text, fontWeight: on ? 600 : 400, fontSize: 14 }}>
              {r.name}
              {meta && <Box component="span" sx={{ display: 'block', fontSize: 12, fontWeight: 400, color: C.muted }}>{meta(r)}</Box>}
            </ButtonBase>
          );
        })}
        {!rows.length && <Typography sx={{ px: 1.5, py: 1.75, color: C.muted, fontSize: 13 }}>None here.</Typography>}
      </Box>
    </Box>
  );

  return (
    <Dialog open onClose={onClose} maxWidth={false} PaperProps={{ sx: { width: 1080, maxWidth: '95vw', p: 2.25, borderRadius: 3, alignSelf: 'flex-start', mt: 8 } }} aria-label="Choose AHA exercise">
      <Stack spacing={1.75}>
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Typography sx={{ fontSize: 18, fontWeight: 700 }}>Choose AHA exercise</Typography>
          <IconButton aria-label="Close" onClick={onClose} size="small"><CloseIcon fontSize="small" /></IconButton>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {!tree ? <CircularProgress size={22} /> : (
          <>
            <Stack direction="row" spacing={1.25} flexWrap="wrap" useFlexGap alignItems="center">
              {sel('Grade', 'grade', tree.grades)}
              {sel('Subject', 'subject', tree.subjects)}
            </Stack>
            <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(200px, 1fr))', gap: 1.25, overflowX: 'auto' }}>
              {col('MASTER', 'master', tree.masters)}
              {col('MAIN', 'main', tree.mains)}
              {col('UNIT', 'unit', tree.units, (r) => (ahaByUnit ? ahaText(ahaByUnit.get(r.id) ?? 0) : ''))}
              {col('LESSON', 'lesson', tree.lessons, (r) => ahaText(ahaInLesson(r.id)), true)}
            </Box>
            <Box sx={{ border: `1px solid ${C.line}`, borderRadius: 3, overflow: 'hidden' }}>
              <Typography sx={{ px: 1.5, py: 1.25, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted, bgcolor: '#FAFAF8', borderBottom: `1px solid ${C.line}` }}>
                AHA EXERCISES{lesson ? ` · ${tree.lessons.find((l) => l.id === lesson)?.name ?? ''}` : ''}
              </Typography>
              <Box sx={{ maxHeight: 260, overflowY: 'auto' }}>
                {!lesson && <Typography sx={{ px: 1.5, py: 1.75, color: C.muted, fontSize: 13 }}>Choose a lesson to see its AHA exercises.</Typography>}
                {lesson && !data && !error && <Stack direction="row" spacing={1} alignItems="center" sx={{ px: 1.5, py: 1.75 }}><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">Loading…</Typography></Stack>}
                {lesson && data && !exercises.length && <Typography sx={{ px: 1.5, py: 1.75, color: C.muted, fontSize: 13 }}>This lesson has no AHA exercise. Mark an exercise AHA in Lessons, or choose another lesson.</Typography>}
                {exercises.map((x) => {
                  const on = x.id === selectedId;
                  return (
                    <ButtonBase key={x.id} onClick={() => onPick(x, unit!, path)} aria-pressed={on}
                      sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 1.5, textAlign: 'left', px: 1.5, py: 1.25, minHeight: 52, borderBottom: '1px solid #F4F4F1',
                        bgcolor: on ? C.blueSoft : C.panel }}>
                      <Box sx={{ flex: 1, minWidth: 0 }}>
                        <Typography sx={{ fontSize: 14, fontWeight: 600, color: on ? C.blueDark : C.text }} noWrap>{x.name}</Typography>
                        <Typography variant="caption" color="text.secondary" noWrap component="div">
                          {x.microLessonName}{x.question ? ` · ${plain(x.question).slice(0, 90)}` : ''}
                        </Typography>
                        <UsedIn usedIn={x.usedIn} />
                      </Box>
                      <TypeCode questionType={x.questionType} />
                      <Stack direction="row" spacing={0.5}><QualityChips x={x} /></Stack>
                    </ButtonBase>
                  );
                })}
              </Box>
            </Box>
          </>
        )}
      </Stack>
    </Dialog>
  );
}

/**
 * The weekly challenge's one AHA exercise (a card: clicking it opens Choose AHA exercise) and, in its own section, its week
 * (Monday to Sunday, the upcoming one by default; weeks the grade already has a challenge in cannot be picked). The API
 * takes the challenge's grade, lesson and the rest from the exercise and sets both dates from the week. An AHA exercise
 * can be used again in another week ("Also in"). `showWeek` false: the week is shown elsewhere (a live or closed challenge).
 */
export function AhaExerciseSection({ record, editable, lockedNote, showWeek = true }: { record?: Rec; editable: boolean; lockedNote?: string; showWeek?: boolean }) {
  const { setValue } = useFormContext();
  const selected = (useWatch({ name: EX.ids }) as number[] | undefined) ?? [];
  const weekStart = useWatch({ name: 'weekStartDate' }) as string | undefined;
  const isNew = !record?.id;
  const { fieldState, formState } = useInput({
    source: EX.ids,
    validate: editable ? (v: unknown) => (Array.isArray(v) && v.length === 1 ? undefined : 'Choose the AHA exercise') : undefined,
  });
  const globalCountry = useCountry();
  const num = (v: unknown) => (v ? Number(v) : undefined);
  // Where the chooser opens: the last place an exercise was picked, else the saved challenge's curriculum, else the top bar's country.
  const [startPath, setStartPath] = useState<Path | null>(() => (record?.id
    ? { country: num(record.countryId), grade: num(record.categoryId), subject: num(record.subCategoryId), master: num(record.courseId), main: num(record.mainId), unit: num(record.unitId), lesson: num(record.lessonId) }
    : null));
  const [open, setOpen] = useState(false);
  /** The unit of the chosen exercise: its grade's weeks, and the exercise's details. */
  const [unit, setUnit] = useState<number | null>(record?.unitId ? Number(record.unitId) : null);
  const [data, setData] = useState<UnitData | null>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);

  // Edit: the saved exercise (older challenges may have several).
  useEffect(() => {
    if (isNew) return;
    apiFetch<Choice[]>(`/weekly-challenge-exercises/${record!.id}`)
      .then((rows) => {
        const ids = rows.map((r) => r.id);
        setValue(EX.before, ids);
        setValue(EX.ids, ids);
        if (rows.length === 1) setChoice(rows[0]);
      })
      .catch((e) => fail(e, 'Could not load the exercise of this challenge'));
  }, [isNew, record, setValue]);

  useEffect(() => {
    setData(null);
    if (!unit) return;
    let live = true;
    apiFetch<UnitData>(`/weekly-challenge-exercises/unit/${unit}${record?.id ? `?exclude=${record.id}` : ''}`)
      .then((d) => live && setData(d))
      .catch((e) => live && fail(e, 'Could not load the weeks of the grade'));
    return () => { live = false; };
  }, [unit, record?.id]);

  // The chosen exercise, with its lesson when the unit's list has it.
  const picked: Choice | null = selected.length === 1 && choice?.id === selected[0]
    ? { ...choice, ...(data?.exercises.find((x) => x.id === choice.id) ?? {}) }
    : null;
  // Publishing is unavailable while the chosen exercise has no question.
  const blank = picked?.hasQuestion === false ? 1 : 0;
  useEffect(() => { setValue(EX.blank, blank); }, [blank, setValue]);

  const pick = (x: AhaExercise, unitId: number, path: Path) => {
    setChoice(x);
    setUnit(unitId);
    setStartPath(path);
    setValue(EX.ids, [x.id], { shouldDirty: true, shouldValidate: true, shouldTouch: true });
    setOpen(false);
  };
  const showError = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message;

  // The week: the saved one, else the first free week of the exercise's grade.
  const weeks = data?.weeks ?? [];
  const saved = record?.weekStartDate ? new Date(String(record.weekStartDate)).toISOString() : null;
  const options = saved && !weeks.some((w) => new Date(w.start).toISOString() === saved)
    ? [{ start: saved, end: String(record!.weekEndDate), taken: null }, ...weeks]
    : weeks;
  const current = weekStart ? new Date(weekStart).toISOString() : '';
  useEffect(() => {
    if (!editable || !weeks.length) return;
    // None yet, or the grade changed and that week is taken: the first free week.
    const now = weeks.find((w) => new Date(w.start).toISOString() === current);
    if (current && !now?.taken) return;
    const free = weeks.find((w) => !w.taken);
    if (free) setValue('weekStartDate', new Date(free.start).toISOString(), { shouldDirty: true });
  }, [editable, current, weeks, setValue]);
  const chosenWeek = options.find((w) => new Date(w.start).toISOString() === current);
  const allTaken = weeks.length > 0 && weeks.every((w) => w.taken);

  return (
    <>
      <Section title="AHA exercise" subtitle="One AHA exercise. The challenge’s grade, unit and lesson are the exercise’s own." id="exercises">
        {error && <Alert severity="error" sx={{ mb: 1.5 }}>{error}</Alert>}
        <ButtonBase onClick={() => setOpen(true)} disabled={!editable} aria-label={picked ? `AHA exercise: ${picked.name}. Change` : 'Choose the AHA exercise'}
          sx={{ width: '100%', display: 'flex', alignItems: 'center', gap: 1.5, textAlign: 'left', px: 2, py: 1.5, borderRadius: 3,
            border: `1px solid ${showError ? '#D32F2F' : C.line}`, bgcolor: C.panel, '&:hover': editable ? { borderColor: C.blue, bgcolor: '#FAFBFD' } : {} }}>
          {picked ? (
            <>
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography sx={{ fontSize: 15, fontWeight: 600, color: C.text }} noWrap>{picked.name}</Typography>
                <Typography variant="caption" color="text.secondary" noWrap component="div">
                  {[picked.lessonName, picked.microLessonName].filter(Boolean).join(' · ')}{picked.question ? ` · ${plain(picked.question).slice(0, 80)}` : ''}
                </Typography>
                <UsedIn usedIn={picked.usedIn} />
              </Box>
              {picked.questionType !== undefined && <TypeCode questionType={picked.questionType ?? null} />}
              <Stack direction="row" spacing={0.5}><QualityChips x={picked} /></Stack>
            </>
          ) : (
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 15, fontWeight: 600, color: selected.length > 1 ? C.text : C.blue }}>
                {selected.length > 1 ? `${selected.length} exercises (saved before the one-exercise rule)` : 'Choose the AHA exercise'}
              </Typography>
              <Typography variant="caption" color="text.secondary" component="div">
                {selected.length > 1 ? 'It keeps them unless you choose one AHA exercise.' : 'Grade › Subject › Master › Main › Unit › Lesson, then one of its AHA exercises'}
              </Typography>
            </Box>
          )}
          {editable && <ChevronRightIcon sx={{ color: C.muted }} />}
        </ButtonBase>
        {!editable && lockedNote && <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1 }}>{lockedNote}</Typography>}
        {showError && <Typography sx={{ color: '#D32F2F', fontSize: 12, mt: 0.5 }}>{showError}</Typography>}
        {open && (
          <ChooseAhaExercise start={startPath ?? (globalCountry ? { country: globalCountry } : {})} selectedId={selected.length === 1 ? selected[0] : null}
            exclude={record?.id ? Number(record.id) : undefined} onClose={() => setOpen(false)} onPick={pick} />
        )}
      </Section>
      {showWeek && (
        <Section title="Week" subtitle={`Monday 00:00 to Sunday 23:59, India time. One weekly challenge per grade and week.`} id="week">
          {!unit ? (
            <Typography variant="body2" color="text.secondary">Choose the AHA exercise first: the weeks free for its grade appear here.</Typography>
          ) : !data ? (
            !error && <Stack direction="row" spacing={1} alignItems="center"><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">Loading…</Typography></Stack>
          ) : (
            <>
              {allTaken && (
                <Alert severity="warning" sx={{ mb: 1.5 }}>This grade already has a weekly challenge in each of the next {weeks.length} weeks. Only one weekly challenge per grade and week is allowed.</Alert>
              )}
              <FormControl size="small" fullWidth disabled={!editable}>
                <InputLabel id="wc-week">Week</InputLabel>
                <Select labelId="wc-week" label="Week" value={chosenWeek ? current : ''}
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
                  {chosenWeek ? `${fmtDateTime(chosenWeek.start)} → ${fmtDateTime(chosenWeek.end)}. ` : ''}
                  {data.unit.gradeName ? `Weeks of grade ${data.unit.gradeName}; ` : ''}a published or closed challenge keeps its week.
                </Typography>
              </FormControl>
            </>
          )}
        </Section>
      )}
    </>
  );
}
