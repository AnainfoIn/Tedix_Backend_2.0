import { Alert, AlertTitle, Box, Button, Card, Chip, Link as MuiLink, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TableRow, TextField, Typography } from '@mui/material';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Pager } from '../billing/shared';
import { ConfirmDialog } from './leadership/rewardClaims';
import { fmtDateTime, Muted, Section, StateBadge, TIME_ZONE } from './leadership/shared';
import { C } from '../theme';
import { Announcement, api, canManage, count, kindText, needsDbChange, plural, reasonOf, SCREENS, stateOf } from '../notifications/announcements';

export const Problem = ({ error, onRetry }: { error: unknown; onRetry?: () => void }) =>
  needsDbChange(error) ? <Alert severity="info"><AlertTitle>Database change 038 is not applied</AlertTitle>Announcements need it (docs/DB_CHANGES.md). Nothing is sent until then.</Alert>
    : <Alert severity="error" action={onRetry && <Button color="inherit" size="small" onClick={onRetry}>Try again</Button>}>{reasonOf(error)}</Alert>;

export function PageHead({ title, sub, children }: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <Stack direction={{ xs: 'column', md: 'row' }} alignItems={{ md: 'flex-start' }} spacing={2} sx={{ mb: 2 }}>
      <Title title={title} />
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography component="h1" variant="h5" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>
        <Typography component="div" variant="body2" color="text.secondary">{sub}</Typography>
      </Box>
      <Stack direction="row" flexWrap="wrap" sx={{ gap: 1, flex: 'none' }}>{children}</Stack>
    </Stack>
  );
}

const VIEWS = [
  { key: '', label: 'All' }, { key: 'draft', label: 'Drafts' }, { key: 'scheduled', label: 'Scheduled' }, { key: 'sent', label: 'Sent' }, { key: 'withdrawn', label: 'Withdrawn' }, { key: 'problems', label: 'With problems' },
];
const PER_PAGE = 25;
const whenOf = (a: Announcement) => (a.status === 'scheduled' ? fmtDateTime(a.scheduledAt) : a.sentAt ? fmtDateTime(a.sentAt) : a.status === 'sending' ? 'Now' : 'Not set');

