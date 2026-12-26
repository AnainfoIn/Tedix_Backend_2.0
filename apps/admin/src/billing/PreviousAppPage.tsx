import { Alert, Button, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { apiFetch } from '../api';
import { Muted, Section, StateBadge, fmtDate, fmtDateTime } from '../resources/leadership/shared';
import { BillingPage, errorText } from './shared';

interface Item {
  id: number; accountId: number; email: string; userName: string | null; plan: string | null; status: string; renews: boolean; endDate: string | null; over: boolean; stripeId: string | null; premium: boolean;
  stripe?: { status: string; renews: boolean; periodEnd: string | null; amount: string | null; currency: string | null } | null; problems?: string[];
}
interface PreviousApp { items: Item[]; legacyPremium: number; comparedAt?: string; mode?: 'live' | 'test' }

/** Subscriptions > Previous app: the subscriptions sold by the old app. Compared with Stripe on request; nothing here changes them. */
export function PreviousAppPage() {
  const notify = useNotify();
  const [data, setData] = useState<PreviousApp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    apiFetch<{ data: PreviousApp }>('/billing/previous-app').then((r) => setData(r.data)).catch((e) => setError(errorText(e)));
  }, []);
  const compare = async () => {
    setBusy(true);
    try {
      setData((await apiFetch<{ data: PreviousApp }>('/billing/previous-app/compare', { method: 'POST', body: '{}' })).data);
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  if (error) return <BillingPage title="Previous app"><Alert severity="error">{error}</Alert></BillingPage>;
  if (!data) return <BillingPage title="Previous app"><Muted>Loading…</Muted></BillingPage>;
  const different = data.items.filter((i) => i.problems?.length).length;
  return (
    <BillingPage title="Previous app">
      <Section title="Subscriptions of the previous app" subtitle="Those it still calls running. Their Premium stays open. Comparing only reads: nothing is corrected." action={<Button variant="contained" disabled={busy || !data.items.length} onClick={compare}>{busy ? 'Comparing…' : 'Compare with Stripe'}</Button>}>
        {data.comparedAt && <Alert severity={different ? 'warning' : 'success'} sx={{ mb: 2 }}>{different ? `${different} of ${data.items.length} differ from Stripe` : 'All of them match Stripe'} ({data.mode === 'live' ? 'Live' : 'Test'} mode, {fmtDateTime(data.comparedAt)}).</Alert>}
        {data.legacyPremium > 0 && <Typography variant="body2" sx={{ mb: 2 }}>{data.legacyPremium} more student(s) have Premium from the previous app without a running subscription. It stays open too.</Typography>}
        {!data.items.length ? <Muted>None.</Muted> : (
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Previous app</TableCell><TableCell>Premium</TableCell>{data.comparedAt && <TableCell>Stripe</TableCell>}</TableRow></TableHead>
            <TableBody>{data.items.map((i) => (
              <TableRow key={i.id} sx={{ verticalAlign: 'top' }}>
                <TableCell><b>{i.userName ?? `Account ${i.accountId}`}</b><Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{i.email}</Typography></TableCell>
                <TableCell>{i.plan ?? 'Unknown plan'}, {i.status}<Typography variant="body2" color="text.secondary">{i.renews ? 'Renews' : 'Ends'} {fmtDate(i.endDate)}{i.over ? ' (this day has passed)' : ''}</Typography></TableCell>
                <TableCell><StateBadge state={i.premium ? { key: 'y', label: 'Open', tone: 'success' } : { key: 'n', label: 'Closed', tone: 'neutral' }} /></TableCell>
                {data.comparedAt && <TableCell>
                  {i.stripe && <Typography variant="body2">{i.stripe.status.replace(/_/g, ' ')}, {i.stripe.renews ? 'renews' : 'ends'} {fmtDate(i.stripe.periodEnd)}{i.stripe.amount ? `, ${i.stripe.amount} ${i.stripe.currency}` : ''}</Typography>}
                  {i.problems?.map((p) => <Typography key={p} variant="body2" sx={{ color: 'warning.dark' }}>{p}</Typography>)}
                  {!i.problems?.length && <Typography variant="body2" color="text.secondary">The same</Typography>}
                </TableCell>}
              </TableRow>
            ))}</TableBody>
          </Table></TableContainer>
        )}
      </Section>
    </BillingPage>
  );
}
