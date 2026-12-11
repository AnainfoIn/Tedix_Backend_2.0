import { Alert, Box, Button as MuiButton, Card, CardContent, Chip, Link as MuiLink, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography } from '@mui/material';
import { ReactNode, useEffect, useMemo, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import {
  AutocompleteArrayInput, AutocompleteInput, BooleanInput, Create, CreateButton, Datagrid, DateInput, DeleteWithConfirmButton, Edit,
  EditButton, ExportButton, FilterButton, FunctionField, List, Loading, NullableBooleanInput, ReferenceInput,
  SaveButton, SearchInput, SelectInput, Show, SimpleForm, TextInput, Toolbar, TopToolbar, email, maxLength, minLength, regex,
  required, useGetMany, useListContext, useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { ChipList, Facts, IMAGE_RULE, ImagePicker, ImageRule, ImageView, Muted, Rec, Section, StateBadge, campaignLocks, campaignState, fetchAll, fmtDate, fmtDateTime, imageSizeCheck, sponsorState, todayIso } from './shared';

// ------------------------------------------------------------------ constants (from the Rails model)

/** Stored values; the app's leaderboard filters on them ('SMB', 'Corporate', 'Others'), so they are kept as they are. */
const SPONSOR_TYPES = [
  { id: 'NonProfit', name: 'Non-profit' },
  { id: 'SMB', name: 'SMB (small or medium business)' },
  { id: 'GOV (City Hall)', name: 'Government (City Hall)' },
  { id: 'Corporate', name: 'Corporate' },
  { id: 'Others', name: 'Others' },
];
const typeLabel = (v: unknown) => SPONSOR_TYPES.find((t) => t.id === v)?.name ?? String(v ?? '—');

/** Where the sponsor appears in the app (Monetization::SponsorPlacementService). */
const PLACEMENTS: Array<{ field: string; label: string; group: 'Pages' | 'Games' }> = [
  { field: 'allPagesSupportPromo', label: 'All pages', group: 'Pages' },
  { field: 'selectedMainPages', label: 'Selected main pages', group: 'Pages' },
  { field: 'logoOnGeneralPage', label: 'Logo on the general page', group: 'Pages' },
  { field: 'logoOnDedicatedSpace', label: 'Logo in the dedicated space', group: 'Pages' },
  { field: 'notificationsEnabled', label: 'Notifications', group: 'Pages' },
  { field: 'puzzleMix', label: 'Puzzle Mix', group: 'Games' },
  { field: 'weeklyChallenge', label: 'Weekly Challenge', group: 'Games' },
  { field: 'trainingArena', label: 'Training Arena', group: 'Games' },
  { field: 'periodicArena', label: 'Periodic Arena', group: 'Games' },
  { field: 'specialArena', label: 'Special Arena', group: 'Games' },
];
const placementsOn = (r: Rec) => PLACEMENTS.filter((p) => r?.[p.field] === true);

const SPONSOR_FIELDS = [
  'name', 'typeOfSponsor', 'countryId', 'cityId', 'contactName', 'email', 'mobileNumber', 'fromDateOfContract', 'toDateOfContract',
  'status', 'message', 'ctaLink', 'bannerImage', 'messageDescription', 'observationNotes',
  ...PLACEMENTS.map((p) => p.field),
];

// ------------------------------------------------------------------ list

function StatusTabs() {
  const { filterValues, setFilters } = useListContext();
  const d = new Date();
  d.setDate(d.getDate() - 1);
  const yesterday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const today = todayIso();
  const views: Array<[string, string, Rec]> = [
    ['all', 'All', {}],
    ['active', 'Active', { status: true, toDateOfContract_gte: today }],
    ['expired', 'Contract expired', { toDateOfContract_lte: yesterday }],
    ['inactive', 'Inactive', { status: false }],
  ];
  const managed = ['status', 'toDateOfContract_gte', 'toDateOfContract_lte'];
  const rest = Object.fromEntries(Object.entries(filterValues).filter(([k]) => !managed.includes(k)));
  const current = views.find(([, , f]) => managed.every((k) => String(filterValues[k] ?? '') === String(f[k] ?? '')))?.[0];
  return (
    <Stack direction="row" gap={1} flexWrap="wrap" sx={{ px: 2, pt: 1.5, pb: 0.5 }}>
      {views.map(([key, label, f]) => (
        <Chip key={key} label={label} clickable color={current === key ? 'primary' : 'default'} variant={current === key ? 'filled' : 'outlined'} onClick={() => setFilters({ ...rest, ...f }, {})} />
      ))}
    </Stack>
  );
}

const listFilters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search name or contact" />,
  <SelectInput key="typeOfSponsor" source="typeOfSponsor" label="Type" choices={SPONSOR_TYPES} />,
  <ReferenceInput key="countryId" source="countryId" reference="countries" perPage={50}>
    <AutocompleteInput label="Country" optionText="name" filterToQuery={(q: string) => ({ q })} />
  </ReferenceInput>,
  <NullableBooleanInput key="status" source="status" label="Active" />,
];

function EmptySponsors() {
  return (
    <Card sx={{ mt: 2, maxWidth: 560 }}>
      <CardContent>
        <Typography variant="h6">No sponsors yet</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 2 }}>
          Sponsors support campaigns and can appear in the app (banners, logos, game screens) while their contract runs.
        </Typography>
        <CreateButton variant="contained" label="Add the first sponsor" />
      </CardContent>
    </Card>
  );
}

