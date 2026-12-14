import { Alert, Box, Button, ButtonBase, Card, CircularProgress, Link as MuiLink, Stack, Typography } from '@mui/material';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { Title, useCanAccess, useNotify } from 'react-admin';
import { Link, useSearchParams } from 'react-router-dom';
import { apiFetch } from '../api';
import { Curriculum, loadCurriculum, Named, Path, PATH_KEYS, PathKey, pathFromServer, useCountry } from '../curriculum/api';
import { useCountrySync } from '../curriculum/useCountrySync';
import { C } from '../theme';
import { Language, translateLesson } from '../workspace/types';

interface MicroCoverage {
  id: number; name: string; masterId: number | null; mainId: number | null; unitId: number | null; lessonId: number | null;
  total: number; done: number; reviewed: number; outdated: number;
}
interface Sum { total: number; done: number; reviewed: number; outdated: number; micros: MicroCoverage[] }

const LEVEL_FIELD: Record<'master' | 'main' | 'unit' | 'lesson', keyof MicroCoverage> = { master: 'masterId', main: 'mainId', unit: 'unitId', lesson: 'lessonId' };
const pct = (n: number, d: number) => (d ? Math.round((100 * n) / d) : 0);

/**
 * Menu > Analytics > Translation, from the "Tedix Admin – Redesign" design: pick a part of the
 * curriculum and see how much of it is translated into a language, then translate all of it.
 */
