import { Alert, AlertTitle, Stack } from '@mui/material';
import { useCallback, useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { ApiError, apiFetch } from '../../api';
import { ClaimItem, GiftClaimsSection, WinnersList, plural } from './rewardClaims';
import { Facts, Muted, Rec, Section } from './shared';

/** campaign_reward_allocations.reward_type, and what metric_value holds (CampaignRewardWinnerCalculator). */
const REWARD_TYPES: Record<number, { name: string; score: (v: number) => string }> = {
  0: { name: 'XP Points Ranking', score: (v) => `${v.toLocaleString()} XP in the campaign` },
  1: { name: 'Quick Solver', score: (v) => `${v.toLocaleString()} s in total` },
  2: { name: 'Five in a Row', score: (v) => `Streak of ${v} correct answers` },
  3: { name: 'Best per Minute', score: (v) => `${v} correct answers per minute` },
};
const typeName = (g: number) => REWARD_TYPES[g]?.name ?? `Reward type ${g}`;

interface Winner extends ClaimItem { group: number; metricValue: number | null; studentEmail: string | null }
interface Slot { id: number; group: number; prizeType: 'gift' | 'xp'; rewardGiftName: string | null; xpAmount: number | null; winnerCount: number }
interface Overview {
  campaign: { id: number; name: string; stage: 'draft' | 'open' | 'ended' | 'closed' };
  slots: Slot[];
  winners: Winner[];
  summary: { winners: number; gifts: number; notClaimed: number; toShip: number; onTheWay: number; delivered: number; xpRewards: number; xpCredited: number };
}

const prizeOf = (s: Slot) => (s.prizeType === 'gift' ? s.rewardGiftName ?? 'Gift' : `${(s.xpAmount ?? 0).toLocaleString()} XP`);

/**
 * Winners and gift claims of one campaign. Rails picks the winners when the campaign closes and
 * credits XP at once; here the admin reviews them and ships the gifts the students claimed.
 */
export function CampaignRewardsPanel({ campaignId }: { campaignId: unknown }) {
  const notify = useNotify();
  const [data, setData] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/campaigns/${campaignId}/rewards`;

  const load = useCallback(() => {
    apiFetch<{ data: Overview }>(base)
      .then((r) => { setData(r.data); setLoadError(null); })
      .catch((e) => setLoadError(e instanceof Error ? e.message : 'Could not load the winners'));
  }, [base]);
  useEffect(load, [load]);

  const onStep = async (item: ClaimItem, step: 'ship' | 'deliver', trackingNumber?: string) => {
    setBusy(true);
    try {
      const r = await apiFetch<{ data: Overview }>(`${base}/${item.id}/${step}`, { method: 'POST', body: step === 'ship' ? JSON.stringify({ trackingNumber }) : undefined });
      setData(r.data);
      notify(step === 'ship' ? 'Marked as shipped' : 'Marked as delivered', { type: 'success' });
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Something went wrong', { type: 'error' });
      load();
      const errors = (e instanceof ApiError && (e.body as Rec)?.errors) as Record<string, string[]> | undefined;
      return errors && Object.keys(errors).length ? errors : false;
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <Section title="Winners & claims"><Alert severity="error">{loadError}</Alert></Section>;
  if (!data) return <Section title="Winners & claims"><Muted>Loading…</Muted></Section>;

  const { campaign, slots, winners, summary } = data;
  const items = winners.map((w) => ({ ...w, context: typeName(w.group) }));
  const groups = [...new Set([...slots.map((s) => s.group), ...winners.map((w) => w.group)])].sort((a, b) => a - b).map((g) => {
    const slot = slots.find((s) => s.group === g);
    return {
      key: String(g),
      title: typeName(g),
      subtitle: slot ? `Top ${slot.winnerCount} · ${prizeOf(slot)}` : undefined,
      winners: items.filter((w) => w.group === g),
      empty: 'No student qualified.',
    };
  });
  const closed = campaign.stage === 'closed';

  return (
    <>
      <Section title="Winners & claims" subtitle="Winners are picked automatically from the campaign leaderboard when the campaign closes. XP is credited at once; students claim gifts in the app.">
        <Stack spacing={1.5}>
          {!closed ? (
            <Alert severity="info">
              {campaign.stage === 'ended'
                ? 'The campaign has ended. A scheduled job closes it within a few minutes, then the winners are calculated.'
                : 'Winners are calculated after the campaign closes.'}
            </Alert>
          ) : !winners.length ? (
            <Alert severity="info">
              <AlertTitle>No winners yet</AlertTitle>
              The campaign is closed. Winners appear here once the leaderboard and rewards have been calculated in the background, which can take a few minutes. If it stays empty, no student qualified.
            </Alert>
          ) : summary.toShip > 0 ? (
            <Alert severity="warning">{plural(summary.toShip, 'gift is', 'gifts are')} waiting to be shipped.</Alert>
          ) : null}
          <Facts columns={4} items={[
            ['Winners', String(summary.winners)],
            ['XP credited', `${summary.xpCredited.toLocaleString()} XP`],
            ['Gifts', String(summary.gifts)],
            ['Gifts to ship', String(summary.toShip)],
          ]} />
        </Stack>
      </Section>

      {closed && (
        <Section title={`Winners (${winners.length})`} subtitle="By reward type, in rank order. A student wins at most one reward per campaign.">
          <WinnersList groups={groups} score={(w) => (w.metricValue == null ? '' : REWARD_TYPES[w.group]?.score(w.metricValue) ?? String(w.metricValue))} />
        </Section>
      )}

      {closed && <GiftClaimsSection gifts={items.filter((w) => w.prizeType === 'gift')} busy={busy} onStep={onStep} empty="No gifts in this campaign: every reward was XP." />}
    </>
  );
}
