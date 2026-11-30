import { Alert, AlertTitle, Box, Button as MuiButton, Link as MuiLink, Stack, Step, StepLabel, Stepper, Table, TableBody, TableCell, TableHead, TableRow, Typography } from '@mui/material';
import { ReactNode, useEffect, useRef, useState } from 'react';
import { useWatch } from 'react-hook-form';
import {
  Create, Datagrid, DateInput, DateTimeInput, Edit, EditButton, FunctionField, List, NullableBooleanInput, RadioButtonGroupInput,
  SearchInput, SelectInput, Show, SimpleForm, TextInput, ValidationError, maxLength, minLength, required, useInput, useRecordContext,
} from 'react-admin';
import { Link } from 'react-router-dom';
import {
  CAMPAIGN_STATUS, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, HtmlInput, HtmlView, IMAGE_RULE, ImagePicker, ImageView, ListToolbar, Muted,
  QuickViews, Rec, SafeDelete, Section, State, StateBadge, TIME_ZONE, fmtDate, fmtDateTime, lifecycleLocks, lifecycleState, lifecycleViews,
  useAll, useCounts,
} from './shared';

const FROM = 'startDate';
const TO = 'endDate';
const CONTENT_TYPES = [
  { id: 0, name: 'Text' },
  { id: 1, name: 'Video' },
  { id: 2, name: 'Image' },
];
const PRIZE = ['Physical prize', 'XP points'];
const CLAIM_STATUS = ['Pending', 'Approved', 'Shipped', 'Delivered', 'Credited'];
const VIDEO_TYPES = ['video/3gpp', 'video/mp4', 'video/x-flv'];

const NOTES = {
  draft: 'Not visible to students until it is published.',
  scheduled: 'Published: students see it and can submit from the start date.',
  live: 'Open: students can submit their entries.',
  ended: 'The end date has passed. It is closed automatically; then rewards can be assigned.',
  closed: 'Closed: no more submissions.',
};

/** The competition's stage, including the reward stage after it closes. */
function stateOf(r?: Rec): State {
  const base = lifecycleState(r, FROM, TO, NOTES);
  if (base.key !== 'closed') return base;
  return r?.rewardsFinalized
    ? { key: 'finalized', label: 'Closed · rewards finalized', tone: 'neutral', note: 'Rewards are finalized: no further assignment or changes are possible.' }
    : { key: 'rewarding', label: 'Closed · rewards open', tone: 'info', note: 'Closed: rewards can be assigned to submissions and then finalized.' };
}
const locksOf = (r?: Rec) => lifecycleLocks(r, FROM, TO);

// ------------------------------------------------------------------ list

const filters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />,
  <SelectInput key="contentType" source="contentType" label="Content type" choices={CONTENT_TYPES} />,
  <NullableBooleanInput key="rewardsFinalized" source="rewardsFinalized" label="Rewards finalized" />,
  <DateInput key="from" source={`${FROM}_gte`} label="Starts on or after" />,
  <DateInput key="to" source={`${TO}_lte`} label="Ends on or before" />,
];

export function TipCompetitionList() {
  const submissions = useCounts('tip_submissions', 'tipCompetitionId');
  return (
    <List
      filters={filters}
      actions={<ListToolbar createLabel="New TIP competition" />}
      sort={{ field: FROM, order: 'DESC' }}
      title="TIP Competitions"
      empty={<EmptyState title="No TIP competitions yet" text="A TIP competition asks students to submit an entry (an image or a video with a description). After it closes, admins reward the best entries." createLabel="Create the first TIP competition" />}
    >
      <QuickViews views={lifecycleViews(FROM, TO)} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="TIP competition" sortBy="title" render={(r: Rec) => (
          <Box sx={{ minWidth: 180 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.title}</Typography>
            <Typography variant="caption" color="text.secondary">#{r.id} · {CONTENT_TYPES.find((c) => c.id === Number(r.contentType))?.name ?? '—'} content</Typography>
          </Box>
        )} />
        <FunctionField label="State" sortBy="status" render={(r: Rec) => <StateBadge state={stateOf(r)} />} />
        <FunctionField label="Dates" sortBy={FROM} render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r[FROM])} → {fmtDate(r[TO])}</Typography>} />
        <FunctionField label="Submissions" sortable={false} render={(r: Rec) => <Typography variant="body2">{submissions.ready ? submissions.map.get(String(r.id)) ?? 0 : '…'}</Typography>} />
        <FunctionField label="Updated" sortBy="updatedAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r.updatedAt)}</Typography>} />
        <EditButton />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

