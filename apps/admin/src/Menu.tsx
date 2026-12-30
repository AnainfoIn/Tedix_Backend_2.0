import InsightsIcon from '@mui/icons-material/Insights';
import { ANALYTICS_PAGES } from './analytics/pages';
import TranslateIcon from '@mui/icons-material/Translate';
import CreditCardIcon from '@mui/icons-material/CreditCard';
import PeopleOutlineIcon from '@mui/icons-material/PeopleOutline';
import CardGiftcardIcon from '@mui/icons-material/CardGiftcard';
import HistoryIcon from '@mui/icons-material/History';
import HistoryToggleOffIcon from '@mui/icons-material/HistoryToggleOff';
import TrendingUpIcon from '@mui/icons-material/TrendingUp';
import TuneIcon from '@mui/icons-material/Tune';
import DashboardOutlinedIcon from '@mui/icons-material/DashboardOutlined';
import MenuBookOutlinedIcon from '@mui/icons-material/MenuBookOutlined';
import SchoolOutlinedIcon from '@mui/icons-material/SchoolOutlined';
import CampaignOutlinedIcon from '@mui/icons-material/CampaignOutlined';
import NotificationsNoneIcon from '@mui/icons-material/NotificationsNone';
import { Typography } from '@mui/material';
import ExpandLess from '@mui/icons-material/ExpandLess';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { Collapse, List, ListItemButton, ListItemText } from '@mui/material';
import { ReactNode, useState } from 'react';
import { Menu, useCanAccess, useSidebarState } from 'react-admin';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import { MENU_GROUPS, RESOURCES } from '../../api/src/admin/records/defs';
import { getSession } from './api';
import { canAccess } from './authProvider';
import { LEVEL_ORDER } from './contents/levels';

type Entry = { resource: string; priority: number } | { route: string; label: string; icon: ReactNode; permission: string; priority: number };

/** The old ActiveAdmin menu: groups in their old order, pages by their old priority. */
function menuEntries(): Map<string, Entry[]> {
  const groups = new Map<string, Entry[]>(MENU_GROUPS.map((g) => [g, []]));
  const add = (group: string, entry: Entry) => (groups.get(group) ?? groups.set(group, []).get(group)!).push(entry);
  add('User Management', { resource: 'roles', priority: 1 });
  add('User Management', { resource: 'admin_users', priority: 2 });
    LEVEL_ORDER.forEach((key, i) => add('Contents', { resource: key, priority: i + 1 }));
  add('Notifications', { resource: 'notifications', priority: 1 });
  ANALYTICS_PAGES.forEach((p, i) =>
    add('Analytics', { route: `/analytics/${p.key}`, label: p.label, icon: <InsightsIcon />, permission: 'analytics', priority: i + 1 }),
  );
  for (const def of RESOURCES) if (!def.hidden) add(def.group, { resource: def.key, priority: def.priority });
  for (const list of groups.values()) list.sort((a, b) => a.priority - b.priority);
  return groups;
}

const ENTRIES = menuEntries();
/** Only Curriculum and Micro lessons are shown for now; the other pages still open by their links. */
const SHOW_OTHER_MENUS = false;

/**
 * The sections under "More", by what the admin is doing. They replace the old "Leadership" group;
 * pages and their addresses are unchanged.
 */
const SECTIONS: Array<{ name: string; resources: string[] }> = [
  { name: 'Competitions', resources: ['campaigns', 'weekly_challenges', 'tip_competitions', 'sponsors'] },
  { name: 'Rewards', resources: ['monthly_reward_configs', 'reward_gifts', 'avatar_accessories'] },
  { name: 'Shields & Shadows', resources: ['shields', 'shadow_categories', 'shadows'] },
  // What students send from the six flows.
  { name: 'Student Feedback', resources: ['report_problems', 'feedback', 'ratings', 'share_records'] },
  { name: 'Cities & Schools', resources: ['cities', 'schools'] },
  { name: 'Legal & About', resources: ['terms_and_conditions', 'about_us', 'authors_and_contributors', 'contact_messages'] },
  // A section with one page is shown as a plain link, without a dropdown.
  { name: 'Languages', resources: ['languages'] },
  // The app's students and teachers, then who can sign in to this panel and the fixed roles.
  { name: 'User Management', resources: ['app_users', 'admin_users', 'roles'] },
];
/** Old groups whose pages now sit in SECTIONS. */
const REPLACED_GROUPS = new Set(['Leadership', 'Cities and Schools', 'Languages', 'Support and Legal', 'User Management']);
/** Menu and page names that differ from the resource definitions. */
export const RESOURCE_LABELS: Record<string, string> = {
  monthly_reward_configs: 'Monthly Rewards',
  reward_gifts: 'Gift Catalog',
  report_problems: 'Reports',
  terms_and_conditions: 'Terms & Conditions',
  authors_and_contributors: 'Authors & Contributors',
};

