import {
  Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField, ToggleButton, ToggleButtonGroup, Tooltip, Typography,
} from '@mui/material';
import { ReactNode, useState } from 'react';
import { Muted, Rec, Section, Thumb, fmtDateTime } from './shared';

/**
 * Pieces shared by the reward sections of TIP Competitions, Campaigns and Monthly Rewards:
 * the reward status chip, the winners list and the gift claims (Claimed → Shipped → Delivered).
 */

export type ClaimStatus = 'pending' | 'claimed' | 'shipped' | 'delivered' | 'credited';
export type Consent = 'not_requested' | 'pending' | 'accepted' | 'declined';
export interface FileRef { url?: string; filename?: string; contentType?: string }
export interface Claim {
  fullName: string | null; email: string | null; phone: string | null; addressLine1: string | null; addressLine2: string | null; city: string | null;
  country: string | null; postalCode: string | null; trackingNumber: string | null; claimedAt: string | null; shippedAt: string | null; deliveredAt: string | null;
  shipBlockedReason: string | null; deliverBlockedReason: string | null;
  /** The answer of a parent; null or missing: not asked for (before db change 022). */
  parentConsent?: Consent | null;
}
/** One reward as the claim components need it. */
export interface ClaimItem {
  id: number;
  rank: number | null;
  student: string;
  /** What the reward was for, e.g. "Quick Solver" or "Best Achiever". */
  context?: string;
  prizeType: 'gift' | 'xp';
  rewardGiftName: string | null;
  rewardGiftImage: FileRef | null;
  xpAmount: number | null;
  status: ClaimStatus;
  claim: Claim | null;
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A button that explains, on hover, why it cannot be used now. */
export function Action({ reason, children }: { reason?: string | null; children: ReactNode }) {
  if (!reason) return <>{children}</>;
  return (
    <Tooltip title={reason}>
      <span>{children}</span>
    </Tooltip>
  );
}

const STATUS_CHIP: Record<ClaimStatus, { label: string; color: 'default' | 'info' | 'warning' | 'success' }> = {
  pending: { label: 'Assigned', color: 'default' },
  claimed: { label: 'Claimed · to ship', color: 'warning' },
  shipped: { label: 'Shipped', color: 'info' },
  delivered: { label: 'Delivered', color: 'success' },
  credited: { label: 'XP credited', color: 'success' },
};

/** `awarded`: the student can see and claim the reward (always true for campaigns and monthly rewards). */
export function ClaimStatusChip({ item, awarded = true }: { item: Pick<ClaimItem, 'status' | 'prizeType'>; awarded?: boolean }) {
  if (item.status === 'pending' && item.prizeType === 'gift' && awarded) return <Chip size="small" label="Not claimed yet" variant="outlined" />;
  if (item.status === 'pending' && item.prizeType === 'xp' && awarded) return <Chip size="small" label="XP not credited" variant="outlined" color="warning" />;
  const s = STATUS_CHIP[item.status];
  return <Chip size="small" label={s.label} color={s.color} variant={item.status === 'pending' ? 'outlined' : 'filled'} />;
}

const CONSENT: Record<Consent, { label: string; bg: string; fg: string; note: string }> = {
  not_requested: { label: 'Parent: not asked yet', bg: '#F1F3F6', fg: '#5B6472', note: 'The student has not sent the request to a parent yet (they do it in the app when they see the prize).' },
  pending: { label: 'Parent: waiting', bg: '#FFF4D6', fg: '#8A5A00', note: 'A confirmation email was sent to the parent; waiting for the answer (the link works 14 days; the student can send it again).' },
  accepted: { label: 'Parent: confirmed', bg: '#E8F5EC', fg: '#1E6B37', note: 'A parent confirmed: the gift can be shipped.' },
  declined: { label: 'Parent: declined', bg: '#FDECEC', fg: '#A12B2B', note: 'A parent declined: the gift is not shipped.' },
};
export function ConsentChip({ value }: { value: Consent }) {
  const c = CONSENT[value] ?? CONSENT.not_requested;
  return <Box component="span" title={c.note} sx={{ display: 'inline-block', px: 1, py: 0.25, borderRadius: 10, fontSize: 12, fontWeight: 600, bgcolor: c.bg, color: c.fg, whiteSpace: 'nowrap' }}>{c.label}</Box>;
}

export function RankBubble({ rank, first }: { rank: number | null; first?: boolean }) {
  return (
    <Box sx={{ width: 36, height: 36, borderRadius: '50%', bgcolor: first ? '#FFF4D6' : '#F1F3F6', display: 'grid', placeItems: 'center', fontWeight: 700, flexShrink: 0 }}>
      {rank ?? '–'}
    </Box>
  );
}

export function PrizeLabel({ item }: { item: Pick<ClaimItem, 'prizeType' | 'rewardGiftName' | 'rewardGiftImage' | 'xpAmount'> }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 170 }}>
      {item.prizeType === 'gift'
        ? <Thumb value={item.rewardGiftImage as Rec} />
        : <Box sx={{ width: 44, height: 44, borderRadius: 1, bgcolor: '#EEF4FF', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700, color: '#3056D3', flexShrink: 0 }}>XP</Box>}
      <Typography variant="body2">{item.prizeType === 'gift' ? item.rewardGiftName ?? 'Gift' : `${(item.xpAmount ?? 0).toLocaleString()} XP`}</Typography>
    </Stack>
  );
}

