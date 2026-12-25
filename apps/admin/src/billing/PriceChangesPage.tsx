import { Alert, AlertTitle, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, Radio, RadioGroup, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { ReactNode, useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { ApiError, apiFetch, getSession } from '../api';
import { Muted, Section, State, StateBadge, fmtDate, fmtDateTime } from '../resources/leadership/shared';

type NoAnswer = 'end' | 'keep';
interface Option { fromPriceId: number; toPriceId: number; plan: string; currentAmount: string; newAmount: string; currency: string; interval: string; intervalCount: number; seen: { from: number; to: number }; subscribers: number; example: Record<NoAnswer, string> }
interface Change {
  id: number; status: 'running' | 'stopped'; plan: string; currentAmount: string; newAmount: string; currency: string; interval: string; intervalCount: number; noticeDays: number; noAnswer: NoAnswer; startedAt: string; startedBy: string | null; stoppedAt: string | null;
  counts: Record<AnswerStatus, number>; notAsked: number; nextNoticeAt: string | null; problems: number;
}
interface Overview { ready: boolean; minNoticeDays: number; maxNoticeDays: number; options: Option[]; changes: Change[] }
type AnswerStatus = 'preparing' | 'asked' | 'accepted' | 'declined' | 'no_answer' | 'missed' | 'stopped' | 'ended';
interface Answer { id: number; accountId: number; email: string; userName: string | null; status: AnswerStatus; renewalAt: string; answerBy: string; noticeSentAt: string | null; answeredAt: string | null; noticeText: string; statement: string | null; pending: boolean; problem: string | null }
interface Answers { total: number; page: number; perPage: number; items: Answer[] }

const ANSWERS: Record<AnswerStatus, State> = {
  preparing: { key: 'preparing', label: 'Email not sent yet', tone: 'warn' },
  asked: { key: 'asked', label: 'Waiting for answer', tone: 'info' },
  accepted: { key: 'accepted', label: 'Accepted', tone: 'success' },
  declined: { key: 'declined', label: 'Declined', tone: 'neutral' },
  no_answer: { key: 'no_answer', label: 'No answer', tone: 'neutral' },
  missed: { key: 'missed', label: 'Old price this time', tone: 'warn' },
  stopped: { key: 'stopped', label: 'Stopped by admin', tone: 'neutral' },
  ended: { key: 'ended', label: 'Subscription ended', tone: 'neutral' },
};
const WITHOUT: Record<NoAnswer, string> = { end: 'Without a yes: renewal goes off, nothing is charged', keep: 'Without a yes: the old price stays' };
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const per = (p: { interval: string; intervalCount: number }) => (p.intervalCount === 1 ? `per ${p.interval}` : `every ${p.intervalCount} ${p.interval}s`);
const prices = (p: { currentAmount: string; newAmount: string; currency: string; interval: string; intervalCount: number }) => `${p.currentAmount} to ${p.newAmount} ${p.currency} ${per(p)}`;

/** Subscriptions > Price changes: asking subscribers to accept a higher price (db change 035). */
export function PriceChangesPage() {
  const notify = useNotify();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<Option | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ data: Overview }>('/billing/price-changes').then((r) => setData(r.data)).catch((e) => setError(errorText(e)));
  }, []);

  const stop = async (c: Change) => {
    if (!window.confirm(`Stop this price change?\n\nNobody else is asked. Who has not answered keeps ${c.currentAmount} ${c.currency}. The ${c.counts.accepted} who accepted pay the new price from their renewal, as they agreed.`)) return;
    setBusy(true);
    try {
      setData((await apiFetch<{ data: Overview }>(`/billing/price-changes/${c.id}/stop`, { method: 'POST', body: '{}' })).data);
      notify('Stopped', { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <Page><Alert severity="error">{error}</Alert></Page>;
  if (!data) return <Page><Muted>Loading…</Muted></Page>;
  if (!data.ready) return <Page><Alert severity="info"><AlertTitle>Database change 035 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></Page>;
  return (
    <Page>
      <Section title="Ask subscribers to accept a higher price" subtitle="New students always pay the price on sale. Current subscribers keep theirs until they accept the new one. Nobody is charged more without a yes.">
        {!data.options.length ? <Muted>Nothing to start. First take the old price off sale and put the new, higher one on sale for every student (Products &amp; prices). It appears here when the old price has subscribers.</Muted> : (
          <Stack spacing={1.5}>
            {data.options.map((o) => (
              <Stack key={`${o.fromPriceId}-${o.toPriceId}`} direction="row" justifyContent="space-between" alignItems="center" spacing={2}>
                <Box><Typography sx={{ fontWeight: 600 }}>{o.plan}: {prices(o)}</Typography><Typography variant="body2" color="text.secondary">{o.subscribers} subscriber{o.subscribers === 1 ? '' : 's'} on the old price</Typography></Box>
                <Button variant="outlined" size="small" disabled={busy} onClick={() => setStarting(o)}>Start</Button>
              </Stack>
            ))}
          </Stack>
        )}
      </Section>
      {data.changes.map((c) => (
        <Section
          key={c.id}
          title={`${c.plan}: ${prices(c)}`}
          subtitle={`${WITHOUT[c.noAnswer]}. Asked at least ${c.noticeDays} days before the renewal. Started ${fmtDate(c.startedAt)}${c.startedBy ? ` by ${c.startedBy}` : ''}${c.stoppedAt ? `, stopped ${fmtDate(c.stoppedAt)}` : ''}.`}
          action={
            <Stack direction="row" spacing={1} alignItems="center">
              <StateBadge state={c.status === 'running' ? { key: 'running', label: 'Running', tone: 'success' } : { key: 'stopped', label: 'Stopped', tone: 'neutral' }} />
              {c.status === 'running' && <Button size="small" color="warning" disabled={busy} onClick={() => stop(c)}>Stop</Button>}
            </Stack>
          }
        >
          {c.problems > 0 && <Alert severity="warning" sx={{ mb: 2 }}>{c.problems} answer{c.problems === 1 ? ' is' : 's are'} not done in Stripe yet. It is tried again every few minutes. If the renewal comes first, the old price is charged.</Alert>}
          <Stack direction="row" spacing={3} flexWrap="wrap" useFlexGap>
            {([['Not asked yet', c.notAsked], ['Waiting for answer', c.counts.asked], ['Accepted', c.counts.accepted], ['Declined', c.counts.declined], ['No answer', c.counts.no_answer]] as const).map(([label, n]) => (
              <Box key={label}><Typography variant="h6">{n}</Typography><Typography variant="body2" color="text.secondary">{label}</Typography></Box>
            ))}
          </Stack>
          {c.notAsked > 0 && c.nextNoticeAt && <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>{new Date(c.nextNoticeAt) > new Date() ? `Next notice: about ${fmtDate(c.nextNoticeAt)}.` : 'Notices go out as renewals come near. A renewal that is too close keeps the old price once more.'}</Typography>}
          <Button size="small" sx={{ mt: 1, px: 0 }} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? 'Hide students' : 'Show students'}</Button>
          {open === c.id && <AnswerList id={c.id} />}
        </Section>
      ))}
      {starting && <StartDialog option={starting} min={data.minNoticeDays} max={data.maxNoticeDays} onClose={() => setStarting(null)} onDone={(d) => { setData(d); setStarting(null); notify('Started', { type: 'success' }); }} />}
    </Page>
  );
}

function AnswerList({ id }: { id: number }) {
  const [data, setData] = useState<Answers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  useEffect(() => {
    let current = true;
    apiFetch<{ data: Answers }>(`/billing/price-changes/${id}/answers?page=${page}`).then((r) => { if (current) setData(r.data); }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [id, page]);
  if (error) return <Alert severity="error">{error}</Alert>;
  if (!data) return <Muted>Loading…</Muted>;
  if (!data.items.length) return <Muted>Nobody was asked yet.</Muted>;
  const pages = Math.ceil(data.total / data.perPage);
  return (
    <>
      <TableContainer>
        <Table size="small">
          <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Answer</TableCell><TableCell>Told</TableCell><TableCell>Renewal</TableCell><TableCell>Proof</TableCell></TableRow></TableHead>
          <TableBody>
            {data.items.map((a) => (
              <TableRow key={a.id} sx={{ verticalAlign: 'top' }}>
                <TableCell><b>{a.userName ?? `Account ${a.accountId}`}</b><Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{a.email}</Typography></TableCell>
                <TableCell>
                  <StateBadge state={ANSWERS[a.status]} />
                  {a.answeredAt && <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(a.answeredAt)}</Typography>}
                  {a.pending && <Typography variant="body2" sx={{ color: 'warning.dark', maxWidth: 240 }}>Waiting for Stripe{a.problem ? `: ${a.problem}` : ''}</Typography>}
                </TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{a.noticeSentAt ? fmtDate(a.noticeSentAt) : '—'}</TableCell>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(a.renewalAt)}</TableCell>
                <TableCell sx={{ maxWidth: 360 }}>{a.statement && <Typography variant="body2">Agreed to: “{a.statement}”</Typography>}<Typography variant="body2" color="text.secondary">Email: “{a.noticeText}”</Typography></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {pages > 1 && (
        <Stack direction="row" spacing={2} alignItems="center" justifyContent="flex-end" sx={{ mt: 2 }}>
          <Button size="small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <Typography variant="body2">Page {data.page} of {pages}</Typography>
          <Button size="small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </Stack>
      )}
    </>
  );
}

function StartDialog({ option: o, min, max, onClose, onDone }: { option: Option; min: number; max: number; onClose: () => void; onDone: (d: Overview) => void }) {
  // The session may be older than the 2FA setting: the server says which one it wants.
  const [twoFactor, setTwoFactor] = useState(!!getSession()?.admin.twoFactorEnabled);
  const [noAnswer, setNoAnswer] = useState<NoAnswer>('end');
  const [days, setDays] = useState(String(min));
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const daysOk = /^\d+$/.test(days) && Number(days) >= min && Number(days) <= max;
  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { fromPriceId: o.fromPriceId, toPriceId: o.toPriceId, noticeDays: Number(days), noAnswer, seen: o.seen, ...(twoFactor ? { code: secret } : { currentPassword: secret }) };
      onDone((await apiFetch<{ data: Overview }>('/billing/price-changes', { method: 'POST', body: JSON.stringify(body) })).data);
    } catch (e) {
      const errors = e instanceof ApiError ? (e.body as { errors?: Record<string, unknown> } | null)?.errors : undefined;
      if (errors?.code) setTwoFactor(true);
      if (errors?.currentPassword) setTwoFactor(false);
      setSecret('');
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Start this price change?</DialogTitle>
      <DialogContent>
        <Typography variant="h6">{o.plan}: {prices(o)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{o.subscribers} subscriber{o.subscribers === 1 ? '' : 's'}. Each one gets an email before the renewal, with reminders 14 and 3 days before it. Nothing is charged now.</Typography>
        <Typography variant="body2" sx={{ fontWeight: 600 }}>Without a yes</Typography>
        <RadioGroup value={noAnswer} onChange={(e) => setNoAnswer(e.target.value as NoAnswer)}>
          <FormControlLabel value="end" control={<Radio size="small" />} label="Renewal goes off: nothing is charged, Premium stays until the paid period ends" />
          <FormControlLabel value="keep" control={<Radio size="small" />} label={`They keep paying ${o.currentAmount} ${o.currency}`} />
        </RadioGroup>
        <TextField size="small" type="number" label="Days before the renewal" value={days} onChange={(e) => setDays(e.target.value)} error={!daysOk} helperText={`At least this long to answer, ${min} to ${max}`} inputProps={{ min, max, step: 1 }} sx={{ mt: 2, width: 260 }} />
        <Alert severity="info" icon={false} sx={{ mt: 2 }}><AlertTitle>The email (example date)</AlertTitle>{o.example[noAnswer]}</Alert>
        <TextField
          fullWidth margin="normal" autoComplete={twoFactor ? 'one-time-code' : 'current-password'} type={twoFactor ? 'text' : 'password'} label={twoFactor ? 'Code from your authenticator app' : 'Your password'} value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={start} disabled={busy || !secret || !daysOk}>Start</Button>
      </DialogActions>
    </Dialog>
  );
}

const Page = ({ children }: { children: ReactNode }) => (
  <Box sx={{ maxWidth: 1100, py: 2 }}>
    <Title title="Price changes" />
    {children}
  </Box>
);
