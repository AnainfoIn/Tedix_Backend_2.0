import { Alert, AlertTitle, Box, IconButton, Link as MuiLink, MenuItem, Stack, TextField, Tooltip, Typography } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import { useCallback, useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { Link, useSearchParams } from 'react-router-dom';
import { ApiError, apiFetch } from '../../api';
import { ClaimItem, GiftClaimsSection, WinnersList, plural } from './rewardClaims';
import { Facts, Muted, Rec, Section } from './shared';

/**
 * Metrics, what the monthly job ranks students by (docs/XP_AND_MONTHLY_REWARDS.md §9), and what metric_value holds.
 * Counted: Lessons, Puzzle Mix, Training Arena and Weekly Challenges that ended in the month (India time), finished or
 * stopped by the time limit; never campaigns. Months given by the previous app keep the value Rails saved.
 */
export const METRICS = [
  { id: 0, name: 'Best Focused Student', hint: 'Highest share of exercises correct at the first try, over enough exercises and days', score: (v: number) => `${v}% correct at the first try` },
  { id: 1, name: 'Improver of the Month', hint: 'Biggest gain in first-try accuracy on the month before, with enough exercises in both months', score: (v: number) => `+${v.toLocaleString()} points of accuracy` },
  { id: 2, name: 'Finest Weekly Challenger', hint: 'Most Weekly Challenges of the month solved, with few missed', score: (v: number) => `${v.toLocaleString()} weekly challenges solved` },
  { id: 3, name: 'Best Puzzle Mixer', hint: 'Most Puzzle Mix XP, with enough runs and accuracy', score: (v: number) => `${v.toLocaleString()} XP from Puzzle Mix` },
  { id: 4, name: 'Training Champion', hint: 'Most correct answers in the Training Arena (after a mistake counts half), with enough runs and accuracy', score: (v: number) => `${v.toLocaleString()} correct answers in the Training Arena` },
  { id: 5, name: 'Most Consistent', hint: 'Most active days, spread over the whole month (formerly Challenger of the Month)', score: (v: number) => `${v.toLocaleString()} active days` },
  { id: 6, name: 'Performer of the Month', hint: 'Best average lesson grade (each lesson\'s best grade of the month), over enough lessons', score: (v: number) => `average lesson grade ${v.toLocaleString()}` },
  { id: 7, name: 'Best Achiever', hint: 'Most XP from answers in Lessons, Puzzle Mix, Training Arena and Weekly Challenges', score: (v: number) => `${v.toLocaleString()} XP in the month` },
  { id: 8, name: 'Best Shadow Finder', hint: 'Most Shadows unlocked in the month (the first to reach them wins a tie)', score: (v: number) => `${v.toLocaleString()} shadows unlocked` },
];
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const metricName = (id: number) => METRICS.find((m) => m.id === id)?.name ?? `Metric ${id}`;
const monthName = (p: { month: number; year: number }) => `${MONTHS[p.month - 1]} ${p.year}`;

interface Period { month: number; year: number; winners: number; gifts: number; toShip: number; onTheWay: number; notClaimed: number }
interface Config { id: number; group: number; prizeType: 'gift' | 'xp'; rewardGiftName: string | null; xpAmount: number | null; winnerCount: number; active: boolean; processedThisMonth: boolean }
interface Winner extends ClaimItem { group: number; metricValue: number | null }
interface Overview {
  period: { month: number; year: number };
  periods: Period[];
  configs: Config[];
  winners: Winner[];
  summary: { winners: number; gifts: number; notClaimed: number; toShip: number; onTheWay: number; delivered: number; xpRewards: number; xpCredited: number };
}

const prizeText = (p: { prizeType: 'gift' | 'xp'; rewardGiftName: string | null; xpAmount: number | null }) =>
  p.prizeType === 'gift' ? p.rewardGiftName ?? 'Gift' : `${(p.xpAmount ?? 0).toLocaleString()} XP`;

/**
 * Monthly winners and their gift claims, one month at a time. Without `configId` it covers every
 * metric (the "Winners & claims" tab of Monthly Rewards); with it, one config's page.
 * Each month keeps the prize it was given, so editing a config only changes the months after.
 */
export function MonthlyWinnersPanel({ configId }: { configId?: unknown }) {
  const notify = useNotify();
  // A notification opens the month it is about: ?month=11&year=2026.
  const [params] = useSearchParams();
  const [month, year] = [Number(params.get('month')), Number(params.get('year'))];
  const asked = Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(year) && year > 2000 && year < 2100 ? { month, year } : null;
  const [period, setPeriod] = useState<{ month: number; year: number } | null>(asked);
  useEffect(() => { if (asked) setPeriod(asked); }, [month, year]); // eslint-disable-line react-hooks/exhaustive-deps
  const [metric, setMetric] = useState<number | 'all'>('all');
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const query = useCallback((p: { month: number; year: number } | null) => {
    const q = new URLSearchParams();
    if (p) { q.set('month', String(p.month)); q.set('year', String(p.year)); }
    if (configId != null) q.set('configId', String(configId));
    return `/monthly_reward_winners${q.toString() ? `?${q}` : ''}`;
  }, [configId]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    apiFetch<{ data: Overview }>(query(period))
      .then((r) => { if (live) { setData(r.data); setLoadError(null); } })
      .catch((e) => live && setLoadError(e instanceof Error ? e.message : 'Could not load the winners'))
      .finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [period, query]);

  const onStep = async (item: ClaimItem, step: 'ship' | 'deliver', trackingNumber?: string) => {
    setBusy(true);
    try {
      const body = { ...(step === 'ship' ? { trackingNumber } : {}), ...(configId != null ? { configId } : {}) };
      const r = await apiFetch<{ data: Overview }>(`/monthly_reward_winners/${item.id}/${step}`, { method: 'POST', body: JSON.stringify(body) });
      setData(r.data);
      notify(step === 'ship' ? 'Marked as shipped' : 'Marked as delivered', { type: 'success' });
      return true;
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Something went wrong', { type: 'error' });
      const errors = (e instanceof ApiError && (e.body as Rec)?.errors) as Record<string, string[]> | undefined;
      return errors && Object.keys(errors).length ? errors : false;
    } finally {
      setBusy(false);
    }
  };

  if (loadError && !data) return <Section title="Winners & claims"><Alert severity="error">{loadError}</Alert></Section>;
  if (!data) return <Section title="Winners & claims"><Muted>Loading…</Muted></Section>;

  const { configs, winners, summary, periods } = data;
  const current = data.period;
  const key = (p: { month: number; year: number }) => `${p.year}-${String(p.month).padStart(2, '0')}`;
  // The months with winners, plus the one shown if it has none (e.g. last month before it was processed).
  const options = periods.some((p) => key(p) === key(current)) ? periods : [{ ...current, winners: 0, gifts: 0, toShip: 0, onTheWay: 0, notClaimed: 0 }, ...periods].sort((a, b) => key(b).localeCompare(key(a)));
  const index = options.findIndex((p) => key(p) === key(current));
  const older = options[index + 1];
  const newer = options[index - 1];
  const single = configId != null;

  const items = winners.map((w) => ({ ...w, context: single ? undefined : metricName(w.group) }));
  const shownGroups = [...new Set([...configs.map((c) => c.group), ...winners.map((w) => w.group)])]
    .sort((a, b) => a - b)
    .filter((g) => metric === 'all' || g === metric);
  const groups = shownGroups.map((g) => {
    const config = configs.find((c) => c.group === g);
    const list = items.filter((w) => w.group === g);
    const given = list[0];
    const changed = given && config && prizeText(given) !== prizeText(config);
    return {
      key: String(g),
      title: single ? 'Ranking' : metricName(g),
      subtitle: (
        <>
          {given ? `${plural(list.length, 'winner')} · ${prizeText(given)}` : config && !config.active ? 'Inactive: no winners' : config?.processedThisMonth ? 'Processed: no student qualified' : 'Not processed for this month'}
          {changed && <> · <Tooltip title="Each month keeps the prize it was given. The config's current prize applies to the months after it was changed."><span style={{ textDecoration: 'underline dotted' }}>config now gives {prizeText(config)}</span></Tooltip></>}
          {!single && config && <> · <MuiLink component={Link} to={`/monthly_reward_configs/${config.id}/show`}>Config</MuiLink></>}
        </>
      ),
      winners: list,
      empty: 'No winners this month.',
    };
  });
  const visibleGifts = items.filter((w) => w.prizeType === 'gift' && (metric === 'all' || w.group === metric));

  return (
    <>
      <Section
        title={single ? 'Winners by month' : 'Winners & claims'}
        subtitle="Winners are picked automatically on the 1st of each month for the month before. XP is credited at once; students claim gifts in the app."
        action={
          <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
            <Tooltip title={older ? `Older: ${monthName(older)}` : 'No older month'}>
              <span><IconButton size="small" aria-label="Older month" disabled={!older || loading} onClick={() => older && setPeriod({ month: older.month, year: older.year })}><ChevronLeftIcon /></IconButton></span>
            </Tooltip>
            <TextField
              select
              size="small"
              label="Month"
              value={key(current)}
              onChange={(e) => {
                const [y, m] = e.target.value.split('-').map(Number);
                setPeriod({ month: m, year: y });
              }}
              sx={{ minWidth: 230 }}
              disabled={loading}
            >
              {options.map((p) => (
                <MenuItem key={key(p)} value={key(p)}>
                  <Box>
                    <Typography variant="body2">{monthName(p)}</Typography>
                    <Typography variant="caption" color="text.secondary">
                      {p.winners ? `${plural(p.winners, 'winner')}${p.toShip ? ` · ${p.toShip} to ship` : ''}${p.onTheWay ? ` · ${p.onTheWay} on the way` : ''}` : 'No winners'}
                    </Typography>
                  </Box>
                </MenuItem>
              ))}
            </TextField>
            <Tooltip title={newer ? `Newer: ${monthName(newer)}` : 'No newer month'}>
              <span><IconButton size="small" aria-label="Newer month" disabled={!newer || loading} onClick={() => newer && setPeriod({ month: newer.month, year: newer.year })}><ChevronRightIcon /></IconButton></span>
            </Tooltip>
          </Stack>
        }
      >
        <Stack spacing={1.5}>
          {!winners.length ? (
            <Alert severity="info">
              <AlertTitle>No winners for {monthName(current)}</AlertTitle>
              {periods.length ? 'Choose another month above.' : 'No month has been processed yet. The first winners appear here after the 1st of next month.'}
            </Alert>
          ) : summary.toShip > 0 ? (
            <Alert severity="warning">{plural(summary.toShip, 'gift is', 'gifts are')} waiting to be shipped for {monthName(current)}.</Alert>
          ) : null}
          {periods.some((p) => p.toShip > 0 && key(p) !== key(current)) && (
            <Typography variant="caption" color="text.secondary">
              Other months with gifts to ship:{' '}
              {periods.filter((p) => p.toShip > 0 && key(p) !== key(current)).map((p, i) => (
                <span key={key(p)}>{i > 0 && ', '}<MuiLink component="button" variant="caption" onClick={() => setPeriod({ month: p.month, year: p.year })}>{monthName(p)} ({p.toShip})</MuiLink></span>
              ))}
            </Typography>
          )}
          <Facts columns={4} items={[
            ['Winners', String(summary.winners)],
            ['XP credited', `${summary.xpCredited.toLocaleString()} XP`],
            ['Gifts', String(summary.gifts)],
            ['Gifts to ship', String(summary.toShip)],
          ]} />
        </Stack>
      </Section>

      <Section
        title={single ? `Winners · ${monthName(current)}` : `Winners · ${monthName(current)} (${winners.length})`}
        subtitle={single ? undefined : 'By metric, in rank order. A student wins at most one monthly reward per month.'}
        action={!single ? (
          <TextField select size="small" label="Metric" value={metric} onChange={(e) => setMetric(e.target.value === 'all' ? 'all' : Number(e.target.value))} sx={{ minWidth: 230 }}>
            <MenuItem value="all">All metrics</MenuItem>
            {METRICS.map((m) => <MenuItem key={m.id} value={m.id}>{m.name}</MenuItem>)}
          </TextField>
        ) : undefined}
      >
        {loading ? <Muted>Loading…</Muted> : !groups.length ? <Muted>No metric is configured.</Muted> : (
          <WinnersList groups={groups} score={(w) => (w.metricValue == null ? '' : METRICS.find((m) => m.id === w.group)?.score(w.metricValue) ?? String(w.metricValue))} />
        )}
      </Section>

      <GiftClaimsSection
        gifts={visibleGifts}
        busy={busy || loading}
        onStep={onStep}
        empty={`No gifts for ${monthName(current)}${metric === 'all' ? '' : ` in ${metricName(metric)}`}.`}
      />
    </>
  );
}
