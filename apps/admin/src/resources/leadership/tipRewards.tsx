import {
  Alert, AlertTitle, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Link as MuiLink, Stack, TextField,
  ToggleButton, ToggleButtonGroup, Typography,
} from '@mui/material';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import { useCallback, useEffect, useState } from 'react';
import { useNotify, useRefresh } from 'react-admin';
import { ApiError, apiFetch } from '../../api';
import { Action, Claim, ClaimStatus, ClaimStatusChip, ConfirmDialog, FileRef, GiftClaimsSection } from './rewardClaims';
import { Facts, Muted, Rec, Section, Thumb, fmtDateTime, useAll } from './shared';

// ------------------------------------------------------------------ data

type Stage = 'draft' | 'scheduled_or_open' | 'waiting' | 'voting' | 'ended' | 'review' | 'finalized';
type Consent = 'not_requested' | 'pending' | 'accepted' | 'declined';
interface Submission {
  id: number; accountId: number; email: string | null; userName: string | null; description: string | null; submittedAt: string | null; image: FileRef | null; video: FileRef | null; rewardId: number | null;
  /** Uploads used (1–3; replacing the entry before it gets a vote). */
  uploads?: number;
  /** Voting competitions: votes received and the place they give (equal votes: the earlier entry first). */
  votes?: number | null; place?: number | null;
}
interface Reward {
  id: number; submissionId: number; rank: number | null; prizeType: 'gift' | 'xp'; rewardGiftId: number | null; rewardGiftName: string | null;
  rewardGiftImage: FileRef | null; xpAmount: number | null; status: ClaimStatus; lockedReason: string | null; claim: (Claim & { parentConsent?: Consent | null }) | null;
}
interface Overview {
  competition: {
    id: number; title: string; status: number; endDate: string; rewardsFinalized: boolean; stage: Stage; editBlockedReason: string | null; finalizeBlockedReason: string | null; closeBlockedReason: string | null;
    mode?: 'voting' | 'review'; votingStartDate?: string | null; votingEndDate?: string | null;
  };
  submissions: Submission[];
  rewards: Reward[];
  summary: { submissions: number; rewarded: number; unrewarded: number; gifts: number; xpRewards: number; xpToCredit: number; votes?: number; voters?: number; giftsWaitingForParent?: number };
}

const fieldErrors = (e: unknown): Record<string, string[]> => ((e instanceof ApiError && (e.body as Rec)?.errors) || {}) as Record<string, string[]>;
const studentName = (s?: Submission) => (s ? s.userName || s.email || `Student #${s.accountId}` : '—');
const CONSENT: Record<Consent, { label: string; bg: string; fg: string; note: string }> = {
  not_requested: { label: 'Parent: not asked yet', bg: '#F1F3F6', fg: '#5B6472', note: 'The student has not sent the request to a parent yet (they do it in the app when they see the prize).' },
  pending: { label: 'Parent: waiting', bg: '#FFF4D6', fg: '#8A5A00', note: 'A confirmation email was sent to the parent; waiting for the answer (the link works 14 days; the student can send it again).' },
  accepted: { label: 'Parent: confirmed', bg: '#E8F5EC', fg: '#1E6B37', note: 'A parent confirmed: the gift can be shipped.' },
  declined: { label: 'Parent: declined', bg: '#FDECEC', fg: '#A12B2B', note: 'A parent declined: the gift is not shipped.' },
};
function ConsentChip({ value }: { value: Consent }) {
  const c = CONSENT[value] ?? CONSENT.not_requested;
  return <Box component="span" title={c.note} sx={{ display: 'inline-block', px: 1, py: 0.25, borderRadius: 10, fontSize: 12, fontWeight: 600, bgcolor: c.bg, color: c.fg, whiteSpace: 'nowrap' }}>{c.label}</Box>;
}
function VotesBadge({ s }: { s?: Submission }) {
  if (s?.votes == null) return null;
  return (
    <Box sx={{ textAlign: 'right', minWidth: 72 }}>
      <Typography variant="body2" sx={{ fontWeight: 700 }}>{s.votes} vote{s.votes === 1 ? '' : 's'}</Typography>
      <Typography variant="caption" color="text.secondary">{s.place ? `Place ${s.place}` : ''}</Typography>
    </Box>
  );
}

