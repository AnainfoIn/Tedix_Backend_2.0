import { Box, IconButton, Link as MuiLink, Stack, Table, TableBody, TableCell, TableHead, TableRow, Tooltip, Typography } from '@mui/material';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import AddIcon from '@mui/icons-material/Add';
import { useState } from 'react';
import { useWatch } from 'react-hook-form';
import {
  BooleanInput, Button, Create, Datagrid, Edit, EditButton, FunctionField, List, Loading, NumberInput, RadioButtonGroupInput, SearchInput,
  SelectInput, Show, SimpleForm, TextInput, maxLength, minLength, minValue, required, useDataProvider, useNotify,
  useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import {
  DependentSelect, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, HtmlInput, HtmlView, IMAGE_RULE, ImagePicker, ImageView,
  ListToolbar, Muted, QuickViews, Rec, SafeDelete, Section, State, StateBadge, Thumb, fetchAll, fmtDateTime, plainText, toOptions, useAll,
  useCounts,
} from './shared';

const MULTIPLIERS = [
  { id: 2, name: '2x (double XP)' },
  { id: 3, name: '3x (triple XP)' },
];
const UNITS = [
  { id: 'days', name: 'Days' },
  { id: 'weeks', name: 'Weeks' },
  { id: 'months', name: 'Months' },
];
const nameRules = [required(), minLength(2, 'At least 2 characters'), maxLength(100)];
const wholeNumber = (v: unknown) => (v === null || v === undefined || v === '' || Number.isInteger(Number(v)) ? undefined : 'Whole numbers only');

const effectText = (r: Rec) => {
  const n = Number(r.durationValue);
  const unit = String(r.durationUnit ?? '');
  const u = n === 1 ? unit.replace(/s$/, '') : unit;
  return r.xpMultiplier && n ? `${r.xpMultiplier}x XP for ${n} ${u}` : '—';
};
const shieldState = (r?: Rec): State =>
  r?.active
    ? { key: 'active', label: 'Active', tone: 'success', note: 'Students can earn this shield.' }
    : { key: 'inactive', label: 'Inactive', tone: 'draft', note: 'Students cannot earn this shield. Shields students already have are kept.' };

// ================================================================== Shields

const shieldFilters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />,
  <SelectInput key="xpMultiplier" source="xpMultiplier" label="XP multiplier" choices={MULTIPLIERS} />,
  <SelectInput key="durationUnit" source="durationUnit" label="Duration unit" choices={UNITS} />,
];

