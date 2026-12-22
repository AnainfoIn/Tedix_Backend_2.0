import {
  Alert, AlertTitle, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, MenuItem, Stack, Table, TableBody, TableCell,
  TableHead, TableRow, TextField, Tooltip, Typography,
} from '@mui/material';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { ApiError, apiFetch } from '../../api';
import { METRICS, MONTHS } from './monthlyWinners';
import { Facts, Muted, Rec, Section, fmtDateTime } from './shared';

interface Field { key: string; label: string; min: number; max: number; step: number; proposed: number }
interface Title {
  configId: number; metricKey: string; metricType: number; priority: number; active: boolean; winnerCount: number;
  prize: { type: 'gift' | 'xp'; giftName: string | null; xp: number | null };
  criteria: Record<string, number> | null; criteriaReady: boolean; criteriaFields: Field[]; proposedWinners: number;
}
interface Run { id: number; year: number; month: number; source: 'node' | 'rails'; status: 'completed' | 'failed'; attempts: number; startedAt: string | null; finishedAt: string | null; lastError: string | null; stats: Rec | null }
interface Overview { ready: boolean; missingThresholds: string[]; dueMonth: { year: number; month: number }; dueRun: Run | null; maxAttempts: number; titles: Title[]; runs: Run[] }
interface Preview {
  year: number; month: number; inProgress: boolean; studentsWithActivity: number; alreadyRewarded: number;
  titles: Array<{ configId: number; metricKey: string; skipped: 'inactive' | 'no_thresholds' | null; eligible: number; alreadyRewarded: number; winners: Array<{ accountId: number; student: string; rank: number; value: number }> }>;
}

const nameOf = (metricType: number) => METRICS.find((m) => m.id === metricType)?.name ?? `Metric ${metricType}`;
const keyName = (titles: Title[], key: string) => { const t = titles.find((x) => x.metricKey === key); return t ? nameOf(t.metricType) : key; };
const monthName = (p: { year: number; month: number }) => `${MONTHS[p.month - 1]} ${p.year}`;
const prizeText = (p: Title['prize']) => (p.type === 'gift' ? p.giftName ?? 'Gift' : `${(p.xp ?? 0).toLocaleString()} XP`);
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/**
 * The monthly rewards job (db change 025): its state, the thresholds and order of the titles, a Preview of a month with
 * today's settings (nothing saved), the runs, and "Process last month now".
 */
