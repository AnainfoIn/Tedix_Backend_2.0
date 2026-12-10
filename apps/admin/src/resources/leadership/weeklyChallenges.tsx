import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Alert, AlertTitle, Box, Button, ButtonBase, Dialog, DialogActions, DialogContent, DialogContentText, DialogTitle, Stack, Typography } from '@mui/material';
import { apiFetch } from '../../api';
import { useEffect, useState } from 'react';
import { useFormContext, useWatch } from 'react-hook-form';
import {
  AutocompleteInput, Create, Datagrid, DateInput, DateTimeInput, Edit, EditButton, FunctionField, List, RadioButtonGroupInput,
  ReferenceInput, SearchInput, Show, SimpleForm, TextInput, maxLength, minLength, required, useInput, useNotify, useRecordContext,
} from 'react-admin';
import {
  CAMPAIGN_STATUS, DetailHeader, EmptyState, Facts, FormButtons, FormColumn, ListToolbar, QuickViews, Rec, SafeDelete,
  Section, StateBadge, TIME_ZONE, fmtDate, fmtDateTime, lifecycleLocks, lifecycleState, lifecycleViews,
} from './shared';
import { Curriculum, loadCurriculum, Named, Path, PathKey, useCountry } from '../../curriculum/api';
import { ChooseLesson, fmtRange } from '../../lessons/ChooseLesson';
import { Link } from 'react-router-dom';
import { EX, QualityChips, Usage, UsedIn, WeeklyExercisesSection, sameIds } from './WeeklyExercises';

const FROM = 'weekStartDate';
const TO = 'weekEndDate';
const NOTES = {
  closed: 'Closed: students can no longer play it.',
  ended: 'The end date has passed. It is closed automatically.',
  live: 'Published and running: students can play it this week.',
};
const stateOf = (r?: Rec) => lifecycleState(r, FROM, TO, NOTES);
/**
 * Live: only the end date (extend) and closing early. Closed or ended: final, unless no student
 * played it, in which case it can be edited again like a draft (new dates, then publish).
 */
const locksOf = (r?: Rec) => {
  const l = lifecycleLocks(r, FROM, TO);
  const reopened = l.ended && r?.played != null && Number(r.played) === 0;
  return reopened ? { live: false, ended: false, reopened } : { ...l, reopened: false };
};

/** The curriculum chain, top to bottom, with the API filter each level uses for its parent. */
const CHAIN = [
  { source: 'countryId', label: 'Country', resource: 'countries' },
  { source: 'categoryId', label: 'Grade', resource: 'grades', parent: 'countryId', filter: 'countryId' },
  { source: 'subCategoryId', label: 'Subject', resource: 'subjects', parent: 'categoryId', filter: 'gradeId' },
  { source: 'courseId', label: 'Master', resource: 'masters', parent: 'subCategoryId', filter: 'subjectId' },
  { source: 'mainId', label: 'Main', resource: 'mains', parent: 'courseId', filter: 'masterId' },
  { source: 'unitId', label: 'Unit', resource: 'units', parent: 'mainId', filter: 'mainId' },
  { source: 'lessonId', label: 'Lesson', resource: 'lessons', parent: 'unitId', filter: 'unitId' },
] as const;

const daysBetween = (from: unknown, to: unknown) => {
  if (!from || !to) return '';
  const days = Math.round((new Date(String(to)).getTime() - new Date(String(from)).getTime()) / 86400000);
  return `${days} day${days === 1 ? '' : 's'}`;
};

// ------------------------------------------------------------------ list

const filters = [
  <SearchInput key="q" source="q" alwaysOn placeholder="Search by name" />,
  <ReferenceInput key="unitId" source="unitId" reference="units" perPage={50}>
    <AutocompleteInput label="Unit" optionText="name" filterToQuery={(q: string) => ({ q })} />
  </ReferenceInput>,
  <DateInput key="from" source={`${FROM}_gte`} label="Starts on or after" />,
  <DateInput key="to" source={`${TO}_lte`} label="Ends on or before" />,
];

