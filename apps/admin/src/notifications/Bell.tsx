import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone';
import { Badge, Box, Button, IconButton, Popover, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useNotify } from 'react-admin';
import { useNavigate } from 'react-router-dom';
import { errorText } from '../billing/shared';
import { C } from '../theme';
import { AlertMessage, AlertRow, AlertSkeletons } from './AlertRow';
import { AlertItem, AlertPage, doneAlert, loadAlerts, readAlert, readAllAlerts, useAlerts } from './alerts';

const SHOWN = 6;

/** The bell in the top bar: how much waiting work is unread, and the newest of it. */
export function Bell() {
  const { unread, version } = useAlerts(true);
  const navigate = useNavigate();
  const notify = useNotify();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [data, setData] = useState<AlertPage | null>(null);
  const [failed, setFailed] = useState(false);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(false);
  const open = !!anchor;

  useEffect(() => {
    if (!open) return undefined;
    let current = true;
    setFailed(false);
    loadAlerts().then((d) => { if (current) setData(d); }).catch(() => { if (current) { setData(null); setFailed(true); } });
    return () => { current = false; };
  }, [open, version, tries]);

  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { notify(errorText(e), { type: 'error' }); } finally { setBusy(false); }
  };
  const go = (item: AlertItem) => {
    if (!item.read) void readAlert(item.id).catch(() => undefined);
    setAnchor(null);
    navigate(item.action.to);
  };
  const label = unread ? `Notifications, ${unread} unread` : 'Notifications';
  return (
    <>
      <IconButton aria-label={label} aria-haspopup="dialog" aria-expanded={open} onClick={(e) => setAnchor(e.currentTarget)} sx={{ border: `1px solid ${C.line}`, borderRadius: 2, width: 36, height: 36, color: C.text }}>
        <Badge badgeContent={unread} max={99} color="error"><NotificationsNoneIcon sx={{ fontSize: 21 }} /></Badge>
      </IconButton>
      <Popover
        open={open} anchorEl={anchor} onClose={() => setAnchor(null)} anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }} transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { role: 'dialog', 'aria-label': 'Notifications', sx: { width: 440, maxWidth: 'calc(100vw - 24px)', mt: 1, borderRadius: 3, border: `1px solid ${C.line}`, display: 'flex', flexDirection: 'column', maxHeight: 'min(640px, calc(100vh - 90px))' } } }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', px: 2, py: 1, minHeight: 50, flex: 'none' }}>
          <Typography sx={{ fontSize: 16, fontWeight: 700, flex: 1 }}>Notifications</Typography>
          {!!data?.unread && !failed && <Button size="small" disabled={busy} onClick={() => act(readAllAlerts)}>Mark all read</Button>}
        </Box>
        <Box sx={{ overflowY: 'auto', flex: 1 }}>
          {failed ? <AlertMessage title="Notifications could not be loaded" text="Check your connection and try again." action={<Button variant="outlined" onClick={() => setTries((t) => t + 1)}>Try again</Button>} />
            : !data ? <AlertSkeletons />
            : !data.items.length ? <AlertMessage title="No work is waiting" text={data.ready ? 'New prizes, messages, reports and problems will appear here.' : 'Notifications start when database change 038 is applied.'} />
            : data.items.slice(0, SHOWN).map((i) => <AlertRow key={i.id} item={i} busy={busy} onOpen={() => go(i)} onDone={() => act(() => doneAlert(i.id))} />)}
        </Box>
        <Box sx={{ borderTop: `1px solid ${C.line}`, p: 1, flex: 'none' }}>
          <Button fullWidth onClick={() => { setAnchor(null); navigate('/alerts'); }}>{data && data.total > SHOWN ? `See all ${data.total}` : 'See all notifications'}</Button>
        </Box>
      </Popover>
    </>
  );
}