/** Video picker: refuses wrong types and files over 50 MB at once; previews what the browser can play. */
function VideoPicker({ source, label, disabled, validate }: { source: string; label: string; disabled?: boolean; validate?: any }) {
  const { field, fieldState, formState } = useInput({ source, validate });
  const value = field.value as Rec | null | undefined;
  const src: string | undefined = value ? (value.rawFile ? value.src : value.url ?? undefined) : undefined;
  const [pickError, setPickError] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => setFailed(false), [src]);
  const pick = (f?: File) => {
    setPickError(null);
    if (!f) return;
    if (!VIDEO_TYPES.includes(f.type)) return setPickError(`“${f.name}” is not an MP4, 3GP or FLV video.`);
    if (f.size > 50 * 1024 * 1024) return setPickError(`“${f.name}” is ${(f.size / 1024 / 1024).toFixed(1)} MB. The limit is 50 MB.`);
    field.onChange({ rawFile: f, src: URL.createObjectURL(f), title: f.name });
    field.onBlur();
  };
  const fieldError = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message ? String(fieldState.error.message) : null;
  const error: ReactNode = pickError ?? (fieldError ? <ValidationError error={fieldError} /> : null);
  return (
    <Box sx={{ mb: 2 }}>
      <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{label} *</Typography>
      <Box sx={{ border: 1, borderColor: error ? 'error.main' : 'divider', borderRadius: 2, p: 1.5 }}>
        {src && !failed ? (
          <video src={src} controls style={{ display: 'block', maxWidth: '100%', maxHeight: 320 }} onError={() => setFailed(true)} />
        ) : value ? (
          <Typography variant="body2" color="text.secondary">{value.title ?? value.filename ?? 'Video file'}{failed ? ' (this browser cannot preview it)' : ' (no preview available)'}</Typography>
        ) : (
          <Typography variant="body2" color="text.secondary">No video chosen.</Typography>
        )}
      </Box>
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <MuiButton size="small" variant="outlined" disabled={disabled} onClick={() => inputRef.current?.click()}>{value ? 'Replace video' : 'Choose video'}</MuiButton>
        {value && <MuiButton size="small" color="error" disabled={disabled} onClick={() => { field.onChange(null); field.onBlur(); }}>Remove</MuiButton>}
      </Stack>
      <input ref={inputRef} type="file" hidden accept={VIDEO_TYPES.join(',')} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
      <Typography variant="caption" color={error ? 'error' : 'text.secondary'} sx={{ display: 'block', mt: 0.5 }}>{error ?? 'MP4, 3GP or FLV, up to 50 MB.'}</Typography>
    </Box>
  );
}

const fileRequired = (value: unknown) => (value ? undefined : 'Choose a file');

function ContentSection({ locked }: { locked: boolean }) {
  const type = Number(useWatch({ name: 'contentType' }));
  return (
    <Section title="Content" subtitle="What students see in the competition.">
      <RadioButtonGroupInput source="contentType" label="Content type" choices={CONTENT_TYPES} validate={required()} disabled={locked} helperText={locked ? 'Fixed once students can see it' : undefined} />
      {type === 0 && <HtmlInput source="contentText" label="Text" max={5000} disabled={locked} />}
      {type === 2 && <ImagePicker source="contentFile" label="Image" rule={IMAGE_RULE} validate={fileRequired} disabled={locked} />}
      {type === 1 && <VideoPicker source="contentFile" label="Video" validate={fileRequired} disabled={locked} />}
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
    if (live && record?.[TO] && end < new Date(String(record[TO]))) return `An open competition can only be extended (currently ends ${fmtDateTime(record[TO])})`;
    return undefined;
  };
  return (
    <Section title="Schedule" subtitle={`Students can submit between these times. Times are in your time zone (${TIME_ZONE}).`}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
        <DateTimeInput source={FROM} label="Start" validate={[required(), startCheck]} disabled={live || ended} helperText={live ? 'Fixed once open' : 'Now or later'} fullWidth />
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
        helperText={ended ? 'Closed or ended: final. Rewards are handled on the competition page.' : live ? 'Close it to stop submissions early; rewards can then be assigned.' : 'Draft: only admins see it. Published: students see it from the start date.'}
      />
    </Section>
  );
}