/** Announcements: what admins wrote to students, and how each one was delivered. */
export function AnnouncementList() {
  const navigate = useNavigate();
  const [query, setQuery] = useState({ view: '', page: 1, q: '' });
  const [typed, setTyped] = useState('');
  const [data, setData] = useState<{ data: Announcement[]; total: number } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [tries, setTries] = useState(0);
  const manage = canManage();
  useEffect(() => {
    let current = true;
    setError(null);
    api.list({ page: query.page, perPage: PER_PAGE, q: query.q, ...(query.view === 'problems' ? { problems: true } : { status: query.view }) })
      .then((r) => { if (current) setData(r); }).catch((e: unknown) => { if (current) { setData(null); setError(e); } });
    return () => { current = false; };
  }, [query, tries]);
  return (
    <Box sx={{ py: 2 }}>
      <PageHead title="Announcements" sub="Messages you write to students, and how each one was delivered.">
        {manage && !error && <Button variant="contained" component={Link} to="/notifications/create">New announcement</Button>}
      </PageHead>
      {error ? <Problem error={error} onRetry={() => setTries((t) => t + 1)} /> : (
        <>
          <Stack direction="row" flexWrap="wrap" alignItems="center" sx={{ gap: 1, mb: 1.75 }}>
            {VIEWS.map((v) => <Chip key={v.key} label={v.label} clickable aria-pressed={query.view === v.key} color={query.view === v.key ? 'primary' : 'default'} variant={query.view === v.key ? 'filled' : 'outlined'} onClick={() => setQuery({ ...query, view: v.key, page: 1 })} />)}
            <Box sx={{ flex: 1 }} />
            <Box component="form" onSubmit={(e) => { e.preventDefault(); setQuery({ ...query, q: typed.trim(), page: 1 }); }}><TextField size="small" label="Search titles" value={typed} onChange={(e) => { setTyped(e.target.value); if (!e.target.value && query.q) setQuery({ ...query, q: '', page: 1 }); }} /></Box>
          </Stack>
          <Card>
            {!data ? <Box sx={{ p: 2 }}><Muted>Loading…</Muted></Box> : !data.data.length ? (
              <Box sx={{ px: 4, py: 6, textAlign: 'center' }}>
                <Typography sx={{ fontWeight: 700 }}>{query.view || query.q ? 'Nothing found' : 'No announcements yet'}</Typography>
                <Muted>{query.view || query.q ? 'No announcement matches.' : 'Write one to tell students about maintenance or something new.'}</Muted>
              </Box>
            ) : (
              <TableContainer><Table size="small" sx={{ '& td': { verticalAlign: 'top', py: 1.25 } }}>
                <TableHead><TableRow><TableCell>Announcement</TableCell><TableCell>Status</TableCell><TableCell>When</TableCell><TableCell>Who gets it</TableCell><TableCell align="right">Students</TableCell><TableCell align="right">Delivered in app</TableCell><TableCell align="right">Read</TableCell><TableCell /></TableRow></TableHead>
                <TableBody>{data.data.map((a) => {
                  const edit = manage && (a.status === 'draft' || a.status === 'scheduled');
                  return (
                    <TableRow key={a.id} hover>
                      <TableCell sx={{ minWidth: 220, maxWidth: 380, overflowWrap: 'anywhere' }}><b>{a.title || 'Without a title'}</b><Typography variant="body2" color="text.secondary">{kindText(a)}</Typography></TableCell>
                      <TableCell><StateBadge state={stateOf(a)} /></TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{whenOf(a)}</TableCell>
                      <TableCell sx={{ maxWidth: 260, overflowWrap: 'anywhere' }}>{a.audienceText}</TableCell>
                      <TableCell align="right">{count(a.students)}</TableCell>
                      <TableCell align="right">{count(a.delivery?.delivered)}</TableCell>
                      <TableCell align="right">{count(a.delivery?.read)}</TableCell>
                      <TableCell align="right"><Button size="small" variant="outlined" aria-label={`${edit ? 'Edit' : 'Open'} ${a.title}`} onClick={() => navigate(edit ? `/notifications/${a.id}` : `/notifications/${a.id}/show`)}>{edit ? 'Edit' : 'Open'}</Button></TableCell>
                    </TableRow>
                  );
                })}</TableBody>
              </Table></TableContainer>
            )}
          </Card>
          {data && <Pager page={query.page} total={data.total} perPage={PER_PAGE} onPage={(page) => setQuery({ ...query, page })} />}
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5 }}>Times are {TIME_ZONE}, as everywhere in Admin.</Typography>
        </>
      )}
    </Box>
  );
}

/** As a student sees it in the app. */
export function Preview({ title, text, button }: { title: string; text: string; button: string | null }) {
  return (
    <Box sx={{ bgcolor: '#EEF6FE', borderRadius: 3.5, p: 1.75, overflowWrap: 'anywhere' }}>
      <Typography sx={{ fontSize: 15, fontWeight: 700, lineHeight: 1.3, color: '#2C2C2A' }}>{title || 'Title'}</Typography>
      <Typography sx={{ fontSize: 13.5, lineHeight: 1.4, color: '#5F5E5A', whiteSpace: 'pre-wrap', mt: 0.5 }}>{text || 'Text'}</Typography>
      {button && <Box sx={{ display: 'inline-block', mt: 1.25, bgcolor: '#2B76BF', color: '#fff', fontWeight: 700, fontSize: 13.5, px: 1.75, py: 1, borderRadius: 2.5 }}>{button}</Box>}
    </Box>
  );
}

