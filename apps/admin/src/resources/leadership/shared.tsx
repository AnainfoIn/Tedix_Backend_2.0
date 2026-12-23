import { Box, Button as MuiButton, Card, CardContent, Chip, IconButton, Link as MuiLink, Stack, Tooltip, Typography } from '@mui/material';
import FormatAlignCenterIcon from '@mui/icons-material/FormatAlignCenter';
import FormatAlignJustifyIcon from '@mui/icons-material/FormatAlignJustify';
import FormatAlignLeftIcon from '@mui/icons-material/FormatAlignLeft';
import FormatAlignRightIcon from '@mui/icons-material/FormatAlignRight';
import FormatBoldIcon from '@mui/icons-material/FormatBold';
import FormatClearIcon from '@mui/icons-material/FormatClear';
import FormatItalicIcon from '@mui/icons-material/FormatItalic';
import FormatListBulletedIcon from '@mui/icons-material/FormatListBulleted';
import FormatListNumberedIcon from '@mui/icons-material/FormatListNumbered';
import FormatUnderlinedIcon from '@mui/icons-material/FormatUnderlined';
import InsertLinkIcon from '@mui/icons-material/InsertLink';
import StrikethroughSIcon from '@mui/icons-material/StrikethroughS';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import {
  AutocompleteInput, CreateButton, DeleteWithConfirmButton, ExportButton, FilterButton, SaveButton, Toolbar, TopToolbar,
  ValidationError, useInput, useListContext, useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { dataProvider } from '../../dataProvider';
import { C } from '../../theme';
import { APP_TIME_ZONE, APP_TIME_ZONE_LABEL, dayIso, startOfDayIst } from '../../time';

export type Rec = Record<string, any>;
export type Option = { id: number; name: string; [key: string]: any };

// ------------------------------------------------------------------ data

/**
 * Every row of a list (up to `max`); the API returns at most 200 per page. The first page tells the total, then the
 * other pages are fetched at once (not one after another); rows in the same order as before.
 */
export async function fetchAll(resource: string, filter: Rec = {}, max = 2000, sort: { field: string; order: 'ASC' | 'DESC' } = { field: 'id', order: 'ASC' }): Promise<Rec[]> {
  const PER_PAGE = 200;
  const get = (page: number) => dataProvider.getList(resource, { pagination: { page, perPage: PER_PAGE }, sort, filter });
  const first = await get(1);
  const out: Rec[] = [...first.data];
  const wanted = Math.min(max, first.total ?? first.data.length);
  if (first.data.length < PER_PAGE || out.length >= wanted) return out;
  const pages = Array.from({ length: Math.ceil(wanted / PER_PAGE) - 1 }, (_, i) => i + 2);
  for (const r of await Promise.all(pages.map(get))) out.push(...r.data);
  return out;
}

/** Rows for each parent id, merged without duplicates (the list API filters by one parent at a time). */
export async function fetchForEach(resource: string, field: string, ids: unknown[], extra: Rec = {}): Promise<Rec[]> {
  const lists = await Promise.all(uniq(ids).map((id) => fetchAll(resource, { ...extra, [field]: id })));
  const seen = new Map<string, Rec>();
  for (const row of lists.flat()) seen.set(String(row.id), row);
  return [...seen.values()];
}

export const uniq = <T,>(list: T[] | undefined | null): T[] => [...new Map((list ?? []).map((v) => [String(v), v])).values()];
export const toOptions = (rows: Rec[], label = 'name'): Option[] =>
  rows.map((r) => ({ ...r, id: Number(r.id), name: String(r[label] ?? `#${r.id}`) })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));

// ------------------------------------------------------------------ dates

/** Shown next to times: every date and time of the admin is India time (src/time.ts). */
export const TIME_ZONE = APP_TIME_ZONE_LABEL;

