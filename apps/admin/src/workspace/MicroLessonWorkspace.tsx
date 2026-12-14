import AddIcon from '@mui/icons-material/Add';
import TranslateIcon from '@mui/icons-material/Translate';
import {
  Alert, Box, Breadcrumbs, Button as MuiButton, ButtonBase, Card, Checkbox, Chip, CircularProgress, Link as MuiLink, Paper, Stack, Typography,
} from '@mui/material';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DeleteWithConfirmButton, EditButton, RecordContextProvider, Show, TopToolbar, useCanAccess, useGetOne, useNotify, useRecordContext, useSidebarState,
} from 'react-admin';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ApiError, apiFetch } from '../api';
import { AddExerciseDialog } from './AddExerciseDialog';
import { ExportToWeeklyDialog } from './ExportToWeeklyDialog';
import { Usage, UsedIn } from '../resources/leadership/WeeklyExercises';
import { ExerciseEditor } from './ExerciseEditor';
import { modeTagOf } from './TemplatePanel';
import { DVar, flagsOf, TYPES, typeOf } from './exerciseModel';
import { FilesPane } from './FilesPane';
import { TextPane } from './TextPane';
import { TranslateDialog } from './TranslateDialog';
import { Code, MICRO_LESSON, shortCode, ToneChip } from './workspaceUi';
import {
  Language, loadWorkspace, prefetchWorkspace, statusOf, summarize, Tone, TONES, Workspace,
} from './types';

type Rec = Record<string, any>;
export { Code, MICRO_LESSON, shortCode, ToneChip };

const PATH: Array<[string, string]> = [
  ['countryId', 'country'], ['categoryId', 'grade'], ['subCategoryId', 'subject'], ['courseId', 'master'],
  ['mainId', 'main'], ['unitId', 'unit'], ['lessonId', 'lesson'],
];

/** The Curriculum screen opened at this record's path, down to `upTo` (a PATH field) or the micro lesson. */
const curriculumAt = (record: Rec, upTo?: string) => {
  const q = new URLSearchParams();
  for (const [field, key] of PATH) {
    if (record[field] != null) q.set(key, String(record[field]));
    if (field === upTo) return `/curriculum?${q}`;
  }
  q.set('micro', String(record.id));
  return `/curriculum?${q}`;
};