export function SponsorList() {
  return (
    <List
      filters={listFilters}
      actions={<TopToolbar><FilterButton /><CreateButton label="New sponsor" /><ExportButton /></TopToolbar>}
      sort={{ field: 'name', order: 'ASC' }}
      title="Sponsors"
      empty={<EmptySponsors />}
    >
      <StatusTabs />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="Sponsor" sortBy="name" render={(r: Rec) => (
          <Box sx={{ minWidth: 160 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">{typeLabel(r.typeOfSponsor)}</Typography>
          </Box>
        )} />
        <FunctionField label="Status" sortBy="status" render={(r: Rec) => <StateBadge state={sponsorState(r)} />} />
        <FunctionField label="Contract" sortBy="toDateOfContract" render={(r: Rec) => (
          <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r.fromDateOfContract)} → {fmtDate(r.toDateOfContract)}</Typography>
        )} />
        <FunctionField label="Location" sortable={false} render={(r: Rec) => (
          <Box>
            <Typography variant="body2">{r.countryIdLabel ?? '—'}</Typography>
            {r.cityIdLabel && <Typography variant="caption" color="text.secondary">{r.cityIdLabel}</Typography>}
          </Box>
        )} />
        <FunctionField label="Contact" sortBy="contactName" render={(r: Rec) => (
          <Box>
            <Typography variant="body2">{r.contactName}</Typography>
            {r.email && <Typography variant="caption" color="text.secondary">{r.email}</Typography>}
          </Box>
        )} />
        <FunctionField label="Campaigns" sortable={false} render={(r: Rec) => <Typography variant="body2">{new Set((r.campaignIds ?? []).map(String)).size}</Typography>} />
        <FunctionField label="In the app" sortable={false} render={(r: Rec) => {
          const on = placementsOn(r);
          return on.length ? (
            <Tooltip title={on.map((p) => p.label).join(', ')}><Typography variant="body2">{on.length} placement{on.length === 1 ? '' : 's'}</Typography></Tooltip>
          ) : <Muted>None</Muted>;
        }} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

/** Banner rule from the Rails model: jpeg/png, at most 5 MB, about 250×50 px (±10%). */
const BANNER_RULE: ImageRule = { ...IMAGE_RULE, expected: { width: [225, 275], height: [45, 55], text: 'about 250 × 50 px (225–275 × 45–55)' } };

const bannerNeeded = (value: unknown, all: Rec) =>
  placementsOn(all).length && !value ? 'A banner image is needed when the sponsor is shown anywhere in the app' : undefined;

const contractEnd = (value: unknown, all: Rec) =>
  value && all.fromDateOfContract && String(value).slice(0, 10) < String(all.fromDateOfContract).slice(0, 10) ? 'The contract end must be on or after its start' : undefined;

const phone = regex(/^\+?[0-9 ()-]{8,20}$/, 'Use international format, for example +40712345678');

/** City of the chosen country, searched on the server (Romania has over 6,000). Cleared when the country changes. */
function CityInput() {
  const countryId = useWatch({ name: 'countryId' });
  return (
    <ReferenceInput source="cityId" reference="cities" filter={{ countryId: countryId ?? 0 }} perPage={50} sort={{ field: 'name', order: 'ASC' }}>
      <AutocompleteInput
        key={String(countryId)}
        label="City (optional)"
        optionText="name"
        filterToQuery={(q: string) => ({ q })}
        disabled={!countryId}
        helperText={countryId ? 'Type to search, e.g. “(CJ)” for the cities of Cluj county' : 'Pick the country first'}
        fullWidth
      />
    </ReferenceInput>
  );
}

function CountryInput() {
  const { setValue } = useFormContext();
  return (
    <ReferenceInput source="countryId" reference="countries" perPage={50} sort={{ field: 'name', order: 'ASC' }}>
      <AutocompleteInput label="Country" optionText="name" filterToQuery={(q: string) => ({ q })} validate={required()} onChange={() => setValue('cityId', null, { shouldDirty: true })} fullWidth />
    </ReferenceInput>
  );
}

function ContractNote() {
  const [from, to, status] = useWatch({ name: ['fromDateOfContract', 'toDateOfContract', 'status'] });
  const state = sponsorState({ fromDateOfContract: from, toDateOfContract: to, status });
  return (
    <Stack direction="row" spacing={1} alignItems="center" sx={{ mt: 0.5 }}>
      <StateBadge state={state} />
      <Typography variant="body2" color="text.secondary">{state.note}</Typography>
    </Stack>
  );
}

function PlacementInputs() {
  const values = useWatch({ name: PLACEMENTS.map((p) => p.field) }) as boolean[];
  const count = values.filter(Boolean).length;
  return (
    <Box>
      {(['Pages', 'Games'] as const).map((group) => (
        <Box key={group} sx={{ mb: 1 }}>
          <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{group === 'Pages' ? 'App pages' : 'Games and arenas'}</Typography>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, columnGap: 2 }}>
            {PLACEMENTS.filter((p) => p.group === group).map((p) => <BooleanInput key={p.field} source={p.field} label={p.label} helperText={false} />)}
          </Box>
        </Box>
      ))}
      <Typography variant="body2" color="text.secondary">
        {count ? `Shown in ${count} place${count === 1 ? '' : 's'} while active and within the contract.` : 'Not shown anywhere in the app.'}
      </Typography>
    </Box>
  );
}