export function ShieldList() {
  const categories = useCounts('shadow_categories', 'shieldId');
  return (
    <List
      filters={shieldFilters}
      actions={<ListToolbar createLabel="New shield" />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shields"
      empty={<EmptyState title="No shields yet" text="A shield multiplies the XP a student earns for a while. Shadow categories and shadows are grouped under shields." createLabel="Create the first shield" />}
    >
      <QuickViews views={[
        { key: 'all', label: 'All', filter: { active: undefined } },
        { key: 'active', label: 'Active', filter: { active: true } },
        { key: 'inactive', label: 'Inactive', filter: { active: false } },
      ]} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'middle', py: 1 } }}>
        <FunctionField label="" render={(r: Rec) => <Thumb value={r.image} />} />
        <FunctionField label="Shield" sortBy="name" render={(r: Rec) => (
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">#{r.id}</Typography>
          </Box>
        )} />
        <FunctionField label="Status" sortBy="active" render={(r: Rec) => <StateBadge state={shieldState(r)} />} />
        <FunctionField label="Effect" sortBy="xpMultiplier" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{effectText(r)}</Typography>} />
        <FunctionField label="Shadow categories" sortable={false} render={(r: Rec) => <Typography variant="body2">{categories.ready ? categories.map.get(String(r.id)) ?? 0 : '…'}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function EffectSummary() {
  const [xpMultiplier, durationValue, durationUnit] = useWatch({ name: ['xpMultiplier', 'durationValue', 'durationUnit'] });
  const text = effectText({ xpMultiplier, durationValue, durationUnit });
  return text === '—' ? null : <Typography variant="body2" color="text.secondary">A student with this shield earns {text}.</Typography>;
}

function ShieldForm() {
  return (
    <FormColumn>
      <Section title="Shield">
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique" fullWidth />
        <BooleanInput source="active" label="Active" helperText="Only active shields can be earned by students." />
      </Section>
      <Section title="Effect">
        <RadioButtonGroupInput source="xpMultiplier" label="XP multiplier" choices={MULTIPLIERS} validate={required()} />
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
          <NumberInput source="durationValue" label="Lasts for" min={1} step={1} validate={[required(), minValue(1), wholeNumber]} helperText="Whole number, at least 1" fullWidth />
          <SelectInput source="durationUnit" label="Unit" choices={UNITS} validate={required()} fullWidth />
        </Stack>
        <EffectSummary />
      </Section>
      <Section title="Shown in the app">
        <HtmlInput source="content" label="Content" max={2000} helperText="Explains the shield to students." />
        <ImagePicker source="image" label="Display image" rule={IMAGE_RULE} validate={required('Choose an image')} />
      </Section>
    </FormColumn>
  );
}

export function ShieldCreate() {
  return (
    <Create title="New shield" component="div" redirect="show">
      <SimpleForm defaultValues={{ active: true }} toolbar={<FormButtons saveLabel="Create shield" cancelTo="/shields" />} sx={{ p: 0 }}>
        <ShieldForm />
      </SimpleForm>
    </Create>
  );
}

function ShieldEditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/shields/${r?.id}/show`} />} sx={{ p: 0 }}>
      <ShieldForm />
    </SimpleForm>
  );
}

export function ShieldEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" title={<NameTitle noun="Edit" />}>
      <ShieldEditForm />
    </Edit>
  );
}

function NameTitle({ noun }: { noun: string }) {
  const r = useRecordContext<Rec>();
  return <span>{noun} {r ? `· ${r.name}` : ''}</span>;
}

/** Shadow categories of one shield, in their order, with move up / down (Rails move_up / move_down). */
function CategoryOrder({ shieldId }: { shieldId: unknown }) {
  const [version, setVersion] = useState(0);
  const rows = useAll('shadow_categories', { shieldId, _v: version });
  const shadows = useCounts('shadows', 'shadowCategoryId');
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const sorted = [...(rows ?? [])].sort((a, b) => Number(a.position) - Number(b.position));
  const move = (id: unknown, position: number) =>
    dataProvider.move('shadow_categories', { id, position }).then(() => setVersion((v) => v + 1)).catch((e: Error) => notify(e.message, { type: 'error' }));
  return (
    <Section
      title={`Shadow categories (${rows === null ? '…' : sorted.length})`}
      subtitle="Shown to students in this order."
      action={<Button component={Link} to={`/shadow_categories/create?source=${encodeURIComponent(JSON.stringify({ shieldId: Number(shieldId) }))}`} label="Add category"><AddIcon /></Button>}
    >
      {rows === null ? <Muted>Loading…</Muted> : !sorted.length ? <Muted>No shadow categories yet.</Muted> : (
        <Table size="small">
          <TableHead><TableRow><TableCell sx={{ pl: 0 }}>#</TableCell><TableCell>Category</TableCell><TableCell>Shadows</TableCell><TableCell align="right">Order</TableCell></TableRow></TableHead>
          <TableBody>
            {sorted.map((c, i) => (
              <TableRow key={c.id}>
                <TableCell sx={{ pl: 0 }}>{c.position}</TableCell>
                <TableCell><MuiLink component={Link} to={`/shadow_categories/${c.id}/show`}>{c.name}</MuiLink></TableCell>
                <TableCell>{shadows.ready ? shadows.map.get(String(c.id)) ?? 0 : '…'}</TableCell>
                <TableCell align="right" sx={{ whiteSpace: 'nowrap' }}>
                  <Tooltip title="Move up"><span><IconButton size="small" aria-label="Move up" disabled={i === 0} onClick={() => move(c.id, Number(c.position) - 1)}><ArrowUpwardIcon fontSize="small" /></IconButton></span></Tooltip>
                  <Tooltip title="Move down"><span><IconButton size="small" aria-label="Move down" disabled={i === sorted.length - 1} onClick={() => move(c.id, Number(c.position) + 1)}><ArrowDownwardIcon fontSize="small" /></IconButton></span></Tooltip>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </Section>
  );
}

function ShieldDetails() {
  const r = useRecordContext<Rec>();
  const categories = useCounts('shadow_categories', 'shieldId');
  if (!r) return null;
  const state = shieldState(r);
  const count = categories.map.get(String(r.id)) ?? 0;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Shields', to: '/shields' }}
        id={r.id}
        title={r.name}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete
              blockedReason={!categories.ready ? 'Checking…' : count ? `It has ${count} shadow categor${count === 1 ? 'y' : 'ies'}: delete or move them first.` : null}
              confirmTitle="Delete this shield?"
              confirmContent="It cannot be deleted if students already have it; make it inactive instead."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Effect">
            <Facts items={[['XP multiplier', `${r.xpMultiplier}x`], ['Lasts for', `${r.durationValue} ${r.durationUnit}`]]} />
          </Section>
          <Section title="Shown in the app">
            <Facts columns={1} items={[['Display image', <ImageView key="i" value={r.image} />], ['Content', <HtmlView key="c" html={r.content} />]]} />
          </Section>
        </Box>
        <Box>
          <CategoryOrder shieldId={r.id} />
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}

export function ShieldShow() {
  return (
    <Show component="div" actions={false} title={<NameTitle noun="Shield" />}>
      <ShieldDetails />
    </Show>
  );
}

// ================================================================== Shadow categories

/** Quick views: one chip per shield. */
function ShieldViews() {
  const shields = useAll('shields');
  const views = [{ key: 'all', label: 'All shields', filter: { shieldId: undefined } }, ...(shields ?? []).map((s) => ({ key: String(s.id), label: s.name, filter: { shieldId: Number(s.id) } }))];
  return <QuickViews views={views} />;
}

export function ShadowCategoryList() {
  const shadows = useCounts('shadows', 'shadowCategoryId');
  return (
    <List
      filters={[<SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />]}
      actions={<ListToolbar createLabel="New shadow category" />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shadow Categories"
      empty={<EmptyState title="No shadow categories yet" text="Shadow categories group the shadows of a shield." createLabel="Create the first category" />}
    >
      <ShieldViews />
      <Datagrid rowClick="show" bulkActionButtons={false}>
        <FunctionField label="Category" sortBy="name" render={(r: Rec) => <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>} />
        <FunctionField label="Shield" sortBy="shieldId" render={(r: Rec) => <Typography variant="body2">{r.shieldIdLabel ?? `#${r.shieldId}`}</Typography>} />
        <FunctionField label="Shadows" sortable={false} render={(r: Rec) => <Typography variant="body2">{shadows.ready ? shadows.map.get(String(r.id)) ?? 0 : '…'}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function CategoryForm({ hasShadows }: { hasShadows?: boolean }) {
  const shields = useAll('shields');
  return (
    <FormColumn>
      <Section title="Shadow category">
        <SelectInput
          source="shieldId"
          label="Shield"
          choices={(shields ?? []).map((s) => ({ id: Number(s.id), name: `${s.name}${s.active ? '' : ' (inactive)'}` }))}
          validate={required()}
          helperText={shields === null ? 'Loading…' : hasShadows ? 'Moving it to another shield moves its shadows too' : 'The shield this category belongs to'}
          fullWidth
        />
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique within the shield" fullWidth />
        <Typography variant="caption" color="text.secondary">New categories are added at the end of the shield's list; the order can be changed on the shield's page.</Typography>
      </Section>
    </FormColumn>
  );
}

export function ShadowCategoryCreate() {
  return (
    <Create title="New shadow category" component="div" redirect="show" transform={(d: Rec) => ({ shieldId: d.shieldId, name: d.name })}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create category" cancelTo="/shadow_categories" />} sx={{ p: 0 }}>
        <CategoryForm />
      </SimpleForm>
    </Create>
  );
}

function CategoryEditForm() {
  const r = useRecordContext<Rec>();
  const shadows = useCounts('shadows', 'shadowCategoryId');
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/shadow_categories/${r?.id}/show`} />} sx={{ p: 0 }}>
      <CategoryForm hasShadows={!!shadows.map.get(String(r?.id))} />
    </SimpleForm>
  );
}

export function ShadowCategoryEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" title={<NameTitle noun="Edit" />} transform={(d: Rec) => ({ shieldId: d.shieldId, name: d.name })}>
      <CategoryEditForm />
    </Edit>
  );
}

function CategoryDetails() {
  const r = useRecordContext<Rec>();
  const shadows = useAll('shadows', { shadowCategoryId: r?.id }, !!r?.id);
  if (!r) return null;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Shadow Categories', to: '/shadow_categories' }}
        id={r.id}
        title={r.name}
        note={<>In <MuiLink component={Link} to={`/shields/${r.shieldId}/show`}>{r.shieldIdLabel ?? `shield #${r.shieldId}`}</MuiLink>, position {r.position ?? '—'}.</>}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete
              blockedReason={shadows === null ? 'Checking…' : shadows.length ? `It has ${shadows.length} shadow${shadows.length === 1 ? '' : 's'}: delete or move them first.` : null}
              confirmTitle="Delete this shadow category?"
              confirmContent="This cannot be undone."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section
          title={`Shadows (${shadows === null ? '…' : shadows.length})`}
          action={<Button component={Link} to={`/shadows/create?source=${encodeURIComponent(JSON.stringify({ _shieldId: Number(r.shieldId), shadowCategoryId: Number(r.id) }))}`} label="Add shadow"><AddIcon /></Button>}
        >
          {shadows === null ? <Muted>Loading…</Muted> : !shadows.length ? <Muted>No shadows yet.</Muted> : (
            <Stack spacing={1}>
              {shadows.map((s) => (
                <Stack key={s.id} direction="row" spacing={1.5} alignItems="center">
                  <Thumb value={s.image} />
                  <Box><MuiLink component={Link} to={`/shadows/${s.id}/show`} sx={{ fontWeight: 600 }}>{s.name}</MuiLink><Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{s.tagline}</Typography></Box>
                </Stack>
              ))}
            </Stack>
          )}
        </Section>
        <Section title="Record">
          <Facts items={[['Shield', r.shieldIdLabel ?? `#${r.shieldId}`], ['Position', r.position ?? '—'], ['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)]]} />
        </Section>
      </Box>
    </Box>
  );
}

export function ShadowCategoryShow() {
  return (
    <Show component="div" actions={false} title={<NameTitle noun="Shadow category" />}>
      <CategoryDetails />
    </Show>
  );
}

// ================================================================== Shadows

/** "Shield › Category" labels for every category, used by the list filter and the form. */
function useCategoryLabels() {
  const categories = useAll('shadow_categories');
  return {
    categories,
    choices: (categories ?? [])
      .map((c) => ({ id: Number(c.id), name: `${c.shieldIdLabel ?? `Shield #${c.shieldId}`} › ${c.name}`, shieldId: Number(c.shieldId) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export function ShadowList() {
  const { categories, choices } = useCategoryLabels();
  const filters = [
    <SearchInput key="q" source="q" alwaysOn placeholder="Search name or tagline" />,
    <SelectInput key="cat" source="shadowCategoryId" label="Shield › category" choices={choices} alwaysOn />,
  ];
  const shieldOf = new Map((categories ?? []).map((c) => [String(c.id), c.shieldIdLabel]));
  return (
    <List
      filters={filters}
      actions={<ListToolbar createLabel="New shadow" />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shadows"
      empty={<EmptyState title="No shadows yet" text="Shadows are characters students unlock while playing. Each belongs to a shadow category of a shield." createLabel="Create the first shadow" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'middle', py: 1 } }}>
        <FunctionField label="" render={(r: Rec) => <Thumb value={r.image} />} />
        <FunctionField label="Shadow" sortBy="name" render={(r: Rec) => (
          <Box sx={{ maxWidth: 280 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">{r.tagline}</Typography>
          </Box>
        )} />
        <FunctionField label="Shield › category" sortBy="shadowCategoryId" render={(r: Rec) => (
          <Typography variant="body2">{shieldOf.get(String(r.shadowCategoryId)) ? `${shieldOf.get(String(r.shadowCategoryId))} › ` : ''}{r.shadowCategoryIdLabel ?? `#${r.shadowCategoryId}`}</Typography>
        )} />
        <FunctionField label="Content" sortable={false} render={(r: Rec) => <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 280 }}>{plainText(r.content).slice(0, 90)}{plainText(r.content).length > 90 ? '…' : ''}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function ShadowForm() {
  const shieldId = useWatch({ name: '_shieldId' });
  const shields = useAll('shields');
  return (
    <FormColumn>
      <Section title="Where it belongs" subtitle="Pick the shield, then one of its shadow categories.">
        <SelectInput source="_shieldId" label="Shield" choices={(shields ?? []).map((s) => ({ id: Number(s.id), name: s.name }))} validate={required()} helperText={shields === null ? 'Loading…' : 'Not saved on its own: the category is'} fullWidth />
        <DependentSelect
          source="shadowCategoryId"
          label="Shadow category"
          deps={[shieldId]}
          ready={shieldId != null && shieldId !== ''}
          waitText="Pick the shield first"
          load={async () => toOptions(await fetchAll('shadow_categories', { shieldId }, 500))}
          validate={required()}
        />
      </Section>
      <Section title="Shadow">
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique across all shadows" fullWidth />
        <TextInput source="tagline" label="Tagline" validate={nameRules} helperText="2–100 characters" fullWidth />
      </Section>
      <Section title="Shown in the app">
        <HtmlInput source="content" label="Content" max={2000} />
        <ImagePicker source="image" label="Display image" rule={IMAGE_RULE} validate={required('Choose an image')} />
      </Section>
    </FormColumn>
  );
}

const shadowTransform = (d: Rec) => {
  const out: Rec = { shadowCategoryId: d.shadowCategoryId, name: d.name, tagline: d.tagline, content: d.content };
  if ('image' in d) out.image = d.image;
  return out;
};

export function ShadowCreate() {
  return (
    <Create title="New shadow" component="div" redirect="show" transform={shadowTransform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create shadow" cancelTo="/shadows" />} sx={{ p: 0 }}>
        <ShadowForm />
      </SimpleForm>
    </Create>
  );
}

/** The shield is not stored on a shadow: it comes from the category, so the form opens once categories are loaded. */
function ShadowEditForm() {
  const r = useRecordContext<Rec>();
  const { categories } = useCategoryLabels();
  if (!r || categories === null) return <Loading />;
  const shieldId = categories.find((c) => String(c.id) === String(r.shadowCategoryId))?.shieldId;
  return (
    <SimpleForm record={{ ...r, _shieldId: shieldId != null ? Number(shieldId) : null }} toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/shadows/${r.id}/show`} />} sx={{ p: 0 }}>
      <ShadowForm />
    </SimpleForm>
  );
}

export function ShadowEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" title={<NameTitle noun="Edit" />} transform={shadowTransform}>
      <ShadowEditForm />
    </Edit>
  );
}

/** A simple phone-style preview of how the shadow appears in the app. */
function ShadowAppPreview({ r }: { r: Rec }) {
  const [failed, setFailed] = useState(false);
  return (
    <Box sx={{ width: 280, maxWidth: '100%', mx: 'auto', border: '10px solid #1F2329', borderRadius: '28px', bgcolor: '#FFFFFF', overflow: 'hidden', boxShadow: '0 4px 16px rgba(0,0,0,0.12)' }}>
      <Box sx={{ height: 18, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
        <Box sx={{ width: 60, height: 5, borderRadius: 3, bgcolor: '#D6DAE1' }} />
      </Box>
      <Box sx={{ px: 2, pb: 2.5, textAlign: 'center', minHeight: 380 }}>
        <Typography variant="caption" color="text.secondary">{r.shadowCategoryIdLabel ?? ''}</Typography>
        <Box sx={{ my: 1.5, height: 150, display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: '#F1F3F6', borderRadius: 2 }}>
          {r.image?.url && !failed ? (
            <img src={r.image.url} alt="" onError={() => setFailed(true)} style={{ maxWidth: '100%', maxHeight: 150, objectFit: 'contain' }} />
          ) : (
            <Typography variant="caption" color="text.secondary">Image</Typography>
          )}
        </Box>
        <Typography sx={{ fontWeight: 700, fontSize: 18, lineHeight: 1.2 }}>{r.name}</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, mb: 1.5 }}>{r.tagline}</Typography>
        <Box sx={{ textAlign: 'left', fontSize: 13, maxHeight: 180, overflow: 'auto' }}>
          <HtmlView html={r.content} />
        </Box>
      </Box>
    </Box>
  );
}

function ShadowDetails() {
  const r = useRecordContext<Rec>();
  const { categories } = useCategoryLabels();
  if (!r) return null;
  const cat = (categories ?? []).find((c) => String(c.id) === String(r.shadowCategoryId));
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Shadows', to: '/shadows' }}
        id={r.id}
        title={r.name}
        note={r.tagline}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete confirmTitle="Delete this shadow?" confirmContent="It cannot be deleted once students have unlocked it." />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Shown in the app">
            <Facts columns={1} items={[['Display image', <ImageView key="i" value={r.image} />], ['Content', <HtmlView key="c" html={r.content} />]]} />
          </Section>
          <Section title="Where it belongs">
            <Facts columns={1} items={[
              ['Shield', cat ? <MuiLink key="s" component={Link} to={`/shields/${cat.shieldId}/show`}>{cat.shieldIdLabel}</MuiLink> : '…'],
              ['Shadow category', <MuiLink key="c" component={Link} to={`/shadow_categories/${r.shadowCategoryId}/show`}>{r.shadowCategoryIdLabel ?? `#${r.shadowCategoryId}`}</MuiLink>],
            ]} />
          </Section>
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
        <Section title="App preview" subtitle="Roughly how students see this shadow in the app.">
          <ShadowAppPreview r={r} />
        </Section>
      </Box>
    </Box>
  );
}

export function ShadowShow() {
  return (
    <Show component="div" actions={false} title={<NameTitle noun="Shadow" />}>
      <ShadowDetails />
    </Show>
  );
}