const SECTION_ENTRIES: Array<[string, Entry[]]> = [
  ...SECTIONS.map(({ name, resources }): [string, Entry[]] => [name, resources.map((resource, i) => ({ resource, priority: i + 1 }))]),
  // The Admin role only (ability.ts, ADMIN_ONLY). The old plans and subscriptions stay reachable by address, read-only.
  ['Subscriptions', [
    { route: '/billing/subscribers', label: 'Subscribers', icon: <PeopleOutlineIcon />, permission: 'billing', priority: 1 },
    { route: '/billing/premium', label: 'Premium access', icon: <CardGiftcardIcon />, permission: 'billing', priority: 2 },
    { route: '/billing/catalogue', label: 'Products & prices', icon: <CreditCardIcon />, permission: 'billing', priority: 3 },
    { route: '/billing/price-changes', label: 'Price changes', icon: <TrendingUpIcon />, permission: 'billing', priority: 4 },
    { route: '/billing/previous-app', label: 'Previous app', icon: <HistoryToggleOffIcon />, permission: 'billing', priority: 5 },
    { route: '/billing/history', label: 'History', icon: <HistoryIcon />, permission: 'billing', priority: 6 },
    { route: '/billing/settings', label: 'Settings', icon: <TuneIcon />, permission: 'billing', priority: 7 },
  ]],
];
/** What "More" lists: the sections, then (when switched on) the other old groups. */
const MORE_ENTRIES: Array<[string, Entry[]]> = [
  ...SECTION_ENTRIES,
  ...(SHOW_OTHER_MENUS ? [...ENTRIES].filter(([name, entries]) => entries.length && !REPLACED_GROUPS.has(name)) : []),
];
const OPEN_KEY = 'tedix_admin_menu_open';

function readOpen(): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}');
  } catch {
    return {};
  }
}

function RouteItem({ entry }: { entry: Extract<Entry, { route: string }> }) {
  const { canAccess } = useCanAccess({ resource: entry.permission, action: 'list' });
  if (!canAccess) return null;
  return <Menu.Item to={entry.route} primaryText={entry.label} leftIcon={entry.icon} />;
}

/** One collapsible group; hidden when the admin's role can open none of its pages. */
function Group({ name, entries, open, onToggle }: { name: string; entries: Entry[]; open: boolean; onToggle: () => void }) {
  const [sidebarOpen] = useSidebarState();
  const session = getSession();
  if (!entries.some((e) => canAccess(session, 'list', 'resource' in e ? e.resource : e.permission))) return null;
  const items = entries.map((entry) =>
    'resource' in entry ? <Menu.ResourceItem key={entry.resource} name={entry.resource} /> : <RouteItem key={entry.route} entry={entry} />,
  );
  if (!sidebarOpen) return <>{items}</>;
  if (entries.length === 1 && 'resource' in entries[0]) return <SingleLink resource={entries[0].resource} label={name} />;
  return (
    <>
      <ListItemButton onClick={onToggle} dense sx={{ mx: 1.25, px: 1.5, borderRadius: 2, color: 'text.primary' }}>
        <ListItemText primary={name} primaryTypographyProps={{ fontSize: 14 }} />
        {open ? <ExpandLess fontSize="small" /> : <ExpandMore fontSize="small" />}
      </ListItemButton>
      <Collapse in={open} timeout="auto">
        <List disablePadding>{items}</List>
      </Collapse>
    </>
  );
}