// ------------------------------------------------------------------ winners list (read-only)

export interface WinnerGroup<T extends ClaimItem> {
  key: string;
  title: string;
  /** e.g. "Top 3 · Buds". */
  subtitle?: ReactNode;
  winners: T[];
  /** Shown when the group has no winners. */
  empty?: string;
}

/** Winners by reward type or metric, in rank order. `score` renders the value the student was ranked by. */
export function WinnersList<T extends ClaimItem>({ groups, score }: { groups: Array<WinnerGroup<T>>; score?: (w: T) => ReactNode }) {
  return (
    <Stack spacing={2}>
      {groups.map((g) => (
        <Box key={g.key}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', mb: 0.5, flexWrap: 'wrap' }}>
            <Typography variant="subtitle2">{g.title}</Typography>
            {g.subtitle && <Typography variant="caption" color="text.secondary">{g.subtitle}</Typography>}
          </Stack>
          {!g.winners.length ? (
            <Muted>{g.empty ?? 'No winners.'}</Muted>
          ) : (
            <Stack divider={<Box sx={{ borderTop: '1px solid #EEF0F3' }} />} sx={{ border: '1px solid #EEF0F3', borderRadius: 1.5, px: 1.5 }}>
              {g.winners.map((w, i) => (
                <Stack key={w.id} direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ py: 1, alignItems: { sm: 'center' } }}>
                  <RankBubble rank={w.rank} first={i === 0 && w.rank === 1} />
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{w.student}</Typography>
                    {score && <Typography variant="caption" color="text.secondary">{score(w)}</Typography>}
                  </Box>
                  <PrizeLabel item={w} />
                  <Box sx={{ minWidth: 150 }}><ClaimStatusChip item={w} /></Box>
                </Stack>
              ))}
            </Stack>
          )}
        </Box>
      ))}
    </Stack>
  );
}

// ------------------------------------------------------------------ gift claims

const CLAIM_STEPS = ['Claimed', 'Shipped', 'Delivered'] as const;
type ClaimFilter = 'all' | 'claimed' | 'shipped' | 'pending' | 'delivered';
const FILTERS: Array<{ key: ClaimFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'claimed', label: 'To ship' },
  { key: 'shipped', label: 'On the way' },
  { key: 'pending', label: 'Not claimed' },
  { key: 'delivered', label: 'Delivered' },
];

/**
 * Gift claims with their steps. `onStep` sends ship / deliver and resolves true when done,
 * or with field errors to show in the dialog.
 */
