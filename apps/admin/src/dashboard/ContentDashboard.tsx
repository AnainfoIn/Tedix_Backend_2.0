import {
  Alert, Box, Card, CardContent, Chip, CircularProgress, Grid, LinearProgress, Paper, Stack, Table, TableBody, TableCell,
  TableContainer, TableHead, TableRow, Typography,
} from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { Title } from 'react-admin';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ContentCounts, ContentOverview, ContentStats, ContentStatsRow } from '../../../api/src/admin/dashboard/content-stats.types';
import { apiFetch } from '../api';
import { useCountry } from '../curriculum/api';
import { QUESTION_TYPE_LABELS } from '../workspace/types';

/** Same categorical slots as the Analytics pages; "no question yet" is a neutral gray, not a series hue. */
const GENERATED = '#2a78d6';
const REGULAR = '#eb6834';
const NO_QUESTION = '#b4b2a9';
const GRID = '#e6e5e0';
const INK_MUTED = '#898781';

const fmt = (v: number) => v.toLocaleString();
const pct = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

/**
 * Dashboard: how much content there is. Lessons, micro lessons and exercises, with exercises split into
 * generated questions (template, new values each time) and regular questions (fixed values).
 * Follows the country picked in the top bar (all countries when none).
 */
export function ContentDashboard() {
  const country = useCountry();
  const [data, setData] = useState<ContentStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    apiFetch<{ data: ContentStats }>(`/dashboard/content${country ? `?countryId=${country}` : ''}`)
      .then((r) => live && setData(r.data))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [country]);

  const multiCountry = useMemo(() => new Set(data?.rows.map((r) => r.country.id)).size > 1, [data]);
  const byGrade = useMemo(() => (data ? groupByGrade(data.rows, multiCountry) : []), [data, multiCountry]);

  return (
    <Box sx={{ p: { xs: 1, md: 2 } }}>
      <Title title="Dashboard" />
      <Stack direction="row" alignItems="baseline" spacing={1.5} sx={{ mb: 2, flexWrap: 'wrap' }}>
        <Typography variant="h5" fontWeight={600}>Content dashboard</Typography>
        <Typography color="text.secondary" fontSize={14}>
          {country ? (data?.rows[0]?.country.name ?? 'Selected country') : 'All countries'} · pick a country in the top bar to narrow it
        </Typography>
      </Stack>

      {error && <Alert severity="error">{error}</Alert>}
      {!data && !error && <CircularProgress size={28} />}
      {data && (
        <>
          <SectionTitle>Content</SectionTitle>
          <Tiles totals={data.totals} />
          {data.unplaced.exercises > 0 && (
            <Alert severity="warning" sx={{ mt: 2 }}>
              {fmt(data.unplaced.exercises)} exercise{data.unplaced.exercises === 1 ? '' : 's'} belong to a micro lesson that no
              longer exists. They are in the totals above but not in the table below.
            </Alert>
          )}

          <SectionTitle>Curriculum structure</SectionTitle>
          <Structure overview={data.overview} lessons={data.totals.lessons} microLessons={data.totals.microLessons} />

          <Grid container spacing={2} sx={{ mt: 1 }}>
            <Grid size={{ xs: 12, lg: 7 }}>
          <Paper variant="outlined" sx={{ p: 2, height: '100%' }}>
            <Typography fontWeight={600}>Exercises per grade</Typography>
            <Typography color="text.secondary" fontSize={13} sx={{ mb: 1 }}>
              Generated questions get new values every time from their variables. Regular questions have fixed values.
            </Typography>
            {byGrade.length === 0 ? (
              <Typography color="text.secondary" sx={{ py: 4 }}>No exercises yet.</Typography>
            ) : (
              <ResponsiveContainer width="100%" height={Math.max(220, byGrade.length * 34 + 70)}>
                <BarChart data={byGrade} layout="vertical" margin={{ left: 8, right: 24 }} barCategoryGap={8}>
                  <CartesianGrid horizontal={false} stroke={GRID} />
                  <XAxis type="number" allowDecimals={false} tick={{ fill: INK_MUTED, fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="label" width={160} tick={{ fill: INK_MUTED, fontSize: 12 }} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: 'rgba(0,0,0,0.04)' }} formatter={(v: number, name: string) => [fmt(v), name]} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 13 }} formatter={(v: string) => <span style={{ color: '#3d3c38' }}>{v}</span>} />
                  <Bar dataKey="generated" name="Generated" stackId="ex" fill={GENERATED} stroke="#fff" strokeWidth={2} />
                  <Bar dataKey="regular" name="Regular" stackId="ex" fill={REGULAR} stroke="#fff" strokeWidth={2} />
                  <Bar dataKey="noQuestion" name="No question yet" stackId="ex" fill={NO_QUESTION} stroke="#fff" strokeWidth={2} radius={[0, 4, 4, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </Paper>
            </Grid>
            <Grid size={{ xs: 12, lg: 5 }}>
              <ExerciseTypes overview={data.overview} total={data.totals.exercises - data.totals.noQuestion} />
            </Grid>
          </Grid>

          <SectionTitle>Good to know</SectionTitle>
          <Facts overview={data.overview} totals={data.totals} />

          <SectionTitle>By grade and subject</SectionTitle>
          <Paper variant="outlined">
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    {multiCountry && <TableCell>Country</TableCell>}
                    <TableCell>Grade</TableCell>
                    <TableCell>Subject</TableCell>
                    <TableCell align="right">Lessons</TableCell>
                    <TableCell align="right">Micro lessons</TableCell>
                    <TableCell align="right">Exercises</TableCell>
                    <TableCell align="right">Generated</TableCell>
                    <TableCell align="right">Regular</TableCell>
                    <TableCell align="right">No question yet</TableCell>
                    <TableCell sx={{ minWidth: 140 }}>Generated share</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {data.rows.map((r) => (
                    <TableRow key={`${r.country.id}-${r.grade.id}-${r.subject.id}`} hover>
                      {multiCountry && <TableCell>{r.country.name ?? `#${r.country.id}`}</TableCell>}
                      <TableCell>{r.grade.name ?? `#${r.grade.id}`}</TableCell>
                      <TableCell>{r.subject.name ?? `#${r.subject.id}`}</TableCell>
                      <TableCell align="right">{fmt(r.lessons)}</TableCell>
                      <TableCell align="right">
                        {fmt(r.microLessons)}
                        {r.emptyMicroLessons > 0 && (
                          <Typography component="span" color="text.secondary" fontSize={12}> ({r.emptyMicroLessons} empty)</Typography>
                        )}
                      </TableCell>
                      <TableCell align="right">{fmt(r.exercises)}</TableCell>
                      <TableCell align="right">{fmt(r.generated)}</TableCell>
                      <TableCell align="right">{fmt(r.regular)}</TableCell>
                      <TableCell align="right">{fmt(r.noQuestion)}</TableCell>
                      <TableCell><Share generated={r.generated} total={r.exercises} /></TableCell>
                    </TableRow>
                  ))}
                  {data.rows.length === 0 && (
                    <TableRow><TableCell colSpan={10} sx={{ color: 'text.secondary' }}>No lessons yet.</TableCell></TableRow>
                  )}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>
        </>
      )}
    </Box>
  );
}

function SectionTitle({ children }: { children: string }) {
  return (
    <Typography color="text.secondary" sx={{ mt: 3, mb: 1, fontSize: 12, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase' }}>
      {children}
    </Typography>
  );
}

/** The levels of the curriculum tree, top to bottom, with their counts. */
function Structure({ overview, lessons, microLessons }: { overview: ContentOverview; lessons: number; microLessons: number }) {
  const s = overview.structure;
  const levels: Array<[string, number]> = [
    ['Countries', s.countries], ['Grades', s.grades], ['Subjects', s.subjects], ['Masters', s.masters], ['Mains', s.mains],
    ['Units', s.units], ['Lessons', lessons], ['Micro lessons', microLessons],
  ];
  return (
    <Paper variant="outlined" sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', sm: 'repeat(4, 1fr)', md: 'repeat(8, 1fr)' } }}>
      {levels.map(([label, value], i) => (
        <Box key={label} sx={{ p: 1.75, borderLeft: { md: i ? `1px solid ${GRID}` : 'none' } }}>
          <Typography color="text.secondary" fontSize={13}>{label}</Typography>
          <Typography fontSize={22} fontWeight={600}>{fmt(value)}</Typography>
        </Box>
      ))}
    </Paper>
  );
}

/** Exercises per question type: one bar per type, the generated part shown inside it. */
function ExerciseTypes({ overview, total }: { overview: ContentOverview; total: number }) {
  const max = Math.max(1, ...overview.exerciseTypes.map((t) => t.count));
  return (
    <Paper variant="outlined" sx={{ p: 2, height: '100%' }}>
      <Typography fontWeight={600}>Exercises by type</Typography>
      <Typography color="text.secondary" fontSize={13} sx={{ mb: 1.5 }}>
        {fmt(total)} exercises with a question. <Box component="span" sx={{ color: GENERATED }}>■</Box> generated{' '}
        <Box component="span" sx={{ color: REGULAR }}>■</Box> regular
      </Typography>
      {overview.exerciseTypes.length === 0 && <Typography color="text.secondary">No exercises yet.</Typography>}
      <Stack spacing={1}>
        {overview.exerciseTypes.map((t) => (
          <Box key={t.type} title={`${QUESTION_TYPE_LABELS[t.type] ?? `Type ${t.type}`}: ${fmt(t.count)} (${fmt(t.generated)} generated)`}>
            <Stack direction="row" justifyContent="space-between">
              <Typography fontSize={13}>{QUESTION_TYPE_LABELS[t.type] ?? `Type ${t.type}`}</Typography>
              <Typography fontSize={13} color="text.secondary">
                {fmt(t.count)}{t.generated ? ` · ${fmt(t.generated)} generated` : ''}
              </Typography>
            </Stack>
            <Box sx={{ height: 8, borderRadius: 4, bgcolor: GRID, overflow: 'hidden', display: 'flex' }}>
              <Box sx={{ width: `${(t.generated / max) * 100}%`, bgcolor: GENERATED }} />
              <Box sx={{ width: `${((t.count - t.generated) / max) * 100}%`, bgcolor: REGULAR, ml: t.generated ? '2px' : 0 }} />
            </Box>
          </Box>
        ))}
      </Stack>
    </Paper>
  );
}

function Facts({ overview, totals }: { overview: ContentOverview; totals: ContentCounts }) {
  const facts: Array<{ label: string; value: string; note: string }> = [
    { label: 'Video micro lessons', value: fmt(overview.microLessonTypes.video), note: `${pct(overview.microLessonTypes.video, totals.microLessons)} of micro lessons` },
    { label: 'Text micro lessons', value: fmt(overview.microLessonTypes.text), note: `${pct(overview.microLessonTypes.text, totals.microLessons)} of micro lessons` },
    { label: 'Aha exercises', value: fmt(overview.aha), note: `${pct(overview.aha, totals.exercises)} of exercises` },
    {
      label: 'Exercises to check',
      value: overview.needsReview == null ? '–' : fmt(overview.needsReview),
      note: overview.needsReview == null ? 'Not available on this database' : 'Tagged "Check type" after the merge',
    },
    {
      label: 'Templates used in quizzes',
      value: overview.templateLinks == null ? '–' : fmt(overview.templateLinks.links),
      note: overview.templateLinks == null ? 'Not available on this database' : `in ${fmt(overview.templateLinks.quizzes)} quiz${overview.templateLinks.quizzes === 1 ? '' : 'zes'}`,
    },
  ];
  return (
    <Grid container spacing={2}>
      {facts.map((f) => (
        <Grid key={f.label} size={{ xs: 12, sm: 6, md: 'grow' }}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              <Typography color="text.secondary" fontSize={14}>{f.label}</Typography>
              <Typography fontSize={26} fontWeight={600}>{f.value}</Typography>
              <Typography color="text.secondary" fontSize={12}>{f.note}</Typography>
            </CardContent>
          </Card>
        </Grid>
      ))}
    </Grid>
  );
}

function Tiles({ totals }: { totals: ContentCounts }) {
  const tiles: Array<{ label: string; value: number; note?: string; dot?: string }> = [
    { label: 'Lessons', value: totals.lessons },
    { label: 'Micro lessons', value: totals.microLessons, note: totals.emptyMicroLessons ? `${fmt(totals.emptyMicroLessons)} without exercises` : undefined },
    { label: 'Exercises', value: totals.exercises, note: totals.noQuestion ? `${fmt(totals.noQuestion)} with no question yet` : undefined },
    { label: 'Generated exercises', value: totals.generated, note: `${pct(totals.generated, totals.exercises)} of exercises`, dot: GENERATED },
    { label: 'Regular exercises', value: totals.regular, note: `${pct(totals.regular, totals.exercises)} of exercises`, dot: REGULAR },
  ];
  return (
    <Grid container spacing={2}>
      {tiles.map((t) => (
        <Grid key={t.label} size={{ xs: 12, sm: 6, md: 'grow' }}>
          <Card variant="outlined" sx={{ height: '100%' }}>
            <CardContent>
              <Stack direction="row" alignItems="center" spacing={1}>
                {t.dot && <Box sx={{ width: 10, height: 10, borderRadius: '50%', bgcolor: t.dot }} />}
                <Typography color="text.secondary" fontSize={14}>{t.label}</Typography>
              </Stack>
              <Typography variant="h4" fontWeight={600} sx={{ mt: 0.5 }}>{fmt(t.value)}</Typography>
              {t.note && <Typography color="text.secondary" fontSize={12}>{t.note}</Typography>}
            </CardContent>
          </Card>
        </Grid>
      ))}
    </Grid>
  );
}

function Share({ generated, total }: { generated: number; total: number }) {
  if (!total) return <Chip size="small" label="no exercises" variant="outlined" />;
  const value = (generated / total) * 100;
  return (
    <Stack direction="row" alignItems="center" spacing={1}>
      <LinearProgress
        variant="determinate"
        value={value}
        sx={{ flex: 1, height: 6, borderRadius: 3, bgcolor: GRID, '& .MuiLinearProgress-bar': { bgcolor: GENERATED, borderRadius: 3 } }}
      />
      <Typography fontSize={12} sx={{ width: 34, textAlign: 'right' }}>{pct(generated, total)}</Typography>
    </Stack>
  );
}

/** Chart rows: one per grade (per country and grade when several countries are shown), in curriculum order. */
function groupByGrade(rows: ContentStatsRow[], withCountry: boolean) {
  const map = new Map<string, { label: string; generated: number; regular: number; noQuestion: number }>();
  for (const r of rows) {
    if (!r.exercises) continue;
    const key = `${r.country.id}-${r.grade.id}`;
    const name = r.grade.name ?? `#${r.grade.id}`;
    const entry = map.get(key) ?? { label: withCountry ? `${r.country.name ?? ''} · ${name}` : name, generated: 0, regular: 0, noQuestion: 0 };
    entry.generated += r.generated;
    entry.regular += r.regular;
    entry.noQuestion += r.noQuestion;
    map.set(key, entry);
  }
  return [...map.values()];
}