function TipForm({ record, submissions }: { record?: Rec; submissions: number }) {
  const { live, ended } = locksOf(record);
  // Rails locked_for_edit?: visible to students, or anyone has submitted.
  const locked = live || ended || submissions > 0;
  return (
    <FormColumn>
      {ended ? (
        <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Editing restricted</AlertTitle>This competition is closed or has ended. Only its description can still change.</Alert>
      ) : locked ? (
        <Alert severity="warning" sx={{ mb: 2 }}>
          <AlertTitle>{live ? 'This competition is open' : 'Students have already submitted'}</AlertTitle>
          The name, content and start are locked. You can update the description, extend the end date or close it early.
        </Alert>
      ) : null}
      <Section title="Basics">
        <TextInput source="title" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} disabled={locked} helperText="2–100 characters, unique" fullWidth />
        <TextInput source="description" label="Description" multiline minRows={3} validate={[required(), maxLength(1000)]} helperText="Up to 1000 characters. Shown to students with the competition." fullWidth />
      </Section>
      <ContentSection locked={locked} />
      <ScheduleSection record={record} live={live} ended={ended} />
      <PublishSection record={record} live={live} ended={ended} />
    </FormColumn>
  );
}

/** Edits send only what changed (files only when replaced or removed), so locked fields never trip the checks. */
const onlyChanged = (record?: Rec) => (data: Rec) => {
  const out: Rec = {};
  for (const f of ['title', 'description', 'contentType', 'contentText', 'status', FROM, TO]) {
    if (!(f in data)) continue;
    const before = record?.[f];
    const isDate = f === FROM || f === TO;
    const same = isDate ? new Date(String(data[f])).getTime() === new Date(String(before)).getTime() : String(data[f] ?? '') === String(before ?? '');
    if (!record || !same) out[f] = isDate && data[f] ? new Date(String(data[f])).toISOString() : data[f];
  }
  const file = data.contentFile;
  if (file?.rawFile) out.contentFile = file;
  else if (file == null && record?.contentFile) out.contentFile = null;
  return out;
};

