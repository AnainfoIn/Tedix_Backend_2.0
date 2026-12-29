import DownloadIcon from '@mui/icons-material/GetApp';
import { Box, Button as MuiButton, Chip, LinearProgress, Link as MuiLink, Rating as MuiRating, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { ReactElement, ReactNode, useEffect, useState } from 'react';
import {
  AutocompleteInput, Button, Confirm, Datagrid, DateInput, downloadCSV, FilterButton, FunctionField, List, ReferenceInput, SearchInput, SelectInput, Show, TopToolbar,
  useCanAccess, useListContext, useNotify, useRecordContext, useRefresh, useResourceContext, useUpdate,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { apiFetch } from '../../api';
import { DetailHeader, EmptyState, Facts, Muted, Rec, SafeDelete, Section, fetchAll, fmtDateTime } from '../leadership/shared';
import { FLOW_CHOICES, REPORT_STATUSES, REPORT_TARGET_CHOICES } from '../../../../api/src/admin/records/defs/support';
import { EXERCISE_REASONS, SUMMARY_REASONS } from '../../../../api/src/app-api/shares-and-feedback/student-feedback.rules';

/**
 * Student Feedback: what students send from the app, newest first: problem reports, free-text feedback, ratings and shares,
 * from all six flows. The same layout for all four: who, which flow and activity, what, when. What a student sent is never
 * edited here: reports have a status, reports and feedback can be deleted, ratings and
 * shares are read-only, except that the public image of a share can be removed.
 */

type Kind = 'report_problems' | 'feedback' | 'ratings' | 'share_records';
const KIND: Record<Kind, { title: string; one: string; student: string; text?: string; intro: string; empty: string }> = {
  report_problems: { title: 'Reports', one: 'Report', student: 'userId', text: 'problem', intro: 'Problems students reported about an exercise or a summary.', empty: 'No reports yet.' },
  feedback: { title: 'Feedback', one: 'Feedback', student: 'accountId', text: 'opinionMatter', intro: 'What students wrote on the result screen of an activity.', empty: 'No feedback yet.' },
  ratings: { title: 'Ratings', one: 'Rating', student: 'accountId', intro: 'The stars students gave an activity when they finished it. "No stars" comes from the previous app.', empty: 'No ratings yet.' },
  share_records: { title: 'Shares', one: 'Share', student: 'accountId', intro: 'Exercises and results students shared, and the XP they got for it.', empty: 'No shares yet.' },
};
const nameOf = (choices: { id: string | number; name: string }[], id: unknown) => choices.find((c) => String(c.id) === String(id))?.name ?? null;

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
/** The email; guests and deleted accounts have a technical address, shown in words. */
const studentName = (r: Rec, field: string): string => {
  const email = String(r[`${field}Label`] ?? '');
  if (email.endsWith('@guest.invalid')) return `Guest #${r[field]}`;
  if (email.endsWith('@deleted.invalid')) return `Deleted account #${r[field]}`;
  return email || (r[field] ? `Student #${r[field]}` : 'Unknown student');
};
const studentLink = (r: Rec, field: string) =>
  r[field] ? <MuiLink component={Link} to={`/app_users/${r[field]}/show`} onClick={stop}>{studentName(r, field)}</MuiLink> : <Muted>{studentName(r, field)}</Muted>;

/** The page of a flow's activity. */
const ACTIVITY_PAGE: Record<string, string> = {
  lesson: 'lessons', puzzle_mix: 'units', training_arena: 'units', weekly_challenge: 'weekly_challenges', periodic_arena: 'campaigns', special_arena: 'campaigns',
};

/** The activity (lesson, unit, weekly challenge, campaign), then the exercise or summary; the previous app's rows: lesson and micro lesson. */
function Where({ r }: { r: Rec }) {
  const page = ACTIVITY_PAGE[r.flow];
  const place = page && r.activityId
    ? { to: `/${page}/${r.activityId}/show`, label: r.activity || `#${r.activityId}` }
    : r.lessonId ? { to: `/lessons/${r.lessonId}/show`, label: r.lessonIdLabel ?? `Lesson #${r.lessonId}` } : null;
  const inside = r.exerciseId
    ? { to: r.microLessonId ? `/micro_lessons/${r.microLessonId}/show?tab=ex&item=exercise-${r.exerciseId}` : `/exercises/${r.exerciseId}/show`, label: `Exercise: ${r.exerciseIdLabel ?? `#${r.exerciseId} (deleted)`}` }
    : r.microLessonId ? { to: `/micro_lessons/${r.microLessonId}/show`, label: `${r.target ? 'Summary: ' : ''}${r.microLessonIdLabel ?? `Micro lesson #${r.microLessonId}`}` } : null;
  if (!place && !inside) return r.activity ? <Typography variant="body2">{r.activity}</Typography> : <Muted>—</Muted>;
  return (
    <Box>
      {place && <MuiLink component={Link} to={place.to} variant="body2" onClick={stop}>{place.label}</MuiLink>}
      {(inside || r.target === 'lesson_summary') && (
        <Typography variant="caption" color="text.secondary" component="div">
          › {inside ? <MuiLink component={Link} to={inside.to} color="inherit" onClick={stop}>{inside.label}</MuiLink> : 'Lesson summary'}
        </Typography>
      )}
    </Box>
  );
}

const Flow = ({ r }: { r: Rec }) => {
  const name = nameOf(FLOW_CHOICES, r.flow);
  return name ? <Chip size="small" variant="outlined" label={name} /> : <Muted>—</Muted>;
};

const Stars = ({ value }: { value: unknown }) => {
  const n = Number(value ?? 0);
  return n > 0 ? (
    <Stack direction="row" spacing={0.5} alignItems="center"><MuiRating value={n} max={5} readOnly size="small" /><Typography variant="caption">{n}/5</Typography></Stack>
  ) : <Chip size="small" variant="outlined" label="No stars" />;
};

const STATUS_COLOR: Record<string, 'warning' | 'info' | 'success'> = { new: 'warning', in_progress: 'info', resolved: 'success' };
const Status = ({ value }: { value: unknown }) =>
  value ? <Chip size="small" color={STATUS_COLOR[String(value)]} label={nameOf(REPORT_STATUSES, value) ?? String(value)} /> : <Muted>—</Muted>;

const shared = (r: Rec) => (r.shareRecordType === 0 ? 'Exercise' : r.shareRecordType === 1 ? 'Result' : null);
/** The public address of a share's image, which this server also answers. */
const imageUrl = (r: Rec) => `/api/v1/s/${r.imageCode}.jpg`;
const Thumbnail = ({ r }: { r: Rec }) =>
  r.imageCode ? <Box component="img" src={imageUrl(r)} alt="Shared image" loading="lazy" sx={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 1, border: 1, borderColor: 'divider', display: 'block' }} /> : <Muted>—</Muted>;

/** The image behind the public link of a share: seen here, opened, or removed when it should not be public. */
function SharedImage({ r }: { r: Rec }) {
  const { canAccess } = useCanAccess({ resource: 'share_records', action: 'edit' });
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const notify = useNotify();
  const refresh = useRefresh();
  if (!r.imageCode) return <Muted>No public image. The student shared it straight from the phone, or the image was removed.</Muted>;
  const remove = async () => {
    setBusy(true);
    try {
      const { data } = await apiFetch<{ data: { fileDeleted: boolean } }>(`/share_records/${r.id}/image`, { method: 'DELETE' });
      if (data.fileDeleted) notify('Image removed. Its link no longer works.', { type: 'success' });
      else notify('The link no longer works, but the storage has not deleted the file yet. The server will keep trying.', { type: 'warning' });
      refresh();
    } catch (e) {
      notify((e as Error).message || 'The image was not removed', { type: 'error' });
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  return (
    <Stack spacing={1.5} alignItems="flex-start">
      <Box component="img" src={imageUrl(r)} alt="Shared image" sx={{ maxWidth: '100%', maxHeight: 420, borderRadius: 1, border: 1, borderColor: 'divider' }} />
      <Stack direction="row" spacing={1}>
        <MuiButton size="small" variant="outlined" href={`/api/v1/s/${r.imageCode}`} target="_blank" rel="noopener">Open public page</MuiButton>
        {canAccess && <MuiButton size="small" color="error" disabled={busy} onClick={() => setAsking(true)}>Remove image</MuiButton>}
      </Stack>
      <Confirm
        isOpen={asking} loading={busy} title="Remove this image?" confirm="Remove" confirmColor="warning"
        content="It is deleted for good and its link stops working everywhere it was posted. Social platforms may keep their own copy of the preview for a while. The share and its XP stay."
        onConfirm={() => void remove()} onClose={() => setAsking(false)}
      />
    </Stack>
  );
}

/** The Reason filter: a report's text holds the reason as written here. */
const REASONS = [...new Set<string>([...Object.values(EXERCISE_REASONS), ...Object.values(SUMMARY_REASONS)])].map((name) => ({ id: name === 'Other' ? 'Other: ' : name, name }));

function filtersFor(kind: Kind) {
  const f: ReactElement[] = [];
  if (KIND[kind].text) f.push(<SearchInput key="q" source="q" alwaysOn placeholder="Search the text" />);
  if (kind === 'report_problems') f.push(<SelectInput key="status" source="status" alwaysOn choices={REPORT_STATUSES} />);
  if (kind === 'ratings') {
    f.push(<SelectInput key="rate" source="rate" label="Stars" alwaysOn choices={[5, 4, 3, 2, 1, 0].map((n) => ({ id: n, name: n ? `${n} star${n === 1 ? '' : 's'}` : 'No stars' }))} />);
  }
  if (kind === 'share_records') f.push(<SelectInput key="type" source="shareRecordType" label="Shared" alwaysOn choices={[{ id: 0, name: 'Exercise' }, { id: 1, name: 'Result' }]} />);
  f.push(<SelectInput key="flow" source="flow" alwaysOn choices={FLOW_CHOICES} />);
  if (kind === 'report_problems') {
    f.push(
      <SelectInput key="reason" source="problem" label="Reason" choices={REASONS} sx={{ minWidth: 240 }} />,
      <SelectInput key="target" source="target" label="About" choices={REPORT_TARGET_CHOICES} />,
    );
  }
  f.push(
    <ReferenceInput key="student" source={KIND[kind].student} reference="app_users" perPage={25}>
      <AutocompleteInput label="Student" optionText="email" filterToQuery={(q: string) => ({ q })} sx={{ minWidth: 240 }} />
    </ReferenceInput>,
    <ReferenceInput key="lesson" source="lessonId" reference="lessons" perPage={25}>
      <AutocompleteInput label="Lesson" optionText="name" filterToQuery={(q: string) => ({ q })} sx={{ minWidth: 240 }} />
    </ReferenceInput>,
    <DateInput key="from" source="createdAt_gte" label="From" />,
    <DateInput key="to" source="createdAt_lte" label="To" />,
  );
  return f;
}

interface Summary { total: number; rated: number; average: number | null; stars: { stars: number; count: number }[] }

/** Ratings: the average and the number per star of the filtered list (all pages; the Stars filter itself is left out). */
function RatingSummary() {
  const { filterValues } = useListContext();
  const [s, setS] = useState<Summary | null>(null);
  const query = new URLSearchParams(
    Object.entries(filterValues ?? {}).filter(([k, v]) => k !== 'rate' && v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]),
  ).toString();
  useEffect(() => {
    let live = true;
    apiFetch<{ data: Summary }>(`/ratings_summary?${query}`).then((r) => live && setS(r.data)).catch(() => live && setS(null));
    return () => { live = false; };
  }, [query]);
  if (!s?.total) return null;
  return (
    <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} alignItems={{ md: 'center' }} sx={{ p: 2, borderBottom: 1, borderColor: 'divider' }}>
      <Box sx={{ minWidth: 200 }}>
        <Typography variant="h4">{s.average?.toFixed(1) ?? '—'}</Typography>
        <MuiRating value={s.average ?? 0} precision={0.1} readOnly size="small" />
        <Typography variant="caption" color="text.secondary" component="div">
          average of {s.rated.toLocaleString()} rating{s.rated === 1 ? '' : 's'}{s.total > s.rated ? ` · ${(s.total - s.rated).toLocaleString()} without stars` : ''}
        </Typography>
      </Box>
      <Stack spacing={0.5} sx={{ flex: 1, maxWidth: 420 }}>
        {[...s.stars].reverse().map(({ stars, count }) => (
          <Stack key={stars} direction="row" spacing={1} alignItems="center">
            <Typography variant="caption" sx={{ width: 14 }}>{stars}</Typography>
            <LinearProgress variant="determinate" value={s.rated ? (count / s.rated) * 100 : 0} sx={{ flex: 1, height: 8, borderRadius: 4 }} />
            <Typography variant="caption" sx={{ width: 32, textAlign: 'right' }}>{count}</Typography>
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}

/** One CSV cell; a text starting like a formula is kept a text in Excel and Sheets (students wrote it). */
const cell = (v: unknown) => {
  const s = String(v ?? '');
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};
const EXPORT_MAX = 20_000;

/** Every record of the filtered list (the list API gives at most 200 at a time), with names instead of ids. */
function ExportAll({ kind }: { kind: Kind }) {
  const { filterValues, sort, total } = useListContext();
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const k = KIND[kind];
  const run = async () => {
    setBusy(true);
    try {
      const rows = await fetchAll(kind, filterValues, EXPORT_MAX, sort);
      const what: [string, (r: Rec) => unknown][] =
        kind === 'ratings' ? [['Stars', (r) => r.rate]]
          : kind === 'share_records' ? [['Shared', shared], ['XP given', (r) => r.xp ?? 0]]
            : [[kind === 'feedback' ? 'Feedback' : 'Reasons', (r) => r[k.text!]]];
      const columns: [string, (r: Rec) => unknown][] = [
        ['ID', (r) => r.id], ['Received', (r) => fmtDateTime(r.createdAt)], ['Student', (r) => studentName(r, k.student)],
        ['Flow', (r) => nameOf(FLOW_CHOICES, r.flow)], ['Activity', (r) => r.activity ?? r.lessonIdLabel],
        ...(kind === 'report_problems' ? [['About', (r: Rec) => nameOf(REPORT_TARGET_CHOICES, r.target)] as [string, (r: Rec) => unknown]] : []),
        ...(kind === 'report_problems' || kind === 'share_records' ? [['Exercise', (r: Rec) => r.exerciseIdLabel ?? r.exerciseId] as [string, (r: Rec) => unknown]] : []),
        ['Micro lesson', (r) => r.microLessonIdLabel], ...what,
        ...(kind === 'report_problems' ? [['Status', (r: Rec) => nameOf(REPORT_STATUSES, r.status)] as [string, (r: Rec) => unknown]] : []),
      ];
      downloadCSV(`\uFEFF${[columns.map(([h]) => cell(h)), ...rows.map((r) => columns.map(([, get]) => cell(get(r))))].map((l) => l.join(',')).join('\r\n')}`, `student-${k.title.toLowerCase()}`);
      if ((total ?? 0) > rows.length) notify(`Only the first ${rows.length.toLocaleString()} records were exported. Use the filters to export the rest.`, { type: 'warning' });
    } catch (e) {
      notify((e as Error).message || 'The export failed', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return <Button label="Export" onClick={run} disabled={busy || !total}><DownloadIcon /></Button>;
}

function InboxList({ kind }: { kind: Kind }) {
  const k = KIND[kind];
  return (
    <List
      resource={kind}
      filters={filtersFor(kind)}
      filterDefaultValues={kind === 'report_problems' ? { status: 'new' } : undefined}
      actions={<TopToolbar><FilterButton /><ExportAll kind={kind} /></TopToolbar>}
      sort={{ field: 'createdAt', order: 'DESC' }}
      perPage={25}
      title={k.title}
      empty={<EmptyState title={k.empty} text={k.intro} canCreate={false} />}
    >
      <>
        {kind === 'ratings' && <RatingSummary />}
        <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1 } }}>
          <FunctionField label="Received" sortBy="createdAt" render={(r: Rec) => (
            <Box sx={{ whiteSpace: 'nowrap' }}>
              <Typography variant="body2">{fmtDateTime(r.createdAt)}</Typography>
              {kind === 'report_problems' && r.flow !== 'previous_app' && fmtDateTime(r.updatedAt) !== fmtDateTime(r.createdAt) && <Typography variant="caption" color="text.secondary">Updated {fmtDateTime(r.updatedAt)}</Typography>}
            </Box>
          )} />
          <FunctionField label="Student" sortable={false} render={(r: Rec) => studentLink(r, k.student)} />
          <FunctionField label="Flow" sortBy="flow" render={(r: Rec) => <Flow r={r} />} />
          <FunctionField label={kind === 'report_problems' ? 'Where' : 'Activity'} sortable={false} render={(r: Rec) => <Where r={r} />} />
          {k.text && (
            <FunctionField label={kind === 'feedback' ? 'Feedback' : 'Reasons'} sortable={false} render={(r: Rec) => (
              <Typography variant="body2" sx={{ maxWidth: 480, whiteSpace: 'pre-line', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden', wordBreak: 'break-word' }}>{r[k.text!] || <Muted>Empty</Muted>}</Typography>
            )} />
          )}
          {kind === 'ratings' && <FunctionField label="Stars" sortBy="rate" render={(r: Rec) => <Stars value={r.rate} />} />}
          {kind === 'share_records' && <FunctionField label="Shared" sortBy="shareRecordType" render={(r: Rec) => shared(r) ?? <Muted>—</Muted>} />}
          {kind === 'share_records' && <FunctionField label="Image" sortable={false} render={(r: Rec) => <Thumbnail r={r} />} />}
          {kind === 'share_records' && <FunctionField label="XP given" sortBy="xp" render={(r: Rec) => (r.xp ? `+${r.xp}` : <Muted>None</Muted>)} />}
          {kind === 'report_problems' && <FunctionField label="Status" sortBy="status" render={(r: Rec) => <Status value={r.status} />} />}
        </Datagrid>
      </>
    </List>
  );
}

export const ProblemReportList = () => <InboxList kind="report_problems" />;
export const FeedbackList = () => <InboxList kind="feedback" />;
export const RatingList = () => <InboxList kind="ratings" />;
export const ShareList = () => <InboxList kind="share_records" />;

/** New, In progress, Resolved: saved as soon as it is picked. Shown as a chip to who may not change it. */
function StatusControl({ r }: { r: Rec }) {
  const { canAccess } = useCanAccess({ resource: 'report_problems', action: 'edit' });
  const [update, { isPending }] = useUpdate();
  const notify = useNotify();
  if (!r.status) return null;
  if (!canAccess) return <Status value={r.status} />;
  return (
    <ToggleButtonGroup
      size="small" exclusive color="primary" value={r.status} disabled={isPending} aria-label="Status"
      onChange={(_, status: string | null) => {
        if (!status) return;
        void update('report_problems', { id: r.id, data: { status }, previousData: r as Rec & { id: number } }, {
          onSuccess: () => notify(`Status changed to ${nameOf(REPORT_STATUSES, status)}`, { type: 'success' }),
          onError: (e) => notify((e as Error).message || 'The status was not saved', { type: 'error' }),
        });
      }}
    >
      {REPORT_STATUSES.map((s) => <ToggleButton key={s.id} value={s.id} sx={{ textTransform: 'none', px: 1.5 }}>{s.name}</ToggleButton>)}
    </ToggleButtonGroup>
  );
}

function InboxDetails() {
  const r = useRecordContext<Rec>();
  const kind = useResourceContext() as Kind;
  const k = KIND[kind];
  const { canAccess: canDelete } = useCanAccess({ resource: kind, action: 'delete' });
  if (!r) return null;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: k.title, to: `/${kind}` }}
        id={r.id}
        title={kind === 'ratings' ? <Stars value={r.rate} /> : `${k.one} from ${studentName(r, k.student)}`}
        note={`Received ${fmtDateTime(r.createdAt)}`}
        actions={k.text ? (
          <>
            {kind === 'report_problems' && <StatusControl r={r} />}
            {canDelete && <SafeDelete confirmTitle={`Delete this ${k.one.toLowerCase()}?`} confirmContent="It is removed for good. The student keeps the XP, and cannot earn it again." />}
          </>
        ) : undefined}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
        <Section title={kind === 'report_problems' ? 'Reasons' : k.one}>
          {kind === 'ratings' && <Stars value={r.rate} />}
          {kind === 'share_records' && <Facts items={[['Shared', shared(r) ?? '—'], ['XP given', r.xp ? `+${r.xp}` : 'None']]} />}
          {k.text && <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{r[k.text] || <Muted>Empty</Muted>}</Typography>}
        </Section>
        {kind === 'share_records' && <Section title="Shared image"><SharedImage r={r} /></Section>}
        </Box>
        <Box>
          <Section title="Where">
            <Facts columns={1} items={[
              ['Student', studentLink(r, k.student)],
              ['Flow', nameOf(FLOW_CHOICES, r.flow) ?? '—'],
              ...(r.target ? [['About', nameOf(REPORT_TARGET_CHOICES, r.target)] as [string, ReactNode]] : []),
              ['Activity', <Where key="w" r={r} />],
            ]} />
          </Section>
          <Section title="Record">
            <Facts items={[
              ['Received', fmtDateTime(r.createdAt)],
              ['Last updated', fmtDateTime(r.updatedAt)],
              ...(r.sessionId != null ? [['Session', `#${r.sessionId}`] as [string, ReactNode]]
                : r.lessonSessionId != null ? [['Lesson session', `#${r.lessonSessionId}`] as [string, ReactNode]] : []),
              ...(r.lessonAttemptId != null ? [['Lesson attempt', `#${r.lessonAttemptId}`] as [string, ReactNode]] : []),
              ...(kind !== 'share_records' ? [['XP given', r.xp ? `+${r.xp}` : 'None'] as [string, ReactNode]] : []),
              ['ID', `#${r.id}`],
            ]} />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}

export function InboxShow() {
  return (
    <Show component="div" actions={false}>
      <InboxDetails />
    </Show>
  );
}
