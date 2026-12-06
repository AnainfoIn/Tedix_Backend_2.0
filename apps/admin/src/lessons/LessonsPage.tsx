import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import {
  Alert, Box, Button, ButtonBase, CircularProgress, Dialog, IconButton, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import { ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { Title, useCanAccess, useDataProvider, useNotify } from 'react-admin';
import { useSearchParams } from 'react-router-dom';
import { C } from '../theme';
import { Curriculum, loadCurriculum, Named, Path, PATH_KEYS, PathKey, pathFromServer, setCountry, useCountry } from '../curriculum/api';
import { MicroDialog, Parent } from '../curriculum/dialogs';
import { MicroLessonPanel } from '../workspace/MicroLessonWorkspace';

type Rec = Record<string, any>;

const fmtDay = (d: string | null | undefined) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
const fmtRange = (a?: string | null, b?: string | null) => (a && b ? `${fmtDay(a)} – ${fmtDay(b)}` : 'No dates set');

const toParams = (p: Path) => {
  const q = new URLSearchParams();
  for (const k of PATH_KEYS) if (p[k]) q.set(k, String(p[k]));
  return q;
};

// ---- recently opened lessons, remembered in this browser

type Recent = { id: number; name: string; path: Path };
const RECENT_KEY = 'tedix_admin_recent_lessons';
const readRecent = (): Recent[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
const pushRecent = (r: Recent) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([r, ...readRecent().filter((x) => x.id !== r.id)].slice(0, 5)));
  } catch {
    // Storage blocked: no recent list.
  }
};

/**
 * Menu > Lessons, from the "Tedix Admin – Redesign" design: on the left the current lesson (with
 * previous / next and Choose lesson) and its micro lessons; on the right the picked micro lesson's
 * workspace (content, exercises with Add exercise, files, languages and translation).
 */
