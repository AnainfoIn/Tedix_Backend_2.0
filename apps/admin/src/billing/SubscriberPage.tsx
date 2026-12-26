import { Alert, Box, Button, Chip, Link as MuiLink, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { Link, useParams } from 'react-router-dom';
import { apiFetch } from '../api';
import { Facts, Muted, Section, State, StateBadge, fmtDate, fmtDateTime } from '../resources/leadership/shared';
import { ACTIONS, BillingPage, HistoryItem, SOURCES, STATES, Subscriber, byText, changes, disputeText, errorText, grantEnd, next, planText } from './shared';

interface Detail {
  subscription: Subscriber;
  invoices: Array<{ id: number; number: string | null; stripeId: string; status: string; amount: string | null; currency: string; renewal: boolean; date: string; paidAt: string | null }>;
  disputes: Array<NonNullable<Subscriber['dispute']> & { stripeId: string; openedAt: string }>;
  priceQuestions: Array<{ id: number; status: string; currentAmount: string | null; newAmount: string | null; currency: string; renewalAt: string | null }>;
  premium: { tier: 'freemium' | 'learning' | 'paid'; learning: unknown; sources: Array<{ id: number; source: string; startsAt: string; endsAt: string | null; endedAt: string | null; reason: string | null; active: boolean }> };
  otherSubscriptions: Array<{ id: number; status: string }>;
  history: HistoryItem[];
}
const INVOICE: Record<string, State> = {
  paid: { key: 'paid', label: 'Paid', tone: 'success' }, open: { key: 'open', label: 'Not paid', tone: 'warn' }, draft: { key: 'draft', label: 'Being prepared', tone: 'info' },
  void: { key: 'void', label: 'Cancelled', tone: 'neutral' }, uncollectible: { key: 'uncollectible', label: 'Given up', tone: 'danger' },
};
const QUESTION: Record<string, string> = { preparing: 'the email is being sent', asked: 'waiting for an answer', accepted: 'accepted', declined: 'not accepted', no_answer: 'no answer', missed: 'not asked in time', stopped: 'stopped', ended: 'the subscription ended' };

/** Subscriptions > Subscribers > one of them: everything that is known, and what an admin can do. */
export function SubscriberPage() {
  const { id } = useParams();
  const notify = useNotify();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    setD(null);
    setError(null);
    apiFetch<{ data: Detail }>(`/billing/subscribers/${id}`).then((r) => { if (current) setD(r.data); }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [id]);

  const act = async (path: string, done: string) => {
    setBusy(true);
    try {
      setD((await apiFetch<{ data: Detail }>(`/billing/subscribers/${id}/${path}`, { method: 'POST', body: '{}' })).data);
      notify(done, { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const turnOff = async (only: boolean) => {
    const text = only
      ? 'Turn renewal off for this subscription only?\n\nThe other one of this student goes on. Paid time stays. No email is sent.'
      : 'Turn renewal off?\n\nPaid time stays and nothing more is charged. A period that is not paid ends now. The student gets an email. Only the student can turn it on again.';
    if (!window.confirm(text)) return;
    setBusy(true);
    try {
      const { data: r } = await apiFetch<{ data: { done: boolean } }>(`/billing/subscribers/${id}/renewal-off`, { method: 'POST', body: JSON.stringify(only ? { only: true } : {}) });
      notify(r.done ? 'Renewal is off' : 'Stripe did not answer. It is tried again every few minutes.', { type: r.done ? 'success' : 'warning' });
      setD((await apiFetch<{ data: Detail }>(`/billing/subscribers/${id}`)).data);
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <BillingPage title="Subscriber"><Alert severity="error">{error}</Alert></BillingPage>;
  if (!d) return <BillingPage title="Subscriber"><Muted>Loading…</Muted></BillingPage>;
  const s = d.subscription;
  return (
    <BillingPage title={s.userName ?? `Account ${s.accountId}`}>
      <Button component={Link} to="/billing/subscribers" size="small" sx={{ mb: 1 }}>All subscribers</Button>
      <Section
        title={s.userName ?? `Account ${s.accountId}`}
        subtitle={s.email}
        action={
          <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap justifyContent="flex-end">
            <Button size="small" variant="outlined" disabled={busy} onClick={() => act('read', 'Read from Stripe')}>Read from Stripe</Button>
            {s.review?.code === 'duplicate' && <Button size="small" variant="outlined" disabled={busy} onClick={() => act('checked', 'Marked as checked')}>Mark as checked</Button>}
            {s.canTurnOff && d.otherSubscriptions.length > 0 && <Button size="small" variant="outlined" color="warning" disabled={busy} onClick={() => turnOff(true)}>Turn only this one off</Button>}
            {s.canTurnOff && <Button size="small" variant="outlined" color="warning" disabled={busy} onClick={() => turnOff(false)}>Turn renewal off</Button>}
          </Stack>
        }
      >
        {s.review && <Alert severity="warning" sx={{ mb: 2 }}>{s.review.text}</Alert>}
        {s.accountBlocked && <Alert severity="warning" sx={{ mb: 2 }}>The account is suspended{s.canTurnOff ? ', and the subscription still renews' : ''}.</Alert>}
        {s.renewalOffPending && <Alert severity="info" sx={{ mb: 2 }}>Turning renewal off: waiting for Stripe.</Alert>}
        <Facts columns={4} items={[
          ['State', <StateBadge key="s" state={STATES[s.state]} />],
          ['Next', next(s)],
          ['Plan', `${s.plan?.name ?? 'Unknown price'}, ${planText(s.plan)}`],
          ['Paid so far', `${s.paid ?? '—'}${s.plan && s.paid ? ` ${s.plan.currency}` : ''} in ${s.paidInvoices} payment${s.paidInvoices === 1 ? '' : 's'}`],
          ['Started', fmtDate(s.startedAt)],
          ['Premium now', { paid: 'Paid Premium', learning: 'Learning Premium', freemium: 'None' }[d.premium.tier]],
          ['In Stripe', <Box key="i" component="code" sx={{ fontSize: 12, wordBreak: 'break-all' }}>{s.stripeId}</Box>],
          ['Status in Stripe', s.stripeStatus.replace(/_/g, ' ')],
        ]} />
        {d.otherSubscriptions.length > 0 && <Typography variant="body2" sx={{ mt: 2 }}>Other subscriptions of this student: {d.otherSubscriptions.map((o, i) => <span key={o.id}>{i ? ', ' : ''}<MuiLink component={Link} to={`/billing/subscribers/${o.id}`}>{o.id}</MuiLink> ({o.status.replace(/_/g, ' ')})</span>)}</Typography>}
      </Section>

      <Section title="Invoices">
        {!d.invoices.length ? <Muted>None yet.</Muted> : (
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>Date</TableCell><TableCell>Number</TableCell><TableCell>For</TableCell><TableCell>State</TableCell><TableCell align="right">Amount</TableCell></TableRow></TableHead>
            <TableBody>{d.invoices.map((i) => (
              <TableRow key={i.id}><TableCell>{fmtDate(i.date)}</TableCell><TableCell>{i.number ?? i.stripeId}</TableCell><TableCell>{i.renewal ? 'Renewal' : 'First payment'}</TableCell><TableCell><StateBadge state={INVOICE[i.status] ?? { key: i.status, label: i.status, tone: 'neutral' }} /></TableCell><TableCell align="right">{i.amount} {i.currency}</TableCell></TableRow>
            ))}</TableBody>
          </Table></TableContainer>
        )}
      </Section>

      {d.disputes.length > 0 && (
        <Section title="Bank disputes" subtitle="Answered in Stripe, not here.">
          <Stack spacing={1}>{d.disputes.map((x) => <Typography key={x.stripeId} variant="body2">{disputeText(x)} Opened {fmtDate(x.openedAt)}, {x.stripeId}</Typography>)}</Stack>
        </Section>
      )}

      {d.priceQuestions.length > 0 && (
        <Section title="Price questions">
          <Stack spacing={1}>{d.priceQuestions.map((q) => <Typography key={q.id} variant="body2">{q.currentAmount} → {q.newAmount} {q.currency}: <b>{QUESTION[q.status] ?? q.status.replace(/_/g, ' ')}</b>, renewal {fmtDate(q.renewalAt)}</Typography>)}</Stack>
        </Section>
      )}

      <Section title="What gives Premium">
        {!d.premium.sources.length ? <Muted>Nothing recorded.</Muted> : (
          <Stack spacing={1}>{d.premium.sources.map((g) => (
            <Stack key={g.id} direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
              <Typography variant="body2"><b>{SOURCES[g.source] ?? g.source}</b> from {fmtDate(g.startsAt)}{g.endedAt ? `, ended ${fmtDate(g.endedAt)}` : g.endsAt ? ` until ${grantEnd(g)}` : ', no end'}{g.reason ? `. ${g.reason.replace(/_/g, ' ')}` : ''}</Typography>
              {g.active && <Chip size="small" color="success" variant="outlined" label="Counts now" />}
            </Stack>
          ))}</Stack>
        )}
      </Section>

      <Section title="History" subtitle="The latest 50 changes for this student.">
        {!d.history.length ? <Muted>Nothing yet.</Muted> : <Stack spacing={1.25}>{d.history.map((h) => (
          <Box key={h.id}>
            <Typography variant="body2"><b>{ACTIONS[h.action] ?? h.action}</b> · {fmtDateTime(h.at)} · {byText(h.by)}{h.reason ? ` · ${h.reason.replace(/_/g, ' ')}` : ''}</Typography>
            {changes(h).length > 0 && <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{changes(h).join(', ')}</Typography>}
          </Box>
        ))}</Stack>}
      </Section>
    </BillingPage>
  );
}
