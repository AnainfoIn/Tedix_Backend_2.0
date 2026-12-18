import { Alert, AlertTitle, Box, Stack, Typography } from '@mui/material';
import { apiFetch } from '../../api';
import { useEffect, useState } from 'react';
import { useWatch } from 'react-hook-form';
import {
  AutocompleteInput, Create, Datagrid, DateInput, Edit, EditButton, FunctionField, List, RadioButtonGroupInput,
  ReferenceInput, SearchInput, Show, SimpleForm, TextInput, maxLength, minLength, required, useRecordContext,
} from 'react-admin';
import {
  CAMPAIGN_STATUS, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, QuickViews, Rec, SafeDelete,
  Section, StateBadge, TIME_ZONE, fmtDate, fmtDateTime, lifecycleLocks, lifecycleState, lifecycleViews,
} from './shared';
import { AhaExerciseSection, EX, QualityChips, Usage, UsedIn, plain, sameIds } from './WeeklyExercises';

const FROM = 'weekStartDate';
const TO = 'weekEndDate';
const NOTES = {
  closed: 'Closed: students can no longer play it.',
  ended: 'The end date has passed. It is closed automatically.',
  live: 'Published and running: students can play it this week.',
};
const stateOf = (r?: Rec) => lifecycleState(r, FROM, TO, NOTES);
/**
 * Published (before or during its week): locked, it can only be closed (`live`). Closed or ended: final. The API checks
 * the same (admin/weekly-challenges/weekly-challenge-lifecycle.ts).
 */
const locksOf = (r?: Rec) => {
  const { ended } = lifecycleLocks(r, FROM, TO);
  const live = !!r?.id && Number(r.status) === 1 && !ended;
  return { live, ended, reopened: false };
};
/** The curriculum chain, top to bottom: the API takes it from the challenge's AHA exercise. */
const CHAIN = [
  { source: 'countryId', label: 'Country' },
  { source: 'categoryId', label: 'Grade' },
  { source: 'subCategoryId', label: 'Subject' },
  { source: 'courseId', label: 'Master' },
  { source: 'mainId', label: 'Main' },
  { source: 'unitId', label: 'Unit' },
  { source: 'lessonId', label: 'Lesson' },
] as const;

const daysBetween = (from: unknown, to: unknown) => {
  if (!from || !to) return '';
  const days = Math.round((new Date(String(to)).getTime() - new Date(String(from)).getTime()) / 86400000);
  return `${days} day${days === 1 ? '' : 's'}`;
};

// ------------------------------------------------------------------ list

const filters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />,
  <ReferenceInput key="unitId" source="unitId" reference="units" perPage={50}>
    <AutocompleteInput label="Unit" optionText="name" filterToQuery={(q: string) => ({ q })} />
  </ReferenceInput>,
  <DateInput key="from" source={`${FROM}_gte`} label="Starts on or after" />,
  <DateInput key="to" source={`${TO}_lte`} label="Ends on or before" />,
];

