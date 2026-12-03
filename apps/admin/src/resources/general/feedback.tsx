import { Box, Chip, LinearProgress, Link as MuiLink, Rating as MuiRating, Stack, Typography } from '@mui/material';
import { ReactElement, ReactNode, useEffect, useState } from 'react';
import {
  AutocompleteInput, Datagrid, DateInput, EditButton, FunctionField, List, ReferenceInput, SearchInput, SelectInput, Show, useRecordContext,
  useResourceContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { DetailHeader, EmptyState, Facts, ListToolbar, Muted, Rec, SafeDelete, Section, fetchAll, fmtDateTime } from '../leadership/shared';

/**
 * What students send from the app, newest first: problem reports, free-text feedback and lesson
 * ratings. The same layout for all three: who, where in the curriculum, what, when.
 * Reports and feedback keep their Edit / Delete (as in Rails); ratings are read-only.
 */

type Kind = 'report_problems' | 'feedback' | 'ratings';
const KIND: Record<Kind, { title: string; one: string; student: string; text?: string; intro: string; empty: string }> = {
  report_problems: { title: 'Problem Reports', one: 'Problem report', student: 'userId', text: 'problem', intro: 'Problems students reported while using a lesson.', empty: 'No problem reports yet.' },
  feedback: { title: 'Feedback', one: 'Feedback', student: 'accountId', text: 'opinionMatter', intro: 'What students wrote about a lesson.', empty: 'No feedback yet.' },
  ratings: { title: 'Lesson Ratings', one: 'Rating', student: 'accountId', intro: 'The stars students gave a lesson when they finished it. 0 means they sent no stars.', empty: 'No ratings yet.' },
};

const studentLink = (r: Rec, field: string) =>
  r[field] ? <MuiLink component={Link} to={`/app_users/${r[field]}/show`} onClick={(e) => e.stopPropagation()}>{r[`${field}Label`] || `Student #${r[field]}`}</MuiLink> : <Muted>Unknown student</Muted>;

/** Lesson › micro lesson, each linked. */
function Where({ r }: { r: Rec }) {
  if (!r.lessonId && !r.microLessonId) return <Muted>—</Muted>;
  return (
    <Box>
      {r.lessonId && <MuiLink component={Link} to={`/lessons/${r.lessonId}/show`} variant="body2" onClick={(e) => e.stopPropagation()}>{r.lessonIdLabel ?? `Lesson #${r.lessonId}`}</MuiLink>}
      {r.microLessonId && (
        <Typography variant="caption" color="text.secondary" component="div">
          › <MuiLink component={Link} to={`/micro_lessons/${r.microLessonId}/show`} color="inherit" onClick={(e) => e.stopPropagation()}>{r.microLessonIdLabel ?? `Micro lesson #${r.microLessonId}`}</MuiLink>
        </Typography>
      )}
    </Box>
  );
}

const Stars = ({ value }: { value: unknown }) => {
  const n = Number(value ?? 0);
  return n > 0 ? (
    <Stack direction="row" spacing={0.5} alignItems="center"><MuiRating value={n} max={5} readOnly size="small" /><Typography variant="caption">{n}/5</Typography></Stack>
  ) : <Chip size="small" variant="outlined" label="No stars" />;
};

function filtersFor(kind: Kind) {
  const f: ReactElement[] = [];
  if (KIND[kind].text) f.push(<SearchInput key="q" source="q" alwaysOn placeholder="Search the text" />);
  if (kind === 'ratings') {
    f.push(<SelectInput key="rate" source="rate" label="Stars" alwaysOn choices={[0, 1, 2, 3, 4, 5].map((n) => ({ id: n, name: n ? `${n} star${n === 1 ? '' : 's'}` : 'No stars (0)' }))} />);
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

/** Ratings: count per number of stars and the average of the ones with stars. */
function RatingSummary() {
  const [rows, setRows] = useState<Rec[] | null>(null);
  useEffect(() => {
    fetchAll('ratings', {}, 5000).then(setRows).catch(() => setRows([]));
  }, []);
  if (!rows?.length) return null;
  const rated = rows.filter((r) => Number(r.rate) > 0);
  const avg = rated.length ? rated.reduce((s, r) => s + Number(r.rate), 0) / rated.length : 0;
  return (
    <Section title="All ratings" subtitle={`${rows.length.toLocaleString()} ratings · ${(rows.length - rated.length).toLocaleString()} without stars`}>
      <Stack direction={{ xs: 'column', md: 'row' }} spacing={3} alignItems={{ md: 'center' }}>
        <Box sx={{ minWidth: 160 }}>
          <Typography variant="h4">{rated.length ? avg.toFixed(1) : '—'}</Typography>
          <MuiRating value={avg} precision={0.1} readOnly size="small" />
          <Typography variant="caption" color="text.secondary" component="div">average of {rated.length.toLocaleString()} with stars</Typography>
        </Box>
        <Stack spacing={0.5} sx={{ flex: 1, maxWidth: 420 }}>
          {[5, 4, 3, 2, 1].map((n) => {
            const c = rows.filter((r) => Number(r.rate) === n).length;
            return (
              <Stack key={n} direction="row" spacing={1} alignItems="center">
                <Typography variant="caption" sx={{ width: 14 }}>{n}</Typography>
                <LinearProgress variant="determinate" value={rated.length ? (c / rated.length) * 100 : 0} sx={{ flex: 1, height: 8, borderRadius: 4 }} />
                <Typography variant="caption" sx={{ width: 32, textAlign: 'right' }}>{c}</Typography>
              </Stack>
            );
          })}
        </Stack>
      </Stack>
    </Section>
  );
}

function InboxList({ kind }: { kind: Kind }) {
  const k = KIND[kind];
  return (
    <Box>
      {kind === 'ratings' && <Box sx={{ mt: 1 }}><RatingSummary /></Box>}
      <List
        resource={kind}
        filters={filtersFor(kind)}
        actions={<ListToolbar canCreate={kind !== 'ratings'} createLabel="New" />}
        sort={{ field: 'id', order: 'DESC' }}
        perPage={25}
        title={k.title}
        empty={<EmptyState title={k.empty} text={k.intro} canCreate={false} />}
      >
        <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1 } }}>
          <FunctionField label="Received" sortBy="createdAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.createdAt)}</Typography>} />
          <FunctionField label="Student" sortable={false} render={(r: Rec) => studentLink(r, k.student)} />
          <FunctionField label="Lesson" sortable={false} render={(r: Rec) => <Where r={r} />} />
          {kind === 'ratings'
            ? <FunctionField label="Stars" sortBy="rate" render={(r: Rec) => <Stars value={r.rate} />} />
            : <FunctionField label={kind === 'feedback' ? 'Feedback' : 'Problem'} sortable={false} render={(r: Rec) => (
              <Typography variant="body2" sx={{ maxWidth: 480, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{r[k.text!] || <Muted>Empty</Muted>}</Typography>
            )} />}
        </Datagrid>
      </List>
    </Box>
  );
}

export const ProblemReportList = () => <InboxList kind="report_problems" />;
export const FeedbackList = () => <InboxList kind="feedback" />;
export const RatingList = () => <InboxList kind="ratings" />;

function InboxDetails() {
  const r = useRecordContext<Rec>();
  const kind = useResourceContext() as Kind;
  const k = KIND[kind];
  if (!r) return null;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: k.title, to: `/${kind}` }}
        id={r.id}
        title={kind === 'ratings' ? <Stars value={r.rate} /> : `${k.one} from ${r[`${k.student}Label`] || (r[k.student] ? `student #${r[k.student]}` : 'a student')}`}
        note={`Received ${fmtDateTime(r.createdAt)}`}
        actions={kind === 'ratings' ? undefined : (
          <>
            <EditButton />
            <SafeDelete confirmTitle={`Delete this ${k.one.toLowerCase()}?`} confirmContent="It is removed for good." />
          </>
        )}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title={kind === 'ratings' ? 'Rating' : kind === 'feedback' ? 'Feedback' : 'Problem'}>
          {kind === 'ratings' ? <Stars value={r.rate} /> : (
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{r[k.text!] || <Muted>Empty</Muted>}</Typography>
          )}
        </Section>
        <Box>
          <Section title="Where">
            <Facts columns={1} items={[
              ['Student', studentLink(r, k.student)],
              ['Lesson', <Where key="w" r={r} />],
            ]} />
          </Section>
          <Section title="Record">
            <Facts items={[
              ['Received', fmtDateTime(r.createdAt)],
              ['Last updated', fmtDateTime(r.updatedAt)],
              ...(r.lessonSessionId != null ? [['Lesson session', `#${r.lessonSessionId}`] as [string, ReactNode]] : []),
              ...(r.lessonAttemptId != null ? [['Lesson attempt', `#${r.lessonAttemptId}`] as [string, ReactNode]] : []),
              ...(r.accountEventPointId != null ? [['Event point', `#${r.accountEventPointId}`] as [string, ReactNode]] : []),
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