// ------------------------------------------------------------------ panel

/**
 * The whole reward flow of a TIP competition: review submissions, assign and rank rewards,
 * finalize (credits XP), then ship and deliver the gifts students claimed.
 */
export function TipRewardsPanel({ competitionId }: { competitionId: unknown }) {
  const notify = useNotify();
  const refresh = useRefresh();
  const [data, setData] = useState<Overview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [assigning, setAssigning] = useState<{ submission: Submission; reward?: Reward } | null>(null);
  const [removing, setRemoving] = useState<Reward | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [preview, setPreview] = useState<Submission | null>(null);
  const base = `/tip_competitions/${competitionId}/rewards`;

  const load = useCallback(() => {
    apiFetch<{ data: Overview }>(base)
      .then((r) => {
        setData(r.data);
        setLoadError(null);
      })
      .catch((e) => setLoadError(e instanceof Error ? e.message : 'Could not load the rewards'));
  }, [base]);
  useEffect(load, [load]);

  /** Run a write; the response is the updated overview. Returns false (and keeps dialogs open) on failure. */
  const run = async (path: string, init: RequestInit, success?: string, opts: { refreshRecord?: boolean } = {}): Promise<boolean | Record<string, string[]>> => {
    setBusy(true);
    try {
      const r = await apiFetch<{ data: Overview }>(`${base}${path}`, init);
      setData(r.data);
      if (success) notify(success, { type: 'success' });
      if (opts.refreshRecord) refresh();
      return true;
    } catch (e) {
      const errors = fieldErrors(e);
      notify(e instanceof Error ? e.message : 'Something went wrong', { type: 'error' });
      if (e instanceof ApiError && e.status === 409) load();
      return Object.keys(errors).length ? errors : false;
    } finally {
      setBusy(false);
    }
  };

  if (loadError) return <Section title="Rewards"><Alert severity="error">{loadError}</Alert></Section>;
  if (!data) return <Section title="Rewards"><Muted>Loading…</Muted></Section>;

  const { competition: c, submissions, rewards, summary } = data;
  const finalized = c.stage === 'finalized';
  const editReason = c.editBlockedReason;
  const byId = new Map(submissions.map((s) => [s.id, s]));
  const toReview = submissions.filter((s) => !s.rewardId);
  const gifts = rewards.filter((r) => r.prizeType === 'gift');
  const voting = c.mode === 'voting';
  const votingStage = c.stage === 'waiting' || c.stage === 'voting';
  const ranked = voting && !['draft', 'scheduled_or_open'].includes(c.stage);

  return (
    <>
      <Section
        title="Rewards"
        subtitle={voting
          ? 'Students rank the entries by voting. When voting ends, give prizes (a gift or XP) following the vote ranking, then finalize. Students see the results only after finalizing.'
          : 'Review the entries, give the best ones a gift or XP, put them in rank order, then finalize. Students see their rank and reward only after finalizing.'}
        action={
          c.stage === 'review' ? (
            <Action reason={c.finalizeBlockedReason}>
              <Button variant="contained" sx={{ whiteSpace: 'nowrap' }} disabled={busy || !!c.finalizeBlockedReason} onClick={() => setFinalizing(true)}>Finalize rewards</Button>
            </Action>
          ) : (c.stage === 'ended' || c.stage === 'scheduled_or_open' || votingStage) && !c.closeBlockedReason ? (
            <Button variant="contained" color="warning" sx={{ whiteSpace: 'nowrap' }} disabled={busy} onClick={() => setClosing(true)}>{votingStage ? 'End voting now' : 'End now'}</Button>
          ) : undefined
        }
      >
        <Stack spacing={1.5}>
          {voting && <VotingTimeline c={c} />}
          <StageBanner stage={c.stage} summary={summary} voting={voting} />
          <Facts columns={voting ? 3 : 4} items={[
            ['Entries', String(summary.submissions)],
            ...(voting ? [['Votes cast', `${summary.votes ?? 0} from ${summary.voters ?? 0} student${summary.voters === 1 ? '' : 's'}`] as [string, string]] : []),
            ['Rewarded', String(summary.rewarded)],
            ['Gifts', voting && summary.giftsWaitingForParent ? `${summary.gifts} (${summary.giftsWaitingForParent} waiting for a parent)` : String(summary.gifts)],
            [finalized ? 'XP rewards' : 'XP to credit on finalize', finalized ? String(summary.xpRewards) : `${summary.xpToCredit.toLocaleString()} XP`],
          ]} />
        </Stack>
      </Section>

      <Section
        title={`Ranking (${rewards.length})`}
        subtitle={finalized ? 'Final: this is what students see.' : voting ? 'The prize order. Rank 1 is the winner; follow the vote ranking, or use the arrows to change the order.' : 'Rank 1 is the winner. Use the arrows to change the order.'}
      >
        {!rewards.length ? (
          <Muted>{c.stage === 'review' ? 'No rewards yet. Assign one from the entries below.' : 'No rewards.'}</Muted>
        ) : (
          <Stack divider={<Box sx={{ borderTop: '1px solid #EEF0F3' }} />}>
            {rewards.map((r, i) => {
              const s = byId.get(r.submissionId);
              const locked = editReason ?? r.lockedReason;
              return (
                <Stack key={r.id} direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ py: 1.25, alignItems: { sm: 'center' } }}>
                  <Box sx={{ width: 36, height: 36, borderRadius: '50%', bgcolor: i === 0 ? '#FFF4D6' : '#F1F3F6', display: 'grid', placeItems: 'center', fontWeight: 700, flexShrink: 0 }}>
                    {r.rank ?? '–'}
                  </Box>
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography variant="body2" sx={{ fontWeight: 600 }}>{studentName(s)}</Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                      {s?.description || 'No description'}
                    </Typography>
                  </Box>
                  {voting && <VotesBadge s={s} />}
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center', minWidth: 180 }}>
                    {r.prizeType === 'gift' ? <Thumb value={r.rewardGiftImage as Rec} /> : <Box sx={{ width: 44, height: 44, borderRadius: 1, bgcolor: '#EEF4FF', display: 'grid', placeItems: 'center', fontSize: 12, fontWeight: 700, color: '#3056D3' }}>XP</Box>}
                    <Typography variant="body2">{r.prizeType === 'gift' ? r.rewardGiftName ?? 'Gift' : `${(r.xpAmount ?? 0).toLocaleString()} XP`}</Typography>
                  </Stack>
                  <Stack spacing={0.5} sx={{ minWidth: 140, alignItems: 'flex-start' }}>
                    <ClaimStatusChip item={r} awarded={finalized} />
                    {voting && r.prizeType === 'gift' && finalized && <ConsentChip value={r.claim?.parentConsent ?? 'not_requested'} />}
                  </Stack>
                  {!finalized && (
                    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center' }}>
                      <Action reason={locked ?? (i === 0 ? 'Already first' : null)}>
                        <IconButton size="small" aria-label="Move up" disabled={busy || !!locked || i === 0} onClick={() => run(`/${r.id}/rank`, { method: 'PUT', body: JSON.stringify({ rank: (r.rank ?? i + 1) - 1 }) })}>
                          <ArrowUpwardIcon fontSize="small" />
                        </IconButton>
                      </Action>
                      <Action reason={locked ?? (i === rewards.length - 1 ? 'Already last' : null)}>
                        <IconButton size="small" aria-label="Move down" disabled={busy || !!locked || i === rewards.length - 1} onClick={() => run(`/${r.id}/rank`, { method: 'PUT', body: JSON.stringify({ rank: (r.rank ?? i + 1) + 1 }) })}>
                          <ArrowDownwardIcon fontSize="small" />
                        </IconButton>
                      </Action>
                      <Action reason={locked}>
                        <Button size="small" disabled={busy || !!locked || !s} onClick={() => s && setAssigning({ submission: s, reward: r })}>Change</Button>
                      </Action>
                      <Action reason={locked}>
                        <Button size="small" color="error" disabled={busy || !!locked} onClick={() => setRemoving(r)}>Remove</Button>
                      </Action>
                    </Stack>
                  )}
                </Stack>
              );
            })}
          </Stack>
        )}
      </Section>

      {finalized && (
        <GiftClaimsSection
          gifts={gifts.map((g) => ({
            ...g,
            student: studentName(byId.get(g.submissionId)),
            context: voting ? CONSENT[g.claim?.parentConsent ?? 'not_requested']?.label : undefined,
          }))}
          subtitle={voting ? 'A gift is shipped only after a parent confirms it (the student asks a parent from the app; the parent answers by email).' : undefined}
          busy={busy}
          empty="No gifts in this competition: every reward was XP."
          onStep={(g, step, trackingNumber) => run(`/${g.id}/${step}`, { method: 'POST', body: step === 'ship' ? JSON.stringify({ trackingNumber }) : undefined }, step === 'ship' ? 'Marked as shipped' : 'Marked as delivered')}
        />
      )}

      <Section
        title={finalized ? `Entries without a reward (${toReview.length})` : ranked ? `Entries by votes (${toReview.length} without a prize)` : `Entries to review (${toReview.length})`}
        subtitle={finalized ? undefined : ranked
          ? (votingStage ? 'Live vote count, most votes first (students do not see the counts until the results). Prizes can be given once voting ends.' : 'Ranked by votes; on a tie, the earlier entry first. Give prizes from the top.')
          : 'Open an entry to see the student’s image or video, then assign a reward.'}
      >
        {!submissions.length ? (
          <Muted>No student submitted an entry.</Muted>
        ) : !toReview.length ? (
          <Muted>Every entry has a reward.</Muted>
        ) : (
          <Stack divider={<Box sx={{ borderTop: '1px solid #EEF0F3' }} />}>
            {toReview.map((s) => (
              <Stack key={s.id} direction={{ xs: 'column', sm: 'row' }} spacing={1.5} sx={{ py: 1.25, alignItems: { sm: 'center' } }}>
                {ranked && s.place != null && (
                  <Box sx={{ width: 32, height: 32, borderRadius: '50%', bgcolor: s.place <= 3 ? '#FFF4D6' : '#F1F3F6', display: 'grid', placeItems: 'center', fontWeight: 700, fontSize: 13, flexShrink: 0 }}>{s.place}</Box>
                )}
                <MediaThumb s={s} onOpen={() => setPreview(s)} />
                <Box sx={{ flex: 1, minWidth: 0 }}>
                  <Typography variant="body2" sx={{ fontWeight: 600 }}>{studentName(s)}{(s.uploads ?? 1) > 1 && <Typography component="span" variant="caption" color="text.secondary"> · uploaded {s.uploads} times</Typography>}</Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {s.description || 'No description'}
                  </Typography>
                </Box>
                {voting && <VotesBadge s={s} />}
                <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(s.submittedAt)}</Typography>
                <Stack direction="row" spacing={0.5}>
                  <Button size="small" onClick={() => setPreview(s)}>View</Button>
                  {!finalized && (
                    <Action reason={editReason}>
                      <Button size="small" variant="outlined" disabled={busy || !!editReason} onClick={() => setAssigning({ submission: s })}>Assign reward</Button>
                    </Action>
                  )}
                </Stack>
              </Stack>
            ))}
          </Stack>
        )}
      </Section>

      {/* ---------------------------------------------------------------- dialogs */}

      {assigning && (
        <AssignDialog
          submission={assigning.submission}
          reward={assigning.reward}
          nextRank={rewards.length + 1}
          busy={busy}
          onClose={() => setAssigning(null)}
          onSave={async (body) => {
            const result = assigning.reward
              ? await run(`/${assigning.reward.id}`, { method: 'PUT', body: JSON.stringify(body) }, 'Reward changed')
              : await run('', { method: 'POST', body: JSON.stringify({ submissionId: assigning.submission.id, ...body }) }, 'Reward assigned');
            if (result === true) setAssigning(null);
            return result;
          }}
        />
      )}

      <ConfirmDialog
        open={!!removing}
        title="Remove this reward?"
        busy={busy}
        confirmLabel="Remove"
        danger
        onClose={() => setRemoving(null)}
        onConfirm={async () => (await run(`/${removing!.id}`, { method: 'DELETE' }, 'Reward removed')) === true && setRemoving(null)}
      >
        {removing && <>The entry from <b>{studentName(byId.get(removing.submissionId))}</b> goes back to the entries to review, and the ranks below it move up by one.</>}
      </ConfirmDialog>

      <ConfirmDialog
        open={closing}
        title={votingStage ? 'End the voting now?' : 'End the competition now?'}
        busy={busy}
        confirmLabel={votingStage ? 'End voting now' : 'End now'}
        danger
        onClose={() => setClosing(false)}
        onConfirm={async () => (await run('/close', { method: 'POST' }, 'Competition ended: you can now reward the entries', { refreshRecord: true })) === true && setClosing(false)}
      >
        {votingStage ? (
          <>Voting stops at once (if it has not started, there is none) and its end time becomes now. The votes cast so far give the ranking. You can then give the prizes and finalize. This cannot be undone.</>
        ) : voting ? (
          <>Submissions stop at once and its end time becomes now; the voting window stays as planned. Entries already sent are kept; a student still uploading one gets "this competition was ended". This cannot be undone.</>
        ) : (
          <>Submissions stop at once and its end time becomes now. Entries already sent are kept; a student still uploading one gets
          "this competition was ended" and nothing of theirs is kept. You can then reward the entries and finalize. This cannot be undone.</>
        )}
      </ConfirmDialog>

      <ConfirmDialog
        open={finalizing}
        title="Finalize the rewards?"
        busy={busy}
        confirmLabel="Finalize rewards"
        onClose={() => setFinalizing(false)}
        onConfirm={async () => {
          const ok = (await run('/finalize', { method: 'POST', body: JSON.stringify({ expectedRewards: rewards.length }) }, 'Rewards finalized', { refreshRecord: true })) === true;
          setFinalizing(false);
          return ok;
        }}
      >
        <Stack spacing={1.5}>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            <li>{summary.rewarded} reward{summary.rewarded === 1 ? '' : 's'} in rank order{summary.unrewarded ? `; ${summary.unrewarded} entr${summary.unrewarded === 1 ? 'y gets' : 'ies get'} no reward` : ''}.</li>
            {summary.xpRewards > 0 && <li><b>{summary.xpToCredit.toLocaleString()} XP</b> is added to {summary.xpRewards} student account{summary.xpRewards === 1 ? '' : 's'} right away.</li>}
            {summary.gifts > 0 && <li>{summary.gifts === 1 ? '1 gift: the student claims it' : `${summary.gifts} gifts: the students claim them`} in the app with a delivery address, then you ship from this page{voting ? ' once a parent confirms' : ''}.</li>}
            {voting && <li>Students see the results: the ranking by votes and the prizes.</li>}
          </Box>
          {!summary.rewarded && <Alert severity="warning">No reward is assigned: finalizing only locks the competition.</Alert>}
          <Alert severity="warning" variant="outlined">This cannot be undone. Ranks and rewards can no longer be changed, and students will see them.</Alert>
        </Stack>
      </ConfirmDialog>

      <Dialog open={!!preview} onClose={() => setPreview(null)} maxWidth="md" fullWidth>
        {preview && (
          <>
            <DialogTitle>Entry from {studentName(preview)}</DialogTitle>
            <DialogContent dividers>
              <Stack spacing={2}>
                <Media s={preview} />
                <Facts columns={2} items={[
                  ['Student', studentName(preview)],
                  ['Email', preview.email ?? '—'],
                  ['Submitted', fmtDateTime(preview.submittedAt)],
                  ['Reward', preview.rewardId ? 'Has a reward' : 'None yet'],
                  ...(voting ? [['Votes', `${preview.votes ?? 0}${preview.place ? ` · place ${preview.place}` : ''}`], ['Uploads', `${preview.uploads ?? 1} of 3`]] as Array<[string, string]> : []),
                ]} />
                <Box>
                  <Typography variant="caption" color="text.secondary">Description</Typography>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{preview.description || '—'}</Typography>
                </Box>
              </Stack>
            </DialogContent>
            <DialogActions>
              <Button onClick={() => setPreview(null)}>Close</Button>
              {!finalized && !preview.rewardId && (
                <Action reason={editReason}>
                  <Button variant="contained" disabled={busy || !!editReason} onClick={() => { setAssigning({ submission: preview }); setPreview(null); }}>Assign reward</Button>
                </Action>
              )}
            </DialogActions>
          </>
        )}
      </Dialog>
    </>
  );
}

