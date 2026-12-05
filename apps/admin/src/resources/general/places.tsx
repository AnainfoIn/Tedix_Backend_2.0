import { Alert, Box, Button as MuiButton, Link as MuiLink, Stack, TextField as MuiTextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import { useEffect, useState } from 'react';
import {
  AutocompleteInput, Create, Datagrid, Edit, EditButton, FunctionField, List, ReferenceInput, SearchInput, Show, SimpleForm, TextInput,
  maxLength, minLength, required, useDataProvider, useRecordContext,
} from 'react-admin';
import { useFormContext } from 'react-hook-form';
import { Link, useSearchParams } from 'react-router-dom';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, Muted, Rec, SafeDelete, Section, fetchAll, fmtDateTime } from '../leadership/shared';

/**
 * Cities and Schools: the places students pick in their profile (and sponsors are linked to).
 * Rows: 6,500+ cities and 10,000+ schools, so every picker searches on the server, and a school
 * is always shown with its city and country (many school names repeat across cities).
 */

const NAME_RULES = [required(), minLength(2, 'At least 2 characters'), maxLength(100, 'At most 100 characters')];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const count = (v: unknown) => Number(v ?? 0);

/** Country picker that searches the 250 countries by name. */
function CountryInput({ source = 'countryId', label = 'Country', onChange, alwaysOn, validate }: { source?: string; label?: string; onChange?: () => void; alwaysOn?: boolean; validate?: unknown }) {
  return (
    <ReferenceInput source={source} reference="countries" perPage={300} sort={{ field: 'name', order: 'ASC' }} alwaysOn={alwaysOn}>
      <AutocompleteInput label={label} optionText="name" filterToQuery={(q: string) => ({ q })} onChange={onChange} validate={validate as never} sx={{ minWidth: 220 }} />
    </ReferenceInput>
  );
}

// ------------------------------------------------------------------ cities