export function WeeklyChallengeList() {
  return (
    <List
      filters={filters}
      actions={<ListToolbar createLabel="New weekly challenge" />}
      sort={{ field: FROM, order: 'DESC' }}
      title="Weekly Challenges"
      empty={<EmptyState title="No weekly challenges yet" text="A weekly challenge gives students the questions of one lesson to play during a week." createLabel="Create the first weekly challenge" />}
    >
      <QuickViews views={lifecycleViews(FROM, TO)} />
      <Datagrid rowClick="show" bulkActionButtons={false} sx={{ '& .RaDatagrid-rowCell': { verticalAlign: 'top', py: 1.25 } }}>
        <FunctionField label="Weekly challenge" sortBy="title" render={(r: Rec) => (
          <Box sx={{ minWidth: 180 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }}>{r.title}</Typography>
            <Typography variant="caption" color="text.secondary">#{r.id}</Typography>
          </Box>
        )} />
        <FunctionField label="State" sortBy="status" render={(r: Rec) => <StateBadge state={stateOf(r)} />} />
        <FunctionField label="Dates" sortBy={FROM} render={(r: Rec) => (
          <Box sx={{ whiteSpace: 'nowrap' }}>
            <Typography variant="body2">{fmtDate(r[FROM])} → {fmtDate(r[TO])}</Typography>
            <Typography variant="caption" color="text.secondary">{daysBetween(r[FROM], r[TO])}</Typography>
          </Box>
        )} />
        <FunctionField label="Lesson" sortable={false} render={(r: Rec) => (
          <Box sx={{ maxWidth: 320 }}>
            <Typography variant="body2">{r.lessonIdLabel ?? '—'}</Typography>
            <Typography variant="caption" color="text.secondary">{[r.categoryIdLabel, r.subCategoryIdLabel, r.unitIdLabel].filter(Boolean).join(' · ')}</Typography>
          </Box>
        )} />
        <FunctionField label="Updated" sortBy="updatedAt" render={(r: Rec) => <Typography variant="body2" sx={{ whiteSpace: 'nowrap' }}>{fmtDate(r.updatedAt)}</Typography>} />
        <FunctionField label="" render={(r: Rec) => {
          const { live, ended } = locksOf(r);
          return ended ? null : <EditButton label={live ? 'Extend / close' : 'Edit'} variant="outlined" size="small" sx={{ whiteSpace: 'nowrap' }} />;
        }} />
      </Datagrid>
    </List>
  );
}

// ------------------------------------------------------------------ form

/** Form field → Choose lesson path key. */
const PATH_OF: Record<(typeof CHAIN)[number]['source'], PathKey> = {
  countryId: 'country', categoryId: 'grade', subCategoryId: 'subject', courseId: 'master', mainId: 'main', unitId: 'unit', lessonId: 'lesson',
};

/**
 * The lesson, picked with the same Choose lesson dialog as Menu > Lessons (grade, subject, search,
 * recent lessons and Master › Main › Unit › Lesson columns). Picking a lesson fills the whole chain.
 */