const Tile = ({ label, value, warn }: { label: string; value: number | null | undefined; warn?: boolean }) => (
  <Card sx={{ px: 2, py: 1.5, ...(warn ? { borderColor: C.warnLine, bgcolor: C.warnBg } : {}) }}><Typography variant="body2" color="text.secondary">{label}</Typography><Typography sx={{ fontSize: 22, fontWeight: 700 }}>{count(value)}</Typography></Card>
);
type Step = 'cancel' | 'stop' | 'withdraw' | 'delete';
const STEPS: Record<Step, { title: string; text: string; label: string; done: string; danger?: boolean }> = {
  cancel: { title: 'Cancel this announcement?', text: 'It is not sent. It stays here as a draft.', label: 'Cancel sending', done: 'Not sent. It is a draft again.' },
  stop: { title: 'Stop sending?', text: 'Nobody more gets it, and emails that wait are not sent. Students who have it keep it, until you withdraw it. It can’t be continued.', label: 'Stop sending', done: 'Stopped', danger: true },
  withdraw: { title: 'Withdraw it from the app?', text: 'It disappears from every student’s list. Emails that were sent can’t be taken back. This can’t be undone.', label: 'Withdraw', done: 'Withdrawn', danger: true },
  delete: { title: 'Delete this draft?', text: 'It was never sent. This can’t be undone.', label: 'Delete', done: 'Deleted', danger: true },
};

