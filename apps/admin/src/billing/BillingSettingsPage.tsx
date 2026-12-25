import { Alert, AlertTitle, Box, Button, Stack, TextField, Typography } from '@mui/material';
import { FormEvent, ReactNode, useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { ApiError, apiFetch } from '../api';
import { Facts, Muted, Section, StateBadge, fmtDateTime } from '../resources/leadership/shared';

interface Settings { ready: boolean; graceDays: number; maxGraceDays: number; updatedAt: string | null; updatedBy: string | null; buyingEnabled: boolean }
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');

/** Subscriptions > Settings: how long paid Premium stays after a refused renewal (db change 033). */
export function BillingSettingsPage() {
  const notify = useNotify();
  const [data, setData] = useState<Settings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (s: Settings) => { setData(s); setDays(String(s.graceDays)); };

  useEffect(() => {
    apiFetch<{ data: Settings }>('/billing/settings').then((r) => show(r.data)).catch((e) => setError(errorText(e)));
  }, []);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      show((await apiFetch<{ data: Settings }>('/billing/settings', { method: 'POST', body: JSON.stringify({ graceDays: days.trim() === '' ? null : Number(days) }) })).data);
      notify('Saved', { type: 'success' });
    } catch (err) {
      const field = err instanceof ApiError ? (err.body as { errors?: { graceDays?: string[] } } | null)?.errors?.graceDays?.[0] : undefined;
      if (field) setProblem(field);
      else notify(errorText(err), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  if (error) return <Page><Alert severity="error">{error}</Alert></Page>;
  if (!data) return <Page><Muted>Loading…</Muted></Page>;
  return (
    <Page>
      <Section title="Buying">
        <Facts columns={2} items={[
          ['New purchases', <StateBadge key="b" state={data.buyingEnabled ? { key: 'on', label: 'On', tone: 'success' } : { key: 'off', label: 'Off', tone: 'neutral' }} />],
          ['Where it is changed', 'On the server (BILLING_CHECKOUT_ENABLED)'],
        ]} />
      </Section>
      <Section title="When a renewal payment is refused" subtitle="Paid Premium stays open for this many days, so that the student can change the card or pay the invoice.">
        {!data.ready ? <Alert severity="info"><AlertTitle>Database change 033 is not applied</AlertTitle>This setting needs it (docs/DB_CHANGES.md).</Alert> : (
          <>
            <Stack component="form" onSubmit={save} direction="row" spacing={1.5} alignItems="flex-start">
              <TextField size="small" type="number" label="Days" value={days} onChange={(e) => { setDays(e.target.value); setProblem(null); }} error={!!problem} helperText={problem ?? `0 to ${data.maxGraceDays}. 0: Premium closes at once.`} inputProps={{ min: 0, max: data.maxGraceDays, step: 1 }} sx={{ width: 240 }} />
              <Button type="submit" variant="contained" disabled={busy || days === String(data.graceDays)}>Save</Button>
            </Stack>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 2 }}>
              A change counts for payments refused from now on. Students who were already told a date keep it. Stripe has its own retries: if it is set to cancel sooner than this, Premium ends then.
            </Typography>
            {data.updatedAt && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Changed {fmtDateTime(data.updatedAt)} by {data.updatedBy}</Typography>}
          </>
        )}
      </Section>
    </Page>
  );
}

const Page = ({ children }: { children: ReactNode }) => (
  <Box sx={{ maxWidth: 900, py: 2 }}>
    <Title title="Subscription settings" />
    {children}
  </Box>
);