/** Live, ended or closed campaigns keep their sponsors (Rails locks them), so their links are never edited here. */
const isFixed = (c: Rec) => {
  const { live, ended } = campaignLocks(c);
  return live || ended;
};

/**
 * All campaigns, loaded before the form opens, so the links of locked campaigns are known when saving.
 * `null` while loading; `undefined` if they could not be loaded (then the links are not sent at all).
 */
function useCampaigns() {
  const [campaigns, setCampaigns] = useState<Rec[] | null | undefined>(null);
  useEffect(() => {
    let live = true;
    fetchAll('campaigns', {}, 5000, { field: 'fromDate', order: 'DESC' })
      .then((rows) => live && setCampaigns(rows))
      .catch(() => live && setCampaigns(undefined));
    return () => {
      live = false;
    };
  }, []);
  return campaigns;
}

function CampaignLinks({ campaigns, fixedIds }: { campaigns?: Rec[] | null; fixedIds: number[] }) {
  const status = useWatch({ name: 'status' });
  if (campaigns === undefined) return <Alert severity="error">Campaigns could not be loaded, so campaign links are left unchanged.</Alert>;
  const fixed = (campaigns ?? []).filter((c) => fixedIds.includes(Number(c.id)));
  const open = (campaigns ?? []).filter((c) => !isFixed(c));
  return (
    <Box>
      {!status && <Alert severity="info" variant="outlined" sx={{ mb: 1 }}>Inactive sponsors cannot be picked in the campaign form.</Alert>}
      <AutocompleteArrayInput
        source="_openCampaignIds"
        label="Campaigns (Draft or Scheduled)"
        choices={open.map((c) => ({ id: Number(c.id), name: `${c.name} · ${campaignState(c).label} · ${fmtDate(c.fromDate)} – ${fmtDate(c.toDate)}` }))}
        helperText={campaigns === null ? 'Loading…' : 'Campaigns that have not started yet. A sponsor can support several campaigns.'}
        fullWidth
      />
      {fixed.length > 0 && (
        <Box sx={{ mt: 1 }}>
          <Typography variant="subtitle2">Live, ended or closed campaigns ({fixed.length})</Typography>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5 }}>Kept as they are: a campaign's sponsors cannot change once it is live.</Typography>
          <Stack direction="row" gap={0.5} flexWrap="wrap">
            {fixed.map((c) => <Chip key={c.id} size="small" label={`${c.name} · ${campaignState(c).label}`} />)}
          </Stack>
        </Box>
      )}
    </Box>
  );
}