/** One announcement: the message, who got it, and the emails that failed. */
export function AnnouncementShow() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const notify = useNotify();
  const [a, setA] = useState<Announcement | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [asked, setAsked] = useState<Step | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get(id).then((r) => { setA(r); setError(null); }).catch((e: unknown) => setError(e)), [id]);
  useEffect(() => { setA(null); void load(); }, [load]);
  // While it is sent, and while emails wait, the numbers move.
  const moving = !!a && (a.status === 'sending' || (a.status === 'scheduled' && !!a.scheduledAt && new Date(a.scheduledAt).getTime() < Date.now() + 60_000) || !!a.delivery?.emailsWaiting);
  useEffect(() => {
    if (!moving) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 5000);
    return () => clearInterval(t);
  }, [moving, load]);

  const act = async (work: () => Promise<Announcement | void>, done: string) => {
    setBusy(true);
    try {
      const r = await work();
      if (r) setA((old) => ({ ...r, failedEmails: r.failedEmails ?? old?.failedEmails }));
      notify(done, { type: 'success' });
    } catch (e) {
      notify(reasonOf(e), { type: 'error' });
      void load();
    } finally {
      setBusy(false);
      setAsked(null);
    }
  };
  if (error && !a) return <Box sx={{ py: 2 }}><PageHead title="Announcement" sub={<MuiLink component={Link} to="/notifications">Announcements</MuiLink>} /><Problem error={error} onRetry={() => void load()} /></Box>;
  if (!a) return <Box sx={{ py: 2 }}><Muted>Loading…</Muted></Box>;
  const manage = canManage();
  const d = a.delivery;
  const failed = a.failedEmails ?? [];
  const over = a.status === 'sent' || a.status === 'withdrawn';
  const when = a.status === 'scheduled' ? `goes out ${fmtDateTime(a.scheduledAt)}` : a.status === 'withdrawn' ? `withdrawn ${fmtDateTime(a.withdrawnAt)}` : a.sentAt ? `sent ${fmtDateTime(a.sentAt)}` : a.status === 'sending' ? 'being sent now' : 'not sent';
  return (
    <Box sx={{ py: 2, maxWidth: 1100 }}>
      <Typography variant="body2" sx={{ mb: 0.5 }}><MuiLink component={Link} to="/notifications">Announcements</MuiLink></Typography>
      <PageHead title={a.title || 'Without a title'} sub={<Stack direction="row" flexWrap="wrap" alignItems="center" sx={{ gap: 1, mt: 0.5 }}><StateBadge state={stateOf(a)} /><span>{a.type ? kindText(a) : 'From the old page'} · {a.audienceText} · {when}{a.createdBy ? ` · by ${a.createdBy}` : ''}</span></Stack>}>
        {manage && (a.status === 'draft' || a.status === 'scheduled') && <Button variant="contained" component={Link} to={`/notifications/${a.id}`}>Edit</Button>}
        {manage && a.status === 'scheduled' && <Button variant="outlined" disabled={busy} onClick={() => setAsked('cancel')}>Cancel sending</Button>}
        {manage && a.status === 'draft' && <Button variant="outlined" color="error" disabled={busy} onClick={() => setAsked('delete')}>Delete</Button>}
        {manage && a.status === 'sending' && <Button variant="outlined" color="error" disabled={busy} onClick={() => setAsked('stop')}>Stop the rest</Button>}
        {manage && over && <Button variant="outlined" disabled={busy} onClick={() => { void act(async () => { const copy = await api.step(a.id, 'duplicate'); navigate(`/notifications/${copy.id}`); }, 'A new draft with the same message'); }}>Duplicate</Button>}
        {manage && (a.status === 'sent' || a.status === 'sending') && <Button variant="outlined" color="error" disabled={busy} onClick={() => setAsked('withdraw')}>Withdraw from the app</Button>}
      </PageHead>
      {d && (
        <>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'repeat(2, 1fr)', md: `repeat(${a.email ? 6 : 3}, 1fr)` }, gap: 1.5, mb: 2 }}>
            <Tile label="Students" value={a.students} /><Tile label="Delivered in app" value={d.delivered} /><Tile label="Read in app" value={d.read} />
            {a.email && <><Tile label="Emails accepted" value={d.emailsSent} /><Tile label="Emails waiting" value={d.emailsWaiting} /><Tile label="Emails failed" value={d.emailsFailed} warn={d.emailsFailed > 0} /></>}
          </Box>
          {over && a.students !== null && d.delivered < a.students && !a.stopped && <Alert severity="info" sx={{ mb: 2 }}>{plural(a.students - d.delivered, 'student')} did not get it: suspended, deleted, or notifications switched off after it was planned.</Alert>}
        </>
      )}
      {failed.length > 0 && (
        <Section title="Emails that failed" subtitle="These students have the message in the app." action={manage && a.status === 'sent' ? <Button variant="outlined" disabled={busy} onClick={() => act(() => api.step(a.id, 'retry-emails'), 'Trying again')}>{d?.emailsFailed === 1 ? 'Try it again' : `Try the ${count(d?.emailsFailed)} again`}</Button> : undefined}>
          <TableContainer><Table size="small">
            <TableHead><TableRow><TableCell>Student</TableCell><TableCell>Why</TableCell><TableCell align="right">Tries</TableCell><TableCell>Last try</TableCell></TableRow></TableHead>
            <TableBody>{failed.map((f) => (
              <TableRow key={f.id}><TableCell sx={{ overflowWrap: 'anywhere' }}><b>{f.student ?? '—'}</b><Typography variant="body2" color="text.secondary">{f.email}</Typography></TableCell><TableCell>{f.reason ?? '—'}</TableCell><TableCell align="right">{f.tries}</TableCell><TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(f.lastTryAt)}</TableCell></TableRow>
            ))}</TableBody>
          </Table></TableContainer>
          {(d?.emailsFailed ?? 0) > failed.length && <Muted>The last {failed.length} of {count(d?.emailsFailed)}.</Muted>}
        </Section>
      )}
      <Section title="Message" subtitle="As students see it in the app"><Box sx={{ maxWidth: 420 }}><Preview title={a.title} text={a.text} button={a.buttonText} /></Box>{a.buttonScreen && <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>The button opens {SCREENS[a.buttonScreen] ?? a.buttonScreen}.</Typography>}</Section>
      {a.email && d && <Typography variant="body2" color="text.secondary">“Accepted” means that the mail server took the email. Tedix can’t see if it was opened. An email that can’t be sent is tried 6 times in about 15 hours.</Typography>}
      <ConfirmDialog
        open={!!asked} title={asked ? STEPS[asked].title : ''} confirmLabel={asked ? STEPS[asked].label : ''} danger={asked ? STEPS[asked].danger : false} busy={busy} onClose={() => setAsked(null)}
        onConfirm={() => act(async () => { if (asked === 'delete') { await api.remove(a.id); navigate('/notifications'); return undefined; } return api.step(a.id, asked!); }, STEPS[asked!].done)}
      >{asked ? STEPS[asked].text : ''}</ConfirmDialog>
    </Box>
  );
}