export function fmtDate(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00Z` : String(value));
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: String(value).length === 10 ? 'UTC' : APP_TIME_ZONE });
}

export function fmtDateTime(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? '—' : `${fmtDate(value)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: APP_TIME_ZONE })}`;
}

/** 00:00 today, India time. */
export const startOfToday = () => startOfDayIst();

/** "YYYY-MM-DD" of today, India time. */
export const todayIso = () => dayIso();

// ------------------------------------------------------------------ states

export type Tone = 'draft' | 'info' | 'success' | 'warn' | 'danger' | 'neutral';
export interface State {
  key: string;
  label: string;
  tone: Tone;
  /** Extra line explaining the state, shown under the badge or in a tooltip. */
  note?: string;
}

const TONES: Record<Tone, { bg: string; fg: string; line: string }> = {
  draft: { bg: '#F1F3F6', fg: C.muted, line: C.line },
  info: { bg: C.blueSoft, fg: C.blueDark, line: '#C9DAF8' },
  success: { bg: '#E8F5EC', fg: '#1E6B37', line: '#BFE3CB' },
  warn: { bg: C.warnBg, fg: C.warnText, line: C.warnLine },
  danger: { bg: '#FDECEC', fg: '#9B1C1C', line: '#F5C2C2' },
  neutral: { bg: '#ECEEF2', fg: '#3C424D', line: '#D6DAE1' },
};

export function StateBadge({ state, size = 'small' }: { state: State; size?: 'small' | 'medium' }) {
  const t = TONES[state.tone];
  const chip = (
    <Chip
      size={size}
      label={state.label}
      sx={{ bgcolor: t.bg, color: t.fg, border: `1px solid ${t.line}`, fontWeight: 600, height: size === 'small' ? 22 : 28 }}
    />
  );
  return state.note ? <Tooltip title={state.note}>{chip}</Tooltip> : chip;
}

export const CAMPAIGN_STATUS = [
  { id: 0, name: 'Draft' },
  { id: 1, name: 'Published' },
  { id: 2, name: 'Closed' },
];

/**
 * What a campaign is right now, from its stored status (Draft / Published / Closed) and its dates.
 * Only the stored status is ever saved; nothing here changes it.
 */
export function campaignState(r: Rec | undefined, now = new Date()): State {
  if (!r) return { key: 'draft', label: 'Draft', tone: 'draft' };
  const status = Number(r.status);
  const from = r.fromDate ? new Date(r.fromDate) : null;
  const to = r.toDate ? new Date(r.toDate) : null;
  if (status === 2) return { key: 'closed', label: 'Closed', tone: 'neutral', note: 'Closed: the leaderboard and winners are final.' };
  if (status !== 1) {
    if (from && from <= now) return { key: 'draft', label: 'Draft · start passed', tone: 'warn', note: 'The start date has passed but the campaign is still a Draft, so students do not see it. Publish it with new dates or delete it.' };
    return { key: 'draft', label: 'Draft', tone: 'draft', note: 'Not visible to students until it is published.' };
  }
  if (to && to <= now) return { key: 'ended', label: 'Ended · closing', tone: 'warn', note: 'The end date has passed. It is closed automatically and the winners are calculated.' };
  if (from && from > now) return { key: 'scheduled', label: 'Scheduled', tone: 'info', note: 'Published: becomes live on the start date.' };
  return { key: 'live', label: 'Live', tone: 'success', note: 'Published and running: students can take part.' };
}

/** Rails locked_for_edit? (without the activity check, which only the server can do) and fully_locked?. */
export function campaignLocks(r: Rec | undefined, now = new Date()) {
  if (!r?.id) return { live: false, ended: false };
  const status = Number(r.status);
  const live = status === 1 && !!r.fromDate && new Date(r.fromDate) <= now;
  const ended = status === 2 || (!!r.toDate && new Date(r.toDate) <= now);
  return { live: live && !ended, ended };
}

export function sponsorState(r: Rec | undefined, today = todayIso()): State {
  if (!r) return { key: 'inactive', label: 'Inactive', tone: 'draft' };
  const from = r.fromDateOfContract ? String(r.fromDateOfContract).slice(0, 10) : null;
  const to = r.toDateOfContract ? String(r.toDateOfContract).slice(0, 10) : null;
  if (!r.status) return { key: 'inactive', label: 'Inactive', tone: 'draft', note: 'Not shown in the app and cannot be added to new campaigns.' };
  if (to && to < today) return { key: 'expired', label: 'Contract expired', tone: 'danger', note: 'The contract has ended. The sponsor is switched to inactive automatically.' };
  if (from && from > today) return { key: 'upcoming', label: `Starts ${fmtDate(from)}`, tone: 'info', note: 'Active, but the contract has not started: not shown in the app yet.' };
  return { key: 'active', label: 'Active', tone: 'success', note: 'Active and within the contract: shown in the app placements that are switched on.' };
}

// ------------------------------------------------------------------ layout

/** A titled card, the section style of the admin forms and detail pages. */
export function Section({ title, subtitle, action, children, id }: { title: string; subtitle?: ReactNode; action?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <Card id={id} sx={{ width: '100%', mb: 2 }}>
      <CardContent sx={{ '&:last-child': { pb: 2 } }}>
        <Stack direction="row" justifyContent="space-between" alignItems="flex-start" spacing={2} sx={{ mb: 1.5 }}>
          <Box>
            <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>{title}</Typography>
            {subtitle && <Typography variant="body2" color="text.secondary">{subtitle}</Typography>}
          </Box>
          {action}
        </Stack>
        {children}
      </CardContent>
    </Card>
  );
}

/** Label / value pairs laid out in a responsive grid (one column on small screens). */
export function Facts({ items, columns = 2 }: { items: Array<[string, ReactNode]>; columns?: number }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: `repeat(${columns}, minmax(0, 1fr))` }, columnGap: 3, rowGap: 1.5 }}>
      {items.map(([label, value]) => (
        <Box key={label} sx={{ minWidth: 0 }}>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.25 }}>{label}</Typography>
          <Box sx={{ fontSize: 14, wordBreak: 'break-word' }}>{value ?? '—'}</Box>
        </Box>
      ))}
    </Box>
  );
}

/** Chips for ids with their labels; links to the record when `resource` has a page. Shows `empty` when none. */
export function ChipList({ ids, labels, resource, empty = '—', max }: { ids?: unknown[]; labels?: string[]; resource?: string; empty?: string; max?: number }) {
  const list = (ids ?? []).map((id, i) => ({ id, label: labels?.[i] ?? `#${id}` }));
  const seen = new Set<string>();
  const items = list.filter((x) => (seen.has(String(x.id)) ? false : (seen.add(String(x.id)), true)));
  if (!items.length) return <Typography variant="body2" color="text.secondary">{empty}</Typography>;
  const shown = max ? items.slice(0, max) : items;
  return (
    <Stack direction="row" flexWrap="wrap" gap={0.5}>
      {shown.map((x) =>
        resource ? (
          <Chip key={String(x.id)} size="small" label={x.label} component={Link} to={`/${resource}/${x.id}/show`} clickable onClick={(e: React.MouseEvent) => e.stopPropagation()} />
        ) : (
          <Chip key={String(x.id)} size="small" label={x.label} />
        ),
      )}
      {max && items.length > max && <Chip size="small" variant="outlined" label={`+${items.length - max}`} />}
    </Stack>
  );
}

