import { Box, Button as MuiButton, Card, CardContent, Chip, Link as MuiLink, Stack, Tooltip, Typography } from '@mui/material';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import {
  AutocompleteInput, CreateButton, DeleteWithConfirmButton, ExportButton, FilterButton, SaveButton, TextInput, Toolbar, TopToolbar,
  ValidationError, maxLength, required, useInput, useListContext, useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { dataProvider } from '../../dataProvider';
import { C } from '../../theme';

export type Rec = Record<string, any>;
export type Option = { id: number; name: string; [key: string]: any };

// ------------------------------------------------------------------ data

/** Every row of a list (up to `max`), page by page; the API returns at most 200 per page. */
export async function fetchAll(resource: string, filter: Rec = {}, max = 2000, sort: { field: string; order: 'ASC' | 'DESC' } = { field: 'id', order: 'ASC' }): Promise<Rec[]> {
  const out: Rec[] = [];
  for (let page = 1; out.length < max; page++) {
    const { data, total } = await dataProvider.getList(resource, { pagination: { page, perPage: 200 }, sort, filter });
    out.push(...data);
    if (!data.length || out.length >= (total ?? 0)) break;
  }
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

export const TIME_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;

export function fmtDate(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value).length === 10 ? `${value}T00:00:00` : String(value));
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fmtDateTime(value: unknown): string {
  if (!value) return '—';
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? '—' : `${fmtDate(value)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

/** "YYYY-MM-DD" of today in the browser's time zone. */
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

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
  const iso = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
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
const typeName = (t: string) => (t.includes('png') ? 'PNG' : t.includes('jp') ? 'JPG' : t.split('/')[1]?.toUpperCase() ?? t);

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
 */
export function ImagePicker({ source, label, rule = IMAGE_RULE, helperText, validate, disabled }: { source: string; label: string; rule?: ImageRule; helperText?: ReactNode; validate?: any; disabled?: boolean }) {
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
    field.onChange({ rawFile: f, src: URL.createObjectURL(f), title: f.name });
    field.onBlur();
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
        {value && <MuiButton size="small" color="error" disabled={disabled} onClick={() => { setPickError(null); field.onChange(null); field.onBlur(); }}>Remove</MuiButton>}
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
  return <Box sx={{ '& p': { my: 0.5 }, '& ul,& ol': { my: 0.5, pl: 3 }, wordBreak: 'break-word' }} dangerouslySetInnerHTML={{ __html: safeHtml(html) }} />;
}

/** HTML text area (as in the rest of the admin) with a live preview of how it renders. */
export function HtmlInput({ source, label, max, disabled, helperText }: { source: string; label: string; max: number; disabled?: boolean; helperText?: string }) {
  const value = useWatch({ name: source });
  const length = String(value ?? '').length;
  return (
    <Box>
      <TextInput
        source={source}
        label={label}
        multiline
        minRows={5}
        disabled={disabled}
        validate={[required(), maxLength(max, `At most ${max} characters (HTML included)`)]}
        helperText={`${helperText ? `${helperText} ` : ''}${length}/${max} characters, HTML tags included.`}
        fullWidth
      />
      <Typography variant="caption" color="text.secondary">Preview</Typography>
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 1.5, mb: 2, minHeight: 48, bgcolor: '#FAFBFC' }}>
        {plainText(value) ? <HtmlView html={value} /> : <Muted>Nothing to preview yet</Muted>}
      </Box>
    </Box>
  );
}
