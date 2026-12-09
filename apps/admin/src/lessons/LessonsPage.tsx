import AddIcon from '@mui/icons-material/Add';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SwapVertIcon from '@mui/icons-material/SwapVert';
import {
  Alert, Box, Button, ButtonBase, CircularProgress, IconButton, Stack, Tooltip, Typography,
} from '@mui/material';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Title, useCanAccess, useDataProvider, useNotify } from 'react-admin';
import { useSearchParams } from 'react-router-dom';
import { C } from '../theme';
import { Curriculum, loadCurriculum, Named, Path, PATH_KEYS, pathFromServer, setCountry, useCountry } from '../curriculum/api';
import { MicroDialog, Parent } from '../curriculum/dialogs';
import { MicroLessonPanel } from '../workspace/MicroLessonWorkspace';
import { ChooseLesson, fmtRange, pushRecent } from './ChooseLesson';

const toParams = (p: Path) => {
  const q = new URLSearchParams();
  for (const k of PATH_KEYS) if (p[k]) q.set(k, String(p[k]));
  return q;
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