export function TipCompetitionCreate() {
  return (
    <Create title="New TIP competition" component="div" redirect="show" transform={onlyChanged()}>
      <SimpleForm defaultValues={{ status: 0, contentType: 0 }} toolbar={<FormButtons saveLabel="Create TIP competition" cancelTo="/tip_competitions" />} sx={{ p: 0 }}>
        <TipForm submissions={0} />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const record = useRecordContext<Rec>();
  const subs = useAll('tip_submissions', { tipCompetitionId: record?.id }, !!record?.id);
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/tip_competitions/${record?.id}/show`} />} sx={{ p: 0 }}>
      <TipForm record={record} submissions={subs?.length ?? 0} />
    </SimpleForm>
  );
}

export function TipCompetitionEdit() {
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

function Title({ prefix = 'TIP competition' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${record.title}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

export function TipCompetitionShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}

const STEPS = ['Draft', 'Published', 'Open for entries', 'Closed', 'Rewards finalized'];
function stepOf(r: Rec): number {
  const s = stateOf(r).key;
  if (s === 'finalized') return 5;
  if (s === 'rewarding') return 4;
  if (s === 'ended') return 3;
  if (s === 'live') return 2;
  if (s === 'scheduled') return 1;
  return 0;
}

function RewardsWorkflow({ r, submissions, claims }: { r: Rec; submissions: Rec[] | null; claims: Rec[] | null }) {
  const closed = Number(r.status) === 2;
  const finalized = !!r.rewardsFinalized;
  const count = submissions?.length ?? 0;
  const visible = (claims ?? []).length;
  let status: ReactNode;
  if (finalized) {
    status = <Alert severity="success">Rewards are finalized. No further assignment or changes are possible. XP rewards were credited; physical prizes continue through the students' claims.</Alert>;
  } else if (!closed) {
    status = (
      <Alert severity="info">
        Rewards can be assigned only after the competition is closed.
        {locksOf(r).ended ? ' Its end date has passed, so it is closed automatically.' : ' It closes automatically after the end date, or you can close it early from Edit.'}
      </Alert>
    );
  } else if (submissions && count === 0) {
    status = <Alert severity="warning">No student submitted an entry, so there is nothing to reward. Finalizing would only lock the competition.</Alert>;
  } else {
    status = <Alert severity="info">The competition is closed: rewards can now be assigned to submissions, ranked, and then finalized. Finalizing cannot be undone.</Alert>;
  }
  return (
    <Section title="Rewards" subtitle="Assign a reward (a gift or XP) to the best submissions, order them by rank, then finalize.">
      <Stack spacing={1.5}>
        {status}
        {closed && !finalized && (
          <Alert severity="warning" variant="outlined">
            <AlertTitle>Not available in the new admin yet</AlertTitle>
            Assigning, revoking and re-ranking rewards and finalizing them are not part of the new admin's API yet, so there are no buttons for
            them here. Use the old admin for these steps until they are moved over.
          </Alert>
        )}
        <Facts items={[
          ['Submissions', submissions === null ? '…' : String(count)],
          ['Rewards finalized', finalized ? 'Yes' : 'No'],
          ['Rewards visible here', claims === null ? '…' : `${visible} (claimed or credited)`],
        ]} />
      </Stack>
    </Section>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  const submissions = useAll('tip_submissions', { tipCompetitionId: r?.id }, !!r?.id);
  const claims = useAll('tip_reward_claims', { tipCompetitionId: r?.id }, !!r?.id);
  if (!r) return null;
  const state = stateOf(r);
  const { live, ended } = locksOf(r);
  const count = submissions?.length ?? 0;
  const claimBySubmission = new Map((claims ?? []).map((c) => [String(c.tipSubmissionId), c]));
  const type = Number(r.contentType);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'TIP Competitions', to: '/tip_competitions' }}
        id={r.id}
        title={r.title}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={
          <>
            <EditButton label={ended ? 'Edit description' : live ? 'Extend / close' : 'Edit'} variant={ended ? 'text' : 'contained'} />
            <SafeDelete
              blockedReason={live || ended ? 'Open, ended or closed competitions cannot be deleted.' : count > 0 ? 'Students have submitted entries, so it cannot be deleted.' : null}
              confirmTitle="Delete this TIP competition?"
              confirmContent="This cannot be undone."
            />
          </>
        }
      >
        <Stepper activeStep={stepOf(r)} alternativeLabel sx={{ mt: 2, display: { xs: 'none', sm: 'flex' } }}>
          {STEPS.map((s) => <Step key={s}><StepLabel>{s}</StepLabel></Step>)}
        </Stepper>
      </DetailHeader>

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Box>
          <Section title="Competition">
            <Facts columns={1} items={[
              ['Description', <span key="d" style={{ whiteSpace: 'pre-wrap' }}>{r.description}</span>],
              ['Content type', CONTENT_TYPES.find((c) => c.id === type)?.name ?? '—'],
              ['Content', type === 0
                ? <HtmlView key="t" html={r.contentText} />
                : type === 2
                  ? <ImageView key="i" value={r.contentFile} />
                  : r.contentFile?.url
                    ? <video key="v" src={r.contentFile.url} controls style={{ maxWidth: '100%', maxHeight: 280 }} />
                    : <Muted key="m">{r.contentFile?.filename ?? 'None'}</Muted>],
            ]} />
          </Section>
          <Section title="Schedule" subtitle={`Shown in your time zone (${TIME_ZONE}).`}>
            <Facts items={[
              ['Start', fmtDateTime(r[FROM])],
              ['End', fmtDateTime(r[TO])],
              ['Stored status', CAMPAIGN_STATUS.find((s) => s.id === Number(r.status))?.name ?? r.status],
              ['Rewards finalized', r.rewardsFinalized ? 'Yes' : 'No'],
            ]} />
          </Section>
        </Box>
        <Box>
          <RewardsWorkflow r={r} submissions={submissions} claims={claims} />
          <Section title={`Submissions (${submissions === null ? '…' : count})`} subtitle="Rewards appear here once the student has claimed them or the XP was credited.">
            {submissions === null ? (
              <Muted>Loading…</Muted>
            ) : !count ? (
              <Muted>No submissions.</Muted>
            ) : (
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell sx={{ pl: 0 }}>Student and entry</TableCell>
                      <TableCell>Submitted</TableCell>
                      <TableCell>Reward</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {submissions.map((s) => {
                      const c = claimBySubmission.get(String(s.id));
                      return (
                        <TableRow key={s.id}>
                          <TableCell sx={{ pl: 0, minWidth: 200 }}>
                            <Typography variant="body2" sx={{ fontWeight: 600 }}>{s.accountIdLabel ?? `#${s.accountId}`}</Typography>
                            <Typography variant="caption" color="text.secondary">{s.description}</Typography>
                          </TableCell>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>{fmtDateTime(s.submittedAt)}</TableCell>
                          <TableCell sx={{ whiteSpace: 'nowrap' }}>
                            {c ? (
                              <MuiLink component={Link} to={`/tip_reward_claims/${c.id}/show`}>
                                #{c.rank} · {Number(c.prizeType) === 0 ? c.rewardGiftName ?? PRIZE[0] : PRIZE[1]} · {CLAIM_STATUS[Number(c.status)] ?? c.status}
                              </MuiLink>
                            ) : <Muted>—</Muted>}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Box>
            )}
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>
              Rewards assigned but not yet claimed (pending) are not available through the new admin's API, so a submission showing “—” may already have one.
              Entry images and videos are not available through the API either.
            </Typography>
          </Section>
          <Section title="Record">
            <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
          </Section>
        </Box>
      </Box>
    </Box>
  );
}
