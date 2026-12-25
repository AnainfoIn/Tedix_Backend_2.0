import { Alert, AlertTitle, Box, Button, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { ReactNode, useEffect, useState } from 'react';
import { Title } from 'react-admin';
import { apiFetch } from '../api';
import { Muted, Section, State, StateBadge, fmtDate } from '../resources/leadership/shared';

type StateKey = 'none' | 'processing' | 'active' | 'renewing' | 'cancelling' | 'payment_problem' | 'checking' | 'ended';
interface Subscriber {
  id: number; accountId: number; email: string; userName: string | null; stripeId: string; state: StateKey; stripeStatus: string; startedAt: string | null; periodEnd: string | null; cancelAt: string | null; endedAt: string | null; graceUntil: string | null;
  review: { code: string; text: string } | null; plan: { name: string; amount: string; currency: string; interval: string | null; intervalCount: number | null } | null; paid: string | null; paidInvoices: number;
}
interface Subscribers { ready: boolean; total: number; needsAttention: number; page: number; perPage: number; items: Subscriber[] }

const STATES: Record<StateKey, State> = {
  none: { key: 'none', label: 'Not started', tone: 'neutral' },
  processing: { key: 'processing', label: 'Waiting for payment', tone: 'info' },
  active: { key: 'active', label: 'Active', tone: 'success' },
  renewing: { key: 'renewing', label: 'Renewal being charged', tone: 'info' },
  cancelling: { key: 'cancelling', label: 'Ends, no renewal', tone: 'neutral' },
  payment_problem: { key: 'payment_problem', label: 'Payment refused', tone: 'warn' },
  checking: { key: 'checking', label: 'No Premium: check', tone: 'danger' },
  ended: { key: 'ended', label: 'Ended', tone: 'neutral' },
};
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const next = (s: Subscriber) => {
  if (s.state === 'ended') return s.endedAt ? `Ended ${fmtDate(s.endedAt)}` : '—';
  if (s.state === 'cancelling') return `Ends ${fmtDate(s.cancelAt ?? s.periodEnd)}`;
  if (s.state === 'payment_problem' && s.graceUntil) return new Date(s.graceUntil) > new Date() ? `Premium until ${fmtDate(s.graceUntil)}` : `Premium ended ${fmtDate(s.graceUntil)}`;
  return s.state === 'active' && s.periodEnd ? `Renews ${fmtDate(s.periodEnd)}` : '—';
};
const planText = (p: Subscriber['plan']) => (p ? `${p.amount} ${p.currency}${p.interval ? (p.intervalCount === 1 ? ` per ${p.interval}` : ` every ${p.intervalCount} ${p.interval}s`) : ''}` : '');

/** Subscriptions > Subscribers: what was bought through this backend. Read-only (db change 032). */
export function SubscribersPage() {
  const [data, setData] = useState<Subscribers | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<'all' | 'review'>('all');
  const [page, setPage] = useState(1);

  useEffect(() => {
    let current = true;
    apiFetch<{ data: Subscribers }>(`/billing/subscribers?page=${page}&view=${view}`).then((r) => { if (current) { setData(r.data); setError(null); } }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [page, view]);

  if (error) return <Page><Alert severity="error">{error}</Alert></Page>;
  if (!data) return <Page><Muted>Loading…</Muted></Page>;
  if (!data.ready) return <Page><Alert severity="info"><AlertTitle>Database change 032 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></Page>;
  const pages = Math.max(1, Math.ceil(data.total / data.perPage));
  return (
    <Page>
      <Section
        title="Subscribers"
        subtitle="Subscriptions bought in the new app. The old app's subscriptions are not listed here."
        action={
          <ToggleButtonGroup size="small" exclusive value={view} onChange={(_, v) => { if (v) { setView(v); setPage(1); } }} aria-label="Which subscriptions">
            <ToggleButton value="all">All</ToggleButton>
            <ToggleButton value="review">Needs attention ({data.needsAttention})</ToggleButton>
          </ToggleButtonGroup>
        }
      >
        {!data.items.length ? <Muted>{view === 'review' ? 'Nothing needs attention.' : 'No subscriptions yet.'}</Muted> : (
          <TableContainer>
            <Table size="small">
              <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Plan</TableCell><TableCell>State</TableCell><TableCell>Next</TableCell><TableCell align="right">Paid so far</TableCell></TableRow></TableHead>
              <TableBody>
                {data.items.map((s) => (
                  <TableRow key={s.id} sx={{ verticalAlign: 'top' }}>
                    <TableCell><b>{s.userName ?? `Account ${s.accountId}`}</b><Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{s.email}</Typography></TableCell>
                    <TableCell>{s.plan?.name ?? 'Unknown price'}<Typography variant="body2" color="text.secondary">{planText(s.plan)}</Typography></TableCell>
                    <TableCell>
                      <StateBadge state={STATES[s.state]} />
                      {s.review && <Typography variant="body2" sx={{ color: 'warning.dark', mt: 0.5, maxWidth: 340 }}>{s.review.text}</Typography>}
                      {s.review && <Typography variant="caption" color="text.secondary" component="div">In Stripe: {s.stripeId}</Typography>}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>{next(s)}</TableCell>
                    <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>{s.paid ?? '—'}{s.plan && s.paid ? ` ${s.plan.currency}` : ''}<Typography variant="body2" color="text.secondary">{s.paidInvoices} payment{s.paidInvoices === 1 ? '' : 's'}</Typography></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        )}
        {pages > 1 && (
          <Stack direction="row" spacing={2} alignItems="center" justifyContent="flex-end" sx={{ mt: 2 }}>
            <Button size="small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
            <Typography variant="body2">Page {data.page} of {pages}</Typography>
            <Button size="small" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
          </Stack>
        )}
      </Section>
    </Page>
  );
}

const Page = ({ children }: { children: ReactNode }) => (
  <Box sx={{ maxWidth: 1100, py: 2 }}>
    <Title title="Subscribers" />
    {children}
  </Box>
);