/** Micro lesson page: one language bar for the whole lesson, its content, files and exercises. */
export function MicroLessonShow() {
  const { id } = useParams();
  // During render, so it is asked before the workspace's own load (child effects run before the parent's).
  useMemo(() => id && prefetchWorkspace(id), [id]);
  // The micro lesson uses the full width: the side menu is hidden here (the menu button still opens it).
  const [sidebarOpen, setSidebarOpen] = useSidebarState();
  const wasOpen = useRef(sidebarOpen);
  useEffect(() => {
    setSidebarOpen(false);
    return () => setSidebarOpen(wasOpen.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Show actions={<Actions />} title={<Title />} component="div" sx={{ '& .RaShow-card': { bgcolor: 'transparent', boxShadow: 'none' } }}>
      <WorkspaceBody />
    </Show>
  );
}

function Title() {
  const record = useRecordContext<Rec>();
  return <span>Micro Lesson{record?.name ? ` · ${record.name}` : ''}</span>;
}

function Actions() {
  return (
    <TopToolbar>
      <EditButton />
      <DeleteWithConfirmButton />
    </TopToolbar>
  );
}

export type Selection = { kind: 'text' } | { kind: 'files' } | { kind: 'exercise'; id: number };

/**
 * The same workspace for one micro lesson, laid out for the Lessons page: a short header, the
 * language bar, then Content / Exercises / Files as tabs (Exercises first).
 */
export function MicroLessonPanel({ id, onEditDetails, onChanged }: { id: number; onEditDetails?: () => void; onChanged?: () => void }) {
  // The exercises start loading now, alongside the micro lesson record (not after it).
  // During render, so it is asked before the workspace's own load (child effects run before the parent's).
  useMemo(() => prefetchWorkspace(id), [id]);
  const { data, error, isPending } = useGetOne('micro_lessons', { id });
  if (error) return <Alert severity="error">{(error as Error).message}</Alert>;
  if (isPending || !data) return <Box sx={{ p: 4, textAlign: 'center' }}><CircularProgress /></Box>;
  return (
    <RecordContextProvider value={data}>
      <WorkspaceBody tabs onEditDetails={onEditDetails} onChanged={onChanged} />
    </RecordContextProvider>
  );
}

type Tab = 'txt' | 'ex' | 'files';

function WorkspaceBody({ tabs = false, onEditDetails, onChanged }: { tabs?: boolean; onEditDetails?: () => void; onChanged?: () => void } = {}) {
  const record = useRecordContext<Rec>();
  const notify = useNotify();
  const [params, setParams] = useSearchParams();
  const [ws, setWs] = useState<Workspace | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [translateOpen, setTranslateOpen] = useState(false);
  const { canAccess } = useCanAccess({ resource: "micro_lessons", action: "edit" });
  const canEdit = !!canAccess;

  const count = useRef<number | null>(null);
  const reload = useCallback(async () => {
    if (record?.id == null) return;
    try {
      const next = await loadWorkspace(record.id);
      // Tell the page when the exercise count changed, so its micro lesson list stays right.
      if (count.current != null && count.current !== next.exercises.length) onChanged?.();
      count.current = next.exercises.length;
      setWs(next);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    }
  }, [record?.id]);
  useEffect(() => { void reload(); }, [reload, record?.updatedAt]);

  const languageId = Number(params.get('lang')) || ws?.originalLanguageId || null;
  const sel: Selection = useMemo(() => {
    const s = params.get('item') ?? 'text';
    if (s.startsWith('exercise-')) return { kind: 'exercise', id: Number(s.slice(9)) };
    if (s === 'files') return { kind: 'files' };
    return { kind: 'text' };
  }, [params]);
  const tab: Tab = (['txt', 'ex', 'files'] as Tab[]).find((t) => t === params.get('tab')) ?? 'ex';
  const go = (next: { lang?: number; item?: string; tab?: Tab }) => {
    const p = new URLSearchParams(params);
    if (next.lang !== undefined) p.set('lang', String(next.lang));
    if (next.item !== undefined) p.set('item', next.item);
    if (next.tab !== undefined) p.set('tab', next.tab);
    setParams(p, { replace: true });
  };

  if (!record) return null;
  if (error) return <Alert severity="error" sx={{ mt: 2 }}>{error}</Alert>;
  if (!ws) return <Box sx={{ p: 4, textAlign: 'center' }}><CircularProgress /></Box>;

  const original = ws.languages.find((l) => l.id === ws.originalLanguageId) ?? null;
  const language = ws.languages.find((l) => l.id === languageId) ?? original;
  const isOriginal = !language || language.id === original?.id;
  const others = ws.languages.filter((l) => l.id !== original?.id);
  const done = others.filter((l) => { const s = summarize(ws, l.id); return s.total > 0 && !s.missing; }).length;

  const languageBar = (
      <Paper variant="outlined" sx={{ display: 'flex', alignItems: 'stretch', flexWrap: 'wrap', borderRadius: '4px 4px 0 0' }} role="tablist" aria-label="Language">
        {ws.languages.length === 0 && (
          <Box sx={{ p: 2 }}>
            <Typography variant="body2" color="text.secondary">
              No languages yet. Add them under <MuiLink component={Link} to="/languages">Languages</MuiLink> to translate this lesson.
            </Typography>
          </Box>
        )}
        {[...(original ? [original] : []), ...others].map((l) => {
          const on = l.id === language?.id;
          const s = summarize(ws, l.id);
          const st = statusOf(s);
          return (
            <ButtonBase
              key={l.id} role="tab" aria-selected={on} onClick={() => go({ lang: l.id })}
              sx={{
                flexDirection: 'column', alignItems: 'flex-start', gap: '2px', px: 2.5, py: 1.25, minWidth: 150, textAlign: 'left',
                borderBottom: 3, borderColor: on ? 'primary.main' : 'transparent', bgcolor: on ? '#f5f9ff' : 'transparent', color: on ? '#0d47a1' : 'text.primary',
              }}
            >
              <Stack direction="row" spacing={1} alignItems="center" sx={{ fontSize: 15, fontWeight: 500 }}>
                <Code>{shortCode(l)}</Code><span>{l.name}</span>{l.id === original?.id && <ToneChip tone="orig" label="Original" />}
              </Stack>
              <Typography variant="caption" sx={{ fontSize: 12.5, color: st.tone === 'old' ? '#a33b00' : 'text.secondary' }}>
                {l.id === original?.id ? 'Lesson written in this language' : st.label}
              </Typography>
            </ButtonBase>
          );
        })}
        <Box sx={{ flex: 1 }} />
        {canEdit && others.length > 0 && (
          <Stack direction="row" alignItems="center" spacing={1} sx={{ px: 2 }}>
            <MuiButton component={Link} to={`/micro_lessons/${record.id}/review?lang=${isOriginal ? others[0].id : language?.id}`}>Review all</MuiButton>
            <MuiButton variant="outlined" startIcon={<TranslateIcon />} onClick={() => setTranslateOpen(true)}>Translate…</MuiButton>
          </Stack>
        )}
            </Paper>
  );
  /** Compact language switch for the tabbed layout: the original first, then each translation with its status. */
  const languagePills = (
    <Stack direction="row" spacing={0.5} alignItems="center" flexWrap="wrap" useFlexGap role="radiogroup" aria-label="Language" sx={{ pb: 0.75 }}>
      {ws.languages.length === 0 && (
        <Typography variant="caption" color="text.secondary">
          No languages yet. Add them under <MuiLink component={Link} to="/languages">Languages</MuiLink>.
        </Typography>
      )}
      {[...(original ? [original] : []), ...others].map((l) => {
        const on = l.id === language?.id;
        const st = statusOf(summarize(ws, l.id));
        const isOrig = l.id === original?.id;
        return (
          <ButtonBase
            key={l.id} role="radio" aria-checked={on} onClick={() => go({ lang: l.id })}
            title={isOrig ? `${l.name} · original` : `${l.name} · ${st.label}`}
            sx={{ border: '1px solid #DCDCD6', borderRadius: 99, px: 1.25, py: '3px', fontSize: 12, fontWeight: 600, gap: 0.75,
              bgcolor: on ? '#18191B' : '#fff', color: on ? '#fff' : '#3A3C40' }}
          >
            {shortCode(l)}
            {!isOrig && <Box component="span" sx={{ width: 7, height: 7, borderRadius: '50%', bgcolor: TONES[st.tone].fg, opacity: st.tone === 'rev' ? 1 : 0.8 }} />}
          </ButtonBase>
        );
      })}
      {canEdit && others.length > 0 && (
        <>
          <MuiButton size="small" component={Link} to={`/micro_lessons/${record.id}/review?lang=${isOriginal ? others[0].id : language?.id}`}>Review all</MuiButton>
          <MuiButton size="small" variant="outlined" startIcon={<TranslateIcon />} onClick={() => setTranslateOpen(true)}>Translate…</MuiButton>
        </>
      )}
    </Stack>
  );
  const textPane = (
      <Card variant="outlined" sx={{ p: '18px 20px' }}>
        <TextPane ws={ws} record={record} language={language} original={original} isOriginal={isOriginal} canEdit={canEdit} onSaved={reload}
          onGoLanguage={(id) => go({ lang: id })} />
      </Card>
  );
  const filesPane = (
      <Card variant="outlined" sx={{ p: '18px 20px' }}>
        <FilesPane record={record} language={language} original={original} isOriginal={isOriginal} canEdit={canEdit} onSaved={reload} />
      </Card>
  );
  const exerciseList = (
      <ExerciseList ws={ws} record={record} language={language} original={original} isOriginal={isOriginal} canEdit={canEdit}
        open={sel.kind === 'exercise' ? sel.id : null} onOpen={(id) => go({ item: id ? `exercise-${id}` : 'text' })} onSaved={reload}
        onLanguage={(id) => go({ lang: id })} />
  );
  const translate = translateOpen && original && (
        <TranslateDialog
          ws={ws} original={original} preselect={isOriginal ? undefined : language?.id}
          onClose={() => setTranslateOpen(false)}
          onDone={(msg) => { setTranslateOpen(false); notify(msg, { type: 'info' }); void reload(); }}
          onOriginalChanged={setWs}
        />
  );

  if (tabs) {
    const kind = Number(record.microLessonType) === 0 ? 'Video' : 'Text';
    const TABS: Array<[Tab, string]> = [['txt', 'Content'], ['ex', `Exercises ${ws.exercises.length}`], ['files', 'Files']];
    return (
      <Stack spacing={2}>
        <Stack direction="row" flexWrap="wrap" useFlexGap alignItems="flex-end" justifyContent="space-between" sx={{ gap: 1.5 }}>
          <Box sx={{ minWidth: 0 }}>
            <Typography component="h1" sx={{ fontSize: 26, fontWeight: 700, letterSpacing: '-.01em' }}>{record.name}</Typography>
            <Typography sx={{ mt: 0.5, color: 'text.secondary', fontSize: 13 }}>
              {kind} · {ws.exercises.length} exercise{ws.exercises.length === 1 ? '' : 's'}{record.lessonIdLabel ? ` · in “${record.lessonIdLabel}”` : ''}
            </Typography>
            {others.length > 0 && (
              <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.75 }}>
                <Typography sx={{ fontSize: 12, color: 'text.secondary' }}>Translations</Typography>
                {others.map((l) => {
                  const s = summarize(ws, l.id);
                  const st = statusOf(s);
                  return (
                    <ButtonBase key={l.id} onClick={() => go({ lang: l.id })} title={`Open ${l.name}`} sx={{ borderRadius: 99 }}>
                      <ToneChip tone={st.tone} label={`${shortCode(l)} · ${st.label}`} sx={{ cursor: 'pointer', outline: l.id === language?.id ? '2px solid #2F5BEA' : 0 }} />
                    </ButtonBase>
                  );
                })}
              </Stack>
            )}
          </Box>
          {canEdit && onEditDetails && <MuiButton variant="outlined" onClick={onEditDetails}>Edit details</MuiButton>}
        </Stack>
        <Box role="tablist" aria-label="Micro lesson sections" sx={{ display: 'flex', alignItems: 'flex-end', flexWrap: 'wrap', gap: 0.5, borderBottom: 1, borderColor: 'divider' }}>
          {TABS.map(([id, label]) => {
            const on = tab === id;
            return (
              <ButtonBase key={id} role="tab" aria-selected={on} onClick={() => go({ tab: id })}
                sx={{ px: 1.75, py: 1.25, mb: '-1px', fontSize: 14, borderBottom: 2, borderColor: on ? 'primary.main' : 'transparent', fontWeight: on ? 600 : 400, color: on ? 'text.primary' : 'text.secondary' }}>
                {label}
              </ButtonBase>
            );
          })}
          <Box sx={{ flex: 1 }} />
          {languagePills}
        </Box>
        {tab === 'txt' && textPane}
        {tab === 'ex' && exerciseList}
        {tab === 'files' && filesPane}
        {translate}
      </Stack>
    );
  }

  return (
    <Stack spacing={2} sx={{ mt: 1 }}>
      <Paper variant="outlined" sx={{ p: '16px 20px', display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Breadcrumbs separator="/" maxItems={20} sx={{ fontSize: 15 }} aria-label="Breadcrumb">
          <MuiLink component={Link} to={curriculumAt(record)}>Curriculum</MuiLink>
          {PATH.map(([field]) =>
            record[field] != null ? (
              <MuiLink key={field} component={Link} to={curriculumAt(record, field)}>{record[`${field}Label`] ?? `#${record[field]}`}</MuiLink>
            ) : null,
          )}
          <Typography color="text.primary" sx={{ fontSize: 15 }}>{record.name}</Typography>
        </Breadcrumbs>
        <Stack direction="row" flexWrap="wrap" useFlexGap sx={{ gap: '12px 40px' }} alignItems="flex-start">
          <Detail label="ID">{record.id}</Detail>
          <Detail label="Name">{record.name}</Detail>
          <Detail label="Position">{ws.lesson.position ?? '—'}</Detail>
          <Detail label="Content Type">{Number(record.microLessonType) === 0 ? 'Video' : 'Text'}</Detail>
          <Detail label="Exercises">{ws.exercises.length}</Detail>
          <Detail label="Translations">
            {others.length === 0 ? (
              <Typography variant="body2" color="text.secondary">No other languages</Typography>
            ) : (
              <Stack direction="row" spacing={0.5} flexWrap="wrap" useFlexGap>
                <ToneChip tone={done === others.length ? 'rev' : 'pend'} label={`${done} of ${others.length} complete`} />
                {others.map((l) => {
                  const s = summarize(ws, l.id);
                  if (!s.missing && !s.outdated) return null;
                  return <ToneChip key={l.id} tone="old" label={`${shortCode(l)} ${s.missing ? `${s.missing} missing` : 'outdated'}`} />;
                })}
              </Stack>
            )}
          </Detail>
          <Detail label="Updated">{record.updatedAt ? new Date(record.updatedAt).toLocaleString() : '—'}</Detail>
        </Stack>
      </Paper>

      {languageBar}

      {textPane}

      {filesPane}

      {exerciseList}

      {translate}
    </Stack>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack spacing="2px">
      <Typography variant="caption" color="text.secondary">{label}</Typography>
      <Box sx={{ fontSize: 15 }}>{children}</Box>
    </Stack>
  );
}

/** Plain text of a question for the one-line preview under the exercise name. */
const preview = (v: string | null | undefined) =>
  (v ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);

const tag = (bg: string, fg: string) => ({ height: 22, fontSize: 11.5, fontWeight: 600, bgcolor: bg, color: fg });

/**
 * Exercises under the content, as in the "Micro lesson page: exercise list" design: drag to
 * reorder, #, name with the question, type, tags (AHA, Challenge, Template / Template needs fixing / Needs fixed values, Check type),
 * translations per language, and a type filter. Edit opens the editor in place of the row.
 */
function ExerciseList(props: {
  ws: Workspace; record: Rec; language: Language | null; original: Language | null; isOriginal: boolean; canEdit: boolean;
  open: number | null; onOpen: (id: number | null) => void; onSaved: () => Promise<void> | void; onLanguage: (id: number) => void;
}) {
  const { ws, record, language, isOriginal } = props;
  const notify = useNotify();
  const [filter, setFilter] = useState<number | 'all'>('all');
  const [order, setOrder] = useState<number[]>(() => ws.exercises.map((e) => e.id));
  const [dragId, setDragId] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  // Exercise just made with "Add exercise": its editor opens with the type picked there.
  const [created, setCreated] = useState<{ id: number; questionType: number; mode: 'regular' | 'template'; template?: { question: string; variables: DVar[] } } | null>(null);
  useEffect(() => setOrder(ws.exercises.map((e) => e.id)), [ws.exercises]);
  // Ticked exercises, for "Add to weekly challenge".
  const { canAccess: canExport } = useCanAccess({ resource: 'weekly_challenges', action: 'edit' });
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [exporting, setExporting] = useState(false);
  useEffect(() => setPicked((p) => new Set([...p].filter((id) => ws.exercises.some((e) => e.id === id)))), [ws.exercises]);
  // "Also in …": the weekly challenges each exercise is already in. Only a hint: the list works without it.
  const lessonId = Number(record?.lessonId) || null;
  const [usage, setUsage] = useState<Map<number, Usage[]>>(new Map());
  useEffect(() => {
    if (!canExport || !lessonId) return;
    let live = true;
    apiFetch<{ exercises: Array<{ id: number; usedIn?: Usage[] }> }>(`/weekly-challenge-exercises/lesson/${lessonId}`)
      .then((d) => live && setUsage(new Map(d.exercises.map((x) => [x.id, x.usedIn ?? []]))))
      .catch(() => undefined);
    return () => { live = false; };
  }, [canExport, lessonId, ws.exercises.length]);
  const toggle = (id: number) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const byId = new Map(ws.exercises.map((e) => [e.id, e]));
  const exercises = order.map((id) => byId.get(id)).filter((e): e is NonNullable<typeof e> => !!e);
  const typeOfExercise = (e: (typeof exercises)[number]) => (e.questions[0] ? typeOf(e.questions[0].questionType) : null);
  // The Template tags check every question's generation: worked out once per load, not on every render.
  const modeTagsById = useMemo(
    () => new Map(ws.exercises.map((e) => [e.id, e.questions.map(modeTagOf).filter((t): t is NonNullable<typeof t> => !!t)])),
    [ws.exercises],
  );
  const shown = filter === 'all' ? exercises : exercises.filter((e) => typeOfExercise(e)?.n === filter);
  const toReview = exercises.filter((e) => e.needsReview).length;
  const challengeIds = exercises.filter((e) => flagsOf(e).isChallenge).map((e) => e.id);
  const canDrag = props.canEdit && !!ws.canReorder && filter === 'all';
  const others = ws.languages.filter((l) => l.id !== ws.originalLanguageId);

  const translationsOf = (e: (typeof exercises)[number]) => {
    const q = new Set(e.questions.map((x) => x.id));
    const o = new Set(e.questions.flatMap((x) => x.options.map((y) => y.id)));
    return others.map((l) => {
      const s = summarize(ws, l.id, (t, i) => (t === 'exercise' && i === e.id) || (t === 'question' && q.has(i)) || (t === 'option' && o.has(i)));
      const st = statusOf(s);
      const done = s.total > 0 && !s.missing;
      return { id: l.id, code: shortCode(l), done, title: `${l.name}: ${st.label}` };
    });
  };

  const drop = async (targetId: number) => {
    if (dragId == null || dragId === targetId) return setDragId(null);
    const next = order.filter((id) => id !== dragId);
    next.splice(next.indexOf(targetId) + (order.indexOf(dragId) < order.indexOf(targetId) ? 1 : 0), 0, dragId);
    const before = order;
    setOrder(next);
    setDragId(null);
    try {
      await apiFetch('/workspace/exercises/order', { method: 'PUT', body: JSON.stringify({ microLessonId: record.id, ids: next }) });
      await props.onSaved();
    } catch (e) {
      setOrder(before);
      notify(e instanceof ApiError ? e.message : 'Could not save the new order', { type: 'error' });
    }
  };

  const grid = { display: 'grid', gridTemplateColumns: `${canExport ? '28px ' : ''}20px 32px minmax(200px, 1fr) minmax(150px, 220px) minmax(120px, 210px) minmax(90px, 150px) 72px`, columnGap: 1.5, alignItems: 'center' };

  return (
    <Card variant="outlined" sx={{ p: 0, overflow: 'hidden' }}>
      <Stack direction="row" alignItems="center" spacing={2} sx={{ px: '20px', py: 1.5, borderBottom: 1, borderColor: 'divider', flexWrap: 'wrap', rowGap: 1 }}>
        <Typography variant="h6" sx={{ fontWeight: 600 }}>Exercises <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>{ws.exercises.length}</Box></Typography>
        <Box component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1, fontSize: 14, color: 'text.secondary' }}>
          Type
          <Box component="select" aria-label="Filter by type" value={String(filter)} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setFilter(ev.target.value === 'all' ? 'all' : Number(ev.target.value))}
            sx={{ height: 32, borderRadius: '6px', border: '1px solid #C5CAD3', px: 1, font: 'inherit', color: 'text.primary', bgcolor: '#fff' }}>
            <option value="all">All {TYPES.length} types</option>
            {TYPES.map((t) => <option key={t.n} value={t.n}>{t.n} · {t.name}</option>)}
          </Box>
        </Box>
        {toReview > 0 && <Chip size="small" label={`${toReview} need${toReview === 1 ? 's' : ''} a type check`} sx={tag('#FFF4E0', '#8A4B00')} />}
        <Box sx={{ flex: 1 }} />
        {props.canEdit && (
          <MuiButton variant="outlined" size="small" startIcon={<AddIcon />} onClick={() => setAdding(true)}>
            Add exercise
          </MuiButton>
        )}
      </Stack>
      {ws.exercises.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ px: '20px', py: 2 }}>No exercises yet.</Typography>}
      {ws.exercises.length > 0 && (
        <Box sx={{ overflowX: 'auto' }}>
          <Box sx={{ ...grid, minWidth: 760, px: '20px', py: 1, borderBottom: 1, borderColor: 'divider', fontSize: 12, fontWeight: 600, color: 'text.secondary', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
            {canExport && (
              <Checkbox size="small" sx={{ p: 0 }} inputProps={{ 'aria-label': 'Select all shown exercises' }}
                checked={shown.length > 0 && shown.every((e) => picked.has(e.id))}
                indeterminate={shown.some((e) => picked.has(e.id)) && !shown.every((e) => picked.has(e.id))}
                onChange={(ev) => setPicked((p) => { const n = new Set(p); for (const e of shown) { if (ev.target.checked) n.add(e.id); else n.delete(e.id); } return n; })} />
            )}
            <span /><span>#</span><span>Name</span><span>Type</span><span>Tags</span><span>Translations</span><span />
          </Box>
          {shown.length === 0 && <Typography variant="body2" color="text.secondary" sx={{ px: '20px', py: 2 }}>No exercises of this type.</Typography>}
          {shown.map((e, i) => {
            const n = exercises.indexOf(e) + 1;
            if (props.open === e.id) {
              return (
                <ExerciseEditor key={e.id} ws={ws} exerciseId={e.id} language={language} original={props.original} isOriginal={isOriginal} canEdit={props.canEdit}
                  initialType={created?.id === e.id ? created.questionType : undefined} initialMode={created?.id === e.id ? created.mode : undefined} initialTemplate={created?.id === e.id ? created.template : undefined}
                  onSaved={props.onSaved} onClose={() => props.onOpen(null)} onLanguage={props.onLanguage} />
              );
            }
            const tr = !isOriginal && language ? ws.translations.find((t) => t.itemType === 'exercise' && t.itemId === e.id && t.field === 'name' && t.languageId === language.id) : null;
            const q = e.questions[0];
            const ty = typeOfExercise(e);
            const modeTags = modeTagsById.get(e.id) ?? [];
            return (
              <Box key={e.id} draggable={canDrag} onDragStart={() => setDragId(e.id)} onDragEnd={() => setDragId(null)}
                onDragOver={(ev) => { if (canDrag && dragId != null) ev.preventDefault(); }} onDrop={() => void drop(e.id)}
                sx={{ ...grid, minWidth: 760, px: '20px', py: 1.25, borderBottom: i < shown.length - 1 ? 1 : 0, borderColor: 'divider', opacity: dragId === e.id ? 0.4 : 1, bgcolor: dragId != null && dragId !== e.id ? '#FAFBFD' : 'transparent' }}>
                {canExport && <Checkbox size="small" sx={{ p: 0 }} checked={picked.has(e.id)} onChange={() => toggle(e.id)} inputProps={{ 'aria-label': `Select ${e.name}` }} />}
                <Box aria-hidden="true" title={canDrag ? 'Drag to reorder' : undefined} sx={{ color: canDrag ? '#8A93A3' : 'transparent', cursor: canDrag ? 'grab' : 'default', userSelect: 'none', fontSize: 14, lineHeight: 1 }}>⋮⋮</Box>
                <Typography sx={{ color: 'text.secondary', fontSize: 14 }}>{n}.</Typography>
                <Box sx={{ minWidth: 0 }}>
                  <Typography sx={{ fontSize: 15, fontWeight: 500 }} noWrap>{tr?.value ?? e.name}</Typography>
                  <Typography variant="caption" color="text.secondary" noWrap component="div">{q ? preview(q.question) || '—' : 'No question yet'}</Typography>
                  {canExport && <UsedIn usedIn={usage.get(e.id)} />}
                </Box>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ minWidth: 0 }}>
                  {ty && <Code>{ty.n}</Code>}
                  <Typography sx={{ fontSize: 13.5 }} noWrap>{ty ? ty.name : '—'}</Typography>
                </Stack>
                <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
                  {flagsOf(e).isAha && <Chip size="small" label="AHA" sx={tag('#E8F0FE', '#174AA6')} />}
                  {flagsOf(e).isChallenge && <Chip size="small" label={flagsOf(e).isExercise ? 'Challenge + Exercise' : 'Challenge'} sx={tag('#E6F4EA', '#1E6B3A')} />}
                  {modeTags.slice(0, 1).map((m) => <Chip key={m.label} size="small" label={m.label} title={m.title} sx={m.problem ? tag('#FDECEA', '#A42A1F') : tag('#F3E5F5', '#6A1B9A')} />)}
                  {e.needsReview && <Chip size="small" label="Check type" title={e.reviewNote ?? undefined} sx={tag('#FFF4E0', '#8A4B00')} />}
                </Stack>
                <Stack direction="row" spacing={1} sx={{ fontSize: 12.5, fontWeight: 600 }}>
                  {translationsOf(e).map((t) => (
                    <Box key={t.id} component="span" title={t.title} sx={{ color: t.done ? '#1E6B3A' : '#8A93A3' }}>{t.code} {t.done ? '✓' : '–'}</Box>
                  ))}
                </Stack>
                <MuiButton size="small" variant="outlined" onClick={() => props.onOpen(e.id)}>{props.canEdit ? 'Edit' : 'View'}</MuiButton>
              </Box>
            );
          })}
        </Box>
      )}
      {canExport && ws.exercises.length > 0 && (
        <Stack direction="row" alignItems="center" spacing={1.5} sx={{ px: '20px', py: 1.5, borderTop: 1, borderColor: 'divider', bgcolor: picked.size ? '#F3F7FF' : '#FAFAF8', flexWrap: 'wrap', rowGap: 1 }}>
          <Typography sx={{ fontSize: 14, color: 'text.secondary' }}>
            {picked.size ? `${picked.size} exercise${picked.size === 1 ? '' : 's'} selected` : 'Tick exercises to add them to a weekly challenge.'}
          </Typography>
          {challengeIds.length > 0 && !challengeIds.every((id) => picked.has(id)) && (
            <MuiButton size="small" onClick={() => setPicked((p) => new Set([...p, ...challengeIds]))}>Select Challenge exercises ({challengeIds.length})</MuiButton>
          )}
          {picked.size > 0 && <MuiButton size="small" onClick={() => setPicked(new Set())}>Clear</MuiButton>}
          <Box sx={{ flex: 1 }} />
          <MuiButton variant="contained" size="small" disabled={!picked.size} onClick={() => setExporting(true)}>
            Add to weekly challenge{picked.size ? ` (${picked.size})` : ''}
          </MuiButton>
        </Stack>
      )}
      {exporting && (
        <ExportToWeeklyDialog exerciseIds={exercises.filter((e) => picked.has(e.id)).map((e) => e.id)} microLessonName={ws.lesson.name}
          lesson={record} onClose={() => setExporting(false)} />
      )}
      {adding && (
        <AddExerciseDialog microLessonId={record.id} microLessonName={ws.lesson.name} names={ws.exercises.map((e) => e.name ?? '')}
          onClose={() => setAdding(false)}
          onCreated={async (id, questionType, mode, template, saved) => {
            setCreated({ id, questionType, mode, template });
            setFilter('all');
            await props.onSaved();
            setAdding(false);
            if (!isOriginal && props.original) props.onLanguage(props.original.id);
            props.onOpen(id);
            notify(saved ? 'Exercises saved from the pasted questions.' : 'Exercise added. Fill in its content and save.', { type: 'info' });
          }} />
      )}
    </Card>
  );
}


