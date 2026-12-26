import { Alert, AlertTitle, Button, MenuItem, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { apiFetch } from '../api';
import { Muted, Section, fmtDateTime } from '../resources/leadership/shared';
import { ACTIONS, BillingPage, HistoryItem, Pager, byText, changes, errorText } from './shared';

interface History { ready: boolean; total: number; page: number; perPage: number; items: HistoryItem[] }
const KINDS = { premium_grant: 'Premium', subscription: 'Subscriptions', checkout: 'Payment pages', price: 'Prices', price_change: 'Price changes', dispute: 'Bank disputes', previous_app: 'Previous app', catalogue: 'Changes in Stripe', settings: 'Settings' };

/** Subscriptions > History: who changed what (billing_audit_log, db change 030). Nobody can change it, not in the database either. */
export function HistoryPage() {
  const [data, setData] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState({ page: 1, action: '', search: '' });
  const [typed, setTyped] = useState('');
  useEffect(() => {
    let current = true;
    apiFetch<{ data: History }>(`/billing/history?page=${filter.page}&action=${filter.action}&search=${encodeURIComponent(filter.search)}`).then((r) => { if (current) { setData(r.data); setError(null); } }).catch((e) => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [filter]);
  if (error) return <BillingPage title="Subscription history"><Alert severity="error">{error}</Alert></BillingPage>;
  if (!data) return <BillingPage title="Subscription history"><Muted>Loading…</Muted></BillingPage>;
  if (!data.ready) return <BillingPage title="Subscription history"><Alert severity="info"><AlertTitle>Database change 030 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></BillingPage>;
  return (
    <BillingPage title="Subscription history">
      <Section title="History" subtitle="Every change to Premium, prices and subscriptions. It cannot be edited or deleted.">
        <Stack component="form" direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ mb: 2 }} onSubmit={(e) => { e.preventDefault(); setFilter({ ...filter, search: typed.trim(), page: 1 }); }}>
          <TextField size="small" label="Email of the student or admin" value={typed} onChange={(e) => setTyped(e.target.value)} sx={{ width: { xs: '100%', sm: 320 } }} />
          <TextField size="small" select label="About" value={filter.action} onChange={(e) => setFilter({ ...filter, action: e.target.value, page: 1 })} sx={{ width: { xs: '100%', sm: 200 } }}>
            <MenuItem value="">Everything</MenuItem>
            {Object.entries(KINDS).map(([k, v]) => <MenuItem key={k} value={k}>{v}</MenuItem>)}
          </TextField>
          <Button type="submit" variant="outlined">Search</Button>
        </Stack>
        {!data.items.length ? <Muted>Nothing found.</Muted> : (
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>When</TableCell><TableCell>What</TableCell><TableCell>Student</TableCell><TableCell>By</TableCell></TableRow></TableHead>
            <TableBody>{data.items.map((h) => (
              <TableRow key={h.id} sx={{ verticalAlign: 'top' }}>
                <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(h.at)}</TableCell>
                <TableCell><b>{ACTIONS[h.action] ?? h.action}</b>{changes(h).map((c) => <Typography key={c} variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word', maxWidth: 440 }}>{c}</Typography>)}{h.reason && <Typography variant="body2">{h.reason.replace(/_/g, ' ')}</Typography>}</TableCell>
                <TableCell sx={{ wordBreak: 'break-word' }}>{h.email ?? (h.accountId ? `Account ${h.accountId}` : '—')}</TableCell>
                <TableCell sx={{ wordBreak: 'break-word' }}>{byText(h.by)}</TableCell>
              </TableRow>
            ))}</TableBody>
          </Table></TableContainer>
        )}
        <Pager page={data.page} total={data.total} perPage={data.perPage} onPage={(page) => setFilter({ ...filter, page })} />
      </Section>
    </BillingPage>
  );
}
