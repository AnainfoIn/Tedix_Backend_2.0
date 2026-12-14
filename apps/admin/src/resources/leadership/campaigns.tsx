import { Alert, AlertTitle, Box, Button as MuiButton, Card, CardContent, Checkbox, Chip, IconButton, LinearProgress, Link as MuiLink, Stack, Table, TableBody, TableCell, TableHead, TableRow, TextField, Tooltip, Typography } from '@mui/material';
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
import { REWARD_TYPES } from './rewardTypes';
import { apiFetch } from '../../api';
import { FrozenQuestions, PlanLessonOption, QuestionPlanPreview } from './CampaignQuestions';
import {
  CAMPAIGN_STATUS, ChipList, Facts, Muted, Option, Rec, Section, StateBadge, TIME_ZONE, campaignLocks, campaignState, fetchAll,
  fetchForEach, fmtDate, fmtDateTime, sponsorState, startOfToday, toOptions, todayIso, uniq,
} from './shared';

// ------------------------------------------------------------------ constants (from the Rails models)

export { REWARD_TYPES };
const PRIZE_TYPES = [
  { id: 0, name: 'Physical prize' },
  { id: 1, name: 'XP points' },
];
const ARENA_TYPES = [
  { id: 'periodic', name: 'Periodic' },
  { id: 'special', name: 'Special' },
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
  // Only sponsors that can be shown now: Active and inside their contract today. The ones already on the campaign stay
  // listed (with why they no longer qualify), so a saved campaign never loses a sponsor by being opened.
  const today = todayIso();
  const usable = (s: Rec) => !!s.status && String(s.fromDateOfContract ?? '').slice(0, 10) <= today && String(s.toDateOfContract ?? '').slice(0, 10) >= today;
  const choices = (sponsors ?? [])
    .filter((s) => usable(s) || selected.includes(String(s.id)))
    .map((s) => ({
      id: Number(s.id),
      name: `${s.name}${usable(s) ? '' : !s.status ? ' (inactive)' : ' (contract not current)'} · contract ${fmtDate(s.fromDateOfContract)} – ${fmtDate(s.toDateOfContract)}`,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const warnings = (sponsors ?? [])
    .filter((s) => selected.includes(String(s.id)))
    .map((s) => sponsorWarning(s, from, to))
    .filter((w): w is string => !!w);
  return (
    <Section title="Sponsors" subtitle="At least one. Only active sponsors whose contract covers today can be added.">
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
    <Section title="Where" subtitle="Who takes part, within the countries chosen above. Leave cities and schools empty to include all of them.">
      {!selectedCountries.length && <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>Pick the countries in Curriculum first.</Typography>}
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

/** The options of one curriculum level for several parents at once (GET /campaign-plan/levels). */
const levelOptions = async (level: string, parents: Record<string, unknown[] | undefined>): Promise<Option[]> => {
  const q = new URLSearchParams({ level });
  for (const [k, v] of Object.entries(parents)) if (v?.length) q.set(k, uniq(v).join(','));
  return (await apiFetch<Rec[]>(`/campaign-plan/levels?${q}`)).map((r) => ({ ...r, id: Number(r.id), name: String(r.name ?? `#${r.id}`) }));
};

/**
 * Curriculum, the same chain as a weekly challenge, with several choices at every level: Countries > Grades > Subjects,
 * then optionally Masters > Mains > Units to narrow it, then the Lessons. Countries, grades and subjects are enough: the
 * lessons are then selected automatically (see CampaignLessons), and the admin can add or remove lessons.
 */
function CurriculumSection({ record, locked }: { record?: Rec; locked: boolean }) {
  const countries = useAll('countries');
  const countryOptions = useMemo(() => toOptions(countries ?? []), [countries]);
  const [countryIds, gradeIds, subjectIds, masterIds, mainIds] = useWatch({
    name: ['countryIds', 'gradeIds', 'subjectIds', 'masterIds', 'mainIds'],
  }) as [unknown[], unknown[], unknown[], unknown[], unknown[]];
  return (
    <Section title="Curriculum" subtitle="Which lessons the campaign's questions come from. Pick countries, grades and subjects: the lessons are then selected for you, and you can change them.">
      <AutocompleteArrayInput source="countryIds" label="Countries" choices={countryOptions} validate={required()} disabled={locked}
        helperText={countries === null ? 'Loading…' : 'Also who takes part (cities and schools below narrow it)'} fullWidth />
      <DependentMulti
        source="gradeIds"
        label="Grades"
        deps={[countryIds]}
        ready={!!countryIds?.length}
        waitText="Pick the countries first"
        load={() => levelOptions('grades', { countryIds })}
        labels={labelMap(record, 'gradeIds')}
        disabled={locked}
        validate={required()}
        describe={(o) => `${o.name}${o.countryName && (countryIds?.length ?? 0) > 1 ? ` · ${o.countryName}` : ''}`}
      />
      <DependentMulti
        source="subjectIds"
        label="Subjects"
        deps={[gradeIds, countryIds]}
        ready={!!gradeIds?.length}
        waitText="Pick the grades first"
        load={() => levelOptions('subjects', { gradeIds, countryIds })}
        labels={labelMap(record, 'subjectIds')}
        disabled={locked}
        validate={required()}
        describe={(o) => `${o.name}${o.countryName && (countryIds?.length ?? 0) > 1 ? ` · ${o.countryName}` : ''}`}
      />
      <Box sx={{ mt: 1, mb: 1, p: 1.5, border: 1, borderColor: 'divider', borderRadius: 2 }}>
        <Typography variant="subtitle2">Narrow down (optional)</Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
          Leave empty to use every master, main and unit of the subjects. Each level narrows the lessons offered below.
        </Typography>
        <DependentMulti
          source="masterIds"
          label="Masters"
          deps={[subjectIds, gradeIds]}
          ready={!!subjectIds?.length && !!gradeIds?.length}
          waitText="Pick the subjects first"
          load={() => levelOptions('masters', { gradeIds, subjectIds })}
          labels={labelMap(record, 'masterIds')}
          disabled={locked}
          describe={(o) => `${o.name}${o.gradeName && (gradeIds?.length ?? 0) > 1 ? ` · ${o.gradeName}` : ''}`}
        />
        <DependentMulti
          source="mainIds"
          label="Mains"
          deps={[masterIds]}
          ready={!!masterIds?.length}
          waitText="Pick masters to narrow by main"
          load={() => levelOptions('mains', { masterIds })}
          labels={labelMap(record, 'mainIds')}
          disabled={locked}
          describe={(o) => `${o.name}${o.masterName && (masterIds?.length ?? 0) > 1 ? ` · ${o.masterName}` : ''}`}
        />
        <DependentMulti
          source="unitIds"
          label="Units"
          deps={[mainIds]}
          ready={!!mainIds?.length}
          waitText="Pick mains to narrow by unit"
          load={() => levelOptions('units', { mainIds })}
          labels={labelMap(record, 'unitIds')}
          disabled={locked}
          describe={(o) => `${o.name}${o.mainName && (mainIds?.length ?? 0) > 1 ? ` · ${o.mainName}` : ''}`}
        />
      </Box>
      <CampaignLessons record={record} locked={locked} />
      <QuestionPlanPreview locked={locked} />
    </Section>
  );
}

type ScopeLesson = PlanLessonOption & { auto: boolean; countryId: number | null };

/**
 * The lessons: every lesson of the chosen countries, grades and subjects (narrowed by masters, mains and units when
 * picked). The automatic selection (eligible lessons that ran in the last 3 months, the most recent 10; else the most
 * recent eligible ones) is ticked when the scope changes, on a new campaign or when asked (Reset); the admin can tick or
 * untick any eligible lesson. A saved campaign keeps its lessons when opened. Lessons without Challenge exercises can't
 * be used (they make no questions): they are listed apart, not selectable.
 */
function CampaignLessons({ record, locked }: { record?: Rec; locked: boolean }) {
  const { setValue } = useFormContext();
  const [countryIds, gradeIds, subjectIds, masterIds, mainIds, unitIds, lessonIds] = useWatch({
    name: ['countryIds', 'gradeIds', 'subjectIds', 'masterIds', 'mainIds', 'unitIds', 'lessonIds'],
  }) as unknown[][];
  const ready = !!countryIds?.length && !!gradeIds?.length && !!subjectIds?.length;
  const scope = { countryIds, gradeIds, subjectIds, masterIds, mainIds, unitIds };
  const key = JSON.stringify(Object.values(scope).map((v) => uniq(v ?? []).map(String).sort()));
  const [rows, setRows] = useState<ScopeLesson[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState('');
  const [showIneligible, setShowIneligible] = useState(false);
  const prevKey = useRef<string | null>(null);
  const selected = new Set(((lessonIds ?? []) as unknown[]).map(String));
  const autoIds = (rows ?? []).filter((l) => l.auto).map((l) => l.id);
  const setLessons = (ids: number[]) => setValue('lessonIds', ids, { shouldDirty: true, shouldValidate: true });

  useEffect(() => {
    const first = prevKey.current === null;
    const changed = !first && prevKey.current !== key;
    prevKey.current = key;
    if (!ready) {
      setRows([]);
      if (changed && !locked) setLessons([]);
      return;
    }
    let live = true;
    setBusy(true);
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(scope)) if (v?.length) params.set(k, uniq(v).join(','));
    apiFetch<ScopeLesson[]>(`/campaign-plan/lessons?${params}`)
      .then((list) => {
        if (!live) return;
        setRows(list);
        // The selection follows the scope: when it changed, and on a new campaign with nothing picked yet.
        const fresh = !record?.id && !((lessonIds ?? []) as unknown[]).length;
        if (!locked && (changed || (first && fresh))) setLessons(list.filter((l) => l.auto).map((l) => l.id));
      })
      .catch(() => live && setRows([]))
      .finally(() => live && setBusy(false));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const inScope = new Set((rows ?? []).map((l) => String(l.id)));
  const saved = labelMap(record, 'lessonIds');
  const outside = [...selected].filter((id) => !inScope.has(id));
  const eligible = (rows ?? []).filter((l) => l.eligible);
  const ineligible = (rows ?? []).filter((l) => !l.eligible);
  const text = q.trim().toLowerCase();
  const shown = eligible.filter((l) => !text || l.name.toLowerCase().includes(text) || String(l.unitName ?? '').toLowerCase().includes(text));
  const isAuto = rows !== null && autoIds.length === selected.size && autoIds.every((id) => selected.has(String(id)));
  const toggle = (id: number) => setLessons(selected.has(String(id)) ? [...selected].map(Number).filter((x) => x !== id) : [...[...selected].map(Number), id]);
  return (
    <Box sx={{ mt: 1 }}>
      <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 0.5 }} gap={1} flexWrap="wrap">
        <Stack direction="row" alignItems="center" gap={1}>
          <Typography variant="subtitle2">Lessons ({selected.size} selected)</Typography>
          {ready && rows !== null && selected.size > 0 && (
            <Chip size="small" color={isAuto ? 'success' : 'default'} variant="outlined" label={isAuto ? 'Automatic' : 'Customised'} />
          )}
        </Stack>
        {!locked && ready && (
          <MuiButton size="small" startIcon={<RefreshIcon />} disabled={busy || !rows || isAuto} onClick={() => setLessons(autoIds)}>
            Reset to automatic
          </MuiButton>
        )}
      </Stack>
      <Typography variant="caption" color="text.secondary" component="div" sx={{ mb: 1 }}>
        Selected automatically: the lessons with Challenge exercises that ran in the last 3 months (the 10 most recent; when none did, the most recent ones).
        Tick or untick lessons to change the selection.
      </Typography>
      {busy && <LinearProgress sx={{ mb: 1 }} />}
      {!ready ? (
        <Typography variant="body2" color="text.secondary">Pick countries, grades and subjects to see the lessons.</Typography>
      ) : rows !== null && !eligible.length ? (
        <Alert severity="warning">No lesson of this selection has Challenge exercises{ineligible.length ? ` (${ineligible.length} lesson${ineligible.length === 1 ? '' : 's'} without)` : ''}: choose other subjects or narrow differently.</Alert>
      ) : (
        <>
          {eligible.length > 8 && (
            <TextField size="small" placeholder="Filter lessons by name or unit" value={q} onChange={(e) => setQ(e.target.value)} sx={{ mb: 1 }} fullWidth />
          )}
          <Box sx={{ maxHeight: 360, overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: 1 }}>
            <Table size="small" stickyHeader>
              <TableHead>
                <TableRow>
                  <TableCell padding="checkbox" />
                  <TableCell>Lesson</TableCell>
                  <TableCell>Unit</TableCell>
                  <TableCell>Dates</TableCell>
                  <TableCell align="right">Challenge exercises</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {shown.map((l) => (
                  <TableRow key={l.id} hover={!locked} onClick={() => !locked && toggle(l.id)} sx={{ cursor: locked ? 'default' : 'pointer' }}>
                    <TableCell padding="checkbox"><Checkbox size="small" checked={selected.has(String(l.id))} disabled={locked} /></TableCell>
                    <TableCell>
                      {l.name}
                      {l.auto && <Chip size="small" variant="outlined" label="auto" sx={{ ml: 0.75, height: 18, fontSize: 11 }} />}
                    </TableCell>
                    <TableCell sx={{ color: 'text.secondary' }}>{l.unitName ?? '—'}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap', color: 'text.secondary' }}>{l.startDate ? `${fmtDate(l.startDate)} – ${fmtDate(l.endDate)}` : 'No dates'}</TableCell>
                    <TableCell align="right">{l.challengeExercises}</TableCell>
                  </TableRow>
                ))}
                {!shown.length && rows !== null && (
                  <TableRow><TableCell colSpan={5}><Typography variant="body2" color="text.secondary">No lesson matches “{q}”.</Typography></TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </Box>
          {ineligible.length > 0 && (
            <Box sx={{ mt: 0.5 }}>
              <MuiLink component="button" type="button" variant="caption" onClick={() => setShowIneligible((v) => !v)}>
                {showIneligible ? 'Hide' : 'Show'} {ineligible.length} lesson{ineligible.length === 1 ? '' : 's'} without Challenge exercises (not eligible)
              </MuiLink>
              {showIneligible && (
                <Typography variant="caption" color="text.secondary" component="div">{ineligible.map((l) => l.name).join(' · ')}</Typography>
              )}
            </Box>
          )}
        </>
      )}
      {outside.length > 0 && (
        <Alert severity="info" variant="outlined" sx={{ mt: 1 }}
          action={!locked ? <MuiButton size="small" onClick={() => setLessons([...selected].filter((id) => inScope.has(id)).map(Number))}>Remove</MuiButton> : undefined}>
          {outside.length} saved lesson{outside.length === 1 ? ' is' : 's are'} outside this selection: {outside.map((id) => saved.get(id) ?? `Lesson #${id}`).join(', ')}.
        </Alert>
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
      <CurriculumSection record={record} locked={locked} />
      <WhereSection record={record} locked={locked} />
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

/** The fields that decide lesson_selection_mode. */
const SELECTION_FIELDS = ['masterIds', 'mainIds', 'unitIds', 'lessonIds'];

function campaignPayload(values: Rec, record?: Rec): Rec {
  const out: Rec = {};
  for (const f of CAMPAIGN_FIELDS) if (f in values) out[f] = values[f];
  out.fromDate = toIso(out.fromDate);
  out.toDate = toIso(out.toDate);
  // Rails lesson_selection_mode: manual when the lessons were narrowed down to units (masters, mains and units all
  // picked: what Rails requires of manual), else auto (grades, subjects and lessons). Both keep the lessons chosen here.
  // Worked out only for a new campaign or when those levels or the lessons change: an existing campaign keeps its saved
  // mode otherwise (some were saved as manual without masters, mains or units; the mode is locked once live).
  const levelsChanged = !record?.id || SELECTION_FIELDS.some((f) => !sameValue(out[f], record[f], f));
  if ('lessonIds' in out) {
    out.lessonSelectionMode = levelsChanged
      ? [out.masterIds, out.mainIds, out.unitIds].every((v) => Array.isArray(v) && v.length) ? 'manual' : 'auto'
      : record?.lessonSelectionMode;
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
    const payload = campaignPayload(values, record);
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

          <Section title="Curriculum" subtitle="Countries, grades and subjects, optionally narrowed by masters, mains and units; then the lessons.">
            <Facts columns={1} items={[
              ['Countries', <ChipList key="co" ids={r.countryIds} labels={r.countryIdsLabels} />],
              ['Grades', <ChipList key="g" ids={r.gradeIds} labels={r.gradeIdsLabels} />],
              ['Subjects', <ChipList key="su" ids={r.subjectIds} labels={r.subjectIdsLabels} />],
              ['Masters', <ChipList key="m" ids={r.masterIds} labels={r.masterIdsLabels} empty="All" />],
              ['Mains', <ChipList key="ma" ids={r.mainIds} labels={r.mainIdsLabels} empty="All" />],
              ['Units', <ChipList key="u" ids={r.unitIds} labels={r.unitIdsLabels} empty="All" />],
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