const TIMELINE = ['Submissions', 'Voting', 'Prizes', 'Results'];
function VotingTimeline({ c }: { c: Overview['competition'] }) {
  const at = ({ draft: 0, scheduled_or_open: 0, waiting: 1, voting: 1, ended: 2, review: 2, finalized: 3 } as Record<Stage, number>)[c.stage];
  const when = [`until ${fmtDateTime(c.endDate)}`, `${fmtDateTime(c.votingStartDate)} → ${fmtDateTime(c.votingEndDate)}`, 'admin, after voting', 'after finalizing'];
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 0.75 }}>
      {TIMELINE.map((t, i) => (
        <Box key={t} sx={{ p: 1, borderRadius: 1.5, border: '1px solid', borderColor: i === at ? '#3056D3' : '#E3E6EB', bgcolor: i === at ? '#EEF4FF' : i < at ? '#F7F8FA' : '#fff' }}>
          <Typography variant="caption" sx={{ fontWeight: 700, color: i === at ? '#3056D3' : i < at ? 'text.secondary' : 'text.primary' }}>{i < at ? '✓ ' : ''}{t}</Typography>
          <Typography variant="caption" color="text.secondary" component="div">{when[i]}</Typography>
        </Box>
      ))}
    </Box>
  );
}

function StageBanner({ stage, summary, voting }: { stage: Stage; summary: Overview['summary']; voting?: boolean }) {
  switch (stage) {
    case 'draft':
    case 'scheduled_or_open':
      return voting
        ? <Alert severity="info">Students submit an entry (up to 3 uploads, until it gets its first vote). Voting follows; prizes are given once it ends.</Alert>
        : <Alert severity="info">Rewards are assigned once submissions end (at the end time, or with End now). Entries are listed below as they come in.</Alert>;
    case 'waiting':
      return <Alert severity="info"><AlertTitle>Submissions closed</AlertTitle>Voting has not started yet. Students can already see the entries.</Alert>;
    case 'voting':
      return (
        <Alert severity="success">
          <AlertTitle>Voting is open</AlertTitle>
          Every registered student votes for exactly 3 entries (not their own) and can change them until voting ends. Prizes can be given after that.
        </Alert>
      );
    case 'ended':
      return (
        <Alert severity="info">
          <AlertTitle>Submissions ended</AlertTitle>
          The end time has passed: it is closed as you continue, and you can reward the entries.
        </Alert>
      );
    case 'review':
      return summary.submissions ? (
        <Alert severity="info">
          <AlertTitle>{voting ? 'Voting is over: give the prizes' : 'Closed: review and reward the entries'}</AlertTitle>
          {voting
            ? 'The entries are ranked by votes below. Give a gift or XP from the top and set the prize order. Nothing is visible to students and no XP is credited until you finalize.'
            : 'Assign rewards and set the ranks. Nothing is visible to students and no XP is credited until you finalize.'}
        </Alert>
      ) : (
        <Alert severity="warning">No student submitted an entry, so there is nothing to reward. Finalizing only locks the competition.</Alert>
      );
    case 'finalized':
      return (
        <Alert severity="success">
          <AlertTitle>Rewards finalized</AlertTitle>
          Ranks and rewards are final and visible to students. XP rewards were credited, or wait for the student to claim them in the app (when prize claims are on); gifts follow the claim steps below.
        </Alert>
      );
  }
}