export function MonthlyJobPanel() {
  const notify = useNotify();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Title | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ data: Overview }>('/monthly_reward_job').then((r) => setData(r.data)).catch((e) => setError(errorText(e)));
  }, []);

  const move = async (index: number, by: -1 | 1) => {
    if (!data) return;
    const ids = data.titles.map((t) => t.configId);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    setBusy(true);
    try {
      const r = await apiFetch<{ data: Overview }>('/monthly_reward_job/order', { method: 'PUT', body: JSON.stringify({ configIds: ids }) });
      setData(r.data);
      notify('Order saved', { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const applyProposed = async () => {
    if (!window.confirm('Set the agreed thresholds, numbers of winners and order on every title? Prizes and the Active switch are not changed.')) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ data: { missing: string[]; overview: Overview } }>('/monthly_reward_job/apply-proposed', { method: 'POST', body: '{}' });
      setData(r.data.overview);
      notify(r.data.missing.length ? `Applied. Not configured yet: ${r.data.missing.length} title(s); create them in Configuration.` : 'Proposed settings applied', { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const processNow = async () => {
    if (!data || !window.confirm(`Give the titles of ${monthName(data.dueMonth)} now, with the thresholds shown? This cannot be undone.`)) return;
    setBusy(true);
    try {
      const r = await apiFetch<{ data: { outcome: Rec; overview: Overview } }>('/monthly_reward_job/process', { method: 'POST', body: '{}' });
      setData(r.data.overview);
      const o = r.data.outcome;
      notify(o.status === 'completed' ? `${monthName(o as any)} processed: ${o.winners} winner(s)` : `Nothing done: ${String(o.reason).replace(/_/g, ' ')}`, { type: o.status === 'completed' ? 'success' : 'info' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <Section title="Job & thresholds"><Alert severity="error">{error}</Alert></Section>;
  if (!data) return <Section title="Job & thresholds"><Muted>Loading…</Muted></Section>;
  if (!data.ready) {
    return (
      <Section title="Job & thresholds">
        <Alert severity="info"><AlertTitle>Database change 025 is not applied</AlertTitle>The thresholds, Preview and the 2.0 monthly job need it (docs/DB_CHANGES.md).</Alert>
      </Section>
    );
  }
  const due = data.dueRun;
  return (
    <Box>
      <Section title="Job" subtitle="Last month's titles are given once the month has ended (India time). Each title is decided on its own: a student can win several titles.">
        {data.missingThresholds.length > 0 && (
          <Alert severity="warning" sx={{ mb: 2 }}>
            <AlertTitle>Waiting for thresholds</AlertTitle>
            Nothing is given until every active title has its thresholds ({data.missingThresholds.length} missing). Set them below (or apply the proposed settings) and check a Preview.
          </Alert>
        )}
        <Facts items={[
          ['Job', data.missingThresholds.length ? 'Waiting for thresholds' : 'On (checks every 10 minutes)'],
          ['Month to process', monthName(data.dueMonth)],
          ['Its state', due ? `${due.status === 'completed' ? 'Processed' : `Failed (${due.attempts} of ${data.maxAttempts} attempts)`}${due.source === 'rails' ? ' by the previous app' : ''}` : 'Not processed yet'],
          ...(due?.lastError && due.status === 'failed' ? ([['Last error', due.lastError]] as Array<[string, string]>) : []),
        ]} />
        <Button variant="contained" sx={{ mt: 1 }} disabled={busy || data.missingThresholds.length > 0 || due?.status === 'completed'} onClick={processNow}>Process {monthName(data.dueMonth)} now</Button>
      </Section>

      <Section
        title="Titles: order and thresholds"
        subtitle="A student who meets every threshold of a title can win it; at most its number of winners do. Each title is decided on its own."
        action={<Button size="small" variant="outlined" disabled={busy} onClick={applyProposed}>Apply proposed settings</Button>}
      >
        <Table size="small">
          <TableHead>
            <TableRow><TableCell>Order</TableCell><TableCell>Title</TableCell><TableCell>Prize</TableCell><TableCell>Winners (max)</TableCell><TableCell>Thresholds</TableCell><TableCell /></TableRow>
          </TableHead>
          <TableBody>
            {data.titles.map((t, i) => (
              <TableRow key={t.configId}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>
                  {i + 1}
                  <IconButton size="small" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUpwardIcon fontSize="inherit" /></IconButton>
                  <IconButton size="small" disabled={busy || i === data.titles.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDownwardIcon fontSize="inherit" /></IconButton>
                </TableCell>
                <TableCell>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{nameOf(t.metricType)}</Typography>
                  <Stack direction="row" spacing={0.5} sx={{ mt: 0.5 }}>
                    {!t.active && <Chip size="small" label="Inactive" />}
                  </Stack>
                </TableCell>
                <TableCell>{prizeText(t.prize)}</TableCell>
                <TableCell>{t.winnerCount}{t.winnerCount !== t.proposedWinners && <Muted> (proposed {t.proposedWinners})</Muted>}</TableCell>
                <TableCell>
                  {t.criteriaReady
                    ? t.criteriaFields.map((f) => <Typography key={f.key} variant="caption" sx={{ display: 'block' }}>{f.label}: {t.criteria?.[f.key]}</Typography>)
                    : <Tooltip title="Without thresholds the title is never given."><Chip size="small" color="error" variant="outlined" label="Not set: skipped" /></Tooltip>}
                </TableCell>
                <TableCell><Button size="small" onClick={() => setEditing(t)}>Edit thresholds</Button></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Section>

      <PreviewSection titles={data.titles} defaultMonth={data.dueMonth} />

      <Section title="Runs" subtitle="One row per month given. Months given by the previous app are never given again.">
        {data.runs.length === 0 ? <Muted>No month processed yet.</Muted> : (
          <Table size="small">
            <TableHead><TableRow><TableCell>Month</TableCell><TableCell>By</TableCell><TableCell>State</TableCell><TableCell>Winners</TableCell><TableCell>Finished</TableCell><TableCell>Error</TableCell></TableRow></TableHead>
            <TableBody>
              {data.runs.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{monthName(r)}</TableCell>
                  <TableCell>{r.source === 'rails' ? 'Previous app' : 'Tedix 2.0'}</TableCell>
                  <TableCell>{r.status === 'completed' ? 'Completed' : `Failed (${r.attempts}/${data.maxAttempts})`}</TableCell>
                  <TableCell>{r.stats?.winners ?? '—'}</TableCell>
                  <TableCell>{fmtDateTime(r.finishedAt)}</TableCell>
                  <TableCell sx={{ maxWidth: 320, wordBreak: 'break-word' }}>{r.status === 'failed' ? r.lastError : ''}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>

      {editing && <CriteriaDialog title={editing} onClose={() => setEditing(null)} onSaved={(o) => { setData(o); setEditing(null); }} />}
    </Box>
  );
}

function CriteriaDialog({ title, onClose, onSaved }: { title: Title; onClose: () => void; onSaved: (o: Overview) => void }) {
  const notify = useNotify();
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(title.criteriaFields.map((f) => [f.key, title.criteria?.[f.key] != null ? String(title.criteria[f.key]) : ''])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      const criteria = Object.fromEntries(title.criteriaFields.map((f) => [f.key, values[f.key] === '' ? null : Number(values[f.key])]));
      const r = await apiFetch<{ data: Overview }>(`/monthly_reward_job/configs/${title.configId}/criteria`, { method: 'PUT', body: JSON.stringify({ criteria }) });
      notify('Thresholds saved', { type: 'success' });
      onSaved(r.data);
    } catch (e) {
      const list = (e instanceof ApiError && (e.body as Rec)?.errors) as Record<string, string[]> | undefined;
      setErrors(Object.fromEntries(Object.entries(list ?? {}).map(([k, v]) => [k.replace(/^criteria\./, ''), v[0]])));
      notify(errorText(e), { type: 'error' });
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Thresholds · {nameOf(title.metricType)}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>A student must meet every threshold. Changes apply to the months given after them; given months keep their settings.</Typography>
        <Stack spacing={2}>
          {title.criteriaFields.map((f) => (
            <TextField
              key={f.key}
              label={f.label}
              type="number"
              value={values[f.key]}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              inputProps={{ min: f.min, max: f.max, step: f.step }}
              error={!!errors[f.key]}
              helperText={errors[f.key] ?? `${f.step === 1 ? 'Whole number' : 'One decimal at most'}, ${f.min}–${f.max.toLocaleString()} · proposed: ${f.proposed}`}
            />
          ))}
        </Stack>
        {errors.criteria && <Alert severity="error" sx={{ mt: 2 }}>{errors.criteria}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => setValues(Object.fromEntries(title.criteriaFields.map((f) => [f.key, String(f.proposed)])))}>Use proposed values</Button>
        <Box sx={{ flex: 1 }} />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" disabled={saving} onClick={save}>Save</Button>
      </DialogActions>
    </Dialog>
  );
}

function PreviewSection({ titles, defaultMonth }: { titles: Title[]; defaultMonth: { year: number; month: number } }) {
  const [month, setMonth] = useState(defaultMonth);
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const now = new Date();
  const options = Array.from({ length: 13 }, (_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    return { year: d.getFullYear(), month: d.getMonth() + 1 };
  });
  const run = async () => {
    setLoading(true);
    try {
      const r = await apiFetch<{ data: Preview }>(`/monthly_reward_job/preview?year=${month.year}&month=${month.month}`);
      setData(r.data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };
  return (
    <Section title="Preview" subtitle="Who would win a month with today's thresholds and order. Nothing is saved or given.">
      <Stack direction="row" spacing={2} alignItems="center" sx={{ mb: 2 }}>
        <TextField select size="small" label="Month" value={`${month.year}-${month.month}`} onChange={(e) => { const [y, m] = e.target.value.split('-').map(Number); setMonth({ year: y, month: m }); }} sx={{ minWidth: 200 }}>
          {options.map((o) => <MenuItem key={`${o.year}-${o.month}`} value={`${o.year}-${o.month}`}>{monthName(o)}</MenuItem>)}
        </TextField>
        <Button variant="outlined" disabled={loading} onClick={run}>{loading ? 'Calculating…' : 'Preview'}</Button>
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      {data && (
        <Box>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            {monthName(data)}{data.inProgress ? ' (in progress: so far)' : ''} · {data.studentsWithActivity} student(s) with activity{data.alreadyRewarded ? ` · ${data.alreadyRewarded} already rewarded this month` : ''}
          </Typography>
          <Table size="small">
            <TableHead><TableRow><TableCell>Title</TableCell><TableCell>Eligible</TableCell><TableCell>Winners</TableCell></TableRow></TableHead>
            <TableBody>
              {data.titles.map((t) => (
                <TableRow key={t.configId}>
                  <TableCell>{keyName(titles, t.metricKey)}</TableCell>
                  <TableCell>{t.skipped ? (t.skipped === 'inactive' ? 'Inactive' : 'Thresholds not set') : `${t.eligible}${t.alreadyRewarded ? ` (${t.alreadyRewarded} already rewarded)` : ''}`}</TableCell>
                  <TableCell>
                    {t.winners.length === 0 ? <Muted>None</Muted> : t.winners.map((w) => <Typography key={w.accountId} variant="body2">{w.rank}. {w.student} · {w.value.toLocaleString()}</Typography>)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Box>
      )}
    </Section>
  );
}