export function WeeklyChallengeList() {
  return (
    <List
      filters={filters}
      actions={<ListToolbar createLabel="New weekly challenge" />}
      sort={{ field: FROM, order: 'DESC' }}
      title="Weekly Challenges"
      empty={<EmptyState title="No weekly challenges yet" text="A weekly challenge gives the students of a grade one AHA exercise to play during a week (Monday to Sunday)." createLabel="Create the first weekly challenge" />}
    >
      <QuickViews views={lifecycleViews(FROM, TO)} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="Weekly challenge" sortBy="title" render={(r: Rec) => (
          <Box sx={{ minWidth: 180 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.title}</Typography>
            <Typography variant="caption" color="text.secondary">#{r.id}</Typography>
          </Box>
        )} />
        <FunctionField label="State" sortBy="status" render={(r: Rec) => <StateBadge state={stateOf(r)} />} />
        <FunctionField label="Dates" sortBy={FROM} render={(r: Rec) => (
          <Box sx={{ whiteSpace: 'nowrap' }}>
            <Typography variant="body2">{fmtDate(r[FROM])} → {fmtDate(r[TO])}</Typography>
            <Typography variant="caption" color="text.secondary">{daysBetween(r[FROM], r[TO])}</Typography>
          </Box>
        )} />
        <FunctionField label="Lesson" sortable={false} render={(r: Rec) => (
          <Box sx={{ maxWidth: 320 }}>
            <Typography variant="body2">{r.lessonIdLabel ?? '—'}</Typography>
            <Typography variant="caption" color="text.secondary">{[r.categoryIdLabel, r.subCategoryIdLabel, r.unitIdLabel].filter(Boolean).join(' · ')}</Typography>
          </Box>
        )} />
        <FunctionField label="Updated" sortBy="updatedAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r.updatedAt)}</Typography>} />
        <FunctionField label="" render={(r: Rec) => {
          const { live, ended } = locksOf(r);
          return ended ? null : <EditButton label={live ? 'Close' : 'Edit'} variant="outlined" size="small" sx={{ whiteSpace: 'nowrap' }} />;
        }} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

/** The week a challenge runs: set by the API (the upcoming Monday to Sunday when it is created), never by the admin. */
function WeekSection({ record }: { record?: Rec }) {
  if (!record?.id) {
    return (
      <Section title="Week" subtitle="Set automatically: the upcoming Monday 00:00 to Sunday 23:59 (Romania time). One weekly challenge per grade and week.">
        <Typography variant="body2" color="text.secondary">The exact dates show once you pick a unit below.</Typography>
      </Section>
    );
  }
  return (
    <Section title="Week" subtitle={`Set automatically when it was created. Shown in your time zone (${TIME_ZONE}).`}>
      <Typography variant="body2">{fmtDateTime(record[FROM])} → {fmtDateTime(record[TO])}</Typography>
    </Section>
  );
}

function PublishSection({ record, live, ended }: { record?: Rec; live: boolean; ended: boolean }) {
  const isNew = !record?.id;
  const choices = isNew ? CAMPAIGN_STATUS.filter((s) => s.id !== 2) : live ? CAMPAIGN_STATUS.filter((s) => s.id !== 0) : CAMPAIGN_STATUS;
  const publishCheck = (value: unknown, all: Rec) =>
    Number(value) === 1 && Number(record?.status) !== 1 && all[TO] && new Date(String(all[TO])) <= new Date() ? 'The end date has passed: it cannot be published' : undefined;
  // Exercises with no question (counted by the Exercises section): it cannot be published with them. The API checks it too.
  const blank = Number(useWatch({ name: EX.blank }) ?? 0);
  const blocked = blank > 0 && Number(record?.status) !== 1;
  const blankMessage = `the AHA exercise has no question yet: add it in Lessons or choose another exercise to publish. Drafts can still be saved.`;
  const blankCheck = (value: unknown) => (Number(value) === 1 && blocked ? `It cannot be published: ${blankMessage}` : undefined);
  return (
    <Section title="Publishing">
      <RadioButtonGroupInput
        source="status"
        label="Status"
        choices={blocked ? choices.map((c) => (c.id === 1 ? { ...c, disabled: true } : c)) : choices}
        validate={[required(), publishCheck, blankCheck]}
        disabled={ended}
        helperText={ended ? 'Closed or ended: final.' : live ? 'Published: it can only be closed. Closing ends the students\' sessions in progress at once.' : blocked ? `Published is unavailable: ${blankMessage}` : 'Draft: only admins see it. Published: students see it from the start date.'}
      />
    </Section>
  );
}

function LockBanner({ record }: { record?: Rec }) {
  const { live, ended } = locksOf(record);
  if (ended) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Editing restricted</AlertTitle>This challenge is closed or has ended, so it can no longer be changed.</Alert>;
  if (live) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>This challenge is published</AlertTitle>Its name, week and exercise are locked. You can only close it: students then can no longer play it, and sessions in progress end at once.</Alert>;
  return null;
}

function WeeklyForm({ record }: { record?: Rec }) {
  const { live, ended } = locksOf(record);
  const locked = live || ended;
  // The exercise changes only while it is a Draft nobody played, as the API checks.
  const exercisesEditable = !locked && (!record?.id || (Number(record.status) === 0 && Number(record.played ?? 0) === 0));
  return (
    <FormColumn>
      <LockBanner record={record} />
      <Section title="Basics">
        <TextInput source="title" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} disabled={locked} helperText="2–100 characters, unique" fullWidth />
      </Section>
      <WeekSection record={record} />
      <AhaExerciseSection
        record={record}
        editable={exercisesEditable}
        lockedNote={locked ? 'Fixed once live' : 'The exercise can only change while it is a Draft nobody played.'}
      />
      <PublishSection record={record} live={live} ended={ended} />
    </FormColumn>
  );
}

/** Edits send only the fields that changed, so unchanged locked fields never trip the "live" checks. */
const onlyChanged = (record?: Rec) => (data: Rec) => {
  const out: Rec = {};
  for (const f of ['title', 'status']) {
    if (f in data && (!record || String(data[f] ?? '') !== String(record[f] ?? ''))) out[f] = data[f];
  }
  // The exercise picked in the form: on create always, on edit only once loaded and changed. The week and the
  // curriculum (grade, unit, lesson...) are the API's: the week is set on create, the rest comes from the exercise.
  const ids = data[EX.ids];
  if (Array.isArray(ids) && (!record || (Array.isArray(data[EX.before]) && !sameIds(ids, data[EX.before])))) out.exerciseIds = ids.map(Number);
  return out;
};

export function WeeklyChallengeCreate() {
  return (
    <Create title="New weekly challenge" component="div" redirect="show" transform={onlyChanged()}>
      <SimpleForm defaultValues={{ status: 0 }} toolbar={<FormButtons saveLabel="Create weekly challenge" cancelTo="/weekly_challenges" />} sx={{ p: 0 }}>
        <WeeklyForm />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const record = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/weekly_challenges/${record?.id}/show`} />} sx={{ p: 0 }}>
      <WeeklyForm record={record} />
    </SimpleForm>
  );
}

export function WeeklyChallengeEdit() {
  return (
    <Edit
      mutationMode="pessimistic"
      component="div"
      actions={false}
      redirect="show"
      title={<Title prefix="Edit" />}
      transform={(data: Rec, options?: { previousData?: Rec }) => onlyChanged(options?.previousData)(data)}
    >
      <EditForm />
    </Edit>
  );
}

function Title({ prefix = 'Weekly challenge' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${record.title}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

export function WeeklyChallengeShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}

type PickedExercise = { id: number; name: string; questionType: number | null; question: string | null; microLessonName: string; hasQuestion?: boolean; needsReview?: boolean; usedIn?: Usage[] };

/** The challenge's AHA exercise (older challenges may have several, played in this order). */
function ExercisesSection({ record }: { record: Rec }) {
  const [rows, setRows] = useState<PickedExercise[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<PickedExercise[]>(`/weekly-challenge-exercises/${record.id}`).then(setRows).catch((e) => setError((e as Error).message));
  }, [record.id]);
  return (
    <Section title={rows && rows.length > 1 ? `Exercises · ${rows.length}` : 'AHA exercise'} subtitle={Number(record.status) === 0 ? 'Edit the challenge to change it.' : undefined}>
      {error && <Alert severity="error">{error}</Alert>}
      {!rows && !error && <Typography variant="body2" color="text.secondary">Loading…</Typography>}
      {rows && !rows.length && <Typography variant="body2" color="text.secondary">No exercise picked yet.</Typography>}
      {rows?.map((x, i) => (
        <Stack key={x.id} direction="row" spacing={1.5} alignItems="center" sx={{ py: 0.75, borderTop: i ? '1px solid #F1F1EE' : 'none' }}>
          {rows.length > 1 && <Typography variant="body2" color="text.secondary" sx={{ width: 24 }}>{i + 1}.</Typography>}
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{x.name}</Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">{x.microLessonName}{x.question ? ` · ${plain(x.question).slice(0, 80)}` : ''}</Typography>
            <UsedIn usedIn={x.usedIn} />
          </Box>
          <Stack direction="row" spacing={0.5}><QualityChips x={x} /></Stack>
        </Stack>
      ))}
    </Section>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  if (!r) return null;
  const state = stateOf(r);
  const { live, ended } = locksOf(r);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Weekly Challenges', to: '/weekly_challenges' }}
        id={r.id}
        title={r.title}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={
          <>
            {!ended && <EditButton label={live ? 'Close' : 'Edit'} variant="contained" />}
            <SafeDelete
              blockedReason={live || ended || (lifecycleLocks(r, FROM, TO).ended && Number(r.status) === 1) ? 'Live, ended or closed challenges cannot be deleted.' : null}
              confirmTitle="Delete this weekly challenge?"
              confirmContent="It cannot be deleted once students have played it."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="Week" subtitle={`Shown in your time zone (${TIME_ZONE}).`}>
          <Facts items={[
            ['Start', fmtDateTime(r[FROM])],
            ['End', fmtDateTime(r[TO])],
            ['Duration', daysBetween(r[FROM], r[TO]) || '—'],
            ['Stored status', CAMPAIGN_STATUS.find((s) => s.id === Number(r.status))?.name ?? r.status],
            ['Times played', r.played != null ? String(r.played) : '—'],
          ]} />
        </Section>
        <Section title="Grade and lesson" subtitle="Taken from the AHA exercise.">
          <Facts columns={1} items={CHAIN.map((c) => [c.label, r[`${c.source}Label`] ?? (r[c.source] ? `#${r[c.source]}` : '—')] as [string, string])} />
        </Section>
        <ExercisesSection record={r} />
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}
