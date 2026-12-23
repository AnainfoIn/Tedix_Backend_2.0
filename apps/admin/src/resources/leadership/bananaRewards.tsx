/**
 * Rewards > Banana Rewards: the avatar accessories students win after Lessons. The app offers the active ones with both images,
 * in this order; what a student has claimed stays theirs. An accessory has a listing image and a transparent overlay; the avatar
 * wearing it is always put together from the one base avatar and the overlay (AvatarPreview), here and in the app.
 */
import { PointerEvent, useRef } from 'react';
import ArrowDownwardIcon from '@mui/icons-material/ArrowDownward';
import ArrowUpwardIcon from '@mui/icons-material/ArrowUpward';
import { Alert, Box, Button, IconButton, Tooltip, Typography } from '@mui/material';
import {
  BooleanInput, Create, Datagrid, Edit, EditButton, FunctionField, List, NumberInput, SearchInput, Show, SimpleForm, TextInput, maxLength, maxValue, minLength, minValue, required, useCanAccess, useDataProvider,
  useListContext, useNotify, useRecordContext, useRefresh,
} from 'react-admin';
import { useFormContext, useWatch } from 'react-hook-form';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, IMAGE_RULE, ImagePicker, ImageRule, ImageView, ListToolbar, QuickViews, Rec, SafeDelete, Section, State, StateBadge, Thumb, fmtDateTime } from './shared';
import { PreviousImages } from './shields';

const OVERLAY_RULE: ImageRule = { types: ['image/svg+xml', 'image/png'], maxMb: 5 };
/** The base avatar in its default blue, the only colour for now. The app's own address: never a copy here. */
const BASE_AVATAR = '/api/v1/avatar/base.svg';
/** An overlay drawn on the avatar's own canvas needs no adjusting. */
const POSITION = { overlayX: 50, overlayY: 50, overlayWidth: 100, overlayRotation: 0 };
const LIMITS = { overlayX: [-50, 150], overlayY: [-50, 150], overlayWidth: [5, 300], overlayRotation: [-180, 180] } as const;
const imageSrc = (v: Rec | null | undefined): string | undefined => v?.src ?? v?.url ?? undefined;
const number = (v: unknown, fallback: number) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? fallback : Number(v));