/** Splits the saved links into locked ones (kept as they are) and editable ones (the form's value). */
function splitLinks(record: Rec | undefined, campaigns: Rec[]) {
  const linked = new Set(((record?.campaignIds as unknown[]) ?? []).map(String));
  const byId = new Map(campaigns.map((c) => [String(c.id), c]));
  const fixedIds: number[] = [];
  const openIds: number[] = [];
  for (const id of linked) {
    const c = byId.get(id);
    // A link to a campaign that is not in the list is kept as it is.
    if (!c || isFixed(c)) fixedIds.push(Number(id));
    else openIds.push(Number(id));
  }
  return { fixedIds, openIds };
}

/** Form values → API: only sponsor columns; campaign links = the locked ones + the chosen ones. */
const makeTransform = (fixedIds: number[] | null) => (data: Rec): Rec => {
  const out: Rec = {};
  for (const f of SPONSOR_FIELDS) if (f in data) out[f] = data[f];
  if (fixedIds !== null && Array.isArray(data._openCampaignIds)) {
    out.campaignIds = [...new Set([...fixedIds, ...data._openCampaignIds].map(Number))];
  }
  for (const f of ['email', 'mobileNumber', 'message', 'ctaLink', 'messageDescription', 'observationNotes']) {
    if (typeof out[f] === 'string') out[f] = out[f].trim();
  }
  return out;
};

function SponsorFormBody({ record, campaigns, fixedIds }: { record?: Rec; campaigns?: Rec[] | null; fixedIds: number[] }) {
  return (
    <Box sx={{ width: '100%', maxWidth: 900 }}>
      <Section title="Sponsor">
        <TextInput source="name" label="Sponsor name" validate={[required(), minLength(2), maxLength(100)]} helperText="2–100 characters, unique" fullWidth />
        <SelectInput source="typeOfSponsor" label="Type" choices={SPONSOR_TYPES} validate={required()} helperText="Use Others for any other kind of sponsor and describe it in the internal notes" fullWidth />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
          <CountryInput />
          <CityInput />
        </Stack>
      </Section>

      <Section title="Contact" subtitle="Who to talk to at the sponsor. Only admins see this.">
        <TextInput source="contactName" label="Contact name" validate={[required(), minLength(2), maxLength(100)]} helperText="2–100 characters, unique" fullWidth />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
          <TextInput source="email" label="Email (optional)" validate={[email('Enter a valid email address'), maxLength(60)]} fullWidth />
          <TextInput source="mobileNumber" label="Mobile number (optional)" validate={phone} helperText="International format, for example +40712345678" fullWidth />
        </Stack>
      </Section>

      <Section title="Contract" subtitle="The sponsor is shown in the app only while it is active and within these dates. When the contract ends it is switched to inactive automatically.">
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
          <DateInput source="fromDateOfContract" label="Contract start" validate={required()} fullWidth />
          <DateInput source="toDateOfContract" label="Contract end" validate={[required(), contractEnd]} fullWidth />
        </Stack>
        <BooleanInput source="status" label="Active (shown in the app)" helperText="Shown in the app only while Active AND inside the contract dates. Switching it off hides the sponsor in the app at once (campaigns included) and it cannot be added to new campaigns; existing campaign links stay." />
        <ContractNote />
      </Section>

      <Section title="Shown in the app" subtitle="Students see these.">
        <TextInput source="message" label="Public message (optional)" multiline minRows={2} helperText="Shown with the banner in the app" fullWidth />
        <TextInput source="ctaLink" label="Link (optional)" validate={regex(/^https?:\/\/\S+$/i, 'Enter a full link starting with http:// or https://')} helperText="Opened when a student taps the banner" fullWidth />
        <ImagePicker
          source="bannerImage"
          label="Banner image"
          rule={BANNER_RULE}
          validate={[bannerNeeded, imageSizeCheck(BANNER_RULE)]}
          helperText="JPG or PNG, up to 5 MB, about 250 × 50 px (225–275 × 45–55). Needed when any placement below is on."
        />
        <PlacementInputs />
      </Section>

      <Section title="Campaigns" subtitle="You can also choose sponsors in each campaign's form.">
        <CampaignLinks campaigns={campaigns} fixedIds={fixedIds} />
      </Section>

      <Section title="Internal" subtitle="Only admins see these.">
        <TextInput source="messageDescription" label="Message / description" multiline minRows={2} validate={maxLength(1000)} helperText="Up to 1000 characters" fullWidth />
        <TextInput source="observationNotes" label="Observation / notes" multiline minRows={2} validate={maxLength(1000)} helperText="Up to 1000 characters" fullWidth />
      </Section>
    </Box>
  );
}

