import AddIcon from '@mui/icons-material/Add';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesomeOutlined';
import CloseIcon from '@mui/icons-material/Close';
import ArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import ArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import RepeatIcon from '@mui/icons-material/Repeat';
import RestartAltIcon from '@mui/icons-material/RestartAlt';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import {
  Alert, AlertTitle, Box, Button, Checkbox, Chip, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel,
  IconButton, Stack, Switch, TextField, Tooltip, Typography,
} from '@mui/material';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import { useInput } from 'react-admin';
import { useLocation } from 'react-router-dom';
import { ApiError, apiFetch } from '../../api';
import { typeOf } from '../../workspace/exerciseModel';
import { Rec, Section } from './shared';

/** Another weekly challenge (Draft, Published or Closed) an exercise is in: the "Also in" hint. */
export type Usage = { id: number; title: string; status: number; weekStartDate: string | null; weekEndDate: string | null };
/** What the API says of an exercise's state: no question blocks publishing, Needs review only warns. */
type Quality = { hasQuestion?: boolean; needsReview?: boolean; usedIn?: Usage[] };
/** An exercise of the challenge's lesson (GET /weekly-challenge-exercises/lesson/:id). */
export type LessonExercise = {
  id: number; name: string; questionType: number | null; question: string | null;
  microLessonId: number; microLessonName: string; isChallenge: boolean;
} & Quality;
type LessonData = { lesson: { id: number; name: string }; exercises: LessonExercise[] };
type Picked = { id: number; name: string; questionType: number | null; question: string | null; microLessonId: number; microLessonName: string } & Quality;

/** Form values kept next to exerciseIds (not sent to the API: see onlyChanged in weeklyChallenges.tsx). */
export const EX = {
  ids: 'exerciseIds',
  /** The challenge's saved exercises (edit), to send exerciseIds only when they changed. */
  before: '_exerciseIdsBefore',
  /** Set when the admin picks a lesson: select that lesson's Challenge exercises once it is loaded. */
  auto: '_autoSelectExercises',
  /** Exercises added from Lessons to an existing Draft, shown as New until saved. */
  added: '_addedExerciseIds',
  /** How many selected exercises have no question: Publishing is unavailable while it is above 0. */
  blank: '_exercisesWithoutQuestion',
} as const;

export const sameIds = (a: unknown, b: unknown) =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => Number(x) === Number(b[i]));

const plain = (html: string | null) => (html ? String(html).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim() : '');
const chip = (bg: string, fg: string) => ({ height: 22, fontSize: 11.5, fontWeight: 600, bgcolor: bg, color: fg });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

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
 * Exercises of a weekly challenge, below its lesson in the create and edit forms. Picking a lesson
 * selects its exercises ticked Challenge; the admin reviews the list, removes or adds exercises of
 * the lesson, and the selection is saved with the challenge (exerciseIds).
 */
