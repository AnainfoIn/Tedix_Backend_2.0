import { Alert, AlertTitle, Box, Stack, Typography } from '@mui/material';
import { useWatch } from 'react-hook-form';
import {
  AutocompleteInput, Create, Datagrid, DateInput, DateTimeInput, Edit, EditButton, FunctionField, List, RadioButtonGroupInput,
  ReferenceInput, SearchInput, Show, SimpleForm, TextInput, maxLength, minLength, required, useRecordContext,
} from 'react-admin';
import {
  CAMPAIGN_STATUS, DependentSelect, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, QuickViews, Rec, SafeDelete,
  Section, StateBadge, TIME_ZONE, fetchAll, fmtDate, fmtDateTime, lifecycleLocks, lifecycleState, lifecycleViews, toOptions,
} from './shared';

const FROM = 'weekStartDate';
const TO = 'weekEndDate';
const NOTES = {
  closed: 'Closed: students can no longer play it.',
  ended: 'The end date has passed. It is closed automatically.',
  live: 'Published and running: students can play it this week.',
};
const stateOf = (r?: Rec) => lifecycleState(r, FROM, TO, NOTES);
const locksOf = (r?: Rec) => lifecycleLocks(r, FROM, TO);

/** The curriculum chain, top to bottom, with the API filter each level uses for its parent. */
const CHAIN = [
  { source: 'countryId', label: 'Country', resource: 'countries' },
  { source: 'categoryId', label: 'Grade', resource: 'grades', parent: 'countryId', filter: 'countryId' },
  { source: 'subCategoryId', label: 'Subject', resource: 'subjects', parent: 'categoryId', filter: 'gradeId' },
  { source: 'courseId', label: 'Master', resource: 'masters', parent: 'subCategoryId', filter: 'subjectId' },
  { source: 'mainId', label: 'Main', resource: 'mains', parent: 'courseId', filter: 'masterId' },
  { source: 'unitId', label: 'Unit', resource: 'units', parent: 'mainId', filter: 'mainId' },
  { source: 'lessonId', label: 'Lesson', resource: 'lessons', parent: 'unitId', filter: 'unitId' },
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
      empty={<EmptyState title="No weekly challenges yet" text="A weekly challenge gives students the questions of one lesson to play during a week." createLabel="Create the first weekly challenge" />}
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
        <FunctionField render={(r: Rec) => (locksOf(r).ended ? null : <EditButton />)} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

function CurriculumChain({ locked }: { locked: boolean }) {
  const values = useWatch({ name: CHAIN.map((c) => c.source) }) as unknown[];
  return (
    <Section title="Lesson" subtitle="The questions come from this lesson. Each level lists only the options of the level above it.">
      {CHAIN.map((level, i) => {
        if (!('parent' in level)) {
          return (
            <DependentSelect
              key={level.source}
              source={level.source}
              label={level.label}
              deps={[]}
              ready
              waitText=""
              load={async () => toOptions(await fetchAll('countries', {}, 1000))}
              validate={required()}
              disabled={locked}
            />
          );
        }
        const parentValue = values[i - 1];
        const ready = parentValue != null && parentValue !== '';
        // Subjects are shared between grades, so masters are filtered by the grade as well.
        const grade = values[1];
        const extra = level.source === 'courseId' ? { gradeId: grade } : {};
        return (
          <DependentSelect
            key={level.source}
            source={level.source}
            label={level.label}
            deps={level.source === 'courseId' ? [parentValue, grade] : [parentValue]}
            ready={ready}
            waitText={`Pick the ${CHAIN[i - 1].label.toLowerCase()} first`}
            load={async () => toOptions(await fetchAll(level.resource, { ...extra, [level.filter]: parentValue }, 2000))}
            describe={level.source === 'lessonId' ? (o) => `${o.name}${o.startDate ? ` · ${fmtDate(o.startDate)} – ${fmtDate(o.endDate)}` : ''}` : undefined}
            validate={required()}
            disabled={locked}
          />
        );
      })}
    </Section>
  );
}

function ScheduleSection({ record, live, ended }: { record?: Rec; live: boolean; ended: boolean }) {
  const isNew = !record?.id;
  const startCheck = (value: unknown) => {
    if (!value) return undefined;
    const changed = isNew || new Date(String(value)).getTime() !== new Date(String(record?.[FROM])).getTime();
    return changed && new Date(String(value)) < new Date() ? 'The start must be now or later' : undefined;
  };
  const endCheck = (value: unknown, all: Rec) => {
    if (!value) return undefined;
    const end = new Date(String(value));
    if (all[FROM] && end <= new Date(String(all[FROM]))) return 'The end must be after the start';
    if (live && record?.[TO] && end < new Date(String(record[TO]))) return `A live challenge can only be extended (currently ends ${fmtDateTime(record[TO])})`;
    return undefined;
  };
  return (
    <Section title="Week" subtitle={`Times are in your time zone (${TIME_ZONE}).`}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
        <DateTimeInput source={FROM} label="Start" validate={[required(), startCheck]} disabled={live || ended} helperText={live ? 'Fixed once live' : 'Now or later'} fullWidth />
        <DateTimeInput source={TO} label="End" validate={[required(), endCheck]} disabled={ended} helperText={live ? 'Can only be extended' : 'After the start'} fullWidth />
      </Stack>
    </Section>
  );
}

function PublishSection({ record, live, ended }: { record?: Rec; live: boolean; ended: boolean }) {
  const isNew = !record?.id;
  const choices = isNew ? CAMPAIGN_STATUS.filter((s) => s.id !== 2) : live ? CAMPAIGN_STATUS.filter((s) => s.id !== 0) : CAMPAIGN_STATUS;
  const publishCheck = (value: unknown, all: Rec) =>
    Number(value) === 1 && Number(record?.status) !== 1 && all[TO] && new Date(String(all[TO])) <= new Date() ? 'The end date has passed: it cannot be published' : undefined;
  return (
    <Section title="Publishing">
      <RadioButtonGroupInput
        source="status"
        label="Status"
        choices={choices}
        validate={[required(), publishCheck]}
        disabled={ended}
        helperText={ended ? 'Closed or ended: final.' : live ? 'Close it to end the challenge early.' : 'Draft: only admins see it. Published: students see it from the start date.'}
      />
    </Section>
  );
}

function LockBanner({ record }: { record?: Rec }) {
  const { live, ended } = locksOf(record);
  if (ended) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Editing restricted</AlertTitle>This challenge is closed or has ended, so it can no longer be changed.</Alert>;
  if (live) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>This challenge is live</AlertTitle>Students are playing it, so its name, lesson and start are locked. You can extend the end date or close it early.</Alert>;
  return null;
}

function WeeklyForm({ record }: { record?: Rec }) {
  const { live, ended } = locksOf(record);
  const locked = live || ended;
  return (
    <FormColumn>
      <LockBanner record={record} />
      <Section title="Basics">
        <TextInput source="title" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} disabled={locked} helperText="2–100 characters, unique" fullWidth />
      </Section>
      <ScheduleSection record={record} live={live} ended={ended} />
      <CurriculumChain locked={locked} />
      <PublishSection record={record} live={live} ended={ended} />
    </FormColumn>
  );
}

/** Edits send only the fields that changed, so unchanged locked fields never trip the "live" checks. */
const onlyChanged = (record?: Rec) => (data: Rec) => {
  const fields = ['title', FROM, TO, 'status', ...CHAIN.map((c) => c.source)];
  const out: Rec = {};
  for (const f of fields) {
    if (!(f in data)) continue;
    const before = record?.[f];
    const same = f === FROM || f === TO ? new Date(String(data[f])).getTime() === new Date(String(before)).getTime() : String(data[f] ?? '') === String(before ?? '');
    if (!record || !same) out[f] = f === FROM || f === TO ? (data[f] ? new Date(String(data[f])).toISOString() : data[f]) : data[f];
  }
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
            {!ended && <EditButton label={live ? 'Extend / close' : 'Edit'} variant="contained" />}
            <SafeDelete
              blockedReason={live || ended ? 'Live, ended or closed challenges cannot be deleted.' : null}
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
          ]} />
        </Section>
        <Section title="Lesson">
          <Facts columns={1} items={CHAIN.map((c) => [c.label, r[`${c.source}Label`] ?? (r[c.source] ? `#${r[c.source]}` : '—')] as [string, string])} />
        </Section>
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}