export function TranslationPage() {
  const [params, setParams] = useSearchParams();
  const globalCountry = useCountry();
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
  useCountrySync(params, setParams, ['lang']);
  const langParam = Number(params.get('lang')) || null;
  const [data, setData] = useState<Curriculum | null>(null);
  const [cov, setCov] = useState<{ languages: Language[]; data: MicroCoverage[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ done: number; of: number } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let live = true;
    loadCurriculum(path).then((d) => { if (live) { setData(d); setError(null); } }).catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [JSON.stringify(path)]);

  const resolved = data ? pathFromServer(data.path) : path;
  const [languages, setLanguages] = useState<Language[]>([]);
  const lang = langParam ?? languages.find((l) => !/^RO/i.test(l.code))?.id ?? languages[0]?.id ?? null;

  useEffect(() => {
    if (!resolved.grade || !resolved.subject) return;
    let live = true;
    const q = new URLSearchParams({ gradeId: String(resolved.grade), subjectId: String(resolved.subject), languageId: String(lang ?? 0) });
    apiFetch<{ languages: Language[]; data: MicroCoverage[] }>(`/workspace/coverage?${q}`)
      .then((r) => { if (!live) return; setCov(r); setLanguages(r.languages); })
      .catch((e) => live && setError((e as Error).message));
    return () => { live = false; };
  }, [resolved.grade, resolved.subject, lang, tick]);

  const set = (p: Path, extra: Record<string, string> = {}) => {
    const q = new URLSearchParams();
    for (const k of PATH_KEYS) if (p[k]) q.set(k, String(p[k]));
    if (lang) q.set('lang', String(lang));
    for (const [k, v] of Object.entries(extra)) q.set(k, v);
    setParams(q, { replace: true });
  };
  const below = (k: PathKey, id: number): Path => {
    const p: Path = {};
    for (const key of PATH_KEYS) {
      if (key === k) { p[key] = id; break; }
      p[key] = resolved[key];
    }
    return p;
  };

  const sumOf = (level: keyof typeof LEVEL_FIELD | null, id: number | null): Sum => {
    const micros = (cov?.data ?? []).filter((m) => (level ? m[LEVEL_FIELD[level]] === id : true));
    return micros.reduce<Sum>((a, m) => ({ total: a.total + m.total, done: a.done + m.done, reviewed: a.reviewed + m.reviewed, outdated: a.outdated + m.outdated, micros: a.micros }),
      { total: 0, done: 0, reviewed: 0, outdated: 0, micros });
  };

  // The deepest level the admin picked (params, not the server's filled-in first items) is the scope.
  const scopeLevel = (['lesson', 'unit', 'main', 'master'] as const).find((k) => path[k]) ?? null;
  const scopeId = scopeLevel ? resolved[scopeLevel] ?? null : null;
  const scopeName = scopeLevel && data
    ? ({ master: data.masters, main: data.mains, unit: data.units, lesson: data.lessons }[scopeLevel] as Named[]).find((x) => x.id === scopeId)?.name ?? ''
    : data?.subjects.find((s) => s.id === resolved.subject)?.name ?? '';
  const scope = sumOf(scopeLevel, scopeId);
  const language = languages.find((l) => l.id === lang) ?? null;
  const todo = scope.micros.filter((m) => m.done < m.total || m.outdated > 0);

  const translateAll = async () => {
    if (!language || !todo.length) return;
    if (!window.confirm(`Translate ${todo.length} micro lesson${todo.length === 1 ? '' : 's'} of “${scopeName}” into ${language.name} with Claude? Edited and reviewed translations are kept.`)) return;
    let failed = 0;
    setBusy({ done: 0, of: todo.length });
    for (const [i, m] of todo.entries()) {
      try {
        const [r] = await translateLesson(m.id, { languageIds: [language.id], include: { text: true, exercises: true }, replaceEdited: false, onlyMissing: true });
        if (r?.error) failed++;
      } catch {
        failed++;
      }
      setBusy({ done: i + 1, of: todo.length });
    }
    setBusy(null);
    setTick((t) => t + 1);
    notify(failed ? `${todo.length - failed} translated, ${failed} failed` : `${todo.length} micro lessons translated into ${language.name}`, { type: failed ? 'warning' : 'info' });
  };

  const column = (title: string, k: 'master' | 'main' | 'unit' | 'lesson', rows: Named[] | undefined, parentMsg: string): ReactNode => (
    <Card variant="outlined" key={k} sx={{ display: 'flex', flexDirection: 'column', height: 300, overflow: 'hidden' }}>
      <Typography sx={{ px: 1.5, py: 1.25, fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted, bgcolor: '#FAFAF8', borderBottom: `1px solid ${C.line}` }}>{title}</Typography>
      <Box sx={{ overflowY: 'auto', flex: 1 }}>
        {!rows?.length && <Typography sx={{ p: 1.5, fontSize: 13, color: C.muted }}>{rows ? 'None yet.' : parentMsg}</Typography>}
        {rows?.map((r) => {
          const on = r.id === resolved[k];
          const focus = on && scopeLevel === k;
          const s = sumOf(k, r.id);
          const p = pct(s.done, s.total), rv = pct(s.reviewed, s.total);
          return (
            <ButtonBase key={r.id} onClick={() => set(below(k, r.id))}
              sx={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: 0.75, textAlign: 'left', px: 1.5, py: 1.1, borderBottom: '1px solid #F1F1EE',
                bgcolor: focus ? C.blueSoft : on ? '#F4F7FF' : C.panel }}>
              <Stack direction="row" justifyContent="space-between" spacing={1} alignItems="baseline">
                <Typography sx={{ fontSize: 14, lineHeight: 1.3, fontWeight: on ? 600 : 400, color: on ? C.blueDark : C.text }}>{r.name}</Typography>
                <Typography sx={{ fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{s.total ? `${p}%` : '—'}</Typography>
              </Stack>
              <Stack direction="row" spacing={1} alignItems="center">
                <Bar reviewed={rv} done={p} />
                {s.outdated > 0 && <Typography sx={{ fontSize: 11, color: '#8A3200', whiteSpace: 'nowrap' }}>{s.outdated} outdated</Typography>}
              </Stack>
            </ButtonBase>
          );
        })}
      </Box>
    </Card>
  );

  return (
    <Box sx={{ p: { xs: 2, md: '24px 32px' }, maxWidth: 1360 }}>
      <Title title="Translation" />
      <Typography component="h1" sx={{ fontSize: 26, fontWeight: 700 }}>Translation</Typography>
      <Typography sx={{ color: C.muted, mt: 0.5, mb: 2 }}>Pick a part of the curriculum, then translate it.</Typography>
      {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
      {!data ? <CircularProgress /> : (
        <Stack spacing={1.75}>
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
            <Select label="Grade" value={resolved.grade} options={data.grades} onChange={(v) => set({ country: resolved.country, grade: v })} />
            <Select label="Subject" value={resolved.subject} options={data.subjects} onChange={(v) => set({ country: resolved.country, grade: resolved.grade, subject: v })} />
            <Select label="Language" value={lang ?? undefined} options={languages.map((l) => ({ id: l.id, name: `${l.flag ?? ''} ${l.name}`.trim() }))}
              onChange={(v) => { const q = new URLSearchParams(params); q.set('lang', String(v)); setParams(q, { replace: true }); }} />
            {!cov && resolved.subject && <CircularProgress size={18} />}
          </Stack>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'repeat(4, minmax(0, 1fr))' }, gap: 1.25 }}>
            {column('MASTER', 'master', data.masters, 'Pick a subject.')}
            {column('MAIN', 'main', resolved.master ? data.mains : undefined, 'Select a master.')}
            {column('UNIT', 'unit', resolved.main ? data.units : undefined, 'Select a main.')}
            {column('LESSON', 'lesson', resolved.unit ? data.lessons : undefined, 'Select a unit.')}
          </Box>
          <Typography sx={{ fontSize: 12, color: C.muted, mt: '-6px !important' }}>% translated into {language?.name ?? 'the language'}. Dark green: reviewed.</Typography>

          <Card variant="outlined" sx={{ p: '16px 18px' }}>
            <Typography sx={{ fontSize: 12, fontWeight: 600, letterSpacing: '.04em', color: C.muted }}>{(scopeLevel ?? 'subject').toUpperCase()}</Typography>
            <Typography sx={{ fontSize: 18, fontWeight: 600 }}>{scopeName || '—'}</Typography>
            <Typography sx={{ fontSize: 13, color: C.muted }}>
              {scope.micros.length} micro lesson{scope.micros.length === 1 ? '' : 's'} · {scope.total} texts to translate
            </Typography>
            <Stack direction="row" spacing={1.25} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 1.5 }}>
              <Box sx={{ width: 180 }}><Bar reviewed={pct(scope.reviewed, scope.total)} done={pct(scope.done, scope.total)} height={8} /></Box>
              <Typography sx={{ fontSize: 13 }}>
                {pct(scope.done, scope.total)}% in {language?.name ?? '—'} · {scope.total - scope.done} missing · {scope.outdated} outdated · {scope.reviewed} reviewed
              </Typography>
              <Box sx={{ flex: 1 }} />
              {canEdit && (
                <Button variant="contained" disabled={!language || !todo.length || !!busy} onClick={translateAll}
                  startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
                  {busy ? `Translating ${busy.done} of ${busy.of}…` : todo.length ? `Translate all to ${language?.name ?? ''}` : 'All translated'}
                </Button>
              )}
            </Stack>
          </Card>

          <Card variant="outlined" sx={{ overflow: 'hidden' }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1.75, py: 1.25, bgcolor: '#FAFAF8', borderBottom: `1px solid ${C.line}` }}>
              <Typography sx={{ fontWeight: 600, fontSize: 14 }}>{showAll ? 'All micro lessons' : 'Micro lessons to translate'} ({(showAll ? scope.micros : todo).length})</Typography>
              <Button size="small" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Only to translate' : 'See all'}</Button>
            </Stack>
            {(showAll ? scope.micros : todo).slice(0, 200).map((m) => {
              const st = !m.total ? 'Nothing to translate' : m.done < m.total ? (m.done ? `${m.total - m.done} missing` : 'Not translated') : m.outdated ? 'Outdated' : m.reviewed === m.total ? 'Reviewed' : 'Translated';
              const tone = st === 'Nothing to translate' ? ['#F1F1EE', '#5E6066'] : st === 'Reviewed' ? ['#E8F5EC', '#1E6B3A'] : st === 'Translated' ? ['#EAF1FD', '#174AA6'] : st === 'Outdated' ? ['#FFE0CC', '#8A3200'] : ['#FDECEA', '#A42A1F'];
              return (
                <Box key={m.id} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) 140px 120px 80px', gap: 1.25, alignItems: 'center', px: 1.75, py: 1.1, borderBottom: '1px solid #F1F1EE' }}>
                  <Typography noWrap sx={{ fontWeight: 600, fontSize: 14 }}>{m.name}</Typography>
                  <Bar reviewed={pct(m.reviewed, m.total)} done={pct(m.done, m.total)} />
                  <span><Box component="span" sx={{ bgcolor: tone[0], color: tone[1], borderRadius: 99, px: 1.1, py: '2px', fontSize: 12, fontWeight: 600 }}>{st}</Box></span>
                  <Box sx={{ textAlign: 'right' }}>
                    <Button size="small" variant="outlined" component={Link}
                      to={`/lessons?${new URLSearchParams({ ...Object.fromEntries(Object.entries({ country: resolved.country, grade: resolved.grade, subject: resolved.subject, master: m.masterId, main: m.mainId, unit: m.unitId, lesson: m.lessonId, micro: m.id }).filter(([, v]) => v).map(([k, v]) => [k, String(v)])), tab: 'txt', ...(lang ? { lang: String(lang) } : {}) })}`}>
                      Open
                    </Button>
                  </Box>
                </Box>
              );
            })}
            {!(showAll ? scope.micros : todo).length && (
              <Typography sx={{ p: 3.5, textAlign: 'center', color: C.muted }}>{scope.micros.length ? 'Everything here is translated.' : 'No micro lessons here yet.'}</Typography>
            )}
          </Card>
          <Typography sx={{ fontSize: 12, color: C.muted }}>
            Names of grades, units and lessons are translated on the <MuiLink component={Link} to="/curriculum">Curriculum</MuiLink> page.
          </Typography>
        </Stack>
      )}
    </Box>
  );
}

function Bar({ reviewed, done, height = 6 }: { reviewed: number; done: number; height?: number }) {
  return (
    <Box aria-hidden sx={{ flex: 1, height, borderRadius: 3, bgcolor: '#ECECE8', overflow: 'hidden', display: 'flex' }}>
      <Box sx={{ width: `${reviewed}%`, bgcolor: '#1E6B3A' }} />
      <Box sx={{ width: `${Math.max(0, done - reviewed)}%`, bgcolor: '#8CC09D' }} />
    </Box>
  );
}

function Select({ label, value, options, onChange }: { label: string; value?: number; options: Named[]; onChange: (v: number) => void }) {
  return (
    <Box component="select" aria-label={label} value={value ?? ''} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => onChange(Number(e.target.value))}
      sx={{ border: '1px solid #D6D6D0', borderRadius: 2, px: 1.25, py: 1, font: 'inherit', bgcolor: '#fff', minWidth: 140 }}>
      {value == null && <option value="">{label}</option>}
      {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </Box>
  );
}
