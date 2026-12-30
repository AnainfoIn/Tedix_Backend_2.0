import { Alert, AlertTitle, Box, Button, Card, Chip, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { Title, useNotify } from 'react-admin';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { errorText, Pager } from '../billing/shared';
import { AlertMessage, AlertRow, AlertSkeletons } from './AlertRow';
import { AlertGroup, AlertItem, AlertPage, doneAlert, GROUPS, loadAlerts, readAlert, readAllAlerts, useAlerts } from './alerts';

/** Notifications: all the work that waits for this admin, by group, and what is done. */
export function AlertsPage() {
  const [params, setParams] = useSearchParams();
  const group = (GROUPS.find((g) => g.key === params.get('group'))?.key ?? '') as AlertGroup | '';
  const view = params.get('view') === 'done' ? 'done' : 'open';
  const page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
  const { version } = useAlerts();
  const navigate = useNavigate();
  const notify = useNotify();
  const [shown, setShown] = useState<{ key: string; data: AlertPage } | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const key = `${group}|${view}|${page}`;

  useEffect(() => {
    let current = true;
    setFailed(false);
    loadAlerts({ page, group, view }).then((data) => { if (current) setShown({ key, data }); }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [key, version, tries]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (next: { group?: string; view?: string; page?: number }) => {
    const q = { group, view, page: 1, ...next };
    setParams({ ...(q.group ? { group: q.group } : {}), ...(q.view === 'done' ? { view: 'done' } : {}), ...(q.page > 1 ? { page: String(q.page) } : {}) });
  };
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { notify(errorText(e), { type: 'error' }); } finally { setBusy(false); }
  };
  const openItem = (item: AlertItem) => {
    if (!item.read) void readAlert(item.id).catch(() => undefined);
    navigate(item.action.to);
  };
  const data = shown?.key === key ? shown.data : null;
  return (
    <Box sx={{ maxWidth: 900, py: 2 }}>
      <Title title="Notifications" />
      <Stack direction="row" alignItems="flex-start" spacing={2} sx={{ mb: 2 }}>
        <Box sx={{ flex: 1 }}>
          <Typography component="h1" variant="h5">Notifications</Typography>
          <Typography variant="body2" color="text.secondary">Work that waits for you. It leaves the list by itself when the work is done.</Typography>
        </Box>
        {view === 'open' && !!data?.unread && <Button variant="outlined" disabled={busy} onClick={() => act(readAllAlerts)} sx={{ whiteSpace: 'nowrap' }}>Mark all read</Button>}
      </Stack>
      <Stack direction="row" flexWrap="wrap" alignItems="center" sx={{ gap: 1, mb: 1.75 }}>
        {[{ key: '', label: 'All' }, ...GROUPS].map((g) => <Chip key={g.key} label={g.label} clickable aria-pressed={group === g.key} color={group === g.key ? 'primary' : 'default'} variant={group === g.key ? 'filled' : 'outlined'} onClick={() => go({ group: g.key })} />)}
        <Box sx={{ flex: 1 }} />
        <ToggleButtonGroup exclusive size="small" value={view} onChange={(_, v) => v && go({ view: v })} aria-label="Waiting or done">
          <ToggleButton value="open" sx={{ textTransform: 'none', px: 1.75 }}>Waiting</ToggleButton>
          <ToggleButton value="done" sx={{ textTransform: 'none', px: 1.75 }}>Done</ToggleButton>
        </ToggleButtonGroup>
      </Stack>
      {data && !data.ready ? (
        <Alert severity="info"><AlertTitle>Database change 038 is not applied</AlertTitle>Notifications need it (docs/DB_CHANGES.md).</Alert>
      ) : (
        <Card sx={{ '& > :first-of-type': { borderTop: 0 }, '& > [role=status] > :first-of-type': { borderTop: 0 } }}>
          {failed ? <AlertMessage title="Notifications could not be loaded" text="Check your connection and try again." action={<Button variant="outlined" onClick={() => setTries((t) => t + 1)}>Try again</Button>} />
            : !data ? <AlertSkeletons rows={6} />
            : !data.items.length ? (view === 'done' ? <AlertMessage title="Nothing is done yet" text="Finished work stays here for 90 days." /> : <AlertMessage title="No work is waiting" text={group ? 'Nothing in this group.' : 'New prizes, messages, reports and problems will appear here.'} />)
            : data.items.map((i) => <AlertRow key={i.id} item={i} busy={busy} onOpen={() => openItem(i)} onDone={() => act(() => doneAlert(i.id))} />)}
        </Card>
      )}
      {data && !failed && <Pager page={page} total={data.total} perPage={data.perPage} onPage={(p) => go({ page: p })} />}
    </Box>
  );
}