export function GiftClaimsSection({ gifts, busy, onStep, empty, subtitle }: {
  gifts: ClaimItem[];
  busy: boolean;
  onStep: (item: ClaimItem, step: 'ship' | 'deliver', trackingNumber?: string) => Promise<boolean | Record<string, string[]>>;
  empty?: string;
  subtitle?: ReactNode;
}) {
  const [filter, setFilter] = useState<ClaimFilter>('all');
  const [shipping, setShipping] = useState<ClaimItem | null>(null);
  const [delivering, setDelivering] = useState<ClaimItem | null>(null);
  const count = (k: ClaimFilter) => (k === 'all' ? gifts.length : gifts.filter((g) => g.status === k).length);
  const shown = filter === 'all' ? gifts : gifts.filter((g) => g.status === filter);
  return (
    <Section
      title={`Gift claims (${gifts.length})`}
      subtitle={subtitle ?? (gifts.length ? `${count('claimed')} to ship · ${count('shipped')} on the way · ${count('pending')} not claimed yet · ${count('delivered')} delivered.${gifts.some((g) => g.claim?.parentConsent) ? ' A gift is shipped only after a parent agrees: the student asks from the app, the parent answers by email.' : ''}` : undefined)}
    >
      {!gifts.length ? (
        <Muted>{empty ?? 'No gifts here: every reward was XP.'}</Muted>
      ) : (
        <Stack spacing={1.5}>
          <ToggleButtonGroup exclusive size="small" value={filter} onChange={(_, v) => v && setFilter(v)} sx={{ flexWrap: 'wrap' }}>
            {FILTERS.map((f) => <ToggleButton key={f.key} value={f.key} sx={{ textTransform: 'none', px: 1.5 }}>{f.label} ({count(f.key)})</ToggleButton>)}
          </ToggleButtonGroup>
          {!shown.length && <Muted>Nothing here.</Muted>}
          {shown.map((g) => <GiftClaimCard key={g.id} item={g} busy={busy} onShip={setShipping} onDeliver={setDelivering} />)}
        </Stack>
      )}

      {shipping && (
        <ShipDialog
          item={shipping}
          busy={busy}
          onClose={() => setShipping(null)}
          onShip={async (tracking) => {
            const result = await onStep(shipping, 'ship', tracking);
            if (result === true) setShipping(null);
            return result;
          }}
        />
      )}
      <ConfirmDialog
        open={!!delivering}
        title="Mark the gift as delivered?"
        busy={busy}
        confirmLabel="Mark as delivered"
        onClose={() => setDelivering(null)}
        onConfirm={async () => (await onStep(delivering!, 'deliver')) === true && setDelivering(null)}
      >
        {delivering && <><b>{delivering.rewardGiftName ?? 'The gift'}</b> for {delivering.student} reached the student. This is the last step and cannot be undone.</>}
      </ConfirmDialog>
    </Section>
  );
}