export function WeeklyExercisesSection({ record, editable, lockedNote }: { record?: Rec; editable: boolean; lockedNote?: string }) {
  const { setValue, getValues } = useFormContext();
  const location = useLocation();
  const lessonId = Number(useWatch({ name: 'lessonId' })) || null;
  const selected = (useWatch({ name: EX.ids }) as number[] | undefined) ?? undefined;
  const added = (useWatch({ name: EX.added }) as number[] | undefined) ?? [];
  const isNew = !record?.id;
  const { fieldState, formState } = useInput({
    source: EX.ids,
    validate: editable ? (v: unknown) => (Array.isArray(v) && v.length ? undefined : 'Pick at least one exercise') : undefined,
  });

  const [lesson, setLesson] = useState<LessonData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Picked[] | null>(null);
  const [note, setNote] = useState<{ severity: 'info' | 'success'; text: string } | null>(null);
  const [removed, setRemoved] = useState<{ id: number; index: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const started = useRef(false);

  // The lesson's exercises, whenever the lesson changes.
  useEffect(() => {
    setLesson(null);
    setLoadError(null);
    if (!lessonId) return;
    let live = true;
    apiFetch<LessonData>(`/weekly-challenge-exercises/lesson/${lessonId}${record?.id ? `?exclude=${record.id}` : ''}`)
      .then((d) => live && setLesson(d))
      .catch((e) => live && setLoadError(e instanceof ApiError ? e.message : 'Could not load the lesson’s exercises'));
    return () => { live = false; };
  }, [lessonId, record?.id]);

  // Edit: the saved exercises, plus the ones sent from Lessons (Add to an existing Draft).
  useEffect(() => {
    if (isNew || started.current) return;
    started.current = true;
    const fromLessons = ((location.state as { addExerciseIds?: number[] } | null)?.addExerciseIds ?? []).map(Number);
    apiFetch<Picked[]>(`/weekly-challenge-exercises/${record!.id}`)
      .then((rows) => {
        setSaved(rows);
        const ids = rows.map((r) => r.id);
        const fresh = editable ? fromLessons.filter((id) => !ids.includes(id)) : [];
        setValue(EX.before, ids);
        setValue(EX.added, fresh);
        setValue(EX.ids, [...ids, ...fresh], { shouldDirty: fresh.length > 0 });
        if (fromLessons.length && editable) {
          const already = fromLessons.length - fresh.length;
          setNote({
            severity: 'info',
            text: `${plural(fresh.length, 'exercise')} from Lessons added below${already ? ` (${already} already in this challenge)` : ''}. Review the list, then save the changes.`,
          });
        }
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'Could not load the exercises of this challenge'));
  }, [isNew, record, editable, location.state, setValue]);

  // Create: exercises sent from Lessons are already selected.
  useEffect(() => {
    if (!isNew || started.current) return;
    started.current = true;
    const pre = (location.state as { record?: Rec } | null)?.record?.[EX.ids] as number[] | undefined;
    if (Array.isArray(pre) && pre.length) setNote({ severity: 'info', text: `${plural(pre.length, 'exercise')} selected in Lessons. Review them below before creating the challenge.` });
  }, [isNew, location.state]);

  const challengeIds = useMemo(() => lesson?.exercises.filter((e) => e.isChallenge).map((e) => e.id) ?? [], [lesson]);

  // A lesson was just picked: select its Challenge exercises.
  useEffect(() => {
    if (!lesson || lesson.lesson.id !== lessonId || !getValues(EX.auto)) return;
    setValue(EX.auto, false);
    setValue(EX.ids, challengeIds, { shouldDirty: true, shouldValidate: formState.isSubmitted });
    setValue(EX.added, []);
    setRemoved(null);
    setNote(challengeIds.length
      ? { severity: 'success', text: `${plural(challengeIds.length, 'exercise')} marked Challenge ${challengeIds.length === 1 ? 'was' : 'were'} selected automatically. Review them below.` }
      : { severity: 'info', text: 'No exercise of this lesson is marked Challenge yet. Add exercises below.' });
  }, [lesson, lessonId, challengeIds, getValues, setValue, formState.isSubmitted]);

  const order = useMemo(() => new Map((lesson?.exercises ?? []).map((e, i) => [e.id, i])), [lesson]);
  const known = useMemo(() => {
    const m = new Map<number, Picked>();
    for (const e of saved ?? []) m.set(e.id, e);
    for (const e of lesson?.exercises ?? []) m.set(e.id, e);
    return m;
  }, [saved, lesson]);

  const ids = selected ?? [];
  const set = (next: number[]) => setValue(EX.ids, next, { shouldDirty: true, shouldValidate: true });
  const remove = (id: number) => { setRemoved({ id, index: ids.indexOf(id) }); set(ids.filter((x) => x !== id)); };
  const move = (id: number, by: -1 | 1) => {
    const i = ids.indexOf(id);
    const j = i + by;
    if (i < 0 || j < 0 || j >= ids.length) return;
    const next = [...ids];
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
    setRemoved(null);
  };
  const undo = () => {
    if (!removed || ids.includes(removed.id)) return setRemoved(null);
    const next = [...ids];
    next.splice(Math.min(removed.index, next.length), 0, removed.id);
    set(next);
    setRemoved(null);
  };
  const add = (more: number[]) => {
    const merged = [...ids, ...more.filter((x) => !ids.includes(x))];
    // Kept in lesson order when the list already is (the usual case); otherwise added at the end.
    const pos = (x: number) => order.get(x) ?? Number.MAX_SAFE_INTEGER;
    const inOrder = ids.every((x, i) => i === 0 || pos(ids[i - 1]) <= pos(x));
    set(inOrder ? [...merged].sort((a, b) => pos(a) - pos(b)) : merged);
    setRemoved(null);
    setAdding(false);
  };

  const rows = ids.map((id) => known.get(id) ?? { id, name: `Exercise #${id}`, questionType: null, question: null, microLessonId: -1, microLessonName: '' });
  const outside = lesson ? ids.filter((id) => !order.has(id)).length : 0;
  const notSelected = lesson ? lesson.exercises.filter((e) => !ids.includes(e.id)) : [];
  const canReset = editable && !!lesson && challengeIds.length > 0 && !sameIds(ids, challengeIds);
  const error = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message;
  const loading = !!lessonId && ((!lesson && !loadError) || (!isNew && !saved && !loadError));
  const challengeCount = ids.filter((id) => lesson?.exercises.find((e) => e.id === id)?.isChallenge).length;
  const pos = (x: number) => order.get(x) ?? Number.MAX_SAFE_INTEGER;
  const lessonOrder = ids.every((x, i) => i === 0 || pos(ids[i - 1]) <= pos(x));
  const canRestoreOrder = editable && !!lesson && ids.length > 1 && outside === 0 && !lessonOrder;
  const blank = rows.filter((r) => r.hasQuestion === false).length;
  const review = rows.filter((r) => r.needsReview).length;
  const repeated = rows.filter((r) => r.usedIn?.length).length;
  // The Publish section reads this: Published is unavailable while an exercise has no question.
  useEffect(() => { setValue(EX.blank, blank); }, [blank, setValue]);
  const checks = [
    blank ? `${plural(blank, 'exercise')} ${blank === 1 ? 'has' : 'have'} no question yet, so the challenge can’t be published. Remove ${blank === 1 ? 'it' : 'them'} or add the question in Lessons.` : '',
    review ? `${plural(review, 'exercise')} still ${review === 1 ? 'needs' : 'need'} a type check (Needs review).` : '',
    repeated ? `${plural(repeated, 'exercise')} ${repeated === 1 ? 'is' : 'are'} also in another weekly challenge.` : '',
  ].filter(Boolean);

  return (
    <Section
      id="exercises"
      title={`Exercises${lessonId ? ` · ${ids.length} selected` : ''}`}
      subtitle={lessonId ? (editable ? 'Students play these exercises, in this order. Use the arrows to reorder, × to remove, or add others from the lesson.' : 'Students play these exercises, in this order.') : 'Choose a lesson first: its exercises marked Challenge are selected automatically.'}
      action={editable && lesson ? (
        <Button size="small" variant="outlined" startIcon={<AddIcon />} onClick={() => setAdding(true)} sx={{ flexShrink: 0, whiteSpace: 'nowrap' }}>
          Add exercises
        </Button>
      ) : undefined}
    >
      {note && editable && <Alert severity={note.severity} icon={note.severity === 'success' ? <AutoAwesomeIcon fontSize="small" /> : undefined} onClose={() => setNote(null)} sx={{ mb: 1.5 }}>{note.text}</Alert>}
      {loadError && <Alert severity="error" sx={{ mb: 1.5 }}>{loadError}</Alert>}
      {lessonId && loading && <Stack direction="row" spacing={1} alignItems="center" sx={{ py: 1 }}><CircularProgress size={16} /><Typography variant="body2" color="text.secondary">Loading exercises…</Typography></Stack>}
      {!loading && ids.length > 0 && checks.length > 0 && (
        <Alert severity={blank ? 'warning' : 'info'} sx={{ mb: 1.5 }}>
          <AlertTitle sx={{ mb: 0.25 }}>Check before publishing</AlertTitle>
          {checks.map((t) => <div key={t}>{t}</div>)}
        </Alert>
      )}
      {outside > 0 && editable && (
        <Alert severity="warning" sx={{ mb: 1.5 }}>
          {plural(outside, 'exercise')} {outside === 1 ? 'is' : 'are'} not in this lesson. Remove {outside === 1 ? 'it' : 'them'} before saving.
        </Alert>
      )}

      {lessonId && !loading && !ids.length && (
        <Box sx={{ border: `1px dashed ${error ? '#D32F2F' : '#D6D6D0'}`, borderRadius: 2, py: 2.5, px: 2, textAlign: 'center' }}>
          <Typography variant="body2" sx={{ fontWeight: 600 }}>No exercises selected</Typography>
          <Typography variant="body2" color="text.secondary">
            {editable ? (lesson?.exercises.length ? 'Add exercises from this lesson, or reset to the ones marked Challenge.' : 'This lesson has no exercises yet.') : 'This challenge has no exercises.'}
          </Typography>
        </Box>
      )}

      {!loading && ids.length > 0 && (
        <Box sx={{ border: '1px solid #E3E6EB', borderRadius: 2, overflow: 'hidden' }}>
          {rows.map((x, i) => {
            const head = i === 0 || rows[i - 1].microLessonId !== x.microLessonId;
            const isAdded = added.includes(x.id);
            const challenge = lesson?.exercises.find((e) => e.id === x.id)?.isChallenge;
            const foreign = !!lesson && !order.has(x.id);
            return (
              <Fragment key={x.id}>
                {head && (
                  <Box sx={{ px: 1.5, py: 0.75, bgcolor: '#FAFAF8', borderTop: i ? '1px solid #E3E6EB' : 'none', borderBottom: '1px solid #F1F1EE' }}>
                    <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>
                      {x.microLessonName || 'Not in this lesson'}
                      <Box component="span" sx={{ fontWeight: 400 }}> · {rows.filter((r) => r.microLessonId === x.microLessonId).length} selected</Box>
                    </Typography>
                  </Box>
                )}
                <Box sx={{
                  display: 'grid', gridTemplateColumns: `28px minmax(0, 1fr) minmax(110px, 170px) auto${editable ? ' 104px' : ''}`, columnGap: 1.5, alignItems: 'center',
                  px: 1.5, py: 1, borderTop: head ? 'none' : '1px solid #F1F1EE', bgcolor: isAdded ? '#F3F7FF' : foreign ? '#FFF8EF' : 'transparent',
                }}>
                  <Typography variant="body2" color="text.secondary">{i + 1}.</Typography>
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap title={x.name}>{x.name}</Typography>
                    <Typography variant="caption" color="text.secondary" noWrap component="div">{plain(x.question).slice(0, 120) || 'No question yet'}</Typography>
                    <UsedIn usedIn={x.usedIn} />
                  </Box>
                  <TypeCode questionType={x.questionType} />
                  <Stack direction="row" spacing={0.5} justifyContent="flex-end" useFlexGap flexWrap="wrap">
                    {challenge && <Chip size="small" label="Challenge" sx={chip('#E6F4EA', '#1E6B3A')} />}
                    <QualityChips x={x} />
                    {isAdded && <Chip size="small" label="New" sx={chip('#EAF1FD', '#174AA6')} />}
                    {foreign && <Chip size="small" label="Other lesson" sx={chip('#FFF4E0', '#8A4B00')} />}
                  </Stack>
                  {editable && (
                    <Stack direction="row" spacing={0} justifyContent="flex-end">
                      <IconButton size="small" aria-label={`Move ${x.name} up`} title="Move up" disabled={i === 0} onClick={() => move(x.id, -1)}>
                        <ArrowUpIcon fontSize="small" />
                      </IconButton>
                      <IconButton size="small" aria-label={`Move ${x.name} down`} title="Move down" disabled={i === rows.length - 1} onClick={() => move(x.id, 1)}>
                        <ArrowDownIcon fontSize="small" />
                      </IconButton>
                      <Tooltip title="Remove from this challenge">
                        <IconButton size="small" aria-label={`Remove ${x.name}`} onClick={() => remove(x.id)} sx={{ '&:hover': { color: '#D32F2F' } }}>
                          <CloseIcon fontSize="small" />
                        </IconButton>
                      </Tooltip>
                    </Stack>
                  )}
                </Box>
              </Fragment>
            );
          })}
        </Box>
      )}

      {error && <Typography sx={{ color: '#D32F2F', fontSize: 12, mt: 0.75, ml: 0.5 }}>{error}</Typography>}
      {!editable && lockedNote && <Typography sx={{ color: 'text.secondary', fontSize: 12, mt: 0.75, ml: 0.5 }}>{lockedNote}</Typography>}

      {editable && lessonId && !loading && (removed || canReset || canRestoreOrder || ids.length > 0) && (
        <Stack direction="row" alignItems="center" spacing={1.5} sx={{ mt: 1, minHeight: 30, flexWrap: 'wrap' }}>
          {removed ? (
            <Typography variant="body2" color="text.secondary">
              Removed “{known.get(removed.id)?.name ?? `#${removed.id}`}”. <Button size="small" onClick={undo} sx={{ minWidth: 0, p: 0.25 }}>Undo</Button>
            </Typography>
          ) : (
            <Typography variant="body2" color="text.secondary">
              {lesson ? `${challengeCount} of ${challengeIds.length} Challenge exercises selected · ${plural(lesson.exercises.length, 'exercise')} in the lesson${lessonOrder ? '' : ' · custom order'}` : ''}
            </Typography>
          )}
          <Box sx={{ flex: 1 }} />
          {canRestoreOrder && <Button size="small" startIcon={<SwapVertIcon />} onClick={() => { set([...ids].sort((a, b) => pos(a) - pos(b))); setRemoved(null); }}>Restore lesson order</Button>}
          {canReset && <Button size="small" startIcon={<RestartAltIcon />} onClick={() => { set(challengeIds); setRemoved(null); }}>Reset to Challenge exercises</Button>}
        </Stack>
      )}

      {adding && lesson && <AddExercisesDialog lessonName={lesson.lesson.name} exercises={notSelected} onClose={() => setAdding(false)} onAdd={add} />}
    </Section>
  );
}

/** The lesson's exercises that are not selected yet, grouped by micro lesson, to tick and add. */
function AddExercisesDialog({ lessonName, exercises, onClose, onAdd }: {
  lessonName: string; exercises: LessonExercise[]; onClose: () => void; onAdd: (ids: number[]) => void;
}) {
  const [ticked, setTicked] = useState<Set<number>>(new Set());
  const [query, setQuery] = useState('');
  const [onlyChallenge, setOnlyChallenge] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = exercises.filter((e) => (!onlyChallenge || e.isChallenge) && (!q || `${e.name} ${plain(e.question)} ${e.microLessonName}`.toLowerCase().includes(q)));
  const toggle = (id: number) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allShown = shown.length > 0 && shown.every((e) => ticked.has(e.id));

  return (
    <Dialog open onClose={onClose} maxWidth="md" fullWidth>
      <DialogTitle>Add exercises from “{lessonName}”</DialogTitle>
      <DialogContent dividers sx={{ p: 0 }}>
        {exercises.length === 0 ? (
          <Typography variant="body2" color="text.secondary" sx={{ p: 2.5 }}>Every exercise of this lesson is already selected.</Typography>
        ) : (
          <>
            <Stack direction="row" spacing={2} alignItems="center" sx={{ px: 2.5, py: 1.5, borderBottom: '1px solid #E3E6EB', flexWrap: 'wrap', rowGap: 1 }}>
              <TextField size="small" placeholder="Search by name or question" value={query} onChange={(e) => setQuery(e.target.value)} sx={{ flex: 1, minWidth: 220 }} />
              <FormControlLabel control={<Switch size="small" checked={onlyChallenge} onChange={(e) => setOnlyChallenge(e.target.checked)} />} label={<Typography variant="body2">Challenge only</Typography>} />
            </Stack>
            {shown.length > 0 && (
              <Stack direction="row" alignItems="center" spacing={1.5} sx={{ px: 2.5, py: 0.75, borderBottom: '1px solid #F1F1EE' }}>
                <Checkbox size="small" sx={{ p: 0 }} checked={allShown} indeterminate={!allShown && shown.some((e) => ticked.has(e.id))}
                  inputProps={{ 'aria-label': 'Select all shown exercises' }}
                  onChange={(ev) => setTicked((t) => { const n = new Set(t); for (const e of shown) { if (ev.target.checked) n.add(e.id); else n.delete(e.id); } return n; })} />
                <Typography variant="caption" color="text.secondary">{plural(shown.length, 'exercise')} shown</Typography>
              </Stack>
            )}
            {shown.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ px: 2.5, py: 2 }}>No exercise matches.</Typography>}
            {shown.map((e, i) => (
              <Fragment key={e.id}>
                {(i === 0 || shown[i - 1].microLessonId !== e.microLessonId) && (
                  <Box sx={{ px: 2.5, py: 0.75, bgcolor: '#FAFAF8', borderBottom: '1px solid #F1F1EE' }}>
                    <Typography variant="caption" sx={{ fontWeight: 600, color: 'text.secondary' }}>{e.microLessonName}</Typography>
                  </Box>
                )}
                <Box component="label" sx={{ display: 'grid', gridTemplateColumns: '24px minmax(0, 1fr) minmax(110px, 170px) 116px', columnGap: 1.5, alignItems: 'center', px: 2.5, py: 1, borderBottom: '1px solid #F1F1EE', cursor: 'pointer', '&:hover': { bgcolor: '#FAFBFD' } }}>
                  <Checkbox size="small" sx={{ p: 0 }} checked={ticked.has(e.id)} onChange={() => toggle(e.id)} inputProps={{ 'aria-label': `Select ${e.name}` }} />
                  <Box sx={{ minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{e.name}</Typography>
                    <Typography variant="caption" color="text.secondary" noWrap component="div">{plain(e.question).slice(0, 120) || 'No question yet'}</Typography>
                    <UsedIn usedIn={e.usedIn} />
                  </Box>
                  <TypeCode questionType={e.questionType} />
                  <Stack spacing={0.5} alignItems="flex-end">
                    {e.isChallenge && <Chip size="small" label="Challenge" sx={chip('#E6F4EA', '#1E6B3A')} />}
                    <QualityChips x={e} />
                  </Stack>
                </Box>
              </Fragment>
            ))}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={!ticked.size} onClick={() => onAdd(exercises.filter((e) => ticked.has(e.id)).map((e) => e.id))}>
          Add{ticked.size ? ` ${plural(ticked.size, 'exercise')}` : ''}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
