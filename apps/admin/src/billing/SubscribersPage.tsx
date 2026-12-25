import { Alert, AlertTitle, Box, Button, Link as MuiLink, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { Link } from 'react-router-dom';
import { apiFetch } from '../api';
import { Muted, Section, StateBadge } from '../resources/leadership/shared';
import { BillingPage, Pager, STATES, Subscriber, disputeText, errorText, next, planText } from './shared';

interface Subscribers { ready: boolean; failedMessages: number; total: number; needsAttention: number; page: number; perPage: number; items: Subscriber[] }

/** Subscriptions > Subscribers: what was bought through this backend. (db changes 032 to 034). */
export function SubscribersPage() {
  const [data, setData] = useState<Subscribers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'all' | 'review'>('all');
  const [state, setState] = useState('');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const notify = useNotify();

  useEffect(() => {
    let current = true;
    apiFetch<{ data: Subscribers }>(`/billing/subscribers?page=${page}&view=${view}&state=${state}&search=${encodeURIComponent(search)}`).then((r) => { if (current) { setData(r.data); setError(null); } }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [page, view, state, search, version]);

  const retry = async () => {
    setBusy(true);
    try {
      const { data: r } = await apiFetch<{ data: { retried: number; left: number } }>('/billing/messages/retry', { method: 'POST', body: '{}' });
      notify(r.left ? `${r.left} message(s) still wait or fail. The server log says why.` : `${r.retried} message(s) handled`, { type: r.left ? 'warning' : 'success' });
      setVersion((v) => v + 1);
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const turnOff = async (s: Subscriber) => {
    if (!window.confirm(`Turn renewal off for ${s.userName ?? s.email}?\n\nPaid time stays and nothing more is charged. A period that is not paid ends now. The student gets an email. Only the student can turn it on again.`)) return;
    setBusy(true);
    try {
      const { data: r } = await apiFetch<{ data: { done: boolean } }>(`/billing/subscribers/${s.id}/renewal-off`, { method: 'POST', body: '{}' });
      notify(r.done ? 'Renewal is off' : 'Stripe did not answer. It is tried again every few minutes.', { type: r.done ? 'success' : 'warning' });
      setVersion((v) => v + 1);
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <BillingPage title="Subscribers"><Alert severity="error">{error}</Alert></BillingPage>;
  if (!data) return <BillingPage title="Subscribers"><Muted>Loading…</Muted></BillingPage>;
  if (!data.ready) return <BillingPage title="Subscribers"><Alert severity="info"><AlertTitle>Database change 032 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></BillingPage>;
  return (
    <BillingPage title="Subscribers">
      {data.failedMessages > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }} action={<Button color="inherit" size="small" disabled={busy} onClick={retry}>Handle again</Button>}>{data.failedMessages} message(s) from Stripe could not be handled. A subscription below may be out of date.</Alert>
      )}
      <Section
        title="Subscribers"
        subtitle="Subscriptions bought in the new app. The old app's are under “Previous app”."
        action={
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => { if (v) { setView(v); setPage(1); } }} aria-label="Which subscriptions">
            <ToggleButton value="all">All</ToggleButton>
            <ToggleButton value="review">Needs attention ({data.needsAttention})</ToggleButton>
          </ToggleButtonGroup>
        }
      >
        <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }} onSubmit={(e) => { e.preventDefault(); setSearch(typed.trim()); setPage(1); }}>
          <TextField size="small" label="Email, user name or Stripe id" value={typed} onChange={(e) => setTyped(e.target.value)} sx={{ width: { xs: '100%', sm: 320 } }} />
          <TextField size="small" select label="State" value={state} onChange={(e) => { setState(e.target.value); setPage(1); }} sx={{ width: { xs: '100%', sm: 200 } }}>
            <MenuItem value="">Every state</MenuItem>
            {(['active', 'cancelling', 'payment_problem', 'ended'] as const).map((k) => <MenuItem key={k} value={k}>{STATES[k].label}</MenuItem>)}
          </TextField>
          <Button type="submit" variant="outlined">Search</Button>
        </Stack>
        {!data.items.length ? <Muted>{search || state ? 'No subscription matches.' : view === 'review' ? 'Nothing needs attention.' : 'No subscriptions yet.'}</Muted> : (
          <TableContainer>
            <Table size="small">
              <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Plan</TableCell><TableCell>State</TableCell><TableCell>Next</TableCell><TableCell align="right">Paid so far</TableCell></TableRow></TableHead>
              <TableBody>
                {data.items.map((s) => (
                  <TableRow key={s.id} sx={{ verticalAlign: 'top' }}>
                    <TableCell><MuiLink component={Link} to={`/billing/subscribers/${s.id}`} sx={{ fontWeight: 700 }}>{s.userName ?? `Account ${s.accountId}`}</MuiLink><Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{s.email}</Typography></TableCell>
                    <TableCell>{s.plan?.name ?? 'Unknown price'}<Typography variant="body2" color="text.secondary">{planText(s.plan)}</Typography></TableCell>
                    <TableCell>
                      <StateBadge state={STATES[s.state]} />
                      {s.review && <Typography variant="body2" sx={{ color: 'warning.dark', mt: 0.5, maxWidth: 340 }}>{s.review.text}</Typography>}
                      {s.dispute && <Typography variant="body2" sx={{ color: s.dispute.stage === 'won' ? 'text.secondary' : 'warning.dark', mt: 0.5, maxWidth: 340 }}>{disputeText(s.dispute)}</Typography>}
                      {s.accountBlocked && <Typography variant="body2" sx={{ color: 'warning.dark', mt: 0.5 }}>Account suspended{s.canTurnOff ? ', and it renews' : ''}</Typography>}
                      {s.renewalOffPending && <Typography variant="body2" sx={{ color: 'warning.dark', mt: 0.5 }}>Turning renewal off: waiting for Stripe</Typography>}
                      {(s.review || s.dispute) && <Typography variant="caption" color="text.secondary" component="div">In Stripe: {s.stripeId}</Typography>}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{next(s)}{s.canTurnOff && <Box><Button size="small" color="warning" disabled={busy} onClick={() => turnOff(s)} sx={{ px: 0, minWidth: 0 }}>Turn renewal off</Button></Box>}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{s.paid ?? '—'}{s.plan && s.paid ? ` ${s.plan.currency}` : ''}<Typography variant="body2" color="text.secondary">{s.paidInvoices} payment{s.paidInvoices === 1 ? '' : 's'}</Typography></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        <Pager page={data.page} total={data.total} perPage={data.perPage} onPage={setPage} />
      </Section>
    </BillingPage>
  );
}
