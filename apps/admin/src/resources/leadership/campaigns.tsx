import { Alert, AlertTitle, Box, Button as MuiButton, Card, CardContent, Chip, IconButton, LinearProgress, Link as MuiLink, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import DeleteOutlineIcon from '@mui/icons-material/DeleteOutline';
import RefreshIcon from '@mui/icons-material/Refresh';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';
import {
  AutocompleteArrayInput, CreateButton, Create, Datagrid, DateInput, DateTimeInput, DeleteWithConfirmButton, Edit, EditButton,
  ExportButton, FilterButton, FunctionField, HttpError, List, Loading, NumberInput, RadioButtonGroupInput, SaveButton,
  SearchInput, SelectInput, Show, SimpleForm, TextInput, Toolbar, TopToolbar, maxLength, minLength, minValue, required, useDataProvider, useGetList,
  useGetMany, useListContext, useNotify, useRecordContext, useRedirect, useRefresh, Confirm,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { CampaignRewardsPanel } from './campaignRewards';
import { FrozenQuestions, QuestionPlanPreview, eligibilityText, fetchPlanLessons } from './CampaignQuestions';
import {
  CAMPAIGN_STATUS, ChipList, Facts, Muted, Option, Rec, Section, StateBadge, TIME_ZONE, campaignLocks, campaignState, fetchAll,
  fetchForEach, fmtDate, fmtDateTime, sponsorState, startOfToday, toOptions, todayIso, uniq,
} from './shared';

// ------------------------------------------------------------------ constants (from the Rails models)

export const REWARD_TYPES = [
  { id: 0, name: 'XP Points Ranking', hint: 'Most XP earned in the campaign' },
  { id: 1, name: 'Quick Solver', hint: 'Fastest clean arena sessions' },
  { id: 2, name: 'Five in a Row', hint: 'Longest streak of correct answers (5 or more)' },
  { id: 3, name: 'Best per Minute', hint: 'Most correct answers per minute (3+ attempts)' },
];
const PRIZE_TYPES = [
  { id: 0, name: 'Physical prize' },
  { id: 1, name: 'XP points' },
];
const ARENA_TYPES = [
  { id: 'periodic', name: 'Periodic' },
  { id: 'special', name: 'Special' },
];
const MODES = [
  { id: 'auto', name: 'Auto: the latest lessons of the chosen grades and subjects' },
  { id: 'manual', name: 'Manual: pick masters, mains, units and lessons' },
];

/** Romanian cities are stored as "(AB) ABRUD": the county code is part of the name, there is no county table. */
const RO_COUNTIES: Array<[string, string]> = [
  ['AB', 'Alba'], ['AR', 'Arad'], ['AG', 'Argeș'], ['BC', 'Bacău'], ['BH', 'Bihor'], ['BN', 'Bistrița-Năsăud'], ['BT', 'Botoșani'],
  ['BV', 'Brașov'], ['BR', 'Brăila'], ['B', 'București'], ['BZ', 'Buzău'], ['CS', 'Caraș-Severin'], ['CL', 'Călărași'], ['CJ', 'Cluj'],
  ['CT', 'Constanța'], ['CV', 'Covasna'], ['DB', 'Dâmbovița'], ['DJ', 'Dolj'], ['GL', 'Galați'], ['GR', 'Giurgiu'], ['GJ', 'Gorj'],
  ['HR', 'Harghita'], ['HD', 'Hunedoara'], ['IL', 'Ialomița'], ['IS', 'Iași'], ['IF', 'Ilfov'], ['MM', 'Maramureș'], ['MH', 'Mehedinți'],
  ['MS', 'Mureș'], ['NT', 'Neamț'], ['OT', 'Olt'], ['PH', 'Prahova'], ['SM', 'Satu Mare'], ['SJ', 'Sălaj'], ['SB', 'Sibiu'],
  ['SV', 'Suceava'], ['TR', 'Teleorman'], ['TM', 'Timiș'], ['TL', 'Tulcea'], ['VS', 'Vaslui'], ['VL', 'Vâlcea'], ['VN', 'Vrancea'],
];
const COUNTY_CHOICES = RO_COUNTIES.map(([id, name]) => ({ id, name: `${name} (${id})` }));
const COUNTY_CODE = /^\(([A-Z]{1,3})\)\s/;
const ROMANIA = 'Romania';

/** The campaign columns this form saves (labels and UI-only values are left out). */
const CAMPAIGN_FIELDS = [
  'name', 'arenaType', 'fromDate', 'toDate', 'status', 'sponsorIds', 'audience', 'countryIds', 'cityIds', 'schoolIds',
  'lessonSelectionMode', 'gradeIds', 'subjectIds', 'masterIds', 'mainIds', 'unitIds', 'lessonIds', 'observationNotes',
];
/** Rails LOCKED_ATTRIBUTES: fixed once the campaign is live. */
const LOCKED = new Set(['name', 'arenaType', 'sponsorIds', 'lessonSelectionMode', 'countryIds', 'cityIds', 'schoolIds', 'gradeIds', 'subjectIds', 'masterIds', 'mainIds', 'unitIds', 'lessonIds', 'audience', 'fromDate']);
const REWARD_FIELDS = ['rewardType', 'prizeType', 'rewardGiftId', 'xpAmount', 'winnerCount'];

const typeName = (id: unknown) => REWARD_TYPES.find((t) => t.id === Number(id))?.name ?? `Type ${id}`;

// ------------------------------------------------------------------ shared data hooks

function useAll(resource: string, filter: Rec = {}, enabled = true) {
  const [rows, setRows] = useState<Rec[] | null>(null);
  const key = JSON.stringify([resource, filter, enabled]);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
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

// ------------------------------------------------------------------ list

/** Quick views over the stored status and the dates (day precision; the badge on each row is exact). */
function StateTabs() {
  const { filterValues, setFilters } = useListContext();
  const today = todayIso();
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const tomorrow = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  d.setDate(d.getDate() - 2);
  const yesterday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const views: Array<[string, string, Rec]> = [
    ['all', 'All', {}],
    ['draft', 'Draft', { status: 0 }],
    ['scheduled', 'Scheduled', { status: 1, fromDate_gte: tomorrow }],
    ['live', 'Live', { status: 1, fromDate_lte: today, toDate_gte: today }],
    ['ended', 'Ended · closing', { status: 1, toDate_lte: yesterday }],
    ['closed', 'Closed', { status: 2 }],
  ];
  const managed = ['status', 'fromDate_gte', 'fromDate_lte', 'toDate_gte', 'toDate_lte'];
  const rest = Object.fromEntries(Object.entries(filterValues).filter(([k]) => !managed.includes(k)));
  const current = views.find(([, , f]) => managed.every((k) => String(filterValues[k] ?? '') === String(f[k] ?? '')))?.[0];
  return (
    <Stack direction="row" gap={1} flexWrap="wrap" sx={{ px: 2, pt: 1.5, pb: 0.5 }}>
      {views.map(([key, label, f]) => (
        <Chip
          key={key}
          label={label}
          clickable
          color={current === key ? 'primary' : 'default'}
          variant={current === key ? 'filled' : 'outlined'}
          onClick={() => setFilters({ ...rest, ...f }, {})}
        />
      ))}
    </Stack>
  );
}

const listFilters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />,
  <SelectInput key="arenaType" source="arenaType" label="Arena type" choices={ARENA_TYPES} />,
  <DateInput key="fromDate_gte" source="fromDate_gte" label="Starts on or after" />,
  <DateInput key="toDate_lte" source="toDate_lte" label="Ends on or before" />,
];

function ListActions() {
  return (
    <TopToolbar>
      <FilterButton />
      <CreateButton label="New campaign" />
      <ExportButton />
    </TopToolbar>
  );
}

function EmptyCampaigns() {
  return (
    <Card sx={{ mt: 2, maxWidth: 560 }}>
      <CardContent>
        <Typography variant="h6">No campaigns yet</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          A campaign is a challenge for students in chosen places and lessons, with sponsors and rewards for the winners.
        </Typography>
        <CreateButton variant="contained" label="Create the first campaign" />
      </CardContent>
    </Card>
  );
}

export function CampaignList() {
  return (
    <List
      filters={listFilters}
      actions={<ListActions />}
      sort={{ field: 'fromDate', order: 'DESC' }}
      title="Campaigns"
      empty={<EmptyCampaigns />}
    >
      <StateTabs />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="Campaign" sortBy="name" render={(r: Rec) => (
          <Box sx={{ minWidth: 180 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">#{r.id} · {r.arenaType === 'special' ? 'Special' : 'Periodic'} arena</Typography>
          </Box>
        )} />
        <FunctionField label="State" sortBy="status" render={(r: Rec) => <StateBadge state={campaignState(r)} />} />
        <FunctionField label="Dates" sortBy="fromDate" render={(r: Rec) => (
          <Box sx={{ whiteSpace: 'nowrap' }}>
            <Typography variant="body2">{fmtDate(r.fromDate)} → {fmtDate(r.toDate)}</Typography>
            <Typography variant="caption" color="text.secondary">{daysBetween(r.fromDate, r.toDate)}</Typography>
          </Box>
        )} />
        <FunctionField label="Where" sortable={false} render={(r: Rec) => (
          <Box sx={{ maxWidth: 220 }}>
            <Typography variant="body2">{uniq(r.countryIdsLabels).join(', ') || '—'}</Typography>
            <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'nowrap' }}>{placesSummary(r)}</Typography>
          </Box>
        )} />
        <FunctionField label="Sponsors" sortable={false} render={(r: Rec) => <ChipList ids={r.sponsorIds} labels={r.sponsorIdsLabels} max={2} empty="None" />} />
        <FunctionField label="Updated" sortBy="updatedAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r.updatedAt)}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function daysBetween(from: unknown, to: unknown) {
  if (!from || !to) return '';
  const days = Math.round((new Date(String(to)).getTime() - new Date(String(from)).getTime()) / 86400000);
  return `${days} day${days === 1 ? '' : 's'}`;
}

function placesSummary(r: Rec) {
  const cities = uniq(r.cityIds).length;
  const schools = uniq(r.schoolIds).length;
  if (!cities && !schools) return 'All cities and schools';
  return [cities && `${cities} cit${cities === 1 ? 'y' : 'ies'}`, schools && `${schools} school${schools === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------ dependent multi-select

/**
 * A multi-select whose choices depend on other fields (County → City → School, Grade → Subject → ...).
 * When a field above it changes, values that are no longer valid are removed, which in turn updates
 * the fields below it. Saved values are never dropped just by opening the form.
 */
function DependentMulti({
  source, label, deps, ready, waitText, load, hint, disabled, validate, labels, describe,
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
  labels?: Map<string, string>;
  describe?: (o: Option) => string;
}) {
  const { setValue, getValues } = useFormContext();
  const current = ((useWatch({ name: source }) as unknown[] | undefined) ?? []).map(Number);
  const [options, setOptions] = useState<Option[] | null>(null);
  const prevKey = useRef<string | null>(null);
  const key = JSON.stringify([ready, deps]);

  useEffect(() => {
    const changed = prevKey.current !== null && prevKey.current !== key;
    prevKey.current = key;
    const prune = (list: Option[]) => {
      if (!changed || disabled) return;
      const ok = new Set(list.map((o) => String(o.id)));
      const values = (getValues(source) as unknown[] | undefined) ?? [];
      const next = values.filter((v) => ok.has(String(v)));
      if (next.length !== values.length) setValue(source, next, { shouldDirty: true });
    };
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
      .catch(() => live && setOptions([]));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const known = new Set((options ?? []).map((o) => String(o.id)));
  const extra = current
    .filter((v) => !known.has(String(v)))
    .map((v) => ({ id: v, name: `${labels?.get(String(v)) ?? `#${v}`}${options && ready ? ' (outside the current selection)' : ''}` }));
  const selected = new Set(current.map(String));
  const choices = [...(options ?? []).map((o) => ({ id: o.id, name: describe ? describe(o) : o.name, disabled: !!(o as Rec).disabled && !selected.has(String(o.id)) })), ...extra];
  const helper = !ready ? waitText : options === null ? 'Loading…' : options.length === 0 ? 'Nothing available for the selection above' : hint;
  return (
    <AutocompleteArrayInput
      source={source}
      label={label}
      choices={choices}
      disabled={disabled || (!ready && !current.length)}
      helperText={helper}
      validate={validate}
      fullWidth
    />
  );
}

const labelMap = (record: Rec | undefined, source: string) =>
  new Map<string, string>(((record?.[source] as unknown[]) ?? []).map((id, i) => [String(id), String(record?.[`${source}Labels`]?.[i] ?? `#${id}`)]));

// ------------------------------------------------------------------ form sections

function LockBanner({ record }: { record?: Rec }) {
  const { live, ended } = campaignLocks(record);
  if (ended) {
    return (
      <Alert severity="warning" sx={{ mb: 2 }}>
        <AlertTitle>Editing restricted</AlertTitle>
        This campaign is closed or has ended, so only the internal notes can be changed. Rewards and winners are final.
      </Alert>
    );
  }
  if (live) {
    return (
      <Alert severity="warning" sx={{ mb: 2 }}>
        <AlertTitle>This campaign is live</AlertTitle>
        Students are taking part, so where, who and what it covers are locked. You can extend the end date, change rewards,
        update the notes or close it early.
      </Alert>
    );
  }
  return null;
}

function BasicsSection({ locked }: { locked: boolean }) {
  return (
    <Section title="Basics">
      <TextInput source="name" label="Campaign name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} disabled={locked} helperText="2–100 characters, unique across campaigns" fullWidth />
      <RadioButtonGroupInput source="arenaType" label="Arena type" choices={ARENA_TYPES} validate={required()} disabled={locked} helperText="Which arena the campaign runs in" />
      <Alert severity="info" variant="outlined" sx={{ mt: 1 }}>
        Audience: <b>Students</b>. Only students take part in challenges and competitions.
      </Alert>
    </Section>
  );
}

function ScheduleSection({ record, live, ended }: { record?: Rec; live: boolean; ended: boolean }) {
  const isNew = !record?.id;
  const startCheck = (value: unknown) => {
    if (!value) return undefined;
    const changed = isNew || new Date(String(value)).getTime() !== new Date(String(record?.fromDate)).getTime();
    return changed && new Date(String(value)) < startOfToday() ? 'The start must be today or later' : undefined;
  };
  const endCheck = (value: unknown, all: Rec) => {
    if (!value) return undefined;
    const end = new Date(String(value));
    if (all.fromDate && end <= new Date(String(all.fromDate))) return 'The end must be after the start';
    if (live && record?.toDate && end < new Date(String(record.toDate))) return `A live campaign can only be extended (currently ends ${fmtDateTime(record.toDate)})`;
    if (isNew && end <= new Date()) return 'The end must be in the future';
    return undefined;
  };
  return (
    <Section title="Schedule" subtitle={`Times are in your time zone (${TIME_ZONE}).`}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
        <DateTimeInput source="fromDate" label="Start" validate={[required(), startCheck]} disabled={live || ended} helperText={live ? 'Fixed once live' : 'Today or later'} fullWidth />
        <DateTimeInput source="toDate" label="End" validate={[required(), endCheck]} disabled={ended} helperText={live ? 'Can only be extended' : 'After the start'} fullWidth />
      </Stack>
      <DurationNote />
    </Section>
  );
}

function DurationNote() {
  const [from, to] = useWatch({ name: ['fromDate', 'toDate'] }) as unknown[];
  if (!from || !to || new Date(String(to)) <= new Date(String(from))) return null;
  return <Typography variant="body2" color="text.secondary">Runs for {daysBetween(from, to)}: {fmtDateTime(from)} → {fmtDateTime(to)}.</Typography>;
}

function SponsorsSection({ record, locked }: { record?: Rec; locked: boolean }) {
  const sponsors = useAll('sponsors');
  const selected = ((useWatch({ name: 'sponsorIds' }) as unknown[] | undefined) ?? []).map(String);
  const [from, to] = useWatch({ name: ['fromDate', 'toDate'] }) as unknown[];
  // Rails offers active sponsors, plus the ones already on the campaign.
  const choices = (sponsors ?? [])
    .filter((s) => s.status || selected.includes(String(s.id)))
    .map((s) => ({ id: Number(s.id), name: `${s.name}${s.status ? '' : ' (inactive)'} · contract ${fmtDate(s.fromDateOfContract)} – ${fmtDate(s.toDateOfContract)}` }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const warnings = (sponsors ?? [])
    .filter((s) => selected.includes(String(s.id)))
    .map((s) => sponsorWarning(s, from, to))
    .filter((w): w is string => !!w);
  return (
    <Section title="Sponsors" subtitle="At least one. Only active sponsors can be added.">
      <AutocompleteArrayInput
        source="sponsorIds"
        label="Sponsors"
        choices={choices}
        validate={required()}
        disabled={locked}
        helperText={sponsors === null ? 'Loading…' : locked ? 'Fixed once live' : <span>Not listed? <MuiLink component={Link} to="/sponsors/create" target="_blank">Create a sponsor</MuiLink> (opens in a new tab), then reopen this list.</span>}
        fullWidth
      />
      {warnings.map((w) => <Alert key={w} severity="warning" sx={{ mt: 1 }}>{w}</Alert>)}
      {record?.id && locked && <Typography variant="caption" color="text.secondary">Sponsors are fixed once the campaign is live.</Typography>}
    </Section>
  );
}

/** Why a sponsor may not fit the campaign: inactive, or a contract that does not cover its dates. */
export function sponsorWarning(s: Rec, from: unknown, to: unknown): string | null {
  if (!s.status) return `${s.name} is inactive.`;
  const start = from ? String(new Date(String(from)).toISOString()).slice(0, 10) : null;
  const end = to ? String(new Date(String(to)).toISOString()).slice(0, 10) : null;
  const cFrom = s.fromDateOfContract ? String(s.fromDateOfContract).slice(0, 10) : null;
  const cTo = s.toDateOfContract ? String(s.toDateOfContract).slice(0, 10) : null;
  if (cTo && end && cTo < end) return `${s.name}'s contract ends on ${fmtDate(cTo)}, before the campaign ends (${fmtDate(end)}).`;
  if (cFrom && start && cFrom > start) return `${s.name}'s contract starts on ${fmtDate(cFrom)}, after the campaign starts (${fmtDate(start)}).`;
  return null;
}

function WhereSection({ record, locked }: { record?: Rec; locked: boolean }) {
  const countries = useAll('countries');
  const countryOptions = useMemo(() => toOptions(countries ?? []), [countries]);
  const [countryIds, counties, cityIds] = useWatch({ name: ['countryIds', '_counties', 'cityIds'] }) as [unknown[], string[], unknown[]];
  const selectedCountries = countryOptions.filter((c) => (countryIds ?? []).map(String).includes(String(c.id)));
  const romania = selectedCountries.find((c) => c.name === ROMANIA);
  const others = selectedCountries.filter((c) => c.name !== ROMANIA);

  const loadCities = async (): Promise<Option[]> => {
    const lists: Rec[][] = [];
    if (romania && counties?.length) {
      for (const code of counties) {
        const rows = await fetchAll('cities', { countryId: romania.id, q: `(${code})` }, 1000);
        lists.push(rows.filter((r) => COUNTY_CODE.exec(String(r.name))?.[1] === code));
      }
    }
    for (const c of others) lists.push(await fetchAll('cities', { countryId: c.id }, 1000));
    return toOptions(lists.flat());
  };
  const citiesReady = !!others.length || (!!romania && !!counties?.length);

  return (
    <Section title="Where" subtitle="Countries are required. Leave cities and schools empty to include all of them.">
      <AutocompleteArrayInput source="countryIds" label="Countries" choices={countryOptions} validate={required()} disabled={locked} helperText={countries === null ? 'Loading…' : undefined} fullWidth />
      {romania && (
        <AutocompleteArrayInput
          source="_counties"
          label="Counties (Romania)"
          choices={COUNTY_CHOICES}
          disabled={locked}
          helperText="Narrows the Romanian cities to choose from. Not saved on its own: the cities are."
          fullWidth
        />
      )}
      <DependentMulti
        source="cityIds"
        label="Cities (optional)"
        deps={[countryIds, counties]}
        ready={citiesReady}
        waitText={romania ? 'Pick one or more counties to choose Romanian cities' : 'Pick the countries first'}
        load={loadCities}
        labels={labelMap(record, 'cityIds')}
        disabled={locked}
        hint="Only students in these cities take part"
      />
      <DependentMulti
        source="schoolIds"
        label="Schools (optional)"
        deps={[cityIds]}
        ready={!!cityIds?.length}
        waitText="Pick cities first to choose schools"
        load={async () => toOptions(await fetchForEach('schools', 'cityId', cityIds))}
        labels={labelMap(record, 'schoolIds')}
        disabled={locked}
        hint="Only students of these schools take part"
      />
    </Section>
  );
}

function CurriculumSection({ record, locked }: { record?: Rec; locked: boolean }) {
  const { setValue } = useFormContext();
  const [countryIds, gradeIds, subjectIds, mode, masterIds, mainIds, unitIds] = useWatch({
    name: ['countryIds', 'gradeIds', 'subjectIds', 'lessonSelectionMode', 'masterIds', 'mainIds', 'unitIds'],
  }) as [unknown[], unknown[], unknown[], string, unknown[], unknown[], unknown[]];
  const grades = (gradeIds ?? []).map(String);
  return (
    <Section title="Curriculum" subtitle="Which lessons the campaign's questions come from.">
      <DependentMulti
        source="gradeIds"
        label="Grades"
        deps={[countryIds]}
        ready={!!countryIds?.length}
        waitText="Pick the countries first"
        load={async () => toOptions(await fetchForEach('grades', 'countryId', countryIds))}
        labels={labelMap(record, 'gradeIds')}
        disabled={locked}
        validate={required()}
        describe={(o) => `${o.name}${o.countryName ? ` · ${o.countryName}` : ''}`}
        hint="Grades belong to a country"
      />
      <DependentMulti
        source="subjectIds"
        label="Subjects"
        deps={[gradeIds]}
        ready={!!gradeIds?.length}
        waitText="Pick the grades first"
        load={async () => toOptions(await fetchForEach('subjects', 'gradeId', gradeIds))}
        labels={labelMap(record, 'subjectIds')}
        disabled={locked}
        validate={required()}
      />
      <RadioButtonGroupInput
        source="lessonSelectionMode"
        label="Lesson selection"
        choices={MODES}
        row={false}
        disabled={locked}
        validate={required()}
        onChange={() => ['masterIds', 'mainIds', 'unitIds', 'lessonIds'].forEach((name) => setValue(name, [], { shouldDirty: true }))}
      />
      {mode === 'manual' ? (
        <>
          <DependentMulti
            source="masterIds"
            label="Masters"
            deps={[subjectIds, gradeIds]}
            ready={!!subjectIds?.length}
            waitText="Pick the subjects first"
            load={async () => toOptions((await fetchForEach('masters', 'subjectId', subjectIds)).filter((m) => !grades.length || grades.includes(String(m.gradeId))))}
            labels={labelMap(record, 'masterIds')}
            disabled={locked}
            validate={required()}
          />
          <DependentMulti
            source="mainIds"
            label="Mains"
            deps={[masterIds]}
            ready={!!masterIds?.length}
            waitText="Pick the masters first"
            load={async () => toOptions(await fetchForEach('mains', 'masterId', masterIds))}
            labels={labelMap(record, 'mainIds')}
            disabled={locked}
            validate={required()}
          />
          <DependentMulti
            source="unitIds"
            label="Units"
            deps={[mainIds]}
            ready={!!mainIds?.length}
            waitText="Pick the mains first"
            load={async () => toOptions(await fetchForEach('units', 'mainId', mainIds))}
            labels={labelMap(record, 'unitIds')}
            disabled={locked}
            validate={required()}
          />
          <DependentMulti
            source="lessonIds"
            label="Lessons"
            deps={[unitIds]}
            ready={!!unitIds?.length}
            waitText="Pick the units first"
            load={async () => (await fetchPlanLessons({ unitIds })).map((l) => ({ ...l, disabled: !l.eligible }) as unknown as Option)}
            labels={labelMap(record, 'lessonIds')}
            disabled={locked}
            validate={required()}
            describe={(o) => `${o.name} · ${eligibilityText(o as unknown as { challengeExercises: number })} · ${fmtDate(o.startDate)} – ${fmtDate(o.endDate)}`}
            hint="Only lessons with Challenge exercises can be picked; the questions below show what the selection makes"
          />
        </>
      ) : (
        <AutoLessons record={record} locked={locked} />
      )}
      <QuestionPlanPreview locked={locked} />
    </Section>
  );
}

/**
 * Rails auto_lessons_by_subject: the 10 most recent lessons of the chosen grades and subjects whose
 * dates overlap the last 3 months. Recalculated when grades or subjects change; saved values are kept
 * when the form opens.
 */
function AutoLessons({ record, locked }: { record?: Rec; locked: boolean }) {
  const { setValue } = useFormContext();
  const [gradeIds, subjectIds, lessonIds] = useWatch({ name: ['gradeIds', 'subjectIds', 'lessonIds'] }) as [unknown[], unknown[], unknown[]];
  const [found, setFound] = useState<Rec[] | null>(null);
  const [busy, setBusy] = useState(false);
  const prevKey = useRef<string | null>(null);
  const key = JSON.stringify([uniq(gradeIds), uniq(subjectIds)]);

  const calculate = async (apply: boolean) => {
    if (!gradeIds?.length || !subjectIds?.length) {
      setFound([]);
      if (apply) setValue('lessonIds', [], { shouldDirty: true });
      return;
    }
    setBusy(true);
    try {
      const to = todayIso();
      const d = new Date();
      d.setMonth(d.getMonth() - 3);
      const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const lists = await Promise.all(
        uniq(gradeIds).flatMap((g) => uniq(subjectIds).map((s) => fetchAll('lessons', { gradeId: g, subjectId: s }, 2000))),
      );
      const picked = [...new Map(lists.flat().map((l) => [String(l.id), l])).values()]
        .filter((l) => l.startDate && l.endDate && String(l.startDate) <= to && String(l.endDate) >= from)
        .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)))
        .slice(0, 10);
      setFound(picked);
      if (apply) setValue('lessonIds', picked.map((l) => Number(l.id)), { shouldDirty: true });
    } catch (e) {
      console.error('Auto lessons', e);
      setFound([]);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    const changed = prevKey.current !== null && prevKey.current !== key;
    const first = prevKey.current === null;
    prevKey.current = key;
    if (locked) return;
    // On a new campaign (or when grades/subjects change) the selection follows; a saved one is kept.
    void calculate(changed || (first && !record?.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const selected = new Set(((lessonIds ?? []) as unknown[]).map(String));
  const saved = labelMap(record, 'lessonIds');
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const selectedKey = [...selected].sort().join(',');
  useEffect(() => {
    if (!selected.size) {
      setCounts(new Map());
      return;
    }
    fetchPlanLessons({ ids: [...selected] })
      .then((rows) => setCounts(new Map(rows.map((r) => [String(r.id), r.challengeExercises]))))
      .catch(() => setCounts(new Map()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedKey]);
  const differs = !!found && (found.length !== selected.size || found.some((l) => !selected.has(String(l.id))));
  return (
    <Box sx={{ mt: 1 }}>
      <Alert severity="info" variant="outlined" sx={{ mb: 1 }}>
        Lessons are chosen automatically: the 10 most recent lessons of the chosen grades and subjects that ran in the last 3 months.
      </Alert>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }}>
        <Typography variant="subtitle2">Selected lessons ({selected.size})</Typography>
        {!locked && (
          <MuiButton size="small" startIcon={<RefreshIcon />} disabled={busy || !gradeIds?.length || !subjectIds?.length} onClick={() => calculate(true)}>
            Recalculate
          </MuiButton>
        )}
      </Stack>
      {busy && <LinearProgress sx={{ mb: 1 }} />}
      {!selected.size ? (
        <Typography variant="body2" color={gradeIds?.length && subjectIds?.length && found ? 'error' : 'text.secondary'}>
          {!gradeIds?.length || !subjectIds?.length ? 'Pick grades and subjects to see the lessons.' : found ? 'No lessons of these grades and subjects ran in the last 3 months. Choose other subjects or use Manual.' : ''}
        </Typography>
      ) : (
        <Table size="small">
          <TableBody>
            {[...selected].map((id) => {
              const l = found?.find((x) => String(x.id) === id);
              return (
                <TableRow key={id}>
                  <TableCell sx={{ pl: 0 }}>{l?.name ?? saved.get(id) ?? `Lesson #${id}`}</TableCell>
                  <TableCell sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>{l ? `${fmtDate(l.startDate)} – ${fmtDate(l.endDate)}` : ''}</TableCell>
                  <TableCell align="right" sx={{ whiteSpace: 'nowrap', color: counts.get(id) === 0 ? 'error.main' : 'text.secondary' }}>
                    {counts.has(id) ? eligibilityText({ challengeExercises: counts.get(id)! }) : ''}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {differs && record?.id && !locked && selected.size > 0 && (
        <Typography variant="caption" color="warning.main">The saved selection differs from today's automatic one. Use Recalculate to update it.</Typography>
      )}
      <HiddenRequired source="lessonIds" message="Lessons are required" />
    </Box>
  );
}

/** Shows a field-level "required" error for a value that has no visible input of its own. */
function HiddenRequired({ source, message }: { source: string; message: string }) {
  const { register, formState } = useFormContext();
  useEffect(() => {
    register(source, { validate: (v: unknown) => (Array.isArray(v) && v.length ? true : message) });
  }, [register, source, message]);
  const error = (formState.errors as Rec)[source]?.message;
  return error && formState.isSubmitted ? <Typography variant="caption" color="error">{String(error)}</Typography> : null;
}

function RewardsSection({ ended, live }: { ended: boolean; live: boolean }) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: 'rewards' });
  const rows = (useWatch({ name: 'rewards' }) as Rec[] | undefined) ?? [];
  const gifts = useAll('reward_gifts');
  const giftChoices = (gifts ?? []).map((g) => ({ id: Number(g.id), name: g.name })).sort((a, b) => a.name.localeCompare(b.name));
  const used = new Set(rows.map((r) => Number(r?.rewardType)).filter((n) => !Number.isNaN(n)));
  const nextType = REWARD_TYPES.find((t) => !used.has(t.id))?.id;
  const uniqueType = (value: unknown, all: Rec) =>
    value !== undefined && value !== null && value !== '' && (all.rewards ?? []).filter((r: Rec) => String(r?.rewardType) === String(value)).length > 1
      ? 'This reward type is already used'
      : undefined;
  return (
    <Section
      title="Rewards"
      subtitle="One reward for each of the 4 types is needed to publish. Winners are calculated from the leaderboard when the campaign closes."
      action={!ended && fields.length < REWARD_TYPES.length ? (
        <MuiButton size="small" variant="outlined" startIcon={<AddIcon />} sx={{ whiteSpace: 'nowrap', flexShrink: 0 }} onClick={() => append({ rewardType: nextType, prizeType: 1, winnerCount: 1, xpAmount: null, rewardGiftId: null })}>
          Add reward
        </MuiButton>
      ) : undefined}
    >
      {ended && <Alert severity="info" sx={{ mb: 1 }}>Rewards cannot change once the campaign is closed or has ended.</Alert>}
      {live && !ended && <Alert severity="warning" variant="outlined" sx={{ mb: 1 }}>The campaign is live: reward changes apply to the winners calculated at the end.</Alert>}
      {!fields.length && <Typography variant="body2" color="text.secondary">No rewards yet. You can save a Draft without rewards and add them later.</Typography>}
      <Stack spacing={1}>
        {fields.map((field, i) => {
          const row = rows[i] ?? {};
          return (
            <Box key={field.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 1.5, pb: 0 }}>
              <Stack direction={{ xs: 'column', md: 'row' }} spacing={{ xs: 0, md: 2 }} alignItems={{ md: 'flex-start' }}>
                <SelectInput source={`rewards.${i}.rewardType`} label="Reward type" choices={REWARD_TYPES} validate={[required(), uniqueType]} disabled={ended} helperText={REWARD_TYPES.find((t) => t.id === Number(row.rewardType))?.hint ?? ' '} sx={{ minWidth: 200 }} />
                <SelectInput source={`rewards.${i}.prizeType`} label="Prize" choices={PRIZE_TYPES} validate={required()} disabled={ended} helperText=" " sx={{ minWidth: 150 }} />
                {Number(row.prizeType) === 0 ? (
                  <SelectInput source={`rewards.${i}.rewardGiftId`} label="Gift" choices={giftChoices} validate={required()} disabled={ended} helperText={gifts === null ? 'Loading…' : ' '} sx={{ minWidth: 180 }} />
                ) : (
                  <NumberInput source={`rewards.${i}.xpAmount`} label="XP amount" min={1} step={1} validate={[required(), minValue(1)]} disabled={ended} helperText=" " sx={{ minWidth: 120 }} />
                )}
                <NumberInput source={`rewards.${i}.winnerCount`} label="Winners (top ranks)" min={1} max={10} step={1} validate={[required(), minValue(1), integer]} disabled={ended} helperText="1–10" sx={{ minWidth: 140 }} />
                {!ended && (
                  <Tooltip title="Remove this reward">
                    <IconButton aria-label="Remove reward" onClick={() => remove(i)} sx={{ mt: 1 }}><DeleteOutlineIcon /></IconButton>
                  </Tooltip>
                )}
              </Stack>
            </Box>
          );
        })}
      </Stack>
    </Section>
  );
}

const integer = (value: unknown) => (value === null || value === undefined || value === '' || Number.isInteger(Number(value)) ? (Number(value) > 10 ? 'At most 10 winners' : undefined) : 'Whole numbers only');

function PublishSection({ record, live, ended }: { record?: Rec; live: boolean; ended: boolean }) {
  const isNew = !record?.id;
  const choices = isNew ? CAMPAIGN_STATUS.filter((s) => s.id !== 2) : live ? CAMPAIGN_STATUS.filter((s) => s.id !== 0) : CAMPAIGN_STATUS;
  const publishCheck = (value: unknown, all: Rec) => {
    if (Number(value) !== 1 || Number(record?.status) === 1) return undefined;
    const types = new Set((all.rewards ?? []).map((r: Rec) => Number(r?.rewardType)));
    const missing = REWARD_TYPES.filter((t) => !types.has(t.id)).map((t) => t.name);
    if (missing.length) return `Add a reward for ${missing.join(', ')} before publishing`;
    if (all.toDate && new Date(String(all.toDate)) <= new Date()) return 'The end date has passed: it cannot be published';
    return undefined;
  };
  return (
    <Section title="Publishing">
      <RadioButtonGroupInput
        source="status"
        label="Status"
        choices={choices}
        validate={[required(), publishCheck]}
        disabled={ended}
        helperText={
          ended ? 'Closed or ended: final.'
            : live ? 'Closed ends the campaign NOW: sessions in progress end at once (answers kept), and the winners and rewards are calculated within 5 minutes.'
              : 'Draft: only admins see it. Published: students see it from the start date.'
        }
      />
    </Section>
  );
}

function NotesSection() {
  return (
    <Section title="Internal notes" subtitle="Only admins see these notes. They can be changed at any time.">
      <TextInput source="observationNotes" label="Observation / notes" multiline minRows={3} validate={(v: unknown) => (String(v ?? '').length > 1000 ? 'At most 1000 characters' : undefined)} fullWidth />
    </Section>
  );
}

function CampaignFormBody({ record }: { record?: Rec }) {
  const { live, ended } = campaignLocks(record);
  const locked = live || ended;
  return (
    <Box sx={{ width: '100%', maxWidth: 900 }}>
      <LockBanner record={record} />
      <BasicsSection locked={locked} />
      <ScheduleSection record={record} live={live} ended={ended} />
      <SponsorsSection record={record} locked={locked} />
      <WhereSection record={record} locked={locked} />
      <CurriculumSection record={record} locked={locked} />
      <RewardsSection live={live} ended={ended} />
      <PublishSection record={record} live={live} ended={ended} />
      <NotesSection />
    </Box>
  );
}

// ------------------------------------------------------------------ saving

const sameValue = (a: unknown, b: unknown, field: string) => {
  if (field === 'fromDate' || field === 'toDate') return (a ? new Date(String(a)).getTime() : null) === (b ? new Date(String(b)).getTime() : null);
  if (Array.isArray(a) || Array.isArray(b)) return JSON.stringify(((a as unknown[]) ?? []).map(String)) === JSON.stringify(((b as unknown[]) ?? []).map(String));
  return String(a ?? '') === String(b ?? '');
};

const toIso = (v: unknown) => (v ? new Date(String(v)).toISOString() : v);

function campaignPayload(values: Rec): Rec {
  const out: Rec = {};
  for (const f of CAMPAIGN_FIELDS) if (f in values) out[f] = values[f];
  out.fromDate = toIso(out.fromDate);
  out.toDate = toIso(out.toDate);
  if (out.lessonSelectionMode === 'auto') {
    out.masterIds = [];
    out.mainIds = [];
    out.unitIds = [];
  }
  return out;
}

const rewardPayload = (r: Rec) => ({
  rewardType: Number(r.rewardType),
  prizeType: Number(r.prizeType),
  rewardGiftId: Number(r.prizeType) === 0 ? r.rewardGiftId : null,
  xpAmount: Number(r.prizeType) === 1 ? r.xpAmount : null,
  winnerCount: r.winnerCount,
});

const errorsOf = (e: unknown): Rec | null => ((e as HttpError)?.body?.errors as Rec) ?? null;
const messageOf = (e: unknown) => {
  const errors = errorsOf(e);
  if (errors) return Object.values(errors).map((v) => (typeof v === 'object' && v ? (v as Rec).serverError : v)).filter(Boolean).join(' · ');
  return (e as Error)?.message ?? 'Something went wrong';
};

function useCampaignSave(record?: Rec, savedRewards: Rec[] = []) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const redirect = useRedirect();
  const fail = (e: unknown) => {
    const errors = errorsOf(e);
    const base = errors?.root?.serverError ?? errors?.base;
    if (base || !errors) notify(String(base ?? messageOf(e)), { type: 'error' });
    return errors ?? undefined;
  };

  const saveRewards = async (campaignId: unknown, rows: Rec[]) => {
    const keep = new Set(rows.filter((r) => r.id).map((r) => String(r.id)));
    for (const old of savedRewards.filter((r) => !keep.has(String(r.id)))) {
      await dataProvider.delete('campaign_rewards', { id: old.id, previousData: old as any });
    }
    for (const r of rows.filter((x) => x.id)) {
      const old = savedRewards.find((x) => String(x.id) === String(r.id));
      if (old && REWARD_FIELDS.every((f) => sameValue((rewardPayload(r) as Rec)[f], old[f], f))) continue;
      await dataProvider.update('campaign_rewards', { id: r.id, data: rewardPayload(r), previousData: (old ?? { id: r.id }) as any });
    }
    for (const r of rows.filter((x) => !x.id)) {
      await dataProvider.create('campaign_rewards', { data: { campaignId, ...rewardPayload(r) } });
    }
  };

  return async (values: Rec) => {
    const rewards: Rec[] = values.rewards ?? [];
    const wantsPublish = Number(values.status) === 1 && Number(record?.status ?? 0) !== 1;

    if (!record?.id) {
      // Saved as a Draft first: publishing needs the rewards to exist.
      const data: Rec = { ...campaignPayload(values), audience: ['Students'], status: wantsPublish ? 0 : Number(values.status ?? 0) };
      data.sponsorIds = uniq(data.sponsorIds);
      let created: Rec;
      try {
        created = (await dataProvider.create('campaigns', { data })).data;
      } catch (e) {
        return fail(e);
      }
      try {
        await saveRewards(created.id, rewards);
      } catch (e) {
        notify(`The campaign was saved as a Draft, but a reward could not be saved: ${messageOf(e)}`, { type: 'warning', autoHideDuration: 10000 });
        redirect('edit', 'campaigns', created.id);
        return undefined;
      }
      if (wantsPublish) {
        try {
          await dataProvider.update('campaigns', { id: created.id, data: { status: 1 }, previousData: created });
        } catch (e) {
          notify(`The campaign was saved as a Draft but could not be published: ${messageOf(e)}`, { type: 'warning', autoHideDuration: 10000 });
          redirect('edit', 'campaigns', created.id);
          return undefined;
        }
      }
      notify(wantsPublish ? 'Campaign created and published' : 'Campaign saved as a Draft', { type: 'success' });
      redirect('show', 'campaigns', created.id);
      return undefined;
    }

    // Edit: send only what changed, so unchanged locked fields never trip the "live" checks.
    const payload = campaignPayload(values);
    const changed: Rec = {};
    for (const [k, v] of Object.entries(payload)) if (!sameValue(v, record[k], k)) changed[k] = v;
    if (wantsPublish) delete changed.status;
    const { ended } = campaignLocks(record);
    try {
      if (Object.keys(changed).length) await dataProvider.update('campaigns', { id: record.id, data: changed, previousData: record });
    } catch (e) {
      return fail(e);
    }
    if (!ended) {
      try {
        await saveRewards(record.id, rewards);
      } catch (e) {
        notify(`The campaign was saved, but rewards could not be saved: ${messageOf(e)}`, { type: 'error', autoHideDuration: 10000 });
        return undefined;
      }
    }
    if (wantsPublish) {
      try {
        await dataProvider.update('campaigns', { id: record.id, data: { status: 1 }, previousData: record });
      } catch (e) {
        return fail(e);
      }
    }
    notify(wantsPublish ? 'Campaign saved and published' : 'Campaign saved', { type: 'success' });
    redirect('show', 'campaigns', record.id);
    return undefined;
  };
}

function FormToolbar({ isNew, record }: { isNew: boolean; record?: Rec }) {
  return (
    <Toolbar sx={{ gap: 1, maxWidth: 900, borderRadius: 2 }}>
      <SaveButton label={isNew ? 'Create campaign' : 'Save changes'} />
      <MuiButton component={Link} to={isNew ? '/campaigns' : `/campaigns/${record?.id}/show`}>Cancel</MuiButton>
    </Toolbar>
  );
}

const countiesOf = (record: Rec) =>
  uniq(((record.cityIdsLabels as string[]) ?? []).map((name) => COUNTY_CODE.exec(String(name))?.[1]).filter((c): c is string => !!c));

export function CampaignCreate() {
  const save = useCampaignSave();
  return (
    <Create title="New campaign" component="div">
      <SimpleForm
        onSubmit={save}
        toolbar={<FormToolbar isNew />}
        defaultValues={{ status: 0, lessonSelectionMode: 'auto', rewards: [], sponsorIds: [], countryIds: [], cityIds: [], schoolIds: [], gradeIds: [], subjectIds: [], masterIds: [], mainIds: [], unitIds: [], lessonIds: [] }}
        sx={{ p: 0 }}
      >
        <CampaignFormBody />
      </SimpleForm>
    </Create>
  );
}

function CampaignEditForm() {
  const record = useRecordContext<Rec>();
  const { data: rewards, isPending } = useGetList(
    'campaign_rewards',
    { filter: { campaignId: record?.id }, pagination: { page: 1, perPage: 50 }, sort: { field: 'rewardType', order: 'ASC' } },
    { enabled: !!record?.id },
  );
  const save = useCampaignSave(record, rewards ?? []);
  if (!record || isPending) return <Loading />;
  const initial = { ...record, _counties: countiesOf(record), rewards: (rewards ?? []).map((r) => ({ id: r.id, ...Object.fromEntries(REWARD_FIELDS.map((f) => [f, r[f]])) })) };
  return (
    <SimpleForm record={initial} onSubmit={save} toolbar={<FormToolbar isNew={false} record={record} />} sx={{ p: 0 }}>
      <CampaignFormBody record={record} />
    </SimpleForm>
  );
}

export function CampaignEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} title={<CampaignTitle prefix="Edit" />}>
      <CampaignEditForm />
    </Edit>
  );
}

function CampaignTitle({ prefix = 'Campaign' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${record.name}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

/**
 * Close a live campaign now. The server ends it at once (end date = now, sessions in progress end with their answers kept);
 * Rails' auto-close then finalizes the leaderboard, winners and rewards within 5 minutes.
 */
function CloseNowButton({ record }: { record: Rec }) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = async () => {
    setBusy(true);
    try {
      await dataProvider.update('campaigns', { id: record.id, data: { status: 2 }, previousData: record as any });
      notify('Campaign ended now: winners and rewards are calculated within 5 minutes', { type: 'success' });
      setOpen(false);
      refresh();
    } catch (e) {
      notify(messageOf(e), { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <MuiButton color="warning" variant="outlined" onClick={() => setOpen(true)}>Close now</MuiButton>
      <Confirm
        isOpen={open}
        loading={busy}
        title="Close this campaign now?"
        content="It ends immediately: students in a session are stopped (their answers and XP are kept) and nobody can start it any more. The leaderboard, winners and rewards are calculated within 5 minutes. This cannot be undone."
        confirm="Close now"
        onConfirm={close}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

export function CampaignShow() {
  return (
    <Show component="div" actions={false} title={<CampaignTitle />}>
      <CampaignDetails />
    </Show>
  );
}

function Progress({ r }: { r: Rec }) {
  const from = new Date(r.fromDate).getTime();
  const to = new Date(r.toDate).getTime();
  const pct = Math.min(100, Math.max(0, ((Date.now() - from) / (to - from)) * 100));
  return (
    <Box sx={{ mt: 1.5 }}>
      <LinearProgress variant="determinate" value={pct} sx={{ height: 6, borderRadius: 3 }} />
      <Typography variant="caption" color="text.secondary">{Math.round(pct)}% of the campaign has passed</Typography>
    </Box>
  );
}

function CampaignDetails() {
  const r = useRecordContext<Rec>();
  const { data: rewards } = useGetList(
    'campaign_rewards',
    { filter: { campaignId: r?.id }, pagination: { page: 1, perPage: 50 }, sort: { field: 'rewardType', order: 'ASC' } },
    { enabled: !!r?.id },
  );
  const { data: sponsors } = useGetMany('sponsors', { ids: uniq(r?.sponsorIds ?? []) }, { enabled: !!r?.sponsorIds?.length });
  if (!r) return null;
  const state = campaignState(r);
  const { live, ended } = campaignLocks(r);
  const missing = REWARD_TYPES.filter((t) => !(rewards ?? []).some((x) => Number(x.rewardType) === t.id));
  const audience = uniq(r.audience as string[]);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={2}>
            <Box>
              <Typography variant="caption" color="text.secondary">
                <MuiLink component={Link} to="/campaigns">Campaigns</MuiLink> / #{r.id}
              </Typography>
              <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mt: 0.5 }}>
                <Typography variant="h5">{r.name}</Typography>
                <StateBadge state={state} size="medium" />
                <Chip size="small" variant="outlined" label={`${r.arenaType === 'special' ? 'Special' : 'Periodic'} arena`} />
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>{state.note}</Typography>
            </Box>
            <Stack direction="row" spacing={1} alignItems="flex-start">
              {live && <CloseNowButton record={r} />}
              {!ended && <EditButton label={live ? 'Extend / edit' : 'Edit'} variant="contained" />}
              {ended && <EditButton label="Edit notes" />}
              {!live && !ended && <DeleteWithConfirmButton confirmTitle="Delete this campaign?" confirmContent="Its sponsor links and rewards must be removed first; live or played campaigns cannot be deleted." redirect="list" />}
            </Stack>
          </Stack>
          {live && <Progress r={r} />}
        </CardContent>
      </Card>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Schedule" subtitle={`Shown in your time zone (${TIME_ZONE}).`}>
            <Facts items={[
              ['Start', fmtDateTime(r.fromDate)],
              ['End', fmtDateTime(r.toDate)],
              ['Duration', daysBetween(r.fromDate, r.toDate) || '—'],
              ['Stored status', CAMPAIGN_STATUS.find((s) => s.id === Number(r.status))?.name ?? r.status],
            ]} />
          </Section>

          <Section title="Who and where">
            <Facts columns={1} items={[
              ['Audience', audience.some((a) => a.toLowerCase() !== 'students')
                ? <span>Students <Muted>(saved as “{audience.join(', ')}” by the old admin; only students take part)</Muted></span>
                : 'Students'],
              ['Countries', <ChipList key="c" ids={r.countryIds} labels={r.countryIdsLabels} />],
              ['Cities', <ChipList key="ci" ids={r.cityIds} labels={r.cityIdsLabels} empty="All cities" />],
              ['Schools', <ChipList key="s" ids={r.schoolIds} labels={r.schoolIdsLabels} empty="All schools" />],
            ]} />
          </Section>

          <Section title="Curriculum" subtitle={r.lessonSelectionMode === 'manual' ? 'Lessons picked by hand.' : 'Lessons chosen automatically from the grades and subjects.'}>
            <Facts columns={1} items={[
              ['Lesson selection', r.lessonSelectionMode === 'manual' ? 'Manual' : 'Auto'],
              ['Grades', <ChipList key="g" ids={r.gradeIds} labels={r.gradeIdsLabels} />],
              ['Subjects', <ChipList key="su" ids={r.subjectIds} labels={r.subjectIdsLabels} />],
              ...(r.lessonSelectionMode === 'manual'
                ? ([
                  ['Masters', <ChipList key="m" ids={r.masterIds} labels={r.masterIdsLabels} />],
                  ['Mains', <ChipList key="ma" ids={r.mainIds} labels={r.mainIdsLabels} />],
                  ['Units', <ChipList key="u" ids={r.unitIds} labels={r.unitIdsLabels} />],
                ] as Array<[string, ReactNode]>)
                : []),
              [`Lessons (${uniq(r.lessonIds).length})`, <ChipList key="l" ids={r.lessonIds} labels={r.lessonIdsLabels} empty="No lessons" />],
            ]} />
          </Section>

          <FrozenQuestions record={r} />
        </Box>

        <Box>
          <Section title="Sponsors">
            {!sponsors?.length ? (
              <Typography variant="body2" color="text.secondary">No sponsors</Typography>
            ) : (
              <Stack spacing={1}>
                {sponsors.map((s) => {
                  const warning = sponsorWarning(s, r.fromDate, r.toDate);
                  return (
                    <Box key={s.id} sx={{ border: 1, borderColor: 'divider', borderRadius: 2, p: 1.25 }}>
                      <Stack direction="row" justifyContent="space-between" alignItems="center" gap={1} flexWrap="wrap">
                        <MuiLink component={Link} to={`/sponsors/${s.id}/show`} sx={{ fontWeight: 600 }}>{s.name}</MuiLink>
                        <StateBadge state={sponsorState(s)} />
                      </Stack>
                      <Typography variant="caption" color="text.secondary">{s.typeOfSponsor} · contract {fmtDate(s.fromDateOfContract)} – {fmtDate(s.toDateOfContract)}</Typography>
                      {warning && <Typography variant="caption" color="warning.main" sx={{ display: 'block' }}>{warning}</Typography>}
                    </Box>
                  );
                })}
              </Stack>
            )}
          </Section>

          <Section title="Reward setup" subtitle="What each reward type gives. Winners and claims are below.">
            {missing.length > 0 && Number(r.status) === 0 && (
              <Alert severity="warning" sx={{ mb: 1 }}>Missing before it can be published: {missing.map((t) => t.name).join(', ')}.</Alert>
            )}
            {!rewards?.length ? (
              <Typography variant="body2" color="text.secondary">No rewards configured.</Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ pl: 0 }}>Type</TableCell>
                    <TableCell>Prize</TableCell>
                    <TableCell align="right">Winners</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {rewards.map((x) => (
                    <TableRow key={x.id}>
                      <TableCell sx={{ pl: 0 }}>{typeName(x.rewardType)}</TableCell>
                      <TableCell>{Number(x.prizeType) === 0 ? (x.rewardGiftIdLabel ?? `Gift #${x.rewardGiftId}`) : `${x.xpAmount} XP`}</TableCell>
                      <TableCell align="right">Top {x.winnerCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Section>

          <Section title="Internal notes">
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }} color={r.observationNotes ? 'text.primary' : 'text.secondary'}>{r.observationNotes || 'No notes'}</Typography>
          </Section>

          <Section title="Record">
            <Facts items={[
              ['Created', fmtDateTime(r.createdAt)],
              ['Last updated', fmtDateTime(r.updatedAt)],
              ['Leaderboard finalized', r.leaderboardFinalized ? 'Yes' : 'No'],
              ['ID', `#${r.id}`],
            ]} />
          </Section>
        </Box>
      </Box>

      <Box id="rewards" sx={{ mt: 1 }}>
        <CampaignRewardsPanel key={String(r.status)} campaignId={r.id} />
      </Box>
    </Box>
  );
}
