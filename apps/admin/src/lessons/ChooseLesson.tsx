import CloseIcon from '@mui/icons-material/Close';
import { Alert, Box, Button, ButtonBase, CircularProgress, Dialog, IconButton, Stack, TextField, Typography } from '@mui/material';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useDataProvider } from 'react-admin';
import { C } from '../theme';
import { Curriculum, loadCurriculum, Named, Path, PATH_KEYS, PathKey, pathFromServer } from '../curriculum/api';

type Rec = Record<string, any>;

export const fmtDay = (d: string | null | undefined) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');
export const fmtRange = (a?: string | null, b?: string | null) => (a && b ? `${fmtDay(a)} – ${fmtDay(b)}` : 'No dates set');


// ---- recently opened lessons, remembered in this browser

export type Recent = { id: number; name: string; path: Path };
const RECENT_KEY = 'tedix_admin_recent_lessons';
export const readRecent = (): Recent[] => {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
export const pushRecent = (r: Recent) => {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([r, ...readRecent().filter((x) => x.id !== r.id)].slice(0, 5)));
  } catch {
    // Storage blocked: no recent list.
  }
};

/**
 * Choose lesson: grade and subject, a search over lesson names, recent lessons, and Master ›
 * Main › Unit › Lesson columns. Browsing here does not move the page until a lesson is picked.
 */
export function ChooseLesson({ start, onClose, onPick }: { start: Path; onClose: () => void; onPick: (p: Path) => void }) {
  const dataProvider = useDataProvider();
  const [path, setPath] = useState<Path>({ ...start, micro: undefined });
  const [data, setData] = useState<Curriculum | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [found, setFound] = useState<Rec[] | null>(null);
  const recent = useMemo(() => readRecent().filter((r) => r.path.country === start.country), [start.country]);
  // The country changed in the top bar while the dialog is open: browse that country's curriculum, here.
  const firstCountry = useRef(start.country);
  useEffect(() => {
    if (start.country === firstCountry.current) return;
    firstCountry.current = start.country;
    setPath({ country: start.country });
    setQ('');
  }, [start.country]);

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