function GiftClaimCard({ item: g, busy, onShip, onDeliver }: { item: ClaimItem; busy: boolean; onShip: (g: ClaimItem) => void; onDeliver: (g: ClaimItem) => void }) {
  const claim = g.claim;
  const done = ({ claimed: 1, shipped: 2, delivered: 3 } as Record<string, number>)[g.status] ?? 0;
  return (
    <Box sx={{ border: '1px solid #E3E6EB', borderRadius: 1.5, p: 1.5 }}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2} sx={{ alignItems: { md: 'flex-start' } }}>
        <Stack direction="row" spacing={1.5} sx={{ width: { md: 260 }, flexShrink: 0, alignItems: 'center' }}>
          <Thumb value={g.rewardGiftImage as Rec} />
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{g.rank ? `#${g.rank} · ` : ''}{g.rewardGiftName ?? 'Gift'}</Typography>
            <Typography variant="caption" color="text.secondary" component="div">{g.student}</Typography>
            {g.context && <Typography variant="caption" color="text.secondary" component="div">{g.context}</Typography>}
            {claim?.parentConsent && g.status !== 'delivered' && <Box sx={{ mt: 0.5 }}><ConsentChip value={claim.parentConsent} /></Box>}
          </Box>
        </Stack>

        <Box sx={{ flex: 1 }}>
          <Stack direction="row" spacing={0.75} sx={{ mb: 1, flexWrap: 'wrap', rowGap: 0.75 }}>
            {CLAIM_STEPS.map((label, i) => {
              const at = [claim?.claimedAt, claim?.shippedAt, claim?.deliveredAt][i];
              const reached = done > i;
              return (
                <Chip
                  key={label}
                  size="small"
                  color={reached ? (i === 2 ? 'success' : 'primary') : 'default'}
                  variant={reached ? 'filled' : 'outlined'}
                  label={reached && at ? `${label} · ${fmtDateTime(at)}` : label}
                />
              );
            })}
          </Stack>
          {g.status === 'pending' ? (
            <Muted>Waiting for the student to claim the gift in the app and enter a delivery address.</Muted>
          ) : claim ? (
            <Typography variant="body2" component="div" sx={{ lineHeight: 1.6 }}>
              <b>{claim.fullName ?? '—'}</b>
              {claim.phone ? ` · ${claim.phone}` : ''}
              {claim.email ? ` · ${claim.email}` : ''}
              <br />
              {[claim.addressLine1, claim.addressLine2].filter(Boolean).join(', ')}
              <br />
              {[claim.postalCode, claim.city, claim.country].filter(Boolean).join(', ')}
              {claim.trackingNumber && <><br />Tracking number: <b>{claim.trackingNumber}</b></>}
            </Typography>
          ) : null}
        </Box>

        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          {g.status === 'delivered' ? (
            <Chip size="small" color="success" label="Done" />
          ) : g.status === 'shipped' ? (
            <Action reason={claim?.deliverBlockedReason}>
              <Button variant="contained" size="small" sx={{ whiteSpace: 'nowrap' }} disabled={busy || !!claim?.deliverBlockedReason} onClick={() => onDeliver(g)}>Mark as delivered</Button>
            </Action>
          ) : (
            <Action reason={claim?.shipBlockedReason}>
              <Button variant="contained" size="small" sx={{ whiteSpace: 'nowrap' }} disabled={busy || !!claim?.shipBlockedReason} onClick={() => onShip(g)}>Mark as shipped</Button>
            </Action>
          )}
        </Stack>
      </Stack>
    </Box>
  );
}

// ------------------------------------------------------------------ dialogs

export function ConfirmDialog({ open, title, children, confirmLabel, danger, busy, onClose, onConfirm }: {
  open: boolean; title: string; children: ReactNode; confirmLabel: string; danger?: boolean; busy: boolean; onClose: () => void; onConfirm: () => unknown;
}) {
  return (
    <Dialog open={open} onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent><Typography variant="body2" component="div">{children}</Typography></DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" color={danger ? 'error' : 'primary'} disabled={busy} onClick={() => onConfirm()}>{confirmLabel}</Button>
      </DialogActions>
    </Dialog>
  );
}

function ShipDialog({ item, busy, onClose, onShip }: { item: ClaimItem; busy: boolean; onClose: () => void; onShip: (tracking: string) => Promise<boolean | Record<string, string[]>> }) {
  const [tracking, setTracking] = useState(item.claim?.trackingNumber ?? '');
  const [error, setError] = useState<string | null>(null);
  const c = item.claim;
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Mark as shipped</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2"><b>{item.rewardGiftName ?? 'Gift'}</b> for {item.student}, to:</Typography>
          {c && (
            <Typography variant="body2" sx={{ pl: 1.5, borderLeft: '3px solid #E3E6EB' }}>
              {c.fullName}<br />
              {[c.addressLine1, c.addressLine2].filter(Boolean).join(', ')}<br />
              {[c.postalCode, c.city, c.country].filter(Boolean).join(', ')}
            </Typography>
          )}
          <TextField
            label="Tracking number (optional)"
            value={tracking}
            onChange={(e) => { setTracking(e.target.value); setError(null); }}
            error={!!error}
            helperText={error ?? 'Shown to the student so they can follow the parcel.'}
            inputProps={{ maxLength: 100 }}
            autoFocus
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button
          variant="contained"
          disabled={busy}
          onClick={async () => {
            const result = await onShip(tracking.trim());
            if (typeof result === 'object') setError(result.trackingNumber?.join(' ') ?? null);
          }}
        >
          Mark as shipped
        </Button>
      </DialogActions>
    </Dialog>
  );
}