export const Muted = ({ children }: { children: ReactNode }) => (
  <Typography component="span" variant="body2" color="text.secondary">{children}</Typography>
);

// ================================================================== shared building blocks for the Leadership pages

/** Draft / Scheduled / Live / Ended · closing / Closed for any record with a status and a date range. */
export function lifecycleState(r: Rec | undefined, from: string, to: string, notes: Partial<Record<string, string>> = {}, now = new Date()): State {
  if (!r) return { key: 'draft', label: 'Draft', tone: 'draft' };
  const status = Number(r.status);
  const start = r[from] ? new Date(r[from]) : null;
  const end = r[to] ? new Date(r[to]) : null;
  if (status === 2) return { key: 'closed', label: 'Closed', tone: 'neutral', note: notes.closed ?? 'Closed: final.' };
  if (status !== 1) {
    if (start && start <= now) return { key: 'draft', label: 'Draft · start passed', tone: 'warn', note: notes.draftLate ?? 'The start date has passed but it is still a Draft, so students do not see it. Give it new dates to publish it, or delete it.' };
    return { key: 'draft', label: 'Draft', tone: 'draft', note: notes.draft ?? 'Not visible to students until it is published.' };
  }
  if (end && end <= now) return { key: 'ended', label: 'Ended · closing', tone: 'warn', note: notes.ended ?? 'The end date has passed. It is closed automatically.' };
  if (start && start > now) return { key: 'scheduled', label: 'Scheduled', tone: 'info', note: notes.scheduled ?? 'Published: becomes live on the start date.' };
  return { key: 'live', label: 'Live', tone: 'success', note: notes.live ?? 'Published and running: students can take part.' };
}

/** Rails locked_for_edit? (without activity, which only the server knows) and fully_locked?. */
export function lifecycleLocks(r: Rec | undefined, from: string, to: string, now = new Date()) {
  if (!r?.id) return { live: false, ended: false };
  const status = Number(r.status);
  const live = status === 1 && !!r[from] && new Date(r[from]) <= now;
  const ended = status === 2 || (!!r[to] && new Date(r[to]) <= now);
  return { live: live && !ended, ended };
}

/** Quick views (chips) that set list filters; the filters they manage are replaced, others are kept. */
export function QuickViews({ views }: { views: Array<{ key: string; label: string; filter: Rec }> }) {
  const { filterValues, setFilters } = useListContext();
  const managed = [...new Set(views.flatMap((v) => Object.keys(v.filter)))];
  const rest = Object.fromEntries(Object.entries(filterValues).filter(([k]) => !managed.includes(k)));
  const current = views.find((v) => managed.every((k) => String(filterValues[k] ?? '') === String(v.filter[k] ?? '')))?.key;
  return (
    <Stack direction="row" gap={1} flexWrap="wrap" sx={{ px: 2, pt: 1.5, pb: 0.5 }}>
      {views.map((v) => (
        <Chip key={v.key} label={v.label} clickable color={current === v.key ? 'primary' : 'default'} variant={current === v.key ? 'filled' : 'outlined'} onClick={() => setFilters({ ...rest, ...v.filter }, {})} />
      ))}
    </Stack>
  );
}

/** Lifecycle quick views over status + dates (day precision; each row's badge is exact). */
export function lifecycleViews(from: string, to: string) {
  const iso = (offset: number) => dayIso(new Date(), offset);
  const blank = { status: undefined, [`${from}_gte`]: undefined, [`${from}_lte`]: undefined, [`${to}_gte`]: undefined, [`${to}_lte`]: undefined };
  return [
    { key: 'all', label: 'All', filter: { ...blank } },
    { key: 'draft', label: 'Draft', filter: { ...blank, status: 0 } },
    { key: 'scheduled', label: 'Scheduled', filter: { ...blank, status: 1, [`${from}_gte`]: iso(1) } },
    { key: 'live', label: 'Live', filter: { ...blank, status: 1, [`${from}_lte`]: iso(0), [`${to}_gte`]: iso(0) } },
    { key: 'ended', label: 'Ended · closing', filter: { ...blank, status: 1, [`${to}_lte`]: iso(-1) } },
    { key: 'closed', label: 'Closed', filter: { ...blank, status: 2 } },
  ];
}

/** Card shown when a list has no records at all. */
export function EmptyState({ title, text, createLabel, canCreate = true }: { title: string; text: string; createLabel?: string; canCreate?: boolean }) {
  return (
    <Card sx={{ mt: 2, maxWidth: 560 }}>
      <CardContent>
        <Typography variant="h6">{title}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: canCreate ? 2 : 0 }}>{text}</Typography>
        {canCreate && <CreateButton variant="contained" label={createLabel} />}
      </CardContent>
    </Card>
  );
}

/** Standard list toolbar: filters, create, export. */
export function ListToolbar({ createLabel, canCreate = true }: { createLabel?: string; canCreate?: boolean }) {
  return (
    <TopToolbar>
      <FilterButton />
      {canCreate && <CreateButton label={createLabel} />}
      <ExportButton />
    </TopToolbar>
  );
}

