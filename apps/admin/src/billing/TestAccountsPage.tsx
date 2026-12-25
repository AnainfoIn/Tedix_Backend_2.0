import { Alert, AlertTitle, Box, Button, Chip, Divider, Stack, TextField, Typography } from '@mui/material';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { ApiError, apiFetch } from '../api';
import { Muted, Section, fmtDateTime } from '../resources/leadership/shared';

interface TestAccounts { ready: boolean; items: Array<{ accountId: number; email: string; userName: string | null; addedAt: string; addedBy: string | null; hasTestSubscription: boolean }> }
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Subscriptions > Test accounts: who sees the prices that are on sale for test accounts only (db change 032). */
export function TestAccountsPage() {
  const notify = useNotify();
  const [data, setData] = useState<TestAccounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [account, setAccount] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apiFetch<{ data: TestAccounts }>('/billing/test-accounts').then((r) => setData(r.data)).catch((e) => setError(errorText(e)));
  }, []);

  const send = async (path: string, body: object, done: string) => {
    setBusy(true);
    setProblem(null);
    try {
      setData((await apiFetch<{ data: TestAccounts }>(`/billing/test-accounts${path}`, { method: 'POST', body: JSON.stringify(body) })).data);
      notify(done, { type: 'success' });
      return true;
    } catch (e) {
      const field = e instanceof ApiError ? (e.body as { errors?: { account?: string[] } } | null)?.errors?.account?.[0] : undefined;
      if (field) setProblem(field);
      else notify(errorText(e), { type: 'error' });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (await send('', { account }, 'Added')) setAccount('');
  };
  const remove = (a: TestAccounts['items'][number]) => {
    const note = a.hasTestSubscription ? '\n\nIts test subscription goes on: end it in Stripe if it should stop.' : '';
    if (window.confirm(`Remove ${a.userName ?? a.email} from the test accounts?\n\nIt will no longer see the test prices.${note}`)) void send(`/${a.accountId}/remove`, {}, 'Removed');
  };

  if (error) return <Page><Alert severity="error">{error}</Alert></Page>;
  if (!data) return <Page><Muted>Loading…</Muted></Page>;
  if (!data.ready) return <Page><Alert severity="info"><AlertTitle>Database change 032 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert></Page>;
  return (
    <Page>
      <Section title="Test accounts" subtitle="Only these app accounts see the prices that are on sale for test accounts, like ZeroTest. A free test subscription gives them real Premium.">
        <Stack component="form" onSubmit={add} direction={{ xs: 'column', sm: 'row' }} spacing={1.5} alignItems="flex-start" sx={{ mb: 2 }}>
          <TextField size="small" label="Email or user name" value={account} onChange={(e) => { setAccount(e.target.value); setProblem(null); }} error={!!problem} helperText={problem ?? undefined} sx={{ width: { xs: '100%', sm: 360 } }} />
          <Button type="submit" variant="contained" disabled={busy || !account.trim()}>Add</Button>
        </Stack>
        {!data.items.length && <Muted>No test accounts yet.</Muted>}
        <Stack divider={<Divider />} spacing={1.5}>
          {data.items.map((a) => (
            <Stack key={a.accountId} direction="row" justifyContent="space-between" alignItems="center" spacing={2}>
              <Box sx={{ minWidth: 0 }}>
                <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
                  <Typography sx={{ fontWeight: 600 }}>{a.userName ?? a.email}</Typography>
                  {a.hasTestSubscription && <Chip size="small" color="info" variant="outlined" label="Has a test subscription" />}
                </Stack>
                <Typography variant="body2" color="text.secondary" sx={{ wordBreak: 'break-word' }}>{a.email} · added {fmtDateTime(a.addedAt)}{a.addedBy ? ` by ${a.addedBy}` : ''}</Typography>
              </Box>
              <Button size="small" color="warning" variant="outlined" disabled={busy} onClick={() => remove(a)} aria-label={`Remove ${a.email}`}>Remove</Button>
            </Stack>
          ))}
        </Stack>
      </Section>
    </Page>
  );
}

const Page = ({ children }: { children: ReactNode }) => (
  <Box sx={{ maxWidth: 900, py: 2 }}>
    <Title title="Test accounts" />
    {children}
  </Box>
);