function LessonPicker({ locked }: { locked: boolean }) {
  const { setValue, getValues } = useFormContext();
  const values = useWatch({ name: CHAIN.map((c) => c.source) }) as unknown[];
  const [pending, setPending] = useState<Path | null>(null);
  const globalCountry = useCountry();
  const { fieldState, formState } = useInput({ source: 'lessonId', validate: required('Choose a lesson') });
  const [open, setOpen] = useState(false);
  const [names, setNames] = useState<Curriculum | null>(null);

  const path: Path = {};
  CHAIN.forEach((c, i) => {
    const v = Number(values[i]);
    if (v > 0) path[PATH_OF[c.source]] = v;
  });
  if (!path.country && globalCountry) path.country = globalCountry;
  const key = JSON.stringify(path);

  useEffect(() => {
    if (!path.lesson) { setNames(null); return; }
    let live = true;
    loadCurriculum(path).then((d) => live && setNames(d)).catch(() => live && setNames(null));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const nameOf = (list: Named[] | undefined, id?: number) => list?.find((x) => x.id === id)?.name;
  const lesson = names?.lessons.find((l) => l.id === path.lesson);
  const trail = [nameOf(names?.grades, path.grade), nameOf(names?.subjects, path.subject), nameOf(names?.units, path.unit)].filter(Boolean).join(' · ');
  const error = (fieldState.isTouched || formState.isSubmitted) && fieldState.error?.message;

  const apply = (p: Path) => {
    setPending(null);
    // A new lesson: its exercises marked Challenge are selected (see WeeklyExercisesSection).
    if (Number(p.lesson) !== Number(path.lesson)) setValue(EX.auto, true);
    for (const c of CHAIN) setValue(c.source, p[PATH_OF[c.source]] ?? null, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };
  const pick = (p: Path) => {
    setOpen(false);
    const picked = getValues(EX.ids) as number[] | undefined;
    if (path.lesson && Number(p.lesson) !== Number(path.lesson) && Array.isArray(picked) && picked.length) setPending(p);
    else apply(p);
  };
  const count = (getValues(EX.ids) as number[] | undefined)?.length ?? 0;

  return (
    <Section title="Lesson" subtitle="The questions come from this lesson.">
      <ButtonBase
        onClick={() => setOpen(true)}
        disabled={locked}
        aria-label={`Choose lesson. Current: ${lesson?.name ?? 'none'}`}
        sx={{ width: '100%', textAlign: 'left', justifyContent: 'flex-start', alignItems: 'flex-start', display: 'flex', gap: 1, border: `1px solid ${error ? '#D32F2F' : '#D6D6D0'}`, bgcolor: locked ? '#F6F6F3' : '#fff', borderRadius: 3, px: 1.5, py: 1.25 }}
      >
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography sx={{ fontSize: 16, fontWeight: 700, lineHeight: 1.3 }}>
            {path.lesson ? lesson?.name ?? `Lesson #${path.lesson}` : 'Choose lesson'}
          </Typography>
          <Typography sx={{ fontSize: 12, color: 'text.secondary', mt: 0.25 }}>
            {path.lesson ? [trail, lesson ? fmtRange(lesson.startDate, lesson.endDate) : ''].filter(Boolean).join(' · ') : 'Pick by grade and subject, search by name, or browse Master › Main › Unit › Lesson.'}
          </Typography>
        </Box>
        {!locked && <ExpandMoreIcon sx={{ fontSize: 18, color: 'text.secondary', mt: 0.25 }} />}
      </ButtonBase>
      {error && <Typography sx={{ color: '#D32F2F', fontSize: 12, mt: 0.5, ml: 1.75 }}>{error}</Typography>}
      {locked && <Typography sx={{ color: 'text.secondary', fontSize: 12, mt: 0.5, ml: 1.75 }}>Fixed once live</Typography>}
      {open && <ChooseLesson start={path} onClose={() => setOpen(false)} onPick={pick} />}
      {pending && (
        <Dialog open onClose={() => setPending(null)} maxWidth="xs" fullWidth>
          <DialogTitle>Change the lesson?</DialogTitle>
          <DialogContent>
            <DialogContentText>
              The {count} selected exercise{count === 1 ? '' : 's'} will be replaced with the exercises marked Challenge in the new lesson. You can review them before saving.
            </DialogContentText>
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setPending(null)}>Keep current lesson</Button>
            <Button variant="contained" onClick={() => apply(pending)}>Change lesson</Button>
          </DialogActions>
        </Dialog>
      )}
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
    if (live && record?.[TO] && end < new Date(String(record[TO]))) return `A live challenge can only be extended (currently ends ${fmtDateTime(record[TO])})`;
    return undefined;
  };
  return (
    <Section title="Week" subtitle={`Times are in your time zone (${TIME_ZONE}).`}>
      <Stack direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }}>
        <DateTimeInput source={FROM} label="Start" validate={[required(), startCheck]} disabled={live || ended} helperText={live ? 'Fixed once live' : 'Now or later'} fullWidth />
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
  // Exercises with no question (counted by the Exercises section): it cannot be published with them. The API checks it too.
  const blank = Number(useWatch({ name: EX.blank }) ?? 0);
  const blocked = blank > 0 && Number(record?.status) !== 1;
  const blankMessage = `${blank} exercise${blank === 1 ? ' has' : 's have'} no question yet: remove ${blank === 1 ? 'it' : 'them'} or add the question to publish. Drafts can still be saved.`;
  const blankCheck = (value: unknown) => (Number(value) === 1 && blocked ? `It cannot be published: ${blankMessage}` : undefined);
  return (
    <Section title="Publishing">
      <RadioButtonGroupInput
        source="status"
        label="Status"
        choices={blocked ? choices.map((c) => (c.id === 1 ? { ...c, disabled: true } : c)) : choices}
        validate={[required(), publishCheck, blankCheck]}
        disabled={ended}
        helperText={ended ? 'Closed or ended: final.' : live ? 'Close it to end the challenge early.' : blocked ? `Published is unavailable: ${blankMessage}` : 'Draft: only admins see it. Published: students see it from the start date.'}
      />
    </Section>
  );
}

function LockBanner({ record }: { record?: Rec }) {
  const { live, ended } = locksOf(record);
  if (ended) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>Editing restricted</AlertTitle>This challenge is closed or has ended, so it can no longer be changed.</Alert>;
  if (locksOf(record).reopened) return <Alert severity="info" sx={{ mb: 2 }}><AlertTitle>No student played this challenge</AlertTitle>It has ended or was closed, but nobody played it, so you can still change everything. Give it a new week and publish it to run it again.</Alert>;
  if (live) return <Alert severity="warning" sx={{ mb: 2 }}><AlertTitle>This challenge is live</AlertTitle>Students are playing it, so its name, lesson and start are locked. You can extend the end date or close it early.</Alert>;
  return null;
}

function WeeklyForm({ record }: { record?: Rec }) {
  const { live, ended, reopened } = locksOf(record);
  const locked = live || ended;
  const status = useWatch({ name: 'status' });
  // Exercises change only while it is a Draft (or a closed / ended one nobody played), as the API checks.
  const exercisesEditable = !locked && (!record?.id || Number(record.status) !== 1 || Number(status) === 0 || reopened);
  return (
    <FormColumn>
      <LockBanner record={record} />
      <Section title="Basics">
        <TextInput source="title" label="Name" validate={[required(), minLength(2, 'At least 2 characters'), maxLength(100)]} disabled={locked} helperText="2–100 characters, unique" fullWidth />
      </Section>
      <ScheduleSection record={record} live={live} ended={ended} />
      <LessonPicker locked={locked} />
      <WeeklyExercisesSection
        record={record}
        editable={exercisesEditable}
        lockedNote={locked ? 'Fixed once live' : 'Set the status to Draft to change the exercises.'}
      />
      <PublishSection record={record} live={live} ended={ended} />
    </FormColumn>
  );
}

/** Edits send only the fields that changed, so unchanged locked fields never trip the "live" checks. */
const onlyChanged = (record?: Rec) => (data: Rec) => {
  const fields = ['title', FROM, TO, 'status', ...CHAIN.map((c) => c.source)];
  const out: Rec = {};
  for (const f of fields) {
    if (!(f in data)) continue;
    const before = record?.[f];
    const same = f === FROM || f === TO ? new Date(String(data[f])).getTime() === new Date(String(before)).getTime() : String(data[f] ?? '') === String(before ?? '');
    if (!record || !same) out[f] = f === FROM || f === TO ? (data[f] ? new Date(String(data[f])).toISOString() : data[f]) : data[f];
  }
  // The exercises picked in the form: on create always, on edit only once loaded and changed.
  const ids = data[EX.ids];
  if (Array.isArray(ids) && (!record || (Array.isArray(data[EX.before]) && !sameIds(ids, data[EX.before])))) out.exerciseIds = ids.map(Number);
  return out;
};

export function WeeklyChallengeCreate() {
  return (
    <Create title="New weekly challenge" component="div" redirect="show" transform={onlyChanged()}>
      <SimpleForm defaultValues={{ status: 0 }} toolbar={<FormButtons saveLabel="Create weekly challenge" cancelTo="/weekly_challenges" />} sx={{ p: 0 }}>
        <WeeklyForm />
      </SimpleForm>
    </Create>
  );
}

function EditForm() {
  const record = useRecordContext<Rec>();
  return (
    <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo={`/weekly_challenges/${record?.id}/show`} />} sx={{ p: 0 }}>
      <WeeklyForm record={record} />
    </SimpleForm>
  );
}