/** The base avatar wearing the overlay: the same arithmetic as the app (docs/APP_API.md, Banana Rewards). */
function AvatarPreview({ record, size, onMove }: { record: Rec; size: number; onMove?: (x: number, y: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null);
  const src = imageSrc(record.overlayImage);
  const x = number(record.overlayX, 50);
  const y = number(record.overlayY, 50);
  const start = (e: PointerEvent) => {
    if (!onMove) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { px: e.clientX, py: e.clientY, x, y };
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    const r = box.current?.getBoundingClientRect();
    if (!d || !r || !onMove) return;
    const at = (from: number, by: number, [min, max]: readonly [number, number]) => Math.min(max, Math.max(min, Math.round((from + by * 100) * 10) / 10));
    onMove(at(d.x, (e.clientX - d.px) / r.width, LIMITS.overlayX), at(d.y, (e.clientY - d.py) / r.height, LIMITS.overlayY));
  };
  const end = () => (drag.current = null);
  return (
    <Box ref={box} sx={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <img src={BASE_AVATAR} alt="Avatar" draggable={false} style={{ display: 'block', width: '100%', height: '100%' }} />
      {src && (
        <img
          src={src}
          alt="Accessory on the avatar"
          draggable={false}
          onPointerDown={start}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          style={{
            position: 'absolute', left: `${x}%`, top: `${y}%`, width: `${number(record.overlayWidth, 100)}%`, maxWidth: 'none', height: 'auto',
            transform: `translate(-50%, -50%) rotate(${number(record.overlayRotation, 0)}deg)`, cursor: onMove ? 'move' : undefined, touchAction: onMove ? 'none' : undefined,
          }}
        />
      )}
    </Box>
  );
}

const accessoryState = (r: Rec): State =>
  !r.image || !r.overlayImage
    ? { key: 'incomplete', label: 'Incomplete', tone: 'warn', note: 'An image is missing: students do not see it. Edit it and choose the image again.' }
    : r.active
      ? { key: 'active', label: 'Active', tone: 'success', note: 'Students can win this accessory after a lesson.' }
      : { key: 'inactive', label: 'Inactive', tone: 'draft', note: 'Not offered to students. Those who already have it keep it.' };

/** Up / down in the order of the app. Only in the plain list: a filtered or sorted one does not show the neighbours. */
function MoveButtons() {
  const r = useRecordContext<Rec>();
  const { total, sort, filterValues } = useListContext();
  const { canAccess } = useCanAccess({ resource: 'avatar_accessories', action: 'edit' });
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  if (!r || !canAccess || sort.field !== 'position' || sort.order !== 'ASC' || Object.values(filterValues ?? {}).some((v) => v !== undefined && v !== '')) return null;
  const move = (position: number) => dataProvider.move('avatar_accessories', { id: r.id, position }).then(() => refresh()).catch((e: Error) => notify(e.message, { type: 'error' }));
  return (
    <Box sx={{ whiteSpace: 'nowrap' }} onClick={(e) => e.stopPropagation()}>
      <Tooltip title="Move up"><span><IconButton size="small" aria-label="Move up" disabled={r.position <= 1} onClick={() => move(r.position - 1)}><ArrowUpwardIcon fontSize="small" /></IconButton></span></Tooltip>
      <Tooltip title="Move down"><span><IconButton size="small" aria-label="Move down" disabled={r.position >= (total ?? 0)} onClick={() => move(r.position + 1)}><ArrowDownwardIcon fontSize="small" /></IconButton></span></Tooltip>
    </Box>
  );
}

export function AccessoryList() {
  return (
    <List
      filters={[<SearchInput key="q" source="q" alwaysOn placeholder="Search by name or label" />]}
      actions={<ListToolbar createLabel="New accessory" />}
      sort={{ field: 'position', order: 'ASC' }}
      title="Banana Rewards"
      empty={<EmptyState title="No accessories yet" text="After a completed lesson, a student sometimes gets a banana and picks one of these accessories for the avatar." createLabel="Create the first accessory" />}
    >
      <QuickViews views={[
        { key: 'all', label: 'All', filter: { active: undefined } },
        { key: 'active', label: 'Active', filter: { active: true } },
        { key: 'inactive', label: 'Inactive', filter: { active: false } },
      ]} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'middle', py: 1 } }}>
        <FunctionField label="Order" sortBy="position" render={() => <MoveButtons />} />
        <FunctionField label="Listing image" sortable={false} render={(r: Rec) => <Thumb value={r.image} />} />
        <FunctionField label="On the avatar" sortable={false} render={(r: Rec) => (
          <Box sx={{ width: 64, height: 64, display: 'grid', placeItems: 'center', overflow: 'hidden' }}>{r.overlayImage ? <AvatarPreview record={r} size={44} /> : <Thumb />}</Box>
        )} />
        <FunctionField label="Name" sortBy="name" render={(r: Rec) => (
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">{r.label}</Typography>
          </Box>
        )} />
        <FunctionField label="Status" sortBy="active" render={(r: Rec) => <StateBadge state={accessoryState(r)} />} />
        <FunctionField label="Claimed by" sortable={false} render={(r: Rec) => <Typography variant="body2">{claimedText(r)}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

const claimedText = (r: Rec) => (Number(r.timesClaimed) ? `${r.timesClaimed} student${Number(r.timesClaimed) === 1 ? '' : 's'}` : 'Nobody yet');

/** The live preview and the four numbers behind it. Dragging the overlay writes its position into the form. */
function OverlayPosition() {
  const { setValue } = useFormContext();
  const [overlayImage, overlayX, overlayY, overlayWidth, overlayRotation] = useWatch({ name: ['overlayImage', 'overlayX', 'overlayY', 'overlayWidth', 'overlayRotation'] });
  const set = (values: Record<string, number>) => Object.entries(values).forEach(([k, v]) => setValue(k, v, { shouldDirty: true, shouldValidate: true }));
  const input = (source: keyof typeof LIMITS, label: string, helperText: string) => {
    const [min, max] = LIMITS[source];
    return <NumberInput source={source} label={label} helperText={helperText} min={min} max={max} step={1} validate={[required(), minValue(min), maxValue(max)]} fullWidth />;
  };
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 3, alignItems: 'flex-start' }}>
      <Box sx={{ p: 6, border: 1, borderColor: 'divider', borderRadius: 2, overflow: 'hidden', bgcolor: '#fff' }}>
        <AvatarPreview record={{ overlayImage, overlayX, overlayY, overlayWidth, overlayRotation }} size={240} onMove={(x, y) => set({ overlayX: x, overlayY: y })} />
      </Box>
      <Box sx={{ flex: 1, width: '100%' }}>
        <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>{imageSrc(overlayImage) ? 'Drag the accessory on the avatar, or type the numbers.' : 'Choose the avatar overlay above to see it on the avatar.'}</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 2 }}>
          {input('overlayX', 'Left – right (%)', '0 left edge, 50 middle, 100 right edge')}
          {input('overlayY', 'Up – down (%)', '0 top edge, 50 middle, 100 bottom edge')}
          {input('overlayWidth', 'Size (%)', '100 is as wide as the avatar')}
          {input('overlayRotation', 'Rotation (°)', 'Clockwise, -180 to 180')}
        </Box>
        <Button size="small" onClick={() => set(POSITION)}>Reset position</Button>
      </Box>
    </Box>
  );
}