function SponsorToolbar({ isNew, record }: { isNew: boolean; record?: Rec }) {
  return (
    <Toolbar sx={{ gap: 1, maxWidth: 900, borderRadius: 2 }}>
      <SaveButton label={isNew ? 'Create sponsor' : 'Save changes'} />
      <MuiButton component={Link} to={isNew ? '/sponsors' : `/sponsors/${record?.id}/show`}>Cancel</MuiButton>
    </Toolbar>
  );
}

export function SponsorCreate() {
  const campaigns = useCampaigns();
  return (
    <Create title="New sponsor" component="div" transform={makeTransform(campaigns ? [] : null)} redirect="show">
      <SimpleForm
        toolbar={<SponsorToolbar isNew />}
        defaultValues={{ status: true, _openCampaignIds: [], ...Object.fromEntries(PLACEMENTS.map((p) => [p.field, false])) }}
        sx={{ p: 0 }}
      >
        <SponsorFormBody campaigns={campaigns} fixedIds={[]} />
      </SimpleForm>
    </Create>
  );
}

export function SponsorEdit() {
  const campaigns = useCampaigns();
  return (
    <EditFrame campaigns={campaigns} />
  );
}

/** The edit page opens once the campaigns are loaded, so locked links are known before anything is saved. */
function EditFrame({ campaigns }: { campaigns?: Rec[] | null }) {
  const [fixedIds, setFixedIds] = useState<number[] | null>(null);
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} transform={makeTransform(campaigns ? fixedIds : null)} redirect="show" title={<SponsorTitle prefix="Edit" />}>
      <SponsorEditForm campaigns={campaigns} onSplit={setFixedIds} />
    </Edit>
  );
}

function SponsorEditForm({ campaigns, onSplit }: { campaigns?: Rec[] | null; onSplit: (ids: number[]) => void }) {
  const record = useRecordContext<Rec>();
  const split = useMemo(() => (record && campaigns ? splitLinks(record, campaigns) : null), [record, campaigns]);
  useEffect(() => {
    if (split) onSplit(split.fixedIds);
  }, [split, onSplit]);
  if (!record || campaigns === null) return <Loading />;
  return (
    <SimpleForm record={{ ...record, ...(split ? { _openCampaignIds: split.openIds } : {}) }} toolbar={<SponsorToolbar isNew={false} record={record} />} sx={{ p: 0 }}>
      <SponsorFormBody record={record} campaigns={campaigns} fixedIds={split?.fixedIds ?? []} />
    </SimpleForm>
  );
}

