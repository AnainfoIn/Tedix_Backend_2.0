import { Alert, AlertTitle, Box, Stack, Tooltip, Typography } from '@mui/material';
import { useWatch } from 'react-hook-form';
import {
  BooleanInput, Create, Datagrid, Edit, EditButton, FunctionField, List, NumberInput, RadioButtonGroupInput, SelectInput, Show, SimpleForm,
  minValue, required, useRecordContext,
} from 'react-admin';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ImageView, ListToolbar, Muted, QuickViews, Rec, Section, State, StateBadge, Thumb, fmtDateTime, useAll } from './shared';

/** Metrics and what the Rails calculator ranks students by (MonthlyMetricWinnerCalculator). */
export const METRICS = [
  { id: 0, name: 'Best Focused Student', hint: 'Highest share of clean correct answers in the Training Arena (minimum number of attempts)' },
  { id: 1, name: 'Improver of the Month', hint: 'Biggest XP growth compared with the previous month' },
  { id: 2, name: 'Finest Weekly Challenger', hint: 'Most XP from weekly challenges (less time wins a tie)' },
  { id: 3, name: 'Best Puzzle Mixer', hint: 'Most XP from Puzzle Mix (less time wins a tie)' },
  { id: 4, name: 'Training Champion', hint: 'Most XP in the Training Arena (less time wins a tie)' },
  { id: 5, name: 'Challenger of the Month', hint: 'Most sessions across training, Puzzle Mix, weekly challenges and lessons' },
  { id: 6, name: 'Performer of the Month', hint: 'Most XP from lessons (accuracy breaks a tie)' },
  { id: 7, name: 'Best Achiever', hint: 'Most XP overall in the month' },
  { id: 8, name: 'Best Shadow Finder', hint: 'Most shadows unlocked in the month' },
];
const PRIZES = [
  { id: 0, name: 'Physical prize (a reward gift)' },
  { id: 1, name: 'XP points' },
];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const metricOf = (id: unknown) => METRICS.find((m) => m.id === Number(id));

function stateOf(r?: Rec): State {
  if (r?.processing) return { key: 'processing', label: 'Processing', tone: 'warn', note: "This month's winners are being calculated; it cannot be edited until that finishes." };
  if (r?.active) return { key: 'active', label: 'Active', tone: 'success', note: 'Winners are calculated and rewarded at the end of each month.' };
  return { key: 'inactive', label: 'Inactive', tone: 'draft', note: 'Skipped at the end of the month: no winners, no rewards.' };
}

const prizeText = (r: Rec) => (Number(r.prizeType) === 0 ? r.rewardGiftIdLabel ?? 'Gift' : `${r.xpAmount ?? '?'} XP`);
const lastRun = (r: Rec) => (r.lastProcessedMonth && r.lastProcessedYear ? `${MONTHS[Number(r.lastProcessedMonth) - 1] ?? r.lastProcessedMonth} ${r.lastProcessedYear}` : 'Never');

// ------------------------------------------------------------------ list

const filters = [
  <SelectInput key="metricType" source="metricType" label="Metric" choices={METRICS} />,
  <SelectInput key="prizeType" source="prizeType" label="Prize" choices={PRIZES} />,
];