function AccessoryForm() {
  return (
    <FormColumn>
      <Section title="Accessory">
        <TextInput source="name" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} helperText="2–100 characters, unique" fullWidth />
        <TextInput source="label" label="Label" validate={maxLength(30)} helperText="Optional short tag shown with the name, e.g. Cool or Epic. Up to 30 characters" fullWidth />
        <BooleanInput source="active" label="Active" helperText="Offered to students. Switched off, those who already have it keep it." />
      </Section>
      <Section title="Images" subtitle="Both are needed. An image you replace is kept under “Previous images”.">
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', md: 'minmax(0, 1fr) minmax(0, 1fr)' }, columnGap: 3 }}>
          <ImagePicker source="image" label="Listing image" rule={IMAGE_RULE} validate={required('Choose an image')} helperText="Shown in the Collection and when a student picks a reward. PNG or JPG, up to 5 MB." canRemove={false} asData />
          <ImagePicker source="overlayImage" label="Avatar overlay" rule={OVERLAY_RULE} validate={required('Choose the overlay')} helperText="Only the accessory, seen from the front, on a transparent background, without the avatar. Preferably SVG (with a viewBox; no scripts, animation or outside links), or a transparent PNG. Up to 5 MB." canRemove={false} asData />
        </Box>
      </Section>
      <Section title="On the avatar" subtitle="How students see it. The preview uses the default blue avatar.">
        <OverlayPosition />
      </Section>
    </FormColumn>
  );
}

const transform = (d: Rec) => {
  const out: Rec = { name: d.name, label: d.label ?? null, active: d.active };
  for (const k of Object.keys(POSITION)) out[k] = d[k];
  for (const k of ['image', 'overlayImage']) if (k in d) out[k] = d[k];
  return out;
};

export function AccessoryCreate() {
  return (
    <Create title="New accessory" component="div" redirect="show" transform={transform}>
      <SimpleForm defaultValues={{ active: true, ...POSITION }} toolbar={<FormButtons saveLabel="Create accessory" cancelTo="/avatar_accessories" />} sx={{ p: 0 }}>
        <AccessoryForm />
      </SimpleForm>
    </Create>
  );
}

function Title({ prefix = 'Accessory' }: { prefix?: string }) {
  const r = useRecordContext<Rec>();
  return <span>{prefix} {r ? `· ${r.name}` : ''}</span>;
}

function EditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/avatar_accessories/${r?.id}/show`} />} sx={{ p: 0 }}>
      {Number(r?.timesClaimed) > 0 && <Alert severity="info" sx={{ mb: 2, maxWidth: 900 }}>{claimedText(r!)} already have it: changes show for them too.</Alert>}
      <AccessoryForm />
    </SimpleForm>
  );
}

export function AccessoryEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={transform} title={<Title prefix="Edit" />}>
      <EditForm />
    </Edit>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  if (!r) return null;
  const state = accessoryState(r);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Banana Rewards', to: '/avatar_accessories' }}
        id={r.id}
        title={r.name}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete
              blockedReason={Number(r.timesClaimed) ? `Claimed by ${claimedText(r)}: it cannot be deleted. Make it inactive instead.` : null}
              confirmTitle="Delete this accessory?"
              confirmContent="Its images are deleted too. This cannot be undone."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Shown in the app">
            <Facts columns={1} items={[['Label', r.label || '—'], ['Listing image', <ImageView key="i" value={r.image} />]]} />
          </Section>
          <Section title="Record">
            <Facts items={[['Claimed by', claimedText(r)], ['Position', r.position], ['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
        <Box>
          <Section title="On the avatar" subtitle="The base avatar with the overlay, in the default blue.">
            {r.overlayImage ? <Box sx={{ p: 6, overflow: 'hidden' }}><AvatarPreview record={r} size={240} /></Box> : null}
            <Facts items={[['Left – right', `${r.overlayX}%`], ['Up – down', `${r.overlayY}%`], ['Size', `${r.overlayWidth}%`], ['Rotation', `${r.overlayRotation}°`]]} />
            <Facts columns={1} items={[['Overlay file', <ImageView key="o" value={r.overlayImage} maxWidth={160} />]]} />
          </Section>
          <PreviousImages title="Previous listing images" images={r.previousImages} />
          <PreviousImages title="Previous overlays" images={r.previousOverlayImages} />
        </Box>
      </Box>
    </Box>
  );
}

export function AccessoryShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}