// ------------------------------------------------------------------ entry media

const isVideo = (f?: FileRef | null) => !!f && (f.contentType ?? '').startsWith('video/');

function MediaThumb({ s, onOpen }: { s: Submission; onOpen: () => void }) {
  const file = s.image ?? s.video;
  return (
    <Box component="button" type="button" onClick={onOpen} aria-label="Open entry" sx={{ p: 0, border: 0, background: 'none', cursor: 'pointer', flexShrink: 0, position: 'relative' }}>
      {isVideo(file) || (!s.image && s.video) ? (
        <Box sx={{ width: 44, height: 44, borderRadius: 1, bgcolor: '#1F2937', color: '#fff', display: 'grid', placeItems: 'center', fontSize: 11, fontWeight: 700 }}>VIDEO</Box>
      ) : (
        <Thumb value={file as Rec} />
      )}
    </Box>
  );
}

function Media({ s }: { s: Submission }) {
  const [failed, setFailed] = useState(false);
  const items = [s.image, s.video].filter(Boolean) as FileRef[];
  if (!items.length) return <Muted>The student did not attach an image or a video.</Muted>;
  return (
    <Stack spacing={1}>
      {items.map((f, i) =>
        !f.url || failed ? (
          <Muted key={i}>{f.filename ?? 'Attachment'} (no preview available)</Muted>
        ) : isVideo(f) ? (
          <video key={i} src={f.url} controls style={{ maxWidth: '100%', maxHeight: 420, background: '#000', borderRadius: 4 }} onError={() => setFailed(true)} />
        ) : (
          <img key={i} src={f.url} alt="" onError={() => setFailed(true)} style={{ maxWidth: '100%', maxHeight: 420, objectFit: 'contain', border: '1px solid #E3E6EB', borderRadius: 4 }} />
        ),
      )}
      {items.map((f, i) => f.url && (
        <MuiLink key={`l${i}`} href={f.url} target="_blank" rel="noreferrer" variant="caption">Open {f.filename ?? 'file'} in a new tab</MuiLink>
      ))}
    </Stack>
  );
}