/** Standard header of a detail page: breadcrumb, title, badges, explanation, actions. */
export function DetailHeader({ crumb, id, title, badges, note, actions, children }: { crumb: { label: string; to: string }; id: unknown; title: ReactNode; badges?: ReactNode; note?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <Card sx={{ mb: 2 }}>
      <CardContent>
        <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={2}>
          <Box sx={{ minWidth: 0 }}>
            <Typography variant="caption" color="text.secondary">
              <MuiLink component={Link} to={crumb.to}>{crumb.label}</MuiLink> / #{String(id)}
            </Typography>
            <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap sx={{ mt: 0.5 }}>
              <Typography variant="h5" sx={{ wordBreak: 'break-word' }}>{title}</Typography>
              {badges}
            </Stack>
            {note && <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>{note}</Typography>}
          </Box>
          {actions && <Stack direction="row" spacing={1} alignItems="flex-start" flexWrap="wrap" useFlexGap>{actions}</Stack>}
        </Stack>
        {children}
      </CardContent>
    </Card>
  );
}

/** Standard form toolbar: Save + Cancel. */
export function FormButtons({ saveLabel, cancelTo }: { saveLabel: string; cancelTo: string }) {
  return (
    <Toolbar sx={{ gap: 1, maxWidth: 900, borderRadius: 2 }}>
      <SaveButton label={saveLabel} />
      <MuiButton component={Link} to={cancelTo}>Cancel</MuiButton>
    </Toolbar>
  );
}

export const FormColumn = ({ children }: { children: ReactNode }) => <Box sx={{ width: '100%', maxWidth: 900 }}>{children}</Box>;

/** Delete with a confirmation; shows why it is not possible when `blockedReason` is set. */
export function SafeDelete({ blockedReason, confirmTitle, confirmContent }: { blockedReason?: string | null; confirmTitle: string; confirmContent: string }) {
  if (blockedReason) {
    return (
      <Tooltip title={blockedReason}>
        <span><MuiButton color="error" size="small" disabled>Delete</MuiButton></span>
      </Tooltip>
    );
  }
  return <DeleteWithConfirmButton confirmTitle={confirmTitle} confirmContent={confirmContent} redirect="list" />;
}