/** A section with one page: a link styled like the section names, so it doesn't read as part of the section above. */
const SingleLink = ({ resource, label }: { resource: string; label: string }) => <MoreLink to={`/${resource}`} label={label} />;

/** The work that waits is for every role (an empty list for most); announcements only for who may read them. */
function AnnouncementsLink() {
  const { canAccess } = useCanAccess({ resource: 'notifications', action: 'list' });
  return canAccess ? <MoreLink to="/notifications" label="Announcements" icon={<CampaignOutlinedIcon />} /> : null;
}

/** `icon`: shown when the menu is folded, where names have no room. */
function MoreLink({ to, label, icon }: { to: string; label: string; icon?: ReactNode }) {
  const location = useLocation();
  const [sidebarOpen] = useSidebarState();
  const active = location.pathname === to || location.pathname.startsWith(`${to}/`);
  if (!sidebarOpen) return icon ? <Menu.Item to={to} primaryText={label} leftIcon={icon} /> : null;
  return (
    <ListItemButton component={RouterLink} to={to} dense selected={active} sx={{ mx: 1.25, px: 1.5, borderRadius: 2, color: 'text.primary' }}>
      <ListItemText primary={label} primaryTypographyProps={{ fontSize: 14, fontWeight: active ? 600 : 400 }} />
    </ListItemButton>
  );
}

export function AppMenu() {
  const location = useLocation();
  const [open, setOpen] = useState<Record<string, boolean>>(readOpen);
  const activeGroup = MORE_ENTRIES.find(([, entries]) =>
    entries.some((e) => location.pathname.startsWith(`/${'resource' in e ? e.resource : e.route.slice(1)}`)),
  )?.[0];
  const toggle = (name: string) => {
    const next = { ...open, [name]: !(open[name] ?? name === activeGroup) };
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      // Storage blocked: the menu just forgets which groups were open.
    }
  };
  return (
    <Menu sx={{ '& .RaMenuItemLink-root .MuiTypography-noWrap': { whiteSpace: 'normal', lineHeight: 1.35 } }}>
      <PinnedSection title="Analytics">
        <RouteItem entry={{ route: '/dashboard', label: 'Dashboard', icon: <DashboardOutlinedIcon />, permission: 'lessons', priority: 0 }} />
        <RouteItem entry={{ route: '/translation', label: 'Translation', icon: <TranslateIcon />, permission: 'micro_lessons', priority: 1 }} />
      </PinnedSection>
      <PinnedSection title="Contents">
        <RouteItem entry={{ route: '/curriculum', label: 'Curriculum', icon: <MenuBookOutlinedIcon />, permission: 'lessons', priority: 0 }} />
        <RouteItem entry={{ route: '/lessons', label: 'Lessons', icon: <SchoolOutlinedIcon />, permission: 'micro_lessons', priority: 1 }} />
        <CurriculumNote />
      </PinnedSection>
      {MORE_ENTRIES.length > 0 && (
        <PinnedSection title="More">
          <MoreLink to="/alerts" label="Notifications" icon={<NotificationsNoneIcon />} />
          <AnnouncementsLink />
          {MORE_ENTRIES.map(([name, entries]) => (
            <Group key={name} name={name} entries={entries} open={open[name] ?? name === activeGroup} onToggle={() => toggle(name)} />
          ))}
        </PinnedSection>
      )}
    </Menu>
  );
}

function CurriculumNote() {
  const [sidebarOpen] = useSidebarState();
  if (!sidebarOpen) return null;
  return (
    <Typography sx={{ px: 2.5, pb: 1, fontSize: 12, color: 'text.secondary', lineHeight: 1.5 }}>
      Curriculum builds Grade → Lesson. Lessons is where each lesson's micro lessons and exercises are written.
    </Typography>
  );
}

function PinnedSection({ title, children }: { title: string; children: ReactNode }) {
  const [sidebarOpen] = useSidebarState();
  return (
    <>
      {sidebarOpen && (
        <Typography color="text.secondary" sx={{ px: 2.5, pt: 1.75, pb: 0.75, display: 'block', fontSize: 11, fontWeight: 600, letterSpacing: '.06em', textTransform: 'uppercase' }}>{title}</Typography>
      )}
      {children}
    </>
  );
}