export function MonthlyRewardList() {
  return (
    <List
      filters={filters}
      actions={<ListToolbar createLabel="New monthly reward" />}
      sort={{ field: 'metricType', order: 'ASC' }}
      title="Monthly Reward Configs"
      empty={<EmptyState title="No monthly rewards configured" text="Each metric (for example Best Achiever) can have one monthly reward for its top students." createLabel="Configure the first metric" />}
    >
      <QuickViews views={[
        { key: 'all', label: 'All', filter: { active: undefined, processing: undefined } },
        { key: 'active', label: 'Active', filter: { active: true, processing: undefined } },
        { key: 'inactive', label: 'Inactive', filter: { active: false, processing: undefined } },
        { key: 'processing', label: 'Processing', filter: { active: undefined, processing: true } },
      ]} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="Metric" sortBy="metricType" render={(r: Rec) => (
          <Box sx={{ maxWidth: 340 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{metricOf(r.metricType)?.name ?? r.metricType}</Typography>
            <Typography variant="caption" color="text.secondary">{metricOf(r.metricType)?.hint}</Typography>
          </Box>
        )} />
        <FunctionField label="Status" sortBy="active" render={(r: Rec) => <StateBadge state={stateOf(r)} />} />
        <FunctionField label="Prize" sortBy="prizeType" render={(r: Rec) => <Typography variant="body2">{prizeText(r)}</Typography>} />
        <FunctionField label="Winners" sortBy="winnerCount" render={(r: Rec) => <Typography variant="body2">Top {r.winnerCount}</Typography>} />
        <FunctionField label="Last processed" sortable={false} render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{lastRun(r)}</Typography>} />
        <FunctionField render={(r: Rec) => (r.processing ? <Tooltip title="Being processed"><span><Muted>Locked</Muted></span></Tooltip> : <EditButton />)} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

function PrizeSection({ locked }: { locked: boolean }) {
  const prize = Number(useWatch({ name: 'prizeType' }));
  const giftId = useWatch({ name: 'rewardGiftId' });
  const gifts = useAll('reward_gifts');
  const gift = (gifts ?? []).find((g) => String(g.id) === String(giftId));
  return (
    <Section title="Prize" subtitle="What each winner receives.">
      <RadioButtonGroupInput source="prizeType" label="Prize type" choices={PRIZES} validate={required()} disabled={locked} />
      {prize === 0 && (
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} alignItems={{ sm: 'center' }}>
          <SelectInput
            source="rewardGiftId"
            label="Reward gift"
            choices={(gifts ?? []).map((g) => ({ id: Number(g.id), name: g.name }))}
            validate={required()}
            disabled={locked}
            helperText={gifts === null ? 'Loading…' : gifts.length ? 'Manage gifts under Reward Gifts' : 'No reward gifts yet: create one under Reward Gifts first'}
            sx={{ minWidth: 260 }}
          />
          {gift && <Thumb value={gift.image} />}
        </Stack>
      )}
      {prize === 1 && <NumberInput source="xpAmount" label="XP amount" min={1} step={1} validate={[required(), minValue(1), wholeNumber]} disabled={locked} helperText="Whole number, at least 1" />}
      <NumberInput source="winnerCount" label="Number of winners" min={1} step={1} validate={[required(), minValue(1), wholeNumber]} disabled={locked} helperText="The top students of the month who get the prize" />
    </Section>
  );
}

const wholeNumber = (v: unknown) => (v === null || v === undefined || v === '' || Number.isInteger(Number(v)) ? undefined : 'Whole numbers only');

function MonthlyForm({ record }: { record?: Rec }) {
  const configs = useAll('monthly_reward_configs');
  const used = new Set((configs ?? []).filter((c) => String(c.id) !== String(record?.id)).map((c) => Number(c.metricType)));
  const choices = METRICS.map((m) => ({ id: m.id, name: used.has(m.id) ? `${m.name} (already configured)` : m.name, disabled: used.has(m.id) }));
  const metric = metricOf(useWatch({ name: 'metricType' }));
  const locked = !!record?.processing;
  const allUsed = !record && configs !== null && used.size >= METRICS.length;
  return (
    <FormColumn>
      {locked && <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Being processed</AlertTitle>This month's winners are being calculated for this metric, so it cannot be edited until that finishes.</Alert>}
      {allUsed && <Alert severity="info" sx={{ mb: 2 }}>Every metric already has a monthly reward. Edit an existing one instead.</Alert>}
      <Section title="Metric" subtitle="Each metric can have one monthly reward.">
        <SelectInput source="metricType" label="Metric" choices={choices} validate={[required(), (v: unknown) => (used.has(Number(v)) ? 'This metric is already configured' : undefined)]} disabled={locked || allUsed} helperText={metric?.hint ?? 'How students are ranked'} fullWidth />
      </Section>
      <PrizeSection locked={locked} />
      <Section title="Status">
        <BooleanInput source="active" label="Active" disabled={locked} helperText="Inactive metrics are skipped at the end of the month: no winners and no rewards." />
      </Section>
    </FormColumn>
  );
}

const transform = (data: Rec) => ({
  metricType: data.metricType,
  prizeType: data.prizeType,
  rewardGiftId: Number(data.prizeType) === 0 ? data.rewardGiftId : null,
  xpAmount: Number(data.prizeType) === 1 ? data.xpAmount : null,
  winnerCount: data.winnerCount,
  active: !!data.active,
});

export function MonthlyRewardCreate() {
  return (
    <Create title="New monthly reward" component="div" redirect="show" transform={transform}>
      <SimpleForm defaultValues={{ active: true, prizeType: 1, winnerCount: 1 }} toolbar={<FormButtons saveLabel="Create monthly reward" cancelTo="/monthly_reward_configs" />} sx={{ p: 0 }}>
        <MonthlyForm />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const record = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/monthly_reward_configs/${record?.id}/show`} />} sx={{ p: 0 }}>
      <MonthlyForm record={record} />
    </SimpleForm>
  );
}

export function MonthlyRewardEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={transform} title={<Title prefix="Edit" />}>
      <EditForm />
    </Edit>
  );
}

function Title({ prefix = 'Monthly reward' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${metricOf(record.metricType)?.name ?? ''}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

export function MonthlyRewardShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  const gifts = useAll('reward_gifts', {}, !!r && Number(r.prizeType) === 0);
  if (!r) return null;
  const state = stateOf(r);
  const gift = (gifts ?? []).find((g) => String(g.id) === String(r.rewardGiftId));
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Monthly Reward Configs', to: '/monthly_reward_configs' }}
        id={r.id}
        title={metricOf(r.metricType)?.name ?? r.metricType}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={r.processing ? <Tooltip title="Being processed: it cannot be edited now"><span><EditButton disabled variant="contained" /></span></Tooltip> : <EditButton variant="contained" />}
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="How winners are chosen">
          <Typography variant="body2">{metricOf(r.metricType)?.hint}</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>The top {r.winnerCount} student{Number(r.winnerCount) === 1 ? '' : 's'} of each month win.</Typography>
        </Section>
        <Section title="Prize">
          <Facts columns={1} items={[
            ['Prize type', Number(r.prizeType) === 0 ? 'Physical prize' : 'XP points'],
            ['Prize', prizeText(r)],
            ...(gift ? ([['Gift image', <ImageView key="g" value={gift.image} maxWidth={160} />]] as Array<[string, JSX.Element]>) : []),
            ['Winners', `Top ${r.winnerCount}`],
          ]} />
        </Section>
        <Section title="Processing">
          <Facts items={[
            ['Active', r.active ? 'Yes' : 'No'],
            ['Being processed now', r.processing ? 'Yes' : 'No'],
            ['Last processed month', lastRun(r)],
          ]} />
        </Section>
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
      <Typography variant="caption" color="text.secondary">Monthly reward configs cannot be deleted; make one inactive to stop it.</Typography>
    </Box>
  );
}