function SponsorTitle({ prefix = 'Sponsor' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${record.name}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

export function SponsorShow() {
  return (
    <Show component="div" actions={false} title={<SponsorTitle />}>
      <SponsorDetails />
    </Show>
  );
}

function daysLeft(to: unknown) {
  if (!to) return null;
  const days = Math.ceil((new Date(`${String(to).slice(0, 10)}T23:59:59`).getTime() - Date.now()) / 86400000);
  return days < 0 ? `ended ${-days} day${days === -1 ? '' : 's'} ago` : `${days} day${days === 1 ? '' : 's'} left`;
}

function SponsorDetails() {
  const r = useRecordContext<Rec>();
  const ids = useMemo(() => [...new Set(((r?.campaignIds as unknown[]) ?? []).map(String))], [r]);
  const { data: campaigns } = useGetMany('campaigns', { ids }, { enabled: ids.length > 0 });
  if (!r) return null;
  const state = sponsorState(r);
  const on = placementsOn(r);
  const links: Array<[string, ReactNode]> = [
    ['Public message', r.message ? <span style={{ whiteSpace: 'pre-wrap' }}>{r.message}</span> : <Muted>None</Muted>],
    ['Link', r.ctaLink ? <MuiLink href={r.ctaLink} target="_blank" rel="noreferrer">{r.ctaLink}</MuiLink> : <Muted>None</Muted>],
    ['Banner image', <ImageView key="b" value={r.bannerImage} maxWidth={275} />],
  ];
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <Card sx={{ mb: 2 }}>
        <CardContent>
          <Stack direction={{ xs: 'column', md: 'row' }} justifyContent="space-between" spacing={2}>
            <Box>
              <Typography variant="caption" color="text.secondary">
                <MuiLink component={Link} to="/sponsors">Sponsors</MuiLink> / #{r.id}
              </Typography>
              <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" sx={{ mt: 0.5 }}>
                <Typography variant="h5">{r.name}</Typography>
                <StateBadge state={state} size="medium" />
                <Chip size="small" variant="outlined" label={typeLabel(r.typeOfSponsor)} />
              </Stack>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 0.75 }}>{state.note}</Typography>
            </Box>
            <Stack direction="row" spacing={1} alignItems="flex-start">
              <EditButton variant="contained" />
              <DeleteWithConfirmButton confirmTitle="Delete this sponsor?" confirmContent="Its campaign links are removed as well." redirect="list" />
            </Stack>
          </Stack>
        </CardContent>
      </Card>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Contract">
            <Facts items={[
              ['Start', fmtDate(r.fromDateOfContract)],
              ['End', <span key="e">{fmtDate(r.toDateOfContract)} <Muted>({daysLeft(r.toDateOfContract)})</Muted></span>],
              ['Active', r.status ? 'Yes' : 'No'],
              ['Location', [r.countryIdLabel, r.cityIdLabel].filter(Boolean).join(' · ') || '—'],
            ]} />
          </Section>
          <Section title="Contact">
            <Facts items={[
              ['Name', r.contactName],
              ['Email', r.email ? <MuiLink href={`mailto:${r.email}`}>{r.email}</MuiLink> : <Muted>None</Muted>],
              ['Mobile', r.mobileNumber || <Muted>None</Muted>],
            ]} />
          </Section>
          <Section title="Internal" subtitle="Only admins see these.">
            <Facts columns={1} items={[
              ['Message / description', r.messageDescription ? <span style={{ whiteSpace: 'pre-wrap' }}>{r.messageDescription}</span> : <Muted>None</Muted>],
              ['Observation / notes', r.observationNotes ? <span style={{ whiteSpace: 'pre-wrap' }}>{r.observationNotes}</span> : <Muted>None</Muted>],
            ]} />
          </Section>
        </Box>
        <Box>
          <Section title="Shown in the app" subtitle="Only while active and within the contract.">
            <Facts columns={1} items={[
              ...links,
              ['Placements', on.length ? <ChipList key="p" ids={on.map((p) => p.field)} labels={on.map((p) => p.label)} /> : <Muted>Not shown anywhere</Muted>],
            ]} />
          </Section>
          <Section title={`Campaigns (${ids.length})`}>
            {!ids.length ? (
              <Typography variant="body2" color="text.secondary">Not linked to any campaign.</Typography>
            ) : (
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell sx={{ pl: 0 }}>Campaign</TableCell>
                    <TableCell>State</TableCell>
                    <TableCell>Dates</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(campaigns ?? []).map((c) => (
                    <TableRow key={c.id}>
                      <TableCell sx={{ pl: 0 }}><MuiLink component={Link} to={`/campaigns/${c.id}/show`}>{c.name}</MuiLink></TableCell>
                      <TableCell><StateBadge state={campaignState(c)} /></TableCell>
                      <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDate(c.fromDate)} – {fmtDate(c.toDate)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Section>
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}