/** Every row of a resource, loaded once; `null` while loading, `[]` on error. */
export function useAll(resource: string, filter: Rec = {}, enabled = true) {
  const [rows, setRows] = useState<Rec[] | null>(null);
  const key = JSON.stringify([resource, filter, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setRows(null);
    fetchAll(resource, filter, 5000)
      .then((r) => live && setRows(r))
      .catch(() => live && setRows([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return rows;
}

/** Count rows per value of `field`, for list columns such as "3 shadows". */
export function useCounts(resource: string, field: string) {
  const rows = useAll(resource);
  return useMemo(() => {
    const map = new Map<string, number>();
    for (const r of rows ?? []) map.set(String(r[field]), (map.get(String(r[field])) ?? 0) + 1);
    return { map, ready: rows !== null };
  }, [rows, field]);
}

/**
 * A single select whose choices depend on other fields (Country → Grade → Subject → ...). When a field
 * above it changes, a value that no longer fits is cleared, which clears the fields below it in turn.
 * Opening a saved record never clears anything.
 */
export function DependentSelect({
  source, label, deps, ready, waitText, load, hint, disabled, validate, describe,
}: {
  source: string;
  label: string;
  deps: unknown[];
  ready: boolean;
  waitText: string;
  load: () => Promise<Option[]>;
  hint?: ReactNode;
  disabled?: boolean;
  validate?: any;
  describe?: (o: Option) => string;
}) {
  const { setValue, getValues } = useFormContext();
  const record = useRecordContext<Rec>();
  const current = useWatch({ name: source });
  const [options, setOptions] = useState<Option[] | null>(null);
  const [error, setError] = useState(false);
  const prevKey = useRef<string | null>(null);
  const key = JSON.stringify([ready, deps]);
  useEffect(() => {
    const changed = prevKey.current !== null && prevKey.current !== key;
    prevKey.current = key;
    const prune = (list: Option[]) => {
      if (!changed || disabled) return;
      const v = getValues(source);
      if (v != null && v !== '' && !list.some((o) => String(o.id) === String(v))) setValue(source, null, { shouldDirty: true });
    };
    setError(false);
    if (!ready) {
      setOptions([]);
      prune([]);
      return;
    }
    let live = true;
    setOptions(null);
    load()
      .then((list) => {
        if (!live) return;
        setOptions(list);
        prune(list);
      })
      .catch(() => {
        if (!live) return;
        setOptions([]);
        setError(true);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const known = (options ?? []).some((o) => String(o.id) === String(current));
  const extra = current != null && current !== '' && !known
    ? [{ id: Number(current), name: `${record?.[`${source}Label`] ?? `#${current}`}${options && ready ? ' (does not match the selection above)' : ''}` }]
    : [];
  const choices = [...(options ?? []).map((o) => ({ id: o.id, name: describe ? describe(o) : o.name })), ...extra];
  const helper = error ? 'Could not load the choices. Reload the page to try again.' : !ready ? waitText : options === null ? 'Loading…' : options.length === 0 ? 'Nothing available for the selection above' : hint;
  return (
    <AutocompleteInput
      source={source}
      label={label}
      choices={choices}
      disabled={disabled || (!ready && (current == null || current === ''))}
      helperText={helper}
      validate={validate}
      fullWidth
    />
  );
}

// ------------------------------------------------------------------ images

export interface ImageRule {
  /** Accepted MIME types. */
  types: string[];
  maxMb: number;
  /** Expected size, checked by `validate` (the picker shows it as guidance). */
  expected?: { width: [number, number]; height: [number, number]; text: string };
}
export const IMAGE_RULE: ImageRule = { types: ['image/jpeg', 'image/jpg', 'image/png'], maxMb: 5 };

const formatBytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const typeName = (t: string) => (t.includes('svg') ? 'SVG' : t.includes('png') ? 'PNG' : t.includes('jp') ? 'JPG' : t.split('/')[1]?.toUpperCase() ?? t);

/** Validator for an expected pixel size (only for a newly picked file). */
export const imageSizeCheck = (rule: ImageRule) => async (value: unknown): Promise<string | undefined> => {
  const file = (value as Rec)?.rawFile as File | undefined;
  if (!file || !rule.expected) return undefined;
  const size = await imageSize(file);
  if (!size) return 'The image could not be read. Choose another file';
  const { width, height, text } = rule.expected;
  if (size.w < width[0] || size.w > width[1] || size.h < height[0] || size.h > height[1]) return `The image must be ${text}. This one is ${size.w} × ${size.h} px`;
  return undefined;
};

function imageSize(file: File): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      resolve(null);
      URL.revokeObjectURL(url);
    };
    img.src = url;
  });
}

/**
 * Image input with an immediate preview at the image's real size (scaled down only when wider than the
 * form, which is then said), its pixel size, type and file size, and Replace / Remove buttons.
 * Wrong types and files over the size limit are refused at once, with the reason.
 * `asData`: the picked file is held as a data: address, which the panel's security policy lets every <img> show (blob: not).
 */
export function ImagePicker({ source, label, rule = IMAGE_RULE, helperText, validate, disabled, canRemove = true, asData = false }: { source: string; label: string; rule?: ImageRule; helperText?: ReactNode; validate?: any; disabled?: boolean; canRemove?: boolean; asData?: boolean }) {
  const { field, fieldState, formState, isRequired } = useInput({ source, validate });
  const value = field.value as Rec | null | undefined;
  const src: string | undefined = value ? (value.rawFile ? value.src : value.src ?? value.url ?? undefined) : undefined;
  const file: File | undefined = value?.rawFile;
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [boxWidth, setBoxWidth] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setDims(null);
    setFailed(false);
  }, [src]);
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const obs = new ResizeObserver(() => setBoxWidth(el.clientWidth - 24));
    obs.observe(el);
    return () => obs.disconnect();
  }, []);
  useEffect(() => () => {
    if (file && src?.startsWith('blob:')) URL.revokeObjectURL(src);
  }, [file, src]);

  const pick = (f: File | undefined) => {
    setPickError(null);
    if (!f) return;
    if (!rule.types.includes(f.type)) {
      setPickError(`“${f.name}” is not a ${rule.types.map(typeName).filter((t, i, a) => a.indexOf(t) === i).join(' or ')} image.`);
      return;
    }
    if (f.size > rule.maxMb * 1024 * 1024) {
      setPickError(`“${f.name}” is ${formatBytes(f.size)}. The limit is ${rule.maxMb} MB.`);
      return;
    }
    const picked = (url: string) => {
      field.onChange({ rawFile: f, src: url, title: f.name });
      field.onBlur();
    };
    if (!asData) return picked(URL.createObjectURL(f));
    const reader = new FileReader();
    reader.onload = () => picked(String(reader.result));
    reader.onerror = () => setPickError(`“${f.name}” could not be read. Choose it again.`);
    reader.readAsDataURL(f);
  };
  const fieldError = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message ? String(fieldState.error.message) : null;
  const shownError: ReactNode = pickError ?? (fieldError ? <ValidationError error={fieldError} /> : null);
  const scaled = !!dims && boxWidth > 0 && dims.w > boxWidth;
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{label}{isRequired ? ' *' : ''}</Typography>
      <Box
        ref={boxRef}
        sx={{
          border: 1, borderColor: shownError ? 'error.main' : 'divider', borderRadius: 2, p: 1.5,
          // A checkerboard shows transparent areas and the image's real edges.
          backgroundImage: src && !failed ? 'linear-gradient(45deg,#eef0f3 25%,transparent 25%),linear-gradient(-45deg,#eef0f3 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#eef0f3 75%),linear-gradient(-45deg,transparent 75%,#eef0f3 75%)' : undefined,
          backgroundSize: '16px 16px', backgroundPosition: '0 0,0 8px,8px -8px,-8px 0',
        }}
      >
        {src && !failed ? (
          <img
            src={src}
            alt={`${label} preview`}
            onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
            onError={() => setFailed(true)}
            style={{ display: 'block', width: dims ? Math.min(dims.w, boxWidth || dims.w) : undefined, maxWidth: '100%', height: 'auto', outline: '1px dashed #9AA3AF' }}
          />
        ) : value && failed ? (
          <Typography variant="body2" color={file ? 'error' : 'text.secondary'}>
            {file ? 'This file could not be shown as an image. Choose another file.' : `The current image (${value.filename ?? value.title ?? 'file'}) cannot be previewed here.`}
          </Typography>
        ) : value && !src ? (
          <Typography variant="body2" color="text.secondary">Current file: {value.filename ?? value.title ?? 'attached'} (no preview available)</Typography>
        ) : (
          <Typography variant="body2" color="text.secondary">No image chosen.</Typography>
        )}
      </Box>
      {src && !failed && dims && (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
          {dims.w} × {dims.h} px{file ? ` · ${typeName(file.type)} · ${formatBytes(file.size)}` : ''} · {scaled ? `scaled down to fit here (actual width ${dims.w} px)` : 'shown at actual size'}
          {file ? ` · ${file.name}` : ' · current image'}
        </Typography>
      )}
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <MuiButton size="small" variant="outlined" disabled={disabled} onClick={() => inputRef.current?.click()}>{value ? 'Replace image' : 'Choose image'}</MuiButton>
        {value && canRemove && <MuiButton size="small" color="error" disabled={disabled} onClick={() => { setPickError(null); field.onChange(null); field.onBlur(); }}>Remove</MuiButton>}
      </Stack>
      <input
        ref={inputRef}
        type="file"
        hidden
        accept={rule.types.join(',')}
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <Typography variant="caption" color={shownError ? 'error' : 'text.secondary'} sx={{ display: 'block', mt: 0.5 }}>
        {shownError ?? helperText ?? `${rule.types.map(typeName).filter((t, i, a) => a.indexOf(t) === i).join(' or ')}, up to ${rule.maxMb} MB${rule.expected ? `, ${rule.expected.text}` : ''}.`}
      </Typography>
    </Box>
  );
}

/** Image shown on a detail page with its pixel size. */
export function ImageView({ value, maxWidth = 320 }: { value?: Rec | null; maxWidth?: number }) {
  const [dims, setDims] = useState<{ w: number; h: number } | null>(null);
  const [failed, setFailed] = useState(false);
  if (!value) return <Muted>None</Muted>;
  if (!value.url || failed) return <Muted>{value.filename ?? 'Attached'} (no preview available)</Muted>;
  return (
    <Box>
      <img src={value.url} alt="" onLoad={(e) => setDims({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} onError={() => setFailed(true)} style={{ display: 'block', maxWidth, height: 'auto', border: '1px solid #E3E6EB', borderRadius: 4 }} />
      {dims && <Typography variant="caption" color="text.secondary">{dims.w} × {dims.h} px</Typography>}
    </Box>
  );
}

/** Small thumbnail for list rows. */
export function Thumb({ value }: { value?: Rec | null }) {
  const [failed, setFailed] = useState(false);
  if (!value?.url || failed) return <Box sx={{ width: 44, height: 44, borderRadius: 1, bgcolor: '#F1F3F6' }} />;
  return <img src={value.url} alt="" onError={() => setFailed(true)} style={{ width: 44, height: 44, objectFit: 'contain', borderRadius: 4, border: '1px solid #E3E6EB', background: '#fff' }} />;
}

// ------------------------------------------------------------------ rich text (HTML written in the old Quill editor)

const safeHtml = (html: unknown) => String(html ?? '').replace(/<script[\s\S]*?<\/script>/gi, '').replace(/\son\w+="[^"]*"/gi, '').replace(/\son\w+='[^']*'/gi, '');
export const plainText = (html: unknown) => String(html ?? '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

export function HtmlView({ html }: { html?: unknown }) {
  if (!html) return <Muted>None</Muted>;
  return <Box sx={{ ...QUILL_CSS, wordBreak: 'break-word' }} dangerouslySetInnerHTML={{ __html: safeHtml(html) }} />;
}

/** HTML text area (as in the rest of the admin) with a live preview of how it renders. */
// ------------------------------------------------------------------ rich text editor

/** Quill's classes, which the stored content and the app use for alignment. */
export const QUILL_CSS = {
  '& .ql-align-center': { textAlign: 'center' },
  '& .ql-align-right': { textAlign: 'right' },
  '& .ql-align-justify': { textAlign: 'justify' },
  '& p': { my: 0 },
  '& ul, & ol': { my: 0.5, pl: 3 },
  '& a': { color: 'primary.main' },
};

const ALIGNS = ['left', 'center', 'right', 'justify'] as const;
type Align = (typeof ALIGNS)[number];
const BLOCKS = 'p,li,h1,h2,h3,div';

/**
 * Turns what the browser's editing produces into the HTML the old Quill editor wrote (and the app reads):
 * <p> paragraphs, <strong>/<em>/<u>/<s>, alignment as ql-align-* classes, <p><br></p> for empty lines.
 */
function normalizeHtml(root: HTMLElement): string {
  const doc = root.ownerDocument;
  const rename = (el: Element, tag: string) => {
    const next = doc.createElement(tag);
    for (const a of Array.from(el.attributes)) next.setAttribute(a.name, a.value);
    while (el.firstChild) next.appendChild(el.firstChild);
    el.replaceWith(next);
    return next;
  };
  const copy = root.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('b').forEach((el) => rename(el, 'strong'));
  copy.querySelectorAll('i').forEach((el) => rename(el, 'em'));
  copy.querySelectorAll('strike, del').forEach((el) => rename(el, 's'));
  // Wrappers that hold blocks are unwrapped (deepest first); the others become paragraphs.
  const unwrap = (el: Element) => {
    while (el.firstChild) el.parentNode!.insertBefore(el.firstChild, el);
    el.remove();
  };
  for (const el of Array.from(copy.querySelectorAll('div, p')).reverse()) {
    if (el.querySelector('p, div, ul, ol, h1, h2, h3, blockquote, pre')) {
      const align = Array.from(el.classList).find((c) => c.startsWith('ql-align-'));
      if (align) el.querySelectorAll('p, li').forEach((b) => { if (!Array.from(b.classList).some((c) => c.startsWith('ql-align-'))) b.classList.add(align); });
      unwrap(el);
    } else if (el.tagName === 'DIV') {
      rename(el, 'p');
    }
  }
  copy.querySelectorAll<HTMLElement>('*').forEach((el) => {
    // Browser alignment (style or align="") becomes Quill's class.
    const align = (el.style?.textAlign || el.getAttribute('align') || '').toLowerCase();
    el.removeAttribute('align');
    if (el.style?.textAlign) el.style.removeProperty('text-align');
    if (align && align !== 'left' && align !== 'start') el.classList.add(`ql-align-${align}`);
    if (el.getAttribute('style') === '') el.removeAttribute('style');
    if (el.getAttribute('class') === '') el.removeAttribute('class');
    for (const a of Array.from(el.attributes)) if (/^on/i.test(a.name)) el.removeAttribute(a.name);
  });
  copy.querySelectorAll('script, style').forEach((el) => el.remove());
  // A list the browser put inside a paragraph is moved out of it (Quill keeps lists at the top level);
  // the paragraph's alignment goes onto the list items.
  copy.querySelectorAll('p').forEach((p) => {
    const lists = Array.from(p.children).filter((c) => c.tagName === 'UL' || c.tagName === 'OL');
    if (!lists.length) return;
    const align = Array.from(p.classList).find((c) => c.startsWith('ql-align-'));
    if (align) lists.forEach((l) => l.querySelectorAll('li').forEach((li) => li.classList.add(align)));
    const parent = p.parentNode!;
    let run: HTMLElement | null = null;
    for (const child of Array.from(p.childNodes)) {
      if (child.nodeType === Node.ELEMENT_NODE && /^(UL|OL)$/.test((child as Element).tagName)) {
        parent.insertBefore(child, p);
        run = null;
      } else if (child.nodeType === Node.ELEMENT_NODE && (child as Element).tagName === 'BR' && !run) {
        child.remove();
      } else {
        if (!run) {
          run = doc.createElement('p');
          if (align) run.classList.add(align);
          parent.insertBefore(run, p);
        }
        run.appendChild(child);
      }
    }
    p.remove();
  });
  // Loose text at the top level goes into a paragraph.
  for (const node of Array.from(copy.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE ? node.textContent?.trim() : node.nodeType === Node.ELEMENT_NODE && !/^(P|UL|OL|H1|H2|H3|BLOCKQUOTE|PRE)$/.test((node as Element).tagName)) {
      const p = doc.createElement('p');
      node.replaceWith(p);
      p.appendChild(node);
    } else if (node.nodeType === Node.TEXT_NODE) {
      node.remove();
    }
  }
  copy.querySelectorAll('p').forEach((p) => {
    if (!p.textContent && !p.querySelector('br,img')) p.innerHTML = '<br>';
  });
  const html = copy.innerHTML;
  return plainText(html) ? html : '';
}

/** Rich text input with a small toolbar (the old admin's set): bold, italic, underline, strike, lists, alignment, link, clear. */
export function RichTextInput({ source, label, max, disabled, helperText }: { source: string; label: string; max: number; disabled?: boolean; helperText?: string }) {
  const { field, fieldState, formState } = useInput({
    source,
    validate: [
      (v: unknown) => (plainText(v) ? undefined : 'Required'),
      (v: unknown) => (String(v ?? '').length > max ? `At most ${max} characters (formatting included)` : undefined),
    ],
  });
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  /** Set by real edits only, so opening and leaving the editor never rewrites stored content. */
  const edited = useRef(false);
  const [active, setActive] = useState<Record<string, boolean>>({});
  const [align, setAlign] = useState<Align>('left');

  // Load the value into the editor when it changes from outside (opening a record), not while typing.
  useEffect(() => {
    const el = ref.current;
    const value = String(field.value ?? '');
    if (el && value !== last.current) {
      el.innerHTML = safeHtml(value) || '<p><br></p>';
      last.current = value;
      edited.current = false;
    }
  }, [field.value]);

  const emit = () => {
    const el = ref.current;
    if (!el) return;
    edited.current = true;
    const html = normalizeHtml(el);
    last.current = html;
    field.onChange(html);
  };

  const refreshState = () => {
    const state: Record<string, boolean> = {};
    for (const c of ['bold', 'italic', 'underline', 'strikeThrough', 'insertOrderedList', 'insertUnorderedList']) {
      try {
        state[c] = document.queryCommandState(c);
      } catch {
        state[c] = false;
      }
    }
    setActive(state);
    const block = currentBlocks()[0];
    setAlign((ALIGNS.find((a) => block?.classList.contains(`ql-align-${a}`)) as Align) ?? 'left');
  };

  useEffect(() => {
    const onSel = () => {
      const sel = document.getSelection();
      if (sel && ref.current && sel.anchorNode && ref.current.contains(sel.anchorNode)) refreshState();
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The paragraphs / list items the selection touches. */
  const currentBlocks = (): HTMLElement[] => {
    const el = ref.current;
    const sel = document.getSelection();
    if (!el || !sel || !sel.rangeCount) return [];
    const range = sel.getRangeAt(0);
    const blockOf = (n: Node | null): HTMLElement | null => {
      let cur: Node | null = n;
      while (cur && cur !== el) {
        if (cur.nodeType === Node.ELEMENT_NODE && (cur as Element).matches(BLOCKS)) return cur as HTMLElement;
        cur = cur.parentNode;
      }
      return null;
    };
    const all = Array.from(el.querySelectorAll<HTMLElement>(BLOCKS)).filter((b) => !b.querySelector(BLOCKS));
    const picked = all.filter((b) => range.intersectsNode(b));
    const start = blockOf(range.startContainer);
    return picked.length ? picked : start ? [start] : [];
  };

  const run = (command: string, value?: string) => {
    if (disabled) return;
    ref.current?.focus();
    document.execCommand('styleWithCSS', false, 'false');
    document.execCommand('defaultParagraphSeparator', false, 'p');
    document.execCommand(command, false, value);
    emit();
    refreshState();
  };

  const setBlockAlign = (a: Align) => {
    if (disabled) return;
    ref.current?.focus();
    let blocks = currentBlocks();
    if (!blocks.length) {
      // Plain text without a paragraph yet: wrap it first.
      document.execCommand('formatBlock', false, 'p');
      blocks = currentBlocks();
    }
    for (const b of blocks) {
      ALIGNS.forEach((x) => b.classList.remove(`ql-align-${x}`));
      b.style.removeProperty('text-align');
      if (a !== 'left') b.classList.add(`ql-align-${a}`);
    }
    emit();
    refreshState();
  };

  const link = () => {
    const url = window.prompt('Link address (https://…)', 'https://');
    if (!url) return;
    if (!/^(https?:|mailto:)/i.test(url)) return;
    run('createLink', url);
  };

  const error = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message ? String(fieldState.error.message) : null;
  const btn = (key: string, title: string, icon: ReactNode, onClick: () => void, on?: boolean) => (
    <Tooltip key={key} title={title}>
      <span>
        <IconButton
          size="small"
          aria-label={title}
          aria-pressed={!!on}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClick}
          sx={{ borderRadius: 1, ...(on ? { bgcolor: 'action.selected' } : {}) }}
        >
          {icon}
        </IconButton>
      </span>
    </Tooltip>
  );
  const length = String(field.value ?? '').length;
  const sep = <Box sx={{ width: '1px', alignSelf: 'stretch', bgcolor: 'divider', mx: 0.5 }} />;
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{label} *</Typography>
      <Box sx={{ border: 1, borderColor: error ? 'error.main' : 'divider', borderRadius: 2, overflow: 'hidden', bgcolor: disabled ? 'action.hover' : '#fff', '&:focus-within': { borderColor: error ? 'error.main' : 'primary.main' } }}>
        <Stack direction="row" flexWrap="wrap" alignItems="center" sx={{ px: 0.5, py: 0.25, borderBottom: 1, borderColor: 'divider', bgcolor: '#FAFBFC' }}>
          {btn('b', 'Bold', <FormatBoldIcon fontSize="small" />, () => run('bold'), active.bold)}
          {btn('i', 'Italic', <FormatItalicIcon fontSize="small" />, () => run('italic'), active.italic)}
          {btn('u', 'Underline', <FormatUnderlinedIcon fontSize="small" />, () => run('underline'), active.underline)}
          {btn('s', 'Strikethrough', <StrikethroughSIcon fontSize="small" />, () => run('strikeThrough'), active.strikeThrough)}
          {sep}
          {btn('ol', 'Numbered list', <FormatListNumberedIcon fontSize="small" />, () => run('insertOrderedList'), active.insertOrderedList)}
          {btn('ul', 'Bulleted list', <FormatListBulletedIcon fontSize="small" />, () => run('insertUnorderedList'), active.insertUnorderedList)}
          {sep}
          {btn('al', 'Align left', <FormatAlignLeftIcon fontSize="small" />, () => setBlockAlign('left'), align === 'left')}
          {btn('ac', 'Align centre', <FormatAlignCenterIcon fontSize="small" />, () => setBlockAlign('center'), align === 'center')}
          {btn('ar', 'Align right', <FormatAlignRightIcon fontSize="small" />, () => setBlockAlign('right'), align === 'right')}
          {btn('aj', 'Justify', <FormatAlignJustifyIcon fontSize="small" />, () => setBlockAlign('justify'), align === 'justify')}
          {sep}
          {btn('ln', 'Add link (select text first)', <InsertLinkIcon fontSize="small" />, link)}
          {btn('cl', 'Clear formatting', <FormatClearIcon fontSize="small" />, () => { run('removeFormat'); run('unlink'); })}
        </Stack>
        <Box
          ref={ref}
          role="textbox"
          aria-label={label}
          aria-multiline
          contentEditable={!disabled}
          suppressContentEditableWarning
          onInput={emit}
          onBlur={() => { if (edited.current) emit(); field.onBlur(); }}
          onKeyUp={refreshState}
          onMouseUp={refreshState}
          onPaste={(e: React.ClipboardEvent) => {
            // Paste as plain text so outside styles do not come in; format it with the toolbar.
            e.preventDefault();
            document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
          }}
          sx={{ minHeight: 160, maxHeight: 420, overflowY: 'auto', p: 1.5, outline: 'none', fontSize: 14, lineHeight: 1.6, wordBreak: 'break-word', ...QUILL_CSS }}
        />
      </Box>
      <Typography variant="caption" color={error ? 'error' : 'text.secondary'} sx={{ display: 'block', mt: 0.5 }}>
        {error ? <ValidationError error={error} /> : `${helperText ? `${helperText} ` : ''}${length}/${max} characters, formatting included.`}
      </Typography>
    </Box>
  );
}