export function WeeklyChallengeEdit() {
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

function Title({ prefix = 'Weekly challenge' }: { prefix?: string }) {
  const record = useRecordContext<Rec>();
  return <span>{prefix} {record ? `· ${record.title}` : ''}</span>;
}

// ------------------------------------------------------------------ detail page

export function WeeklyChallengeShow() {
  return (
    <Show component="div" actions={false} title={<Title />}>
      <Details />
    </Show>
  );
}

type PickedExercise = { id: number; name: string; questionType: number | null; question: string | null; microLessonName: string; hasQuestion?: boolean; needsReview?: boolean; usedIn?: Usage[] };

/** Exercises exported from Lessons > micro lesson > Exercises (Export to weekly challenge). */
function ExercisesSection({ record }: { record: Rec }) {
  const notify = useNotify();
  const [rows, setRows] = useState<PickedExercise[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const draft = Number(record.status) === 0;
  const unplayed = Number(record.played ?? 0) === 0;
  const load = () => apiFetch<PickedExercise[]>(`/weekly-challenge-exercises/${record.id}`).then(setRows).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, [record.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const remove = async (x: PickedExercise) => {
    try {
      await apiFetch(`/weekly-challenge-exercises/${record.id}/${x.id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    }
  };
  return (
    <Section
      title={`Exercises${rows ? ` · ${rows.length}` : ''}`}
      subtitle={draft ? 'Edit the challenge to review, add or remove exercises. Lessons > micro lesson > Add to weekly challenge also adds them.' : 'The exercises students play, in this order.'}
      action={draft && unplayed ? <Button size="small" variant="outlined" component={Link} to={`/weekly_challenges/${record.id}#exercises`} sx={{ flexShrink: 0 }}>Edit exercises</Button> : undefined}
    >
      {error && <Alert severity="error">{error}</Alert>}
      {!rows && !error && <Typography variant="body2" color="text.secondary">Loading…</Typography>}
      {rows && !rows.length && <Typography variant="body2" color="text.secondary">No exercises picked yet.</Typography>}
      {rows?.map((x, i) => (
        <Stack key={x.id} direction="row" spacing={1.5} alignItems="center" sx={{ py: 0.75, borderTop: i ? '1px solid #F1F1EE' : 'none' }}>
          <Typography variant="body2" color="text.secondary" sx={{ width: 24 }}>{i + 1}.</Typography>
          <Box sx={{ flex: 1, minWidth: 0 }}>
            <Typography variant="body2" sx={{ fontWeight: 600 }} noWrap>{x.name}</Typography>
            <Typography variant="caption" color="text.secondary" noWrap component="div">{x.microLessonName}{x.question ? ` · ${String(x.question).replace(/<[^>]*>/g, '').slice(0, 80)}` : ''}</Typography>
            <UsedIn usedIn={x.usedIn} />
          </Box>
          <Stack direction="row" spacing={0.5}><QualityChips x={x} /></Stack>
          {draft && unplayed && <Button size="small" color="error" onClick={() => void remove(x)}>Remove</Button>}
        </Stack>
      ))}
    </Section>
  );
}

function Details() {
  const r = useRecordContext<Rec>();
  if (!r) return null;
  const state = stateOf(r);
  const { live, ended } = locksOf(r);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'Weekly Challenges', to: '/weekly_challenges' }}
        id={r.id}
        title={r.title}
        badges={<StateBadge state={state} size="medium" />}
        note={state.note}
        actions={
          <>
            {!ended && <EditButton label={live ? 'Extend / close' : 'Edit'} variant="contained" />}
            <SafeDelete
              blockedReason={live || ended || (lifecycleLocks(r, FROM, TO).ended && Number(r.status) === 1) ? 'Live, ended or closed challenges cannot be deleted.' : null}
              confirmTitle="Delete this weekly challenge?"
              confirmContent="It cannot be deleted once students have played it."
            />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="Week" subtitle={`Shown in your time zone (${TIME_ZONE}).`}>
          <Facts items={[
            ['Start', fmtDateTime(r[FROM])],
            ['End', fmtDateTime(r[TO])],
            ['Duration', daysBetween(r[FROM], r[TO]) || '—'],
            ['Stored status', CAMPAIGN_STATUS.find((s) => s.id === Number(r.status))?.name ?? r.status],
            ['Times played', r.played != null ? String(r.played) : '—'],
          ]} />
        </Section>
        <Section title="Lesson">
          <Facts columns={1} items={CHAIN.map((c) => [c.label, r[`${c.source}Label`] ?? (r[c.source] ? `#${r[c.source]}` : '—')] as [string, string])} />
        </Section>
        <ExercisesSection record={r} />
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}