export function LessonsPage() {
  const [params, setParams] = useSearchParams();
  const globalCountry = useCountry();
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const { canAccess: canEdit } = useCanAccess({ resource: 'micro_lessons', action: 'edit' });
  const path: Path = useMemo(() => {
    const p: Path = {};
    for (const k of PATH_KEYS) {
      const v = Number(params.get(k));
      if (v > 0) p[k] = v;
    }
    if (!p.country && globalCountry) p.country = globalCountry;
    return p;
  }, [params, globalCountry]);
  const [data, setData] = useState<Curriculum | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [picker, setPicker] = useState(false);
  const [arrange, setArrange] = useState(false);
  const [busy, setBusy] = useState(false);
  const [micro, setMicro] = useState<{ id?: number } | null>(null);

  useEffect(() => {
    if (path.country && path.country !== globalCountry) setCountry(path.country);
  }, [path.country, globalCountry]);

  const key = JSON.stringify(path);
  useEffect(() => {
    let live = true;
    setError(null);
    loadCurriculum(path).then((d) => {
      if (!live) return;
      setData(d);
      const resolved = pathFromServer(d.path);
      if (JSON.stringify(resolved) !== key) {
        const q = toParams(resolved);
        for (const k of ['lang', 'item', 'tab']) if (params.get(k)) q.set(k, params.get(k)!);
        setParams(q, { replace: true });
      }
    }).catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);

  const lesson = data?.lessons.find((l) => l.id === path.lesson) ?? null;
  const unit = data?.units.find((u) => u.id === path.unit) ?? null;
  useEffect(() => {
    if (lesson && path.lesson) pushRecent({ id: lesson.id, name: lesson.name, path: { ...path, micro: undefined } });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson?.id]);

  /** Opens a path; a new lesson or micro lesson starts on its exercise list, in the original language. */
  const open = useCallback((p: Path) => setParams(toParams(p)), [setParams]);
  const openMicro = (id: number) => {
    const q = toParams({ ...path, micro: id });
    if (params.get('lang')) q.set('lang', params.get('lang')!);
    setParams(q);
  };

  const lessons = data?.lessons ?? [];
  const li = lesson ? lessons.findIndex((l) => l.id === lesson.id) : -1;
  const prev = li > 0 ? lessons[li - 1] : null;
  const next = li >= 0 && li < lessons.length - 1 ? lessons[li + 1] : null;
  const micros = path.lesson ? data?.microLessons ?? [] : [];

  const parent: Parent = {
    countryId: path.country, gradeId: path.grade, subjectId: path.subject, masterId: path.master, mainId: path.main, unitId: path.unit, lessonId: path.lesson,
  };

  const move = async (id: number, position: number) => {
    setBusy(true);
    try {
      await (dataProvider as any).move('micro_lessons', { id, position });
      setTick((t) => t + 1);
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const remove = async (m: Named) => {
    if (!window.confirm(`Delete micro lesson "${m.name}"? Its exercises go with it. This can't be undone.`)) return;
    setBusy(true);
    try {
      await dataProvider.delete('micro_lessons', { id: m.id });
      notify('Micro lesson deleted', { type: 'info' });
      open({ ...path, micro: undefined });
      setTick((t) => t + 1);
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (!path.country) {
    return <Box sx={{ p: 3 }}><Title title="Lessons" /><Typography color="text.secondary">Choose a country in the top bar.</Typography></Box>;
  }

  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', minWidth: 0, width: '100%' }}>
      <Title title={lesson ? `Lessons · ${lesson.name}` : 'Lessons'} />
      <Box component="aside" aria-label="Lesson" sx={{ flex: '1 1 260px', maxWidth: 320, boxSizing: 'border-box', py: 2.5, pr: 2, pl: { xs: 0, sm: 0.5 }, display: 'flex', flexDirection: 'column', gap: 1.75 }}>
        {error && <Alert severity="error" action={<Button color="inherit" onClick={() => setTick((t) => t + 1)}>Try again</Button>}>{error}</Alert>}
        <Stack spacing={0.75}>
          <Stack direction="row" alignItems="center" spacing={0.5}>
            <Typography title={unit?.name} sx={{ flex: 1, minWidth: 0, fontSize: 12, color: C.muted }} noWrap>{unit?.name ?? (data ? 'No unit yet' : '')}</Typography>
            <Tooltip title="Previous lesson"><span><IconButton size="small" aria-label="Previous lesson" disabled={!prev} onClick={() => prev && open({ ...path, lesson: prev.id, micro: undefined })}><ChevronLeftIcon fontSize="small" /></IconButton></span></Tooltip>
            <Tooltip title="Next lesson"><span><IconButton size="small" aria-label="Next lesson" disabled={!next} onClick={() => next && open({ ...path, lesson: next.id, micro: undefined })}><ChevronRightIcon fontSize="small" /></IconButton></span></Tooltip>
          </Stack>
          <ButtonBase onClick={() => setPicker(true)} aria-label={`Choose lesson. Current: ${lesson?.name ?? 'none'}`}
            sx={{ textAlign: 'left', justifyContent: 'flex-start', alignItems: 'flex-start', border: `1px solid #D6D6D0`, bgcolor: C.panel, borderRadius: 3, px: 1.5, py: 1.25, gap: 1, display: 'flex' }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography sx={{ fontSize: 16, fontWeight: 700, lineHeight: 1.3 }}>{lesson?.name ?? (data ? 'Choose lesson' : '…')}</Typography>
              <Typography sx={{ fontSize: 12, color: C.muted, mt: 0.25 }}>{lesson ? fmtRange(lesson.startDate, lesson.endDate) : 'No lesson in this unit yet'}</Typography>
            </Box>
            <ExpandMoreIcon sx={{ fontSize: 18, color: C.muted, mt: 0.25 }} />
          </ButtonBase>
        </Stack>

        <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mt: 0.5 }}>
          <Typography sx={{ fontSize: 15, fontWeight: 600 }}>Micro lessons <Box component="span" sx={{ color: C.faint, fontWeight: 400 }}>{micros.length}</Box></Typography>
          {canEdit && lesson && (
            <Stack direction="row" spacing={0.75}>
              <Tooltip title={arrange ? 'Done' : 'Reorder or delete'}>
                <IconButton size="small" aria-pressed={arrange} aria-label="Reorder or delete micro lessons" onClick={() => setArrange((a) => !a)}
                  sx={{ width: 32, height: 32, border: '1px solid #D6D6D0', bgcolor: arrange ? C.blue : C.panel, color: arrange ? '#fff' : C.text, '&:hover': { bgcolor: arrange ? C.blueDark : C.page } }}>
                  <SwapVertIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </Tooltip>
              <Tooltip title="Add micro lesson">
                <IconButton size="small" aria-label="Add micro lesson" onClick={() => setMicro({})} sx={{ width: 32, height: 32, border: '1px solid #D6D6D0', color: C.blue }}>
                  <AddIcon sx={{ fontSize: 18 }} />
                </IconButton>
              </Tooltip>
            </Stack>
          )}
        </Stack>
        {arrange && <Typography sx={{ fontSize: 12, color: C.muted, mt: -1 }}>↑ ↓ reorder · bin = delete</Typography>}
        <Stack spacing={0.25}>
          {!data && !error && <CircularProgress size={20} />}
          {micros.map((m, i) => {
            const on = m.id === path.micro;
            return (
              <Stack key={m.id} direction="row" alignItems="center" spacing={0.5}>
                <ButtonBase onClick={() => openMicro(m.id)} aria-current={on ? 'true' : undefined}
                  sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', textAlign: 'left', borderRadius: 2, px: 1.25, py: 1.25, minHeight: 40, gap: 1,
                    bgcolor: on ? C.blueSoft : 'transparent', color: on ? C.blueDark : C.text, fontWeight: on ? 600 : 400, '&:hover': { bgcolor: on ? C.blueSoft : C.page } }}>
                  <Box sx={{ flex: 1, minWidth: 0, fontSize: 14, overflowWrap: 'anywhere' }}>{m.name}</Box>
                  <Box sx={{ fontSize: 12, color: C.muted }} title={`${m.exercises ?? 0} exercises`}>{m.exercises ?? 0}</Box>
                </ButtonBase>
                {arrange && (
                  <>
                    <IconButton size="small" aria-label="Move micro lesson up" disabled={busy || i === 0} onClick={() => move(m.id, i)}><ArrowUpwardIcon sx={{ fontSize: 16 }} /></IconButton>
                    <IconButton size="small" aria-label="Move micro lesson down" disabled={busy || i === micros.length - 1} onClick={() => move(m.id, i + 2)}><ArrowDownwardIcon sx={{ fontSize: 16 }} /></IconButton>
                    <IconButton size="small" aria-label="Delete micro lesson" disabled={busy} onClick={() => remove(m)}><DeleteOutlineIcon sx={{ fontSize: 16, color: '#B42318' }} /></IconButton>
                  </>
                )}
              </Stack>
            );
          })}
          {data && lesson && !micros.length && (
            <Typography sx={{ color: C.muted, fontSize: 13, p: 1 }}>No micro lessons yet.{canEdit ? ' Use + above to add one.' : ''}</Typography>
          )}
        </Stack>
      </Box>

      <Box component="main" sx={{ flex: '999 1 600px', minWidth: 0, maxWidth: 1200, boxSizing: 'border-box', py: 2.5, px: { xs: 0, md: 2 } }}>
        {path.micro && lesson ? (
          <MicroLessonPanel key={path.micro} id={path.micro} onEditDetails={() => setMicro({ id: path.micro })} onChanged={() => setTick((t) => t + 1)} />
        ) : (
          <Box sx={{ bgcolor: C.panel, border: `1px solid ${C.line}`, borderRadius: 3, p: 5, textAlign: 'center', color: C.muted }}>
            {data ? (lesson ? 'Pick a micro lesson on the left, or add one with +.' : 'No lesson here yet. Use Choose lesson, or add lessons in Curriculum.') : <CircularProgress size={22} />}
          </Box>
        )}
      </Box>

      {picker && (
        <ChooseLesson start={path} onClose={() => setPicker(false)}
          onPick={(p) => { setPicker(false); open({ ...p, micro: undefined }); }} />
      )}
      {micro && (
        <MicroDialog id={micro.id} parent={parent} onClose={() => setMicro(null)}
          onSaved={(id) => {
            setMicro(null);
            if (id) openMicro(id);
            else open({ ...path, micro: undefined });
            setTick((t) => t + 1);
          }} />
      )}
    </Box>
  );
}

/**
 * Choose lesson: grade and subject, a search over lesson names, recent lessons, and Master ›
 * Main › Unit › Lesson columns. Browsing here does not move the page until a lesson is picked.
 */
function ChooseLesson({ start, onClose, onPick }: { start: Path; onClose: () => void; onPick: (p: Path) => void }) {
  const dataProvider = useDataProvider();
  const [path, setPath] = useState<Path>({ ...start, micro: undefined });
  const [data, setData] = useState<Curriculum | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Rec[] | null>(null);
  const recent = useMemo(() => readRecent().filter((r) => r.path.country === start.country), [start.country]);

  useEffect(() => {
    let live = true;
    loadCurriculum(path).then((d) => {
      if (!live) return;
      setData(d);
      setError(null);
    }).catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [JSON.stringify(path)]);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setFound(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const filter: Rec = { q: text, countryId: path.country };
        if (path.grade) filter.gradeId = path.grade;
        if (path.subject) filter.subjectId = path.subject;
        const r = await dataProvider.getList('lessons', { filter, pagination: { page: 1, perPage: 30 }, sort: { field: 'name', order: 'ASC' } });
        if (live) setFound(r.data);
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [q, path.country, path.grade, path.subject, dataProvider]);

  const resolved = data ? pathFromServer(data.path) : path;
  const below = (k: PathKey, id: number): Path => {
    const p: Path = {};
    for (const key of PATH_KEYS) {
      if (key === k) { p[key] = id; break; }
      p[key] = resolved[key];
    }
    return p;
  };
  const pickFound = (r: Rec) => onPick({
    country: Number(r.countryId) || path.country, grade: Number(r.gradeId) || undefined, subject: Number(r.subjectId) || undefined,
    master: Number(r.masterId) || undefined, main: Number(r.mainId) || undefined, unit: Number(r.unitId) || undefined, lesson: Number(r.id),
  });

  const col = (title: string, k: PathKey, rows: Array<Named & Rec>, meta?: (r: Rec) => string, leaf?: boolean): ReactNode => (
    <Box key={k} sx={{ border: `1px solid ${C.line}`, borderRadius: 3, overflow: 'hidden', minWidth: 0 }}>
      <Typography sx={{ px: 1.5, py: 1.25, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted, bgcolor: '#FAFAF8', borderBottom: `1px solid ${C.line}` }}>{title}</Typography>
      <Box sx={{ maxHeight: 340, overflowY: 'auto' }}>
        {rows.map((r) => {
          const on = r.id === resolved[k];
          return (
            <ButtonBase key={r.id} onClick={() => (leaf ? onPick(below(k, r.id)) : setPath(below(k, r.id)))}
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

  const sel = (label: string, k: 'grade' | 'subject', rows: Named[]) => (
    <TextField select size="small" label={label} value={resolved[k] ?? ''} onChange={(e) => setPath(below(k, Number(e.target.value)))}
      slotProps={{ select: { native: true } }} sx={{ width: 180 }}>
      {rows.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
    </TextField>
  );

  return (
    <Dialog open onClose={onClose} maxWidth={false} PaperProps={{ sx: { width: 1080, maxWidth: '95vw', p: 2.25, borderRadius: 3, alignSelf: 'flex-start', mt: 8 } }} aria-label="Choose lesson">
      <Stack spacing={1.75}>
        <Stack direction="row" alignItems="center" justifyContent="space-between">
          <Typography sx={{ fontSize: 18, fontWeight: 700 }}>Choose lesson</Typography>
          <IconButton aria-label="Close" onClick={onClose} size="small"><CloseIcon fontSize="small" /></IconButton>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        <Stack direction="row" spacing={1.25} flexWrap="wrap" useFlexGap alignItems="center">
          {data && sel('Grade', 'grade', data.grades)}
          {data && sel('Subject', 'subject', data.subjects)}
          <TextField size="small" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search lessons…" aria-label="Search lessons" sx={{ flex: 1, minWidth: 220 }} />
        </Stack>
        {recent.length > 0 && (
          <Stack direction="row" spacing={0.75} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography sx={{ fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted }}>RECENT</Typography>
            {recent.map((r) => <Button key={r.id} size="small" variant="outlined" onClick={() => onPick(r.path)} sx={{ borderColor: C.line, color: C.text, fontWeight: 400 }}>{r.name}</Button>)}
          </Stack>
        )}
        {found ? (
          <Box sx={{ border: `1px solid ${C.line}`, borderRadius: 3, maxHeight: 360, overflowY: 'auto' }}>
            {found.map((r) => (
              <ButtonBase key={r.id} onClick={() => pickFound(r)}
                sx={{ width: '100%', display: 'flex', justifyContent: 'space-between', gap: 1.25, textAlign: 'left', px: 1.75, py: 1.25, borderBottom: '1px solid #F1F1EE' }}>
                <Box sx={{ fontWeight: 600, fontSize: 14 }}>{r.name}</Box>
                <Box sx={{ fontSize: 12, color: C.muted }}>{fmtRange(r.startDate, r.endDate)}</Box>
              </ButtonBase>
            ))}
            {!found.length && <Typography sx={{ p: 2, color: C.muted }}>No lesson matches.</Typography>}
          </Box>
        ) : !data ? <CircularProgress size={22} /> : (
          <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(200px, 1fr))', gap: 1.25, overflowX: 'auto' }}>
            {col('MASTER', 'master', data.masters)}
            {col('MAIN', 'main', data.mains)}
            {col('UNIT', 'unit', data.units, (r) => `${r.count ?? 0} lessons`)}
            {col('LESSON', 'lesson', data.lessons, (r) => fmtRange(r.startDate, r.endDate), true)}
          </Box>
        )}
      </Stack>
    </Dialog>
  );
}
