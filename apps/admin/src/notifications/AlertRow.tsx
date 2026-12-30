import CampaignOutlinedIcon from '@mui/icons-material/CampaignOutlined';
import CreditCardIcon from '@mui/icons-material/CreditCard';
import EmojiEventsOutlinedIcon from '@mui/icons-material/EmojiEventsOutlined';
import MailOutlineIcon from '@mui/icons-material/MailOutline';
import SettingsOutlinedIcon from '@mui/icons-material/SettingsOutlined';
import { Box, Button, Skeleton, Stack, Typography } from '@mui/material';
import { ReactNode } from 'react';
import { fmtDateTime } from '../resources/leadership/shared';
import { C } from '../theme';
import { AlertGroup, AlertItem } from './alerts';

const ICONS: Record<AlertGroup, ReactNode> = {
  prizes: <EmojiEventsOutlinedIcon fontSize="small" />, competitions: <CampaignOutlinedIcon fontSize="small" />, messages: <MailOutlineIcon fontSize="small" />, premium: <CreditCardIcon fontSize="small" />, system: <SettingsOutlinedIcon fontSize="small" />,
};

function ago(at: string): string {
  const minutes = Math.floor((Date.now() - new Date(at).getTime()) / 60_000);
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  return fmtDateTime(at);
}

/** One piece of work. Unread: tinted, with a dot and a bold title. */
export function AlertRow({ item, onOpen, onDone, busy }: { item: AlertItem; onOpen: () => void; onDone?: () => void; busy?: boolean }) {
  return (
    <Box sx={{ display: 'flex', gap: 1.5, px: 2, py: 1.5, borderTop: `1px solid ${C.line}`, bgcolor: item.read ? C.panel : C.blueSoft }}>
      <Box aria-hidden sx={{ width: 34, height: 34, borderRadius: 2, bgcolor: item.read ? C.chip : '#fff', color: C.blueDark, display: 'grid', placeItems: 'center', flex: 'none' }}>{ICONS[item.group]}</Box>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontSize: 14, lineHeight: 1.35, fontWeight: item.read ? 500 : 700, overflowWrap: 'anywhere' }}>
          {!item.read && <Box component="span" role="img" aria-label="Unread" sx={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', bgcolor: C.blue, mr: 1, verticalAlign: 'middle' }} />}
          {item.title}
        </Typography>
        <Typography sx={{ fontSize: 13.5, lineHeight: 1.45, color: C.muted, mt: 0.25, overflowWrap: 'anywhere' }}>{item.body}</Typography>
        <Stack direction="row" alignItems="center" flexWrap="wrap" sx={{ mt: 0.75, columnGap: 1.5, rowGap: 0.5 }}>
          <Button size="small" variant="outlined" onClick={onOpen}>{item.action.label}</Button>
          {item.canMarkDone && onDone && <Button size="small" color="inherit" disabled={busy} onClick={onDone}>Mark done</Button>}
          <Typography component="span" sx={{ fontSize: 12.5, color: C.muted }}>
            {item.doneAt ? `Done ${fmtDateTime(item.doneAt)}${item.doneBy ? ` by ${item.doneBy}` : ', by itself'}` : ago(item.at)}
          </Typography>
        </Stack>
      </Box>
    </Box>
  );
}

export const AlertSkeletons = ({ rows = 4 }: { rows?: number }) => (
  <Box role="status" aria-label="Loading notifications">
    {Array.from({ length: rows }, (_, i) => (
      <Box key={i} sx={{ display: 'flex', gap: 1.5, px: 2, py: 1.75, borderTop: `1px solid ${C.line}` }}>
        <Skeleton variant="rounded" width={34} height={34} />
        <Box sx={{ flex: 1 }}><Skeleton width={`${62 - (i % 3) * 7}%`} /><Skeleton width={`${84 - (i % 3) * 8}%`} /></Box>
      </Box>
    ))}
  </Box>
);

export const AlertMessage = ({ title, text, action }: { title: string; text: string; action?: ReactNode }) => (
  <Box sx={{ px: 4, py: 6, textAlign: 'center', borderTop: `1px solid ${C.line}` }}>
    <Typography sx={{ fontSize: 15, fontWeight: 700 }}>{title}</Typography>
    <Typography sx={{ fontSize: 13.5, color: C.muted, mt: 0.75 }}>{text}</Typography>
    {action && <Box sx={{ mt: 1.75 }}>{action}</Box>}
  </Box>
);
