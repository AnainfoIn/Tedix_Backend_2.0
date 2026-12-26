import {
  Alert, AlertTitle, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Divider, Stack, TextField, Tooltip, Typography,
} from '@mui/material';
import SyncIcon from '@mui/icons-material/Sync';
import { useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { ApiError, apiFetch, getSession } from '../api';
import { Facts, Muted, Section, State, StateBadge, fmtDate, fmtDateTime } from '../resources/leadership/shared';

interface Price {
  id: number; stripeId: string; status: 'review' | 'published' | 'off_sale'; publishedAt: string | null; canPublish: boolean; attention: string | null;
  amount: string | null; unitAmount: number | null; unitAmountDecimal: string | null; currency: string; interval: string | null; intervalCount: number | null; active: boolean; deleted: boolean; inline: boolean; isDefault: boolean;
  createdAt: string | null; type: string; billingScheme: string; usageType: string | null; tiersMode: string | null; otherCurrencies: string[]; trialPeriodDays: number | null; taxBehavior: string | null; nickname: string | null; lookupKey: string | null;
  minimumAmount: string | null; unsupported: Array<{ code: string; text: string }>; subscriptions: Record<string, number> | null;
  oldPlan: { id: number; name: string; recordedPrice: number | null; match: 'same' | 'hundred_times_less' | 'different' } | null;
}
interface Product { id: number; stripeId: string; name: string; description: string | null; active: boolean; deleted: boolean; createdAt: string | null; attention: string | null; prices: Price[] }
interface Stats { products: number; prices: number; inlinePrices: number; unsupported: Record<string, number>; added: number; changed: number; deleted: number; takenOffSale: number; subscriptionsRead: boolean; subscriptions: number }
interface Catalogue {
  ready: boolean;
  stripe: { configured: boolean; mode: 'live' | 'test' | null; keyKind: 'full' | 'restricted' | null; messages: boolean };
  lastRun: { trigger: string; status: 'running' | 'completed' | 'failed'; startedAt: string; finishedAt: string | null; stats: Stats | null; error: string | null; lastCompletedAt: string | null } | null;
  messages: { lastReceivedAt: string | null; waiting: number; failed: number } | null;
  products: Product[];
  oldPlans: Array<{ id: number; name: string; active: boolean; recordedPrice: number | null; recordedInterval: string | null; stripePriceId: string | null; foundInStripe: boolean | null; subscriptions: number; openSubscriptions: number }>;
  waitingForReview: number;
}

const STATUS: Record<Price['status'], State> = {
  review: { key: 'review', label: 'New: not in the app', tone: 'draft', note: 'Nobody sees it in the app until you put it on sale.' },
  published: { key: 'published', label: 'On sale', tone: 'success' },
  off_sale: { key: 'off_sale', label: 'Off sale', tone: 'neutral', note: 'No new sales. Existing subscribers keep it.' },
};
const ATTENTION: Record<string, string> = {
  archived: 'Archived in Stripe', activated: 'Active again in Stripe', deleted: 'Deleted in Stripe', changed: 'Changed in Stripe', product_archived: 'Its product was archived in Stripe', unsupported: 'Changed in Stripe: Tedix can no longer sell it',
  amount_changed: 'The amount in Stripe is different',
};
const SUBSCRIPTION_STATES: Record<string, string> = {
  active: 'active', trialing: 'in trial', past_due: 'payment late', unpaid: 'unpaid', paused: 'paused', incomplete: 'first payment open', incomplete_expired: 'never paid', canceled: 'ended',
};
const errorText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const period = (p: Pick<Price, 'interval' | 'intervalCount'>) => (!p.interval ? 'once' : p.intervalCount === 1 ? `per ${p.interval}` : `every ${p.intervalCount} ${p.interval}s`);
const amountOf = (p: Price) => {
  if (p.amount !== null) return `${p.amount} ${p.currency.toUpperCase()}`;
  if (p.unitAmountDecimal !== null) return `${p.unitAmountDecimal} (smallest unit) ${p.currency.toUpperCase()}`;
  return `No fixed amount (${p.currency.toUpperCase()})`;
};
const subscriptionsText = (s: Price['subscriptions']) => {
  if (!s) return 'Not known';
  const parts = Object.entries(s).map(([k, n]) => `${n} ${SUBSCRIPTION_STATES[k] ?? k}`);
  return parts.length ? parts.join(', ') : 'None';
};
const Code = ({ children }: { children: string }) => <Box component="code" sx={{ fontSize: 12, bgcolor: 'action.hover', px: 0.75, py: 0.25, borderRadius: 1, wordBreak: 'break-all' }}>{children}</Box>;

/** Subscriptions > Products & prices: what exists in Stripe, and which prices the app sells. In Stripe a price can be made and archived from here, its amount never changed (db change 031). */
export function CataloguePage() {
  const notify = useNotify();
  const [data, setData] = useState<Catalogue | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState<{ product: Product; price: Price } | null>(null);
  const [copying, setCopying] = useState<{ product: Product; price: Price } | null>(null);

  const [all, setAll] = useState(false);
  const [archiving, setArchiving] = useState<{ product: Product; price: Price } | null>(null);

  useEffect(() => {
    apiFetch<{ data: Catalogue }>('/billing/catalogue').then((r) => setData(r.data)).catch((e) => setError(errorText(e)));
  }, []);

  const act = async (path: string, done: string) => {
    setBusy(true);
    try {
      setData((await apiFetch<{ data: Catalogue }>(`/billing/${path}`, { method: 'POST', body: '{}' })).data);
      notify(done, { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const read = async () => {
    setBusy(true);
    try {
      const { data: r } = await apiFetch<{ data: { stats: Stats; catalogue: Catalogue } }>('/billing/catalogue/sync', { method: 'POST', body: '{}' });
      setData(r.catalogue);
      const s = r.stats;
      notify(s.added || s.changed || s.deleted ? `Read from Stripe: ${s.added} new, ${s.changed} changed, ${s.deleted} deleted` : 'Read from Stripe: nothing changed', { type: 'success' });
    } catch (e) {
      notify(errorText(e), { type: 'error' });
      apiFetch<{ data: Catalogue }>('/billing/catalogue').then((r) => setData(r.data)).catch(() => undefined);
    } finally {
      setBusy(false);
    }
  };
  const takeOff = (p: Price) => {
    if (window.confirm(`Take ${amountOf(p)} ${period(p)} off sale?\n\nNobody new can buy it. Existing subscribers keep their subscription and price. Nothing changes in Stripe.`)) void act(`prices/${p.id}/take-off-sale`, 'Off sale');
  };

  if (error) return <Page><Alert severity="error">{error}</Alert></Page>;
  if (!data) return <Page><Muted>Loading…</Muted></Page>;
  const { stripe, lastRun } = data;
  // Stripe keeps every product and price ever made. The ones that can be sold, are on sale, or need a repair come first; the rest on request.
  const matters = (product: Product, p: Price) =>
    p.status === 'published' || (product.active && !product.deleted && p.active && !p.deleted && !p.inline && p.unsupported.every((u) => u.code === 'below_minimum'));
  const total = data.products.reduce((n, p) => n + p.prices.length, 0);
  const shown = all ? data.products : data.products.map((p) => ({ ...p, prices: p.prices.filter((x) => matters(p, x)) })).filter((p) => p.prices.length);
  const hidden = total - shown.reduce((n, p) => n + p.prices.length, 0);
  const unsupported = data.products.flatMap((p) => p.prices).filter((p) => p.unsupported.length && !p.deleted).length;
  return (
    <Page>
      {!data.ready && <Alert severity="info" sx={{ mb: 2 }}><AlertTitle>Database change 031 is not applied</AlertTitle>This page needs it (docs/DB_CHANGES.md).</Alert>}
      {!stripe.configured && <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Stripe is not connected</AlertTitle>The server has no usable STRIPE_SECRET_KEY.</Alert>}
      <Section
        title="Stripe"
        subtitle="Products and prices are read from Stripe. “New amount” and “Archive” act in Stripe; an amount that exists is never changed."
        action={<Button variant="contained" startIcon={<SyncIcon />} disabled={busy || !data.ready || !stripe.configured} onClick={read}>{busy ? 'Reading…' : 'Read from Stripe'}</Button>}
      >
        {lastRun?.status === 'failed' && <Alert severity="error" sx={{ mb: 2 }}><AlertTitle>The last reading failed</AlertTitle>{lastRun.error}. The list below is the one from {fmtDateTime(lastRun.lastCompletedAt)}.</Alert>}
        {!!data.messages?.failed && <Alert severity="warning" sx={{ mb: 2 }}>{data.messages.failed} message(s) from Stripe could not be handled. “Read from Stripe” brings the list up to date.</Alert>}
        <Facts columns={4} items={[
          ['Mode', stripe.mode ? <StateBadge state={stripe.mode === 'live' ? { key: 'live', label: 'Live: real money', tone: 'danger' } : { key: 'test', label: 'Test', tone: 'info' }} /> : '—'],
          ['Last read', lastRun ? fmtDateTime(lastRun.lastCompletedAt) : 'Never'],
          ['Automatic updates', stripe.messages ? 'Stripe messages, and once a day' : 'Once a day (Stripe messages not set up)'],
          ['Server key', stripe.keyKind === 'restricted' ? 'Limited permissions' : stripe.keyKind === 'full' ? <Tooltip title="A restricted key that can only do what Tedix needs is safer."><span>Full access</span></Tooltip> : '—'],
        ]} />
        {lastRun?.stats && !lastRun.stats.subscriptionsRead && <Alert severity="info" sx={{ mt: 2 }}>The server key may not read subscriptions, so the subscriber numbers can be old and inline prices can be missing.</Alert>}
      </Section>

      {data.waitingForReview > 0 && <Alert severity="info" sx={{ mb: 2 }}>{data.waitingForReview} price(s) can be put on sale. Students see nothing until you do.</Alert>}
      {data.ready && lastRun && !data.products.length && lastRun.status === 'completed' && <Alert severity="warning" sx={{ mb: 2 }}>This Stripe account has no products in {stripe.mode === 'live' ? 'Live' : 'Test'} mode.</Alert>}

      {unsupported > 0 && <Alert severity="warning" sx={{ mb: 2 }}>{unsupported} price(s) are of a kind Tedix cannot sell. The reason is written under each one. Their subscribers are not affected.</Alert>}

      {(all || hidden > 0 || shown.length < data.products.length) && (
        <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 2 }}>
          <Typography variant="body2" color="text.secondary">{all ? `All ${total} prices of this Stripe account, archived ones too.` : `${hidden} archived or unsupported price(s) are hidden. They stay in Stripe.`}</Typography>
          <Button size="small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : 'Show all'}</Button>
        </Stack>
      )}
      {shown.map((product) => (
        <Section
          key={product.id}
          title={product.name}
          subtitle={<><Code>{product.stripeId}</Code>{product.description ? ` ${product.description}` : ''}</>}
          action={
            <Stack direction="row" spacing={1} alignItems="center">
              {product.attention && <Attention code={product.attention} busy={busy} onSeen={() => act(`products/${product.id}/seen`, 'Marked as seen')} />}
              <StateBadge state={product.deleted ? { key: 'deleted', label: 'Deleted in Stripe', tone: 'danger' } : product.active ? { key: 'active', label: 'Active in Stripe', tone: 'info' } : { key: 'archived', label: 'Archived in Stripe', tone: 'neutral' }} />
            </Stack>
          }
        >
          {!product.prices.length && <Muted>No prices.</Muted>}
          <Stack divider={<Divider />} spacing={2}>
            {product.prices.map((p) => (
              <PriceRow key={p.id} p={p} busy={busy} onPublish={() => setPublishing({ product, price: p })} onNewAmount={product.active && !product.deleted ? () => setCopying({ product, price: p }) : undefined} onArchive={() => setArchiving({ product, price: p })} onTakeOff={() => takeOff(p)} onSeen={() => act(`prices/${p.id}/seen`, 'Marked as seen')} />
            ))}
          </Stack>
        </Section>
      ))}

      {data.oldPlans.length > 0 && (
        <Section title="Plans of the old app" subtitle="For comparison only.">
          <Stack spacing={1}>
            {data.oldPlans.map((p) => (
              <Box key={p.id} sx={{ fontSize: 14 }}>
                <b>{p.name}</b> (plan {p.id}): shown as {p.recordedPrice ?? '—'} €{p.recordedInterval ? ` per ${p.recordedInterval}` : ''}, {p.subscriptions} subscription(s), {p.openSubscriptions} open. {p.stripePriceId && <Code>{p.stripePriceId}</Code>}{' '}
                {p.foundInStripe === false && <Chip size="small" color="warning" variant="outlined" label="Price not found in this Stripe account" />}
              </Box>
            ))}
          </Stack>
        </Section>
      )}
      {copying && <NewAmountDialog {...copying} mode={stripe.mode} onClose={() => setCopying(null)} onDone={(c, read) => { setData(c); setCopying(null); notify(read ? 'Created in Stripe. It is not on sale yet.' : 'Created in Stripe. Press “Read from Stripe” to see it.', { type: 'success' }); }} />}
      {archiving && <ArchiveDialog {...archiving} mode={stripe.mode} onClose={() => setArchiving(null)} onDone={(c, read) => { setData(c); setArchiving(null); notify(read ? 'Done in Stripe' : 'Done in Stripe. Press “Read from Stripe” to see it.', { type: 'success' }); }} />}
      {publishing && <PublishDialog {...publishing} mode={stripe.mode} onClose={() => setPublishing(null)} onDone={(c) => { setData(c); setPublishing(null); notify('On sale', { type: 'success' }); }} />}
    </Page>
  );
}

const Page = ({ children }: { children: React.ReactNode }) => (
  <Box sx={{ maxWidth: 1100, py: 2 }}>
    <Title title="Products & prices" />
    {children}
  </Box>
);

function Attention({ code, busy, onSeen }: { code: string; busy: boolean; onSeen: () => void }) {
  return <Tooltip title="Click × when you have looked at it"><Chip size="small" color="warning" label={ATTENTION[code] ?? code} onDelete={busy ? undefined : onSeen} /></Tooltip>;
}

function PriceRow({ p, busy, onPublish, onNewAmount, onArchive, onTakeOff, onSeen }: { p: Price; busy: boolean; onPublish: () => void; onNewAmount?: () => void; onArchive: () => void; onTakeOff: () => void; onSeen: () => void }) {
  const details = [
    p.nickname && `Note: ${p.nickname}`, p.isDefault && 'Default price of the product', p.lookupKey && `Lookup key: ${p.lookupKey}`, p.otherCurrencies.length > 0 && `Also in ${p.otherCurrencies.join(', ').toUpperCase()}`,
    p.trialPeriodDays && `Trial of ${p.trialPeriodDays} days set in Stripe`, p.taxBehavior === 'exclusive' && 'Tax is added on top', p.taxBehavior === 'inclusive' && 'Tax included', p.createdAt && `Created ${fmtDate(p.createdAt)}`,
  ].filter(Boolean);
  return (
    <Box>
      <Stack direction={{ xs: 'column', sm: 'row' }} justifyContent="space-between" spacing={2}>
        <Box sx={{ minWidth: 0 }}>
          <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
            <Typography sx={{ fontWeight: 600 }}>{amountOf(p)} {period(p)}</Typography>
            {p.unsupported.length ? <StateBadge state={{ key: 'unsupported', label: 'Not supported', tone: 'warn' }} /> : (p.status !== 'review' || p.active) && <StateBadge state={STATUS[p.status]} />}
            {(p.deleted || !p.active) && p.attention !== 'deleted' && p.attention !== 'archived' && <Chip size="small" variant="outlined" label={p.deleted ? 'Deleted in Stripe' : 'Archived in Stripe'} />}
            {p.attention && <Attention code={p.attention} busy={busy} onSeen={onSeen} />}
          </Stack>
          <Box sx={{ my: 0.5 }}><Code>{p.stripeId}</Code></Box>
          {p.unsupported.map((u) => <Typography key={u.code} variant="body2" sx={{ color: 'warning.dark' }}>{u.text}</Typography>)}
          <Typography variant="body2" color="text.secondary">Subscriptions in Stripe: {subscriptionsText(p.subscriptions)}</Typography>
          {details.length > 0 && <Typography variant="body2" color="text.secondary">{details.join(' · ')}</Typography>}
        </Box>
        <Stack direction="row" spacing={1} alignItems="flex-start" sx={{ flexShrink: 0 }}>
          {onNewAmount && p.amount !== null && !!p.unitAmount && p.unsupported.every((u) => u.code === 'below_minimum') && !p.deleted && <Button size="small" disabled={busy} onClick={onNewAmount}>New amount</Button>}
          {p.status !== 'published' && !p.deleted && !p.inline && <Button size="small" color="inherit" disabled={busy} onClick={onArchive}>{p.active ? 'Archive' : 'Make active'}</Button>}
          {p.status === 'published' ? <Button size="small" variant="outlined" color="warning" disabled={busy} onClick={onTakeOff}>Take off sale</Button> : p.canPublish && <Button size="small" variant="outlined" disabled={busy} onClick={onPublish}>Put on sale</Button>}
        </Stack>
      </Stack>
      {p.oldPlan && p.oldPlan.match !== 'same' && (
        <Alert severity={p.oldPlan.match === 'hundred_times_less' ? 'error' : 'warning'} sx={{ mt: 1 }}>
          {p.oldPlan.match === 'hundred_times_less'
            ? `Stripe charges ${amountOf(p)}, a hundred times less than the ${p.oldPlan.recordedPrice} € the old app shows. An amount in Stripe cannot be changed: use “New amount” to create the right one, then archive this one.`
            : `The old app shows ${p.oldPlan.recordedPrice ?? '—'} € for this price (plan ${p.oldPlan.id}, ${p.oldPlan.name}); Stripe has ${amountOf(p)}.`}
        </Alert>
      )}
    </Box>
  );
}

function PublishDialog({ product, price, mode, onClose, onDone }: { product: Product; price: Price; mode: 'live' | 'test' | null; onClose: () => void; onDone: (c: Catalogue) => void }) {
  const free = price.unitAmount === 0;
  // The session may be older than the 2FA setting: the server says which one it wants.
  const [twoFactor, setTwoFactor] = useState(!!getSession()?.admin.twoFactorEnabled);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { seen: { unitAmount: price.unitAmount, currency: price.currency, interval: price.interval, intervalCount: price.intervalCount }, ...(twoFactor ? { code: secret } : { currentPassword: secret }) };
      onDone((await apiFetch<{ data: Catalogue }>(`/billing/prices/${price.id}/publish`, { method: 'POST', body: JSON.stringify(body) })).data);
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
      <DialogTitle>Put on sale</DialogTitle>
      <DialogContent>
        <Typography variant="h6">{product.name}: {amountOf(price)} {period(price)}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>{mode === 'live' ? 'Live: students pay real money.' : 'Test mode: no real money.'} Every student can buy it. Existing subscribers are not affected, and nothing changes in Stripe.</Typography>
        {free && <Alert severity="warning">This price is free: every student can take it and get Premium without paying.</Alert>}
        <TextField
          fullWidth margin="normal" autoComplete={twoFactor ? 'one-time-code' : 'current-password'} type={twoFactor ? 'text' : 'password'} label={twoFactor ? 'Code from your authenticator app' : 'Your password'} value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !secret}>Put on sale</Button>
      </DialogActions>
    </Dialog>
  );
}

/** The amount of a price in Stripe can never be changed: another amount is another price. */
function NewAmountDialog({ product, price, mode, onClose, onDone }: { product: Product; price: Price; mode: 'live' | 'test' | null; onClose: () => void; onDone: (c: Catalogue, read: boolean) => void }) {
  const [twoFactor, setTwoFactor] = useState(!!getSession()?.admin.twoFactorEnabled);
  const [amount, setAmount] = useState('');
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = /^\d{1,6}([.,]\d{2})?$/.test(amount.trim()) ? Number(amount.trim().replace(',', '.')).toFixed(2) : null;
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await apiFetch<{ data: { read: boolean; catalogue: Catalogue } }>(`/billing/prices/${price.id}/new-amount`, { method: 'POST', body: JSON.stringify({ amount: typed, ...(twoFactor ? { code: secret } : { currentPassword: secret }) }) });
      onDone(data.catalogue, data.read);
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
      <DialogTitle>New amount for {product.name}</DialogTitle>
      <DialogContent>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>Now {amountOf(price)} {period(price)}. This creates a second price in Stripe ({mode === 'live' ? 'Live' : 'Test'} mode) with the same period and currency. It is not on sale until you put it on sale, and no subscriber pays it without accepting it.</Typography>
        <TextField label={`Amount in ${price.currency.toUpperCase()}`} value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="25.00" error={!!amount && !typed} helperText={typed ? `${typed} ${price.currency.toUpperCase()} ${period(price)}` : 'For example 25.00'} inputProps={{ inputMode: 'decimal' }} sx={{ width: 260 }} />
        <TextField
          fullWidth margin="normal" autoComplete={twoFactor ? 'one-time-code' : 'current-password'} type={twoFactor ? 'text' : 'password'} label={twoFactor ? 'Code from your authenticator app' : 'Your password'} value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !secret || !typed}>Create in Stripe</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Archiving stops new sales everywhere, the old app included. Subscribers keep the price. */
function ArchiveDialog({ product, price, mode, onClose, onDone }: { product: Product; price: Price; mode: 'live' | 'test' | null; onClose: () => void; onDone: (c: Catalogue, read: boolean) => void }) {
  const [twoFactor, setTwoFactor] = useState(!!getSession()?.admin.twoFactorEnabled);
  const [secret, setSecret] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await apiFetch<{ data: { read: boolean; catalogue: Catalogue } }>(`/billing/prices/${price.id}/${price.active ? 'archive' : 'activate'}`, { method: 'POST', body: JSON.stringify(twoFactor ? { code: secret } : { currentPassword: secret }) });
      onDone(data.catalogue, data.read);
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
      <DialogTitle>{price.active ? 'Archive in Stripe' : 'Make active in Stripe'}</DialogTitle>
      <DialogContent>
        <Typography variant="h6">{product.name}: {amountOf(price)} {period(price)}</Typography>
        <Typography variant="body2" color="text.secondary">{mode === 'live' ? 'Live mode.' : 'Test mode.'} {price.active ? 'Nobody new can buy this price, in the old app either. Its subscribers keep it and go on paying it.' : 'It can be used again. It is not on sale in the app until you put it on sale.'}</Typography>
        <TextField
          fullWidth margin="normal" autoComplete={twoFactor ? 'one-time-code' : 'current-password'} type={twoFactor ? 'text' : 'password'} label={twoFactor ? 'Code from your authenticator app' : 'Your password'} value={secret}
          onChange={(e) => setSecret(e.target.value)}
        />
        {error && <Alert severity="error">{error}</Alert>}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={save} disabled={busy || !secret}>{price.active ? 'Archive' : 'Make active'}</Button>
      </DialogActions>
    </Dialog>
  );
}
