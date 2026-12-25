import { Alert, AlertTitle, Button, Checkbox, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { ApiError, apiFetch } from '../api';
import { Muted, Section, State, StateBadge, fmtDate } from '../resources/leadership/shared';
import { BillingPage, Pager, SOURCES, errorText, grantEnd } from './shared';

interface Grant { id: number; accountId: number; email: string; userName: string | null; source: string; startsAt: string; endsAt: string | null; endedAt: string | null; endReason: string | null; reason: string | null; state: 'active' | 'planned' | 'ended' | 'over'; canEnd: boolean }
interface Grants { ready: boolean; total: number; page: number; perPage: number; legacyWithoutRecord: number; items: Grant[] }
const STATE: Record<Grant['state'], State> = { active: { key: 'active', label: 'Counts now', tone: 'success' }, planned: { key: 'planned', label: 'Starts later', tone: 'info' }, ended: { key: 'ended', label: 'Ended', tone: 'neutral' }, over: { key: 'over', label: 'Over', tone: 'neutral' } };
const fieldErrors = (e: unknown) => (e instanceof ApiError ? (e.body as { errors?: Record<string, string[]> } | null)?.errors : undefined);

/** Subscriptions > Premium access: who has Paid Premium and why, and gifts (db change 030). */
export function PremiumAccessPage() {
  const notify = useNotify();
  const [data, setData] = useState<Grants | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ page: 1, view: 'active', source: '', search: '' });
  const [typed, setTyped] = useState('');
  const [version, setVersion] = useState(0);
  const [giving, setGiving] = useState(false);
  const [ending, setEnding] = useState<Grant | null>(null);

  useEffect(() => {
    let current = true;
    apiFetch<{ data: Grants }>(`/billing/premium?page=${filter.page}&view=${filter.view}&source=${filter.source}&search=${encodeURIComponent(filter.search)}`).then((r) => { if (current) { setData(r.data); setError(null); } }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [filter, version]);
  const done = (text: string) => { setGiving(false); setEnding(null); notify(text, { type: 'success' }); setVersion((v) => v + 1); };

  if (error) return <BillingPage title="Premium access"><Alert severity="error">{error}</Alert></BillingPage>;
  if (!data) return <BillingPage title="Premium access"><Muted>Loading…</Muted></BillingPage>;
  if (!data.ready) return <BillingPage title="Premium access"><Alert severity="info"><AlertTitle>Database change 030 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></BillingPage>;
  return (
    <BillingPage title="Premium access">
      <Section title="Premium access" subtitle="Every student with Paid Premium, and why. Learning Premium (1,000 XP) is earned and not listed here." action={<Button variant="contained" onClick={() => setGiving(true)}>Give Premium</Button>}>
        {data.legacyWithoutRecord > 0 && <Alert severity="info" sx={{ mb: 2 }}>{data.legacyWithoutRecord} student(s) more have Premium from the old app, without a record here. It stays open.</Alert>}
        <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }} onSubmit={(e) => { e.preventDefault(); setFilter({ ...filter, search: typed.trim(), page: 1 }); }}>
          <TextField size="small" label="Email or user name" value={typed} onChange={(e) => setTyped(e.target.value)} sx={{ width: { xs: '100%', sm: 300 } }} />
          <TextField size="small" select label="Why" value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value, page: 1 })} sx={{ width: { xs: '100%', sm: 180 } }}>
            <MenuItem value="">Every reason</MenuItem>
            {Object.entries(SOURCES).map(([k, v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
          </TextField>
          <TextField size="small" select label="Show" value={filter.view} onChange={(e) => setFilter({ ...filter, view: e.target.value, page: 1 })} sx={{ width: { xs: '100%', sm: 220 } }}>
            <MenuItem value="active">Running and planned</MenuItem>
            <MenuItem value="all">Ended ones too</MenuItem>
          </TextField>
          <Button type="submit" variant="outlined">Search</Button>
        </Stack>
        {!data.items.length ? <Muted>Nothing found.</Muted> : (
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Why</TableCell><TableCell>State</TableCell><TableCell>From</TableCell><TableCell>Until</TableCell><TableCell /></TableRow></TableHead>
            <TableBody>{data.items.map((g) => (
              <TableRow key={g.id} sx={{ verticalAlign: 'top' }}>
                <TableCell><b>{g.userName ?? `Account ${g.accountId}`}</b><Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{g.email}</Typography></TableCell>
                <TableCell>{SOURCES[g.source] ?? g.source}{(g.source === 'gift' || g.source === 'prize') && g.reason && <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 260, wordBreak: 'break-word' }}>{g.reason}</Typography>}</TableCell>
                <TableCell><StateBadge state={STATE[g.state]} />{g.endReason && <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 220 }}>{g.endReason.replace(/_/g, ' ')}</Typography>}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(g.startsAt)}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{g.endedAt ? fmtDate(g.endedAt) : grantEnd(g)}</TableCell>
                <TableCell align="right">{g.canEnd && <Button size="small" color="warning" onClick={() => setEnding(g)}>End</Button>}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table></TableContainer>
        )}
        <Pager page={data.page} total={data.total} perPage={data.perPage} onPage={(page) => setFilter({ ...filter, page })} />
      </Section>
      {giving && <GiveDialog onClose={() => setGiving(false)} onDone={() => done('Premium given')} />}
      {ending && <EndDialog grant={ending} onClose={() => setEnding(null)} onDone={() => done('Ended')} />}
    </BillingPage>
  );
}

function GiveDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [v, setV] = useState({ account: '', until: '', reason: '' });
  const [forever, setForever] = useState(false);
  const [another, setAnother] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof v) => (e: { target: { value: string } }) => { setV({ ...v, [key]: e.target.value }); setProblems({}); setError(null); setAnother(null); };
  const save = async () => {
    setBusy(true);
    setProblems({});
    setError(null);
    try {
      await apiFetch('/billing/premium', { method: 'POST', body: JSON.stringify({ account: v.account, until: forever ? null : v.until, reason: v.reason, ...(another ? { another: true } : {}) }) });
      onDone();
    } catch (e) {
      const errors = fieldErrors(e);
      if (e instanceof ApiError && e.status === 409) setAnother(errorText(e));
      else if (errors && (errors.account || errors.until || errors.reason)) setProblems(errors);
      else setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Give Premium</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>The student pays nothing and gets an email. A subscription the student has goes on and is still charged.</Typography>
        <TextField fullWidth margin="dense" label="Email or user name" value={v.account} onChange={set('account')} error={!!problems.account} helperText={problems.account?.[0]} />
        <TextField margin="dense" type="date" label="Until the end of" value={v.until} onChange={set('until')} disabled={forever} InputLabelProps={{ shrink: true }} error={!!problems.until} helperText={problems.until?.[0]} sx={{ width: 220, mr: 2 }} />
        <FormControlLabel sx={{ mt: 1.5 }} control={<Checkbox checked={forever} onChange={(e) => { setForever(e.target.checked); setProblems({}); setAnother(null); }} />} label="No end" />
        <TextField fullWidth margin="dense" label="Why" value={v.reason} onChange={set('reason')} error={!!problems.reason} helperText={problems.reason?.[0] ?? 'Only admins see it'} />
        {another && <Alert severity="warning" sx={{ mt: 1 }}>{another}</Alert>}
        {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !v.account.trim() || !v.reason.trim() || (!forever && !v.until)}>{another ? 'Give a second one' : 'Give Premium'}</Button>
      </DialogActions>
    </Dialog>
  );
}

function EndDialog({ grant, onClose, onDone }: { grant: Grant; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiFetch(`/billing/premium/${grant.id}/end`, { method: 'POST', body: JSON.stringify({ reason }) });
      onDone();
    } catch (e) {
      setError(fieldErrors(e)?.reason?.[0] ?? errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>End this {grant.source}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" sx={{ mb: 1 }}>{grant.userName ?? grant.email} loses this Premium now. Premium from a subscription or from learning stays. No email is sent.</Typography>
        <TextField fullWidth margin="dense" label="Why" value={reason} onChange={(e) => setReason(e.target.value)} helperText="Only admins see it" />
        {error && <Alert severity="error" sx={{ mt: 1 }}>{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" color="warning" onClick={save} disabled={busy || !reason.trim()}>End now</Button>
      </DialogActions>
    </Dialog>
  );
}