export function CityList() {
  return (
    <List
      filters={[<SearchInput key="q" source="q" alwaysOn placeholder="Search cities" />, <CountryInput key="country" alwaysOn />]}
      actions={<ListToolbar createLabel="New city" />}
      sort={{ field: 'name', order: 'ASC' }}
      perPage={25}
      title="Cities"
      empty={<EmptyState title="No cities yet" text="Cities are what students choose in their profile, together with their school." createLabel="Add the first city" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField label="City" sortBy="name" render={(r: Rec) => <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>} />
        <FunctionField label="Country" sortBy="countryId" render={(r: Rec) => r.countryIdLabel ?? '—'} />
        <FunctionField label="Schools" sortable={false} textAlign="right" render={(r: Rec) => count(r.schoolsCount).toLocaleString()} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function cityInUse(r: Rec) {
  const parts = [count(r.schoolsCount) && plural(count(r.schoolsCount), 'school'), count(r.studentsCount) && plural(count(r.studentsCount), 'student'), count(r.sponsorsCount) && plural(count(r.sponsorsCount), 'sponsor')].filter(Boolean);
  return parts.length ? `${parts.join(', ')} use this city: move or delete them first.` : null;
}

function CityDetails() {
  const r = useRecordContext<Rec>();
  const [schools, setSchools] = useState<Rec[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => {
    if (!r?.id) return;
    fetchAll('schools', { cityId: r.id }, 2000, { field: 'name', order: 'ASC' }).then(setSchools).catch(() => setSchools([]));
  }, [r?.id]);
  if (!r) return null;
  const shown = (schools ?? []).filter((s) => !q || String(s.name).toLowerCase().includes(q.toLowerCase()));
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Cities', to: '/cities' }}
        id={r.id}
        title={r.name}
        note={r.countryIdLabel}
        actions={
          <>
            <EditButton variant="contained" />
            <MuiButton component={Link} to={`/schools/create?cityId=${r.id}`} startIcon={<AddIcon />} size="small">Add school</MuiButton>
            <SafeDelete blockedReason={cityInUse(r)} confirmTitle="Delete this city?" confirmContent="It is not used by any school, student or sponsor." />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section
          title={`Schools in ${r.name} (${count(r.schoolsCount).toLocaleString()})`}
          action={(schools?.length ?? 0) > 8 ? <MuiTextField size="small" placeholder="Filter schools" value={q} onChange={(e) => setQ(e.target.value)} /> : undefined}
        >
          {schools === null ? <Muted>Loading…</Muted> : !schools.length ? (
            <Muted>No schools yet. <MuiLink component={Link} to={`/schools/create?cityId=${r.id}`}>Add one</MuiLink>.</Muted>
          ) : (
            <Stack divider={<Box sx={{ borderTop: '1px solid #EEF0F3' }} />}>
              {shown.map((s) => (
                <Stack key={String(s.id)} direction="row" justifyContent="space-between" sx={{ py: 0.75 }}>
                  <MuiLink component={Link} to={`/schools/${s.id}/show`} variant="body2">{s.name}</MuiLink>
                  <Typography variant="caption" color="text.secondary">{count(s.studentsCount) ? plural(count(s.studentsCount), 'student') : ''}</Typography>
                </Stack>
              ))}
              {!shown.length && <Muted>No school matches “{q}”.</Muted>}
            </Stack>
          )}
        </Section>
        <Box>
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}

function CityForm() {
  const r = useRecordContext<Rec>();
  const used = r ? count(r.schoolsCount) + count(r.studentsCount) + count(r.sponsorsCount) : 0;
  return (
    <FormColumn>
      <Section title="City" subtitle="The name must be unique within its country (capital letters don’t count).">
        {used > 0 && <Alert severity="info" sx={{ mb: 2 }}>Changes apply everywhere this city is used: {cityInUse(r!)?.replace(': move or delete them first.', '.')}</Alert>}
        <CountryInput validate={required('Choose a country')} />
        <TextInput source="name" label="Name" validate={NAME_RULES} helperText="2–100 characters; extra spaces are removed" fullWidth />
      </Section>
    </FormColumn>
  );
}

const cityTransform = (d: Rec) => ({ countryId: d.countryId, name: d.name });

export function CityCreate() {
  return (
    <Create title="New city" component="div" redirect="show" transform={cityTransform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create city" cancelTo="/cities" />} sx={{ p: 0 }}>
        <CityForm />
      </SimpleForm>
    </Create>
  );
}

function CityEditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/cities/${r?.id}/show`} />} sx={{ p: 0 }}>
      <CityForm />
    </SimpleForm>
  );
}

const Title = ({ prefix }: { prefix: string }) => {
  const r = useRecordContext<Rec>();
  return <span>{prefix}{r ? ` · ${r.name}` : ''}</span>;
};

export function CityEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={cityTransform} title={<Title prefix="Edit city" />}>
      <CityEditForm />
    </Edit>
  );
}

export function CityShow() {
  return (
    <Show component="div" actions={false} title={<Title prefix="City" />}>
      <CityDetails />
    </Show>
  );
}

// ------------------------------------------------------------------ schools

/** City picker narrowed to the chosen country, so the same city name in another country can't be picked by mistake. */
function SchoolListCityFilter(_: { alwaysOn?: boolean }) {
  const { watch } = useFormContext();
  const country = watch('countryId');
  return (
    <ReferenceInput source="cityId" reference="cities" perPage={50} sort={{ field: 'name', order: 'ASC' }} filter={country ? { countryId: country } : {}}>
      <AutocompleteInput label="City" optionText={(c: Rec) => (country ? c.name : `${c.name} · ${c.countryIdLabel ?? ''}`)} filterToQuery={(q: string) => ({ q })} sx={{ minWidth: 240 }} />
    </ReferenceInput>
  );
}

export function SchoolList() {
  return (
    <List
      filters={[
        <SearchInput key="q" source="q" alwaysOn placeholder="Search schools" />,
        <CountryInput key="country" alwaysOn />,
        <SchoolListCityFilter key="city" alwaysOn />,
      ]}
      actions={<ListToolbar createLabel="New school" />}
      sort={{ field: 'name', order: 'ASC' }}
      perPage={25}
      title="Schools"
      empty={<EmptyState title="No schools yet" text="Schools belong to a city. Students pick their school in their profile." createLabel="Add the first school" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField label="School" sortBy="name" render={(r: Rec) => <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>} />
        <FunctionField label="City" sortBy="cityId" render={(r: Rec) => r.cityIdLabel ?? '—'} />
        <FunctionField label="Country" sortable={false} render={(r: Rec) => r.countryIdLabel ?? '—'} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function SchoolDetails() {
  const r = useRecordContext<Rec>();
  if (!r) return null;
  const students = count(r.studentsCount);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Schools', to: '/schools' }}
        id={r.id}
        title={r.name}
        note={<><MuiLink component={Link} to={`/cities/${r.cityId}/show`}>{r.cityIdLabel}</MuiLink>{r.countryIdLabel ? ` · ${r.countryIdLabel}` : ''}</>}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete blockedReason={students ? `${plural(students, 'student')} chose this school: they must change it first.` : null} confirmTitle="Delete this school?" confirmContent="No student has chosen it." />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="School">
          <Facts columns={1} items={[
            ['City', <MuiLink key="c" component={Link} to={`/cities/${r.cityId}/show`}>{r.cityIdLabel}</MuiLink>],
            ['Country', r.countryIdLabel ?? '—'],
          ]} />
        </Section>
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}

/** Country (only to narrow the list) → City → name. A city given in the address (?cityId=) is preselected. */
function SchoolForm() {
  const r = useRecordContext<Rec>();
  const { setValue, watch } = useFormContext();
  const dataProvider = useDataProvider();
  const cityId = watch('cityId');
  const country = watch('_country');
  // Preselect the country of the school's (or the preselected) city.
  useEffect(() => {
    if (country || !cityId) return;
    if (r?.countryId && Number(r.cityId) === Number(cityId)) {
      setValue('_country', r.countryId);
      return;
    }
    dataProvider.getOne('cities', { id: cityId }).then(({ data }) => setValue('_country', data.countryId)).catch(() => undefined);
  }, [cityId, country, dataProvider, r, setValue]);
  const students = r ? count(r.studentsCount) : 0;
  return (
    <FormColumn>
      <Section title="School" subtitle="The name must be unique within its city (capital letters don’t count).">
        {students > 0 && <Alert severity="info" sx={{ mb: 2 }}>{plural(students, 'student has', 'students have')} chosen this school; changes apply to them too.</Alert>}
        <ReferenceInput source="_country" reference="countries" perPage={300} sort={{ field: 'name', order: 'ASC' }}>
          <AutocompleteInput
            label="Country"
            optionText="name"
            filterToQuery={(q: string) => ({ q })}
            helperText="Narrows the cities to choose from"
            onChange={() => setValue('cityId', null, { shouldDirty: true })}
          />
        </ReferenceInput>
        <ReferenceInput source="cityId" reference="cities" perPage={50} sort={{ field: 'name', order: 'ASC' }} filter={country ? { countryId: country } : {}}>
          <AutocompleteInput
            label="City"
            optionText={(c: Rec) => (country ? c.name : `${c.name} · ${c.countryIdLabel ?? ''}`)}
            filterToQuery={(q: string) => ({ q })}
            validate={required('Choose a city')}
            helperText={country ? 'Type to search the cities of this country' : 'Choose a country first, or type to search every city'}
            fullWidth
          />
        </ReferenceInput>
        <TextInput source="name" label="Name" validate={NAME_RULES} helperText="2–100 characters; extra spaces are removed" fullWidth />
      </Section>
    </FormColumn>
  );
}

const schoolTransform = (d: Rec) => ({ cityId: d.cityId, name: d.name });

export function SchoolCreate() {
  const [params] = useSearchParams();
  const cityId = params.get('cityId');
  return (
    <Create title="New school" component="div" redirect="show" transform={schoolTransform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create school" cancelTo={cityId ? `/cities/${cityId}/show` : '/schools'} />} defaultValues={cityId ? { cityId: Number(cityId) } : {}} sx={{ p: 0 }}>
        <SchoolForm />
      </SimpleForm>
    </Create>
  );
}

function SchoolEditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/schools/${r?.id}/show`} />} sx={{ p: 0 }}>
      <SchoolForm />
    </SimpleForm>
  );
}

export function SchoolEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={schoolTransform} title={<Title prefix="Edit school" />}>
      <SchoolEditForm />
    </Edit>
  );
}

export function SchoolShow() {
  return (
    <Show component="div" actions={false} title={<Title prefix="School" />}>
      <SchoolDetails />
    </Show>
  );
}
