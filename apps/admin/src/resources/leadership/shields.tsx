/**
 * Leadership > Shields, Shadow Categories and Shadows: a final, predefined catalogue. Admins only correct what students read and
 * see (names, tagline, content, image); the API refuses anything else. Students' unlocks, claims and activations never change.
 */
import { Alert, Box, Link as MuiLink, Stack, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { ReactNode } from 'react';
import {
  Datagrid, Edit, EditButton, FunctionField, List, SearchInput, SelectInput, Show, SimpleForm, TextInput, maxLength, minLength, required, useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import {
  DetailHeader, EmptyState, Facts, FormButtons, FormColumn, HtmlView, IMAGE_RULE, ImagePicker, ImageView, ListToolbar, Muted, QuickViews, Rec, RichTextInput, Section, State, StateBadge, Thumb, fmtDateTime, plainText, useAll, useCounts,
} from './shared';
import { PATTERN_CHOICES, ShadowDisplayInputs, ShadowDisplaySection, patternName } from './shadowDisplay';

const nameRules = [required(), minLength(2, 'At least 2 characters'), maxLength(100)];

const MULTIPLIERS = [
  { id: 2, name: '2x (double XP)' },
  { id: 3, name: '3x (triple XP)' },
];
const UNITS = [
  { id: 'days', name: 'Days' },
  { id: 'weeks', name: 'Weeks' },
  { id: 'months', name: 'Months' },
];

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
      actions={<ListToolbar canCreate={false} />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shields"
      empty={<EmptyState title="No shields yet" text="A shield multiplies the XP a student earns for a while. Shadow categories and shadows are grouped under shields." canCreate={false} />}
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

// ------------------------------------------------------------------ editing (shared by the three)

/** Only the editable fields the admin changed: a corrected name never re-saves the content, and nothing locked is sent. */
const changed = (...fields: string[]) => (d: Rec, options?: { previousData?: Rec }) =>
  Object.fromEntries(fields.filter((k) => k in d && d[k] !== options?.previousData?.[k]).map((k) => [k, d[k]]));

function CatalogueEdit({ path, fields, children }: { path: string; fields: string[]; children: ReactNode }) {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" title={<NameTitle noun="Edit" />} transform={changed(...fields)}>
      <CatalogueForm path={path}>{children}</CatalogueForm>
    </Edit>
  );
}

function CatalogueForm({ path, children }: { path: string; children: ReactNode }) {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/${path}/${r?.id}/show`} />} sx={{ p: 0 }}>
      <FormColumn>
        <Alert severity="info" sx={{ mb: 2 }}>Changes show at once to every student, also to those who already earned it. Their progress does not change.</Alert>
        {children}
      </FormColumn>
    </SimpleForm>
  );
}

const imageHelp = 'PNG or JPG. The image you replace is kept under "Previous images".';

/** The images replaced so far, newest first. To bring one back: open it, save it, and choose it under Edit. */
export function PreviousImages({ images, title = 'Previous images' }: { images?: Rec[]; title?: string }) {
  if (!images?.length) return null;
  return (
    <Section title={`${title} (${images.length})`} subtitle="Kept when an image is replaced. To use one again, open it, save it to your computer and choose it under Edit.">
      <Stack spacing={1}>
        {images.map((f) => (
          <Stack key={f.id} direction="row" spacing={1.5} alignItems="center">
            <Thumb value={f} />
            <Box>
              {f.url ? <MuiLink href={f.url} target="_blank" rel="noreferrer">{f.filename}</MuiLink> : <Typography variant="body2">{f.filename}</Typography>}
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{f.replacedAt ? `Replaced ${fmtDateTime(f.replacedAt)}` : `Added ${fmtDateTime(f.addedAt)}`}</Typography>
            </Box>
          </Stack>
        ))}
      </Stack>
    </Section>
  );
}

function NameTitle({ noun }: { noun: string }) {
  const r = useRecordContext<Rec>();
  return <span>{noun} {r ? `· ${r.name}` : ''}</span>;
}

/** Shadow categories of one shield, in their order. */
function CategoryOrder({ shieldId }: { shieldId: unknown }) {
  const rows = useAll('shadow_categories', { shieldId });
  const shadows = useCounts('shadows', 'shadowCategoryId');
  const sorted = [...(rows ?? [])].sort((a, b) => Number(a.position) - Number(b.position));
  return (
    <Section
      title={`Shadow categories (${rows === null ? '…' : sorted.length})`}
      subtitle="Shown to students in this order."
    >
      {rows === null ? <Muted>Loading…</Muted> : !sorted.length ? <Muted>No shadow categories yet.</Muted> : (
        <Table size="small">
          <TableHead><TableRow><TableCell sx={{ pl: 0 }}>#</TableCell><TableCell>Category</TableCell><TableCell>Shadows</TableCell></TableRow></TableHead>
          <TableBody>
            {sorted.map((c) => (
              <TableRow key={c.id}>
                <TableCell sx={{ pl: 0 }}>{c.position}</TableCell>
                <TableCell><MuiLink component={Link} to={`/shadow_categories/${c.id}/show`}>{c.name}</MuiLink></TableCell>
                <TableCell>{shadows.ready ? shadows.map.get(String(c.id)) ?? 0 : '…'}</TableCell>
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
  if (!r) return null;
  const state = shieldState(r);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Shields', to: '/shields' }}
        id={r.id}
        title={r.name}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={<EditButton variant="contained" />}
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
          <PreviousImages images={r.previousImages} />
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

export function ShieldEdit() {
  return (
    <CatalogueEdit path="shields" fields={['name', 'content', 'image']}>
      <Section title="Shield">
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique" fullWidth />
      </Section>
      <Section title="Shown in the app">
        <RichTextInput source="content" label="Content" max={2000} helperText="Explains the shield to students." />
        <ImagePicker source="image" label="Display image" rule={IMAGE_RULE} validate={required('Choose an image')} helperText={imageHelp} canRemove={false} />
      </Section>
    </CatalogueEdit>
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
      actions={<ListToolbar canCreate={false} />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shadow Categories"
      empty={<EmptyState title="No shadow categories yet" text="Shadow categories group the shadows of a shield." canCreate={false} />}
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
        actions={<EditButton variant="contained" />}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section
          title={`Shadows (${shadows === null ? '…' : shadows.length})`}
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

export function ShadowCategoryEdit() {
  return (
    <CatalogueEdit path="shadow_categories" fields={['name']}>
      <Section title="Shadow category">
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique within the shield" fullWidth />
      </Section>
    </CatalogueEdit>
  );
}

// ================================================================== Shadows

/** "Shield › Category" labels for every category, used by the list filter. */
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
    <SelectInput key="pattern" source="displayPattern" label="Display pattern" choices={PATTERN_CHOICES} />,
  ];
  const shieldOf = new Map((categories ?? []).map((c) => [String(c.id), c.shieldIdLabel]));
  return (
    <List
      filters={filters}
      actions={<ListToolbar canCreate={false} />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Shadows"
      empty={<EmptyState title="No shadows yet" text="Shadows are characters students unlock while playing. Each belongs to a shadow category of a shield." canCreate={false} />}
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
        <FunctionField label="During a flow" sortable={false} render={(r: Rec) => (
          <Typography variant="body2" color={r.displayPattern && !r.silhouette ? 'warning.main' : 'text.secondary'} sx={{ maxWidth: 200 }}>{patternName(r.displayPattern) ?? '—'}{r.displayPattern && !r.silhouette ? ' · silhouette missing' : ''}</Typography>
        )} />
        <FunctionField label="Content" sortable={false} render={(r: Rec) => <Typography variant="body2" color="text.secondary" sx={{ maxWidth: 280 }}>{plainText(r.content).slice(0, 90)}{plainText(r.content).length > 90 ? '…' : ''}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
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
        actions={<EditButton variant="contained" />}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="Shown in the app">
          <Facts columns={1} items={[['Display image', <ImageView key="i" value={r.image} />], ['Content', <HtmlView key="c" html={r.content} />]]} />
        </Section>
        <Box>
          <ShadowDisplaySection record={r} />
          <Section title="Where it belongs">
            <Facts columns={1} items={[
              ['Shield', cat ? <MuiLink key="s" component={Link} to={`/shields/${cat.shieldId}/show`}>{cat.shieldIdLabel}</MuiLink> : '…'],
              ['Shadow category', <MuiLink key="c" component={Link} to={`/shadow_categories/${r.shadowCategoryId}/show`}>{r.shadowCategoryIdLabel ?? `#${r.shadowCategoryId}`}</MuiLink>],
            ]} />
          </Section>
          <PreviousImages images={r.previousImages} />
          <PreviousImages title="Previous silhouettes" images={r.previousSilhouettes} />
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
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

export function ShadowEdit() {
  return (
    <CatalogueEdit path="shadows" fields={['name', 'tagline', 'content', 'image', 'displayPattern', 'displayLine', 'silhouette']}>
      <Section title="Shadow">
        <TextInput source="name" label="Name" validate={nameRules} helperText="2–100 characters, unique across all shadows" fullWidth />
        <TextInput source="tagline" label="Tagline" validate={nameRules} helperText="2–100 characters" fullWidth />
      </Section>
      <Section title="Shown in the app">
        <RichTextInput source="content" label="Content" max={2000} />
        <ImagePicker source="image" label="Display image" rule={IMAGE_RULE} validate={required('Choose an image')} helperText={imageHelp} canRemove={false} />
      </Section>
      <ShadowDisplayInputs />
    </CatalogueEdit>
  );
}
