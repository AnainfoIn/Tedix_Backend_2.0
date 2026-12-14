import { Box, Link as MuiLink, Stack, Typography } from '@mui/material';
import {
  Create, Datagrid, Edit, EditButton, FunctionField, List, SearchInput, Show, SimpleForm, TextInput, maxLength, minLength, required,
  useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import { REWARD_TYPES } from './rewardTypes';
import { METRICS } from './monthlyRewards';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, IMAGE_RULE, ImagePicker, ImageView, ListToolbar, Muted, Rec, SafeDelete, Section, Thumb, fmtDateTime, useAll } from './shared';

/** Where each gift is used as a prize: campaign rewards and monthly reward configs (both block deleting it). */
function useUsage() {
  const campaignRewards = useAll('campaign_rewards');
  const monthly = useAll('monthly_reward_configs');
  const ready = campaignRewards !== null && monthly !== null;
  const byGift = new Map<string, { campaigns: Rec[]; monthly: Rec[] }>();
  const entry = (id: unknown) => {
    const key = String(id);
    if (!byGift.has(key)) byGift.set(key, { campaigns: [], monthly: [] });
    return byGift.get(key)!;
  };
  for (const r of campaignRewards ?? []) if (r.rewardGiftId != null && Number(r.prizeType) === 0) entry(r.rewardGiftId).campaigns.push(r);
  for (const r of monthly ?? []) if (r.rewardGiftId != null && Number(r.prizeType) === 0) entry(r.rewardGiftId).monthly.push(r);
  return { ready, of: (id: unknown) => byGift.get(String(id)) ?? { campaigns: [], monthly: [] } };
}

const usageText = (u: { campaigns: Rec[]; monthly: Rec[] }) => {
  const parts = [u.campaigns.length && `${u.campaigns.length} campaign reward${u.campaigns.length === 1 ? '' : 's'}`, u.monthly.length && `${u.monthly.length} monthly reward${u.monthly.length === 1 ? '' : 's'}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Not used';
};

export function RewardGiftList() {
  const usage = useUsage();
  return (
    <List
      filters={[<SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />]}
      actions={<ListToolbar createLabel="New reward gift" />}
      sort={{ field: 'name', order: 'ASC' }}
      title="Gift Catalog"
      empty={<EmptyState title="No reward gifts yet" text="Reward gifts are the physical prizes used by campaign rewards and monthly rewards." createLabel="Create the first gift" />}
    >
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'middle', py: 1 } }}>
        <FunctionField label="" render={(r: Rec) => <Thumb value={r.image} />} />
        <FunctionField label="Gift" sortBy="name" render={(r: Rec) => (
          <Box sx={{ maxWidth: 360 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.name}</Typography>
            <Typography variant="caption" color="text.secondary">{String(r.description ?? '').slice(0, 100)}{String(r.description ?? '').length > 100 ? '…' : ''}</Typography>
          </Box>
        )} />
        <FunctionField label="Used as a prize in" sortable={false} render={(r: Rec) => <Typography variant="body2">{usage.ready ? usageText(usage.of(r.id)) : '…'}</Typography>} />
        <FunctionField label="Updated" sortBy="updatedAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(r.updatedAt)}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

function GiftForm() {
  return (
    <FormColumn>
      <Section title="Reward gift" subtitle="Winners see the name, description and image of the gift they won.">
        <TextInput source="name" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} helperText="2–100 characters, unique" fullWidth />
        <TextInput source="description" label="Description" multiline minRows={3} validate={[required(), maxLength(1000)]} helperText="Up to 1000 characters" fullWidth />
        <ImagePicker source="image" label="Display image" rule={IMAGE_RULE} validate={required('Choose an image')} />
      </Section>
    </FormColumn>
  );
}

const transform = (d: Rec) => {
  const out: Rec = { name: d.name, description: d.description };
  if ('image' in d) out.image = d.image;
  return out;
};

export function RewardGiftCreate() {
  return (
    <Create title="New reward gift" component="div" redirect="show" transform={transform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create reward gift" cancelTo="/reward_gifts" />} sx={{ p: 0 }}>
        <GiftForm />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const r = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/reward_gifts/${r?.id}/show`} />} sx={{ p: 0 }}>
      <GiftForm />
    </SimpleForm>
  );
}

function Title({ prefix = 'Reward gift' }: { prefix?: string }) {
  const r = useRecordContext<Rec>();
  return <span>{prefix} {r ? `· ${r.name}` : ''}</span>;
}

export function RewardGiftEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect="show" transform={transform} title={<Title prefix="Edit" />}>
      <EditForm />
    </Edit>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  const usage = useUsage();
  if (!r) return null;
  const u = usage.of(r.id);
  const used = u.campaigns.length + u.monthly.length;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Gift Catalog', to: '/reward_gifts' }}
        id={r.id}
        title={r.name}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete
              blockedReason={!usage.ready ? 'Checking…' : used ? `It is the prize of ${usageText(u)}: change those first.` : null}
              confirmTitle="Delete this reward gift?"
              confirmContent="It cannot be deleted once it has been awarded to a student."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="Gift">
          <Facts columns={1} items={[['Display image', <ImageView key="i" value={r.image} />], ['Description', <span key="d" style={{ whiteSpace: 'pre-wrap' }}>{r.description}</span>]]} />
        </Section>
        <Box>
          <Section title="Used as a prize in" subtitle="Changing the gift here changes it for these rewards.">
            {!usage.ready ? <Muted>Loading…</Muted> : !used ? <Muted>Not used by any campaign or monthly reward.</Muted> : (
              <Stack spacing={0.75}>
                {u.campaigns.map((c) => (
                  <Typography key={`c${c.id}`} variant="body2">
                    Campaign <MuiLink component={Link} to={`/campaigns/${c.campaignId}/show`}>{c.campaignIdLabel ?? `#${c.campaignId}`}</MuiLink> · {REWARD_TYPES.find((t) => t.id === Number(c.rewardType))?.name} · top {c.winnerCount}
                  </Typography>
                ))}
                {u.monthly.map((m) => (
                  <Typography key={`m${m.id}`} variant="body2">
                    Monthly reward <MuiLink component={Link} to={`/monthly_reward_configs/${m.id}/show`}>{METRICS.find((x) => x.id === Number(m.metricType))?.name}</MuiLink> · top {m.winnerCount}
                  </Typography>
                ))}
              </Stack>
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

export function RewardGiftShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}