// ------------------------------------------------------------------ dialogs

function AssignDialog({ submission, reward, nextRank, busy, onClose, onSave }: {
  submission: Submission; reward?: Reward; nextRank?: number; busy: boolean; onClose: () => void;
  onSave: (body: Rec) => Promise<boolean | Record<string, string[]>>;
}) {
  const gifts = useAll('reward_gifts');
  const [type, setType] = useState<'gift' | 'xp'>(reward?.prizeType ?? 'gift');
  const [giftId, setGiftId] = useState<number | null>(reward?.rewardGiftId ?? null);
  const [xp, setXp] = useState<string>(reward?.xpAmount ? String(reward.xpAmount) : '');
  const [errors, setErrors] = useState<Record<string, string[]>>({});

  const localError = type === 'gift' ? (!giftId ? 'Choose a reward gift' : null) : !/^\d+$/.test(xp) || Number(xp) < 1 ? 'Enter a whole number of at least 1' : Number(xp) > 1_000_000 ? 'At most 1,000,000 XP' : null;
  const save = async () => {
    if (localError) {
      setErrors(type === 'gift' ? { rewardGiftId: [localError] } : { xpAmount: [localError] });
      return;
    }
    const result = await onSave(type === 'gift' ? { prizeType: 'gift', rewardGiftId: giftId } : { prizeType: 'xp', xpAmount: Number(xp) });
    if (typeof result === 'object') setErrors(result);
  };

  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{reward ? 'Change the reward' : 'Assign a reward'}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={2}>
          <Typography variant="body2">
            For the entry from <b>{studentName(submission)}</b>{reward?.rank ? ` (rank ${reward.rank})` : ` — it is added as rank ${nextRank ?? 'last'}`}.
          </Typography>
          {submission.votes != null && (
            <Alert severity={!reward && submission.place != null && nextRank != null && submission.place !== nextRank ? 'warning' : 'info'} variant="outlined">
              {submission.votes} vote{submission.votes === 1 ? '' : 's'}, place {submission.place ?? '—'} in the voting.
              {!reward && submission.place != null && nextRank != null && submission.place !== nextRank ? ` It becomes prize rank ${nextRank}: you can move it afterwards.` : ''}
            </Alert>
          )}
          <ToggleButtonGroup exclusive size="small" value={type} onChange={(_, v) => v && (setType(v), setErrors({}))}>
            <ToggleButton value="gift">Gift</ToggleButton>
            <ToggleButton value="xp">XP points</ToggleButton>
          </ToggleButtonGroup>

          {type === 'gift' ? (
            <Box>
              {gifts === null ? (
                <Muted>Loading gifts…</Muted>
              ) : !gifts.length ? (
                <Alert severity="warning">There are no gifts yet. Add one to the Gift Catalog first.</Alert>
              ) : (
                <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 1 }}>
                  {gifts.map((g) => {
                    const selected = Number(g.id) === giftId;
                    return (
                      <Box
                        key={String(g.id)}
                        component="button"
                        type="button"
                        onClick={() => { setGiftId(Number(g.id)); setErrors({}); }}
                        sx={{
                          textAlign: 'left', cursor: 'pointer', p: 1, borderRadius: 1.5, background: selected ? '#EEF4FF' : '#fff',
                          border: selected ? '2px solid #3056D3' : '1px solid #E3E6EB', display: 'flex', gap: 1, alignItems: 'center', font: 'inherit',
                        }}
                      >
                        <Thumb value={g.image as Rec} />
                        <Box sx={{ minWidth: 0 }}>
                          <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{String(g.name)}</Typography>
                          <Typography variant="caption" color="text.secondary" sx={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                            {String(g.description ?? '')}
                          </Typography>
                        </Box>
                      </Box>
                    );
                  })}
                </Box>
              )}
              {errors.rewardGiftId && <Typography variant="caption" color="error">{errors.rewardGiftId.join(' ')}</Typography>}
            </Box>
          ) : (
            <TextField
              label="XP amount"
              value={xp}
              onChange={(e) => { setXp(e.target.value.replace(/[^\d]/g, '')); setErrors({}); }}
              inputMode="numeric"
              error={!!errors.xpAmount}
              helperText={errors.xpAmount?.join(' ') ?? 'Added to the student’s total XP when you finalize.'}
              sx={{ maxWidth: 240 }}
              autoFocus
            />
          )}
          {errors.base && <Alert severity="error">{errors.base.join(' ')}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" disabled={busy} onClick={save}>{reward ? 'Save' : 'Assign'}</Button>
      </DialogActions>
    </Dialog>
  );
}
