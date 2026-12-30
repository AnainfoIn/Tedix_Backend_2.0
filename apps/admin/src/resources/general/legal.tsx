import { Alert, Box, Button as MuiButton, Chip, Dialog, DialogActions, DialogContent, DialogTitle, Stack, TextField as MuiTextField, Typography } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import EditIcon from '@mui/icons-material/Edit';
import PublishIcon from '@mui/icons-material/Publish';
import { ReactNode, useEffect, useState } from 'react';
import {
  Create, Edit, EditButton, Form, SelectInput, Show, SimpleForm, Title as PageTitle, required, useNotify,
  useRecordContext,
} from 'react-admin';
import { useFormContext } from 'react-hook-form';
import { Link, Navigate } from 'react-router-dom';
import { ApiError, apiFetch } from '../../api';
import { PageLangs, PageLanguages } from './pageLanguages';
import { DetailHeader, EmptyState, Facts, FormButtons, FormColumn, HtmlView, Muted, Rec, RichTextInput, SafeDelete, Section, fetchAll, fmtDateTime, plainText, useAll } from '../leadership/shared';

/**
 * Pages the app shows as written here, each with language tabs: Romanian is always the original
 * and every other language is its translation (the micro lesson workflow).
 * - About Us and Authors & Contributors: saved changes are live at once.
 * - Terms & Conditions: changes go into a draft; students see them only after Publish.
 */

const languageName = (d: PageLangs, id: number) => d.languages.find((l) => l.id === id)?.name ?? `Language #${id}`;
const RecordSection = ({ record, extra = [] }: { record: PageLangs['record']; extra?: Array<[string, ReactNode]> }) =>
  record ? (
    <Section title="Record">
      <Facts items={[...extra, ['Created', fmtDateTime(record.createdAt)], ['Last updated', fmtDateTime(record.updatedAt)], ['ID', `#${record.id}`]]} />
    </Section>
  ) : null;

/** The one record, or null when there is none yet; undefined while loading. */
function useSingle(resource: string) {
  const [row, setRow] = useState<Rec | null | undefined>(undefined);
  useEffect(() => {
    fetchAll(resource, {}, 1).then((rows) => setRow(rows[0] ?? null)).catch(() => setRow(null));
  }, [resource]);
  return row;
}

// ------------------------------------------------------------------ Authors & Contributors (live on save)

export function AuthorsList() {
  const r = useSingle('authors_and_contributors');
  if (r === undefined) return <Box sx={{ p: 2 }}><Muted>Loading…</Muted></Box>;
  if (r === null) {
    return (
      <Box sx={{ maxWidth: 1100 }}>
        <PageTitle title="Authors & Contributors" />
        <EmptyState title="No Authors & Contributors yet" text="The credits page of the app, written in Romanian and translated into the other languages." createLabel="Write Authors & Contributors" />
      </Box>
    );
  }
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <PageTitle title="Authors & Contributors" />
      <DetailHeader
        crumb={{ label: 'Authors & Contributors', to: '/authors_and_contributors' }}
        id={r.id}
        title="Authors & Contributors"
        note="The credits page of the app. Saved changes, in Romanian or in a translation, are visible to students at once."
        actions={<MuiButton component={Link} to={`/authors_and_contributors/${r.id}`} variant="contained" startIcon={<EditIcon />}>Edit</MuiButton>}
      />
      <PageLanguages
        type="authors"
        original={({ data }) => (
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
            <Section title="As students see it"><HtmlView html={data.item.content} /></Section>
            <RecordSection record={data.record} />
          </Box>
        )}
      />
    </Box>
  );
}
export const AuthorsShow = () => <Navigate to="/authors_and_contributors" replace />;

function AuthorsForm() {
  return (
    <FormColumn>
      <Section title="Authors & Contributors" subtitle="The Romanian original. Saved changes are visible to students at once; translations are in the language tabs.">
        <RichTextInput source="content" label="Text (Romanian)" max={5000} />
      </Section>
    </FormColumn>
  );
}
export function AuthorsEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect={() => 'authors_and_contributors'} transform={(d: Rec) => ({ content: d.content })} title="Edit Authors & Contributors">
      <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo="/authors_and_contributors" />} sx={{ p: 0 }}>
        <AuthorsForm />
      </SimpleForm>
    </Edit>
  );
}
export function AuthorsCreate() {
  return (
    <Create component="div" redirect={() => 'authors_and_contributors'} transform={(d: Rec) => ({ content: d.content })} title="Write Authors & Contributors">
      <SimpleForm toolbar={<FormButtons saveLabel="Create" cancelTo="/authors_and_contributors" />} sx={{ p: 0 }}>
        <AuthorsForm />
      </SimpleForm>
    </Create>
  );
}

// ------------------------------------------------------------------ Terms & Conditions (draft → Publish)

const CHANGE_TEXT: Record<string, string> = {
  text: 'Romanian text changed',
  added: 'translation added',
  updated: 'translation updated',
  removed: 'translation removed',
  approved: 'translation approved (text unchanged)',
};

export function TermsList() {
  const r = useSingle('terms_and_conditions');
  if (r === undefined) return <Box sx={{ p: 2 }}><Muted>Loading…</Muted></Box>;
  if (r === null) {
    return (
      <Box sx={{ maxWidth: 1100 }}>
        <PageTitle title="Terms & Conditions" />
        <EmptyState title="No Terms & Conditions yet" text="Write the first version in Romanian. It is published when you create it; later changes go through a draft and Publish." createLabel="Write the first version" />
      </Box>
    );
  }
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <PageTitle title="Terms & Conditions" />
      <PageLanguages type="terms" above={(ctx) => <PublishBar id={r.id} {...ctx} />} original={(ctx) => <TermsOriginal {...ctx} />} />
    </Box>
  );
}
export const TermsShow = () => <Navigate to="/terms_and_conditions" replace />;
/** Editing happens on the page itself (as a draft); the old edit address leads there. */
export const TermsEdit = () => <Navigate to="/terms_and_conditions" replace />;

/** Live / draft status, Publish and Discard. */
function PublishBar({ id, data, setData }: { id: unknown; data: PageLangs; setData: (d: PageLangs) => void }) {
  const notify = useNotify();
  const p = data.publishing!;
  const [confirm, setConfirm] = useState<'publish' | 'discard' | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (kind: 'publish' | 'discard') => {
    setBusy(true);
    try {
      const r = kind === 'publish'
        ? await apiFetch<{ data: PageLangs }>('/workspace/pages/terms/publish', { method: 'POST', body: JSON.stringify({ draftHash: p.draft.hash }) })
        : await apiFetch<{ data: PageLangs }>('/workspace/pages/terms/draft', { method: 'DELETE' });
      setData(r.data);
      notify(kind === 'publish' ? 'Published: students now see this version' : 'Draft discarded', { type: 'success' });
      setConfirm(null);
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
      if (e instanceof ApiError && e.status === 409) {
        const fresh = await apiFetch<{ data: PageLangs }>('/workspace/pages/terms').catch(() => null);
        if (fresh) setData(fresh.data);
      }
    } finally {
      setBusy(false);
    }
  };
  const others = data.languages.filter((l) => l.id !== data.originalLanguageId);
  const draftTr = (l: number) => data.translations.find((t) => t.languageId === l);
  const missing = others.filter((l) => !draftTr(l.id));
  const unapproved = others.filter((l) => draftTr(l.id) && (draftTr(l.id)!.status === 'auto' || draftTr(l.id)!.outdated));
  return (
    <>
      <DetailHeader
        crumb={{ label: 'Terms & Conditions', to: '/terms_and_conditions' }}
        id={id}
        title="Terms & Conditions"
        badges={
          <>
            <Chip size="small" color="success" label={p.live.publishedAt ? `Live · published ${fmtDateTime(p.live.publishedAt)}` : 'Live'} />
            {p.draft.changed ? <Chip size="small" color="warning" label="Draft · unpublished changes" /> : <Chip size="small" variant="outlined" label="No unpublished changes" />}
          </>
        }
        note={p.draft.changed
          ? `You are editing a draft${p.draft.updatedBy ? ` (last change by ${p.draft.updatedBy}, ${fmtDateTime(p.draft.updatedAt)})` : ''}. Students keep seeing the live version until you publish.`
          : 'Students see the live version. Edit the Romanian text or a translation to start a draft; nothing changes for students until you publish.'}
        actions={
          <>
            <MuiButton variant="contained" startIcon={<PublishIcon />} disabled={!p.draft.changed || busy} onClick={() => setConfirm('publish')}>Publish</MuiButton>
            {p.draft.exists && <MuiButton color="inherit" disabled={busy} onClick={() => setConfirm('discard')}>Discard draft</MuiButton>}
          </>
        }
      />
      <Dialog open={confirm === 'publish'} onClose={busy ? undefined : () => setConfirm(null)} maxWidth="sm" fullWidth>
        <DialogTitle>Publish the Terms & Conditions?</DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" sx={{ mb: 1 }}>Students will see this version as soon as you publish:</Typography>
          <Box component="ul" sx={{ mt: 0, pl: 2.5 }}>
            {p.draft.changes.map((c) => (
              <li key={`${c.languageId}-${c.change}`}><Typography variant="body2">{c.change === 'text' ? CHANGE_TEXT.text : <><b>{languageName(data, c.languageId)}</b> {CHANGE_TEXT[c.change]}</>}</Typography></li>
            ))}
          </Box>
          {missing.length > 0 && <Alert severity="info" sx={{ mb: 1 }}>No translation in {missing.map((l) => l.name).join(', ')}.</Alert>}
          {unapproved.length > 0 && <Alert severity="warning" sx={{ mb: 1 }}>Not approved yet: {unapproved.map((l) => `${l.name}${draftTr(l.id)!.outdated ? ' (outdated)' : ''}`).join(', ')}. Students see the Romanian text in these languages until you approve them and publish again.</Alert>}
          <Typography variant="caption" color="text.secondary">The publish time is shown as “Published on”. No notification is sent to students.</Typography>
        </DialogContent>
        <DialogActions>
          <MuiButton onClick={() => setConfirm(null)} disabled={busy}>Cancel</MuiButton>
          <MuiButton variant="contained" startIcon={<PublishIcon />} disabled={busy} onClick={() => void run('publish')}>Publish now</MuiButton>
        </DialogActions>
      </Dialog>
      <Dialog open={confirm === 'discard'} onClose={busy ? undefined : () => setConfirm(null)}>
        <DialogTitle>Discard the draft?</DialogTitle>
        <DialogContent><Typography variant="body2">All unpublished changes to the Romanian text and the translations are lost. Students are not affected.</Typography></DialogContent>
        <DialogActions>
          <MuiButton onClick={() => setConfirm(null)} disabled={busy}>Cancel</MuiButton>
          <MuiButton color="error" variant="contained" disabled={busy} onClick={() => void run('discard')}>Discard draft</MuiButton>
        </DialogActions>
      </Dialog>
    </>
  );
}

/** The Romanian tab: the draft text (editable in place), the live version and the record. */
function TermsOriginal({ data, setData }: { data: PageLangs; setData: (d: PageLangs) => void }) {
  const p = data.publishing!;
  const [editing, setEditing] = useState(false);
  const [viewLive, setViewLive] = useState(false);
  const changed = data.item.description !== p.live.description;
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
      <Section
        title={p.draft.exists ? 'Romanian text · draft' : 'Romanian text'}
        subtitle={changed ? 'Changed in the draft; students see it after you publish.' : p.draft.exists ? 'Same as the live version.' : 'This is the live version.'}
        action={!editing ? <MuiButton size="small" variant="contained" startIcon={<EditIcon />} onClick={() => setEditing(true)}>Edit text</MuiButton> : undefined}
      >
        {editing ? (
          <Form record={{ value: data.item.description }} noValidate>
            <TermsTextEditor onCancel={() => setEditing(false)} onSaved={(d) => { setData(d); setEditing(false); }} />
          </Form>
        ) : (
          <Box sx={{ maxHeight: 640, overflowY: 'auto' }}><HtmlView html={data.item.description} /></Box>
        )}
      </Section>
      <Box>
        <Section title="Live version" subtitle="What students see now.">
          <Facts columns={1} items={[
            ['Published on', p.live.publishedAt ? fmtDateTime(p.live.publishedAt) : '—'],
            ['Languages', ['Romanian', ...p.live.translations.map((t) => languageName(data, t.languageId))].join(', ')],
          ]} />
          <MuiButton size="small" sx={{ mt: 1 }} onClick={() => setViewLive(true)}>View live text</MuiButton>
        </Section>
        <RecordSection record={data.record} />
      </Box>
      <Dialog open={viewLive} onClose={() => setViewLive(false)} maxWidth="md" fullWidth>
        <DialogTitle>Live version · Romanian</DialogTitle>
        <DialogContent dividers><HtmlView html={p.live.description} /></DialogContent>
        <DialogActions><MuiButton onClick={() => setViewLive(false)}>Close</MuiButton></DialogActions>
      </Dialog>
    </Box>
  );
}

function TermsTextEditor({ onCancel, onSaved }: { onCancel: () => void; onSaved: (d: PageLangs) => void }) {
  const notify = useNotify();
  const { getValues, formState } = useFormContext();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    const value = String(getValues('value') ?? '');
    if (!plainText(value)) {
      notify('Write the terms', { type: 'error' });
      return;
    }
    setBusy(true);
    try {
      const r = await apiFetch<{ data: PageLangs }>('/workspace/pages/terms/original', { method: 'PUT', body: JSON.stringify({ value }) });
      onSaved(r.data);
      notify('Saved in the draft: publish to show it to students', { type: 'info' });
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack spacing={1.5}>
      <RichTextInput source="value" label="Romanian text" max={100000} disabled={busy} />
      <Stack direction="row" spacing={1}>
        <MuiButton variant="contained" disabled={!formState.isDirty || busy} onClick={() => void save()}>Save to draft</MuiButton>
        <MuiButton onClick={onCancel} disabled={busy}>Cancel</MuiButton>
      </Stack>
    </Stack>
  );
}

/** The first version only: it is live when created (there is nothing published before it). */
export function TermsCreate() {
  return (
    <Create component="div" redirect={() => 'terms_and_conditions'} transform={(d: Rec) => ({ description: d.description, startDate: new Date().toISOString() })} title="Write the Terms & Conditions">
      <SimpleForm toolbar={<FormButtons saveLabel="Create and publish" cancelTo="/terms_and_conditions" />} sx={{ p: 0 }}>
        <FormColumn>
          <Section title="Terms & Conditions" subtitle="The first version, in Romanian. Students see it as soon as you create it; later changes go through a draft and Publish.">
            <RichTextInput source="description" label="Text (Romanian)" max={100000} />
          </Section>
        </FormColumn>
      </SimpleForm>
    </Create>
  );
}

// ------------------------------------------------------------------ About Us (live on save)

/** About Us: the Romanian page is the original; the other languages are its translations. */
export function AboutUsList() {
  const pages = useAll('about_us');
  const orphans = (pages ?? []).filter((p) => p.languageId == null);
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <PageTitle title="About Us" />
      <PageLanguages
        type="about_us"
        above={({ data }) => (
          <>
            <DetailHeader
              crumb={{ label: 'About Us', to: '/about_us' }}
              id={data.item.id ?? '—'}
              title="About Us"
              note="Written in Romanian and translated into the other languages. Saved changes are visible to students at once."
              actions={data.item.id ? <MuiButton component={Link} to={`/about_us/${data.item.id}`} variant="contained" startIcon={<EditIcon />}>Edit</MuiButton> : undefined}
            />
            {orphans.length > 0 && (
              <Alert severity="warning" sx={{ mb: 2 }}>
                {orphans.length === 1 ? 'One About Us record has' : `${orphans.length} About Us records have`} no language:{' '}
                {orphans.map((p, i) => <span key={String(p.id)}>{i > 0 && ', '}<Link to={`/about_us/${p.id}/show`}>#{p.id}</Link></span>)}.
              </Alert>
            )}
          </>
        )}
        original={({ data }) => {
          if (!data.item.id) {
            return (
              <Section title="No Romanian page yet">
                <Muted>Write the Romanian page first; the other languages are its translations.</Muted>
                <Box sx={{ mt: 1.5 }}>
                  <MuiButton component={Link} to="/about_us/create" variant="contained" startIcon={<AddIcon />}>Write the Romanian page</MuiButton>
                </Box>
              </Section>
            );
          }
          return (
            <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
              <Section title="As students see it"><HtmlView html={data.item.content} /></Section>
              <RecordSection record={data.record} />
            </Box>
          );
        }}
      />
    </Box>
  );
}

/** A single About Us record (older per-language records stay reachable by address). */
function AboutUsDetails() {
  const r = useRecordContext<Rec>();
  if (!r) return null;
  return (
    <Box sx={{ maxWidth: 1100 }}>
      <DetailHeader
        crumb={{ label: 'About Us', to: '/about_us' }}
        id={r.id}
        title="About Us"
        badges={<Chip size="small" variant="outlined" label={r.languageIdLabel ?? 'No language'} color={r.languageId ? 'default' : 'warning'} />}
        note={/^roman/i.test(String(r.languageIdLabel ?? '')) ? 'The Romanian original.' : 'An older per-language page. Its text is shown in the About Us language tab until a translation is saved there.'}
        actions={
          <>
            <EditButton variant="contained" />
            <SafeDelete confirmTitle="Delete this About Us record?" confirmContent="It is removed for good." />
          </>
        }
      />
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '2fr 1fr' }, gap: 2, alignItems: 'start' }}>
        <Section title="As students see it"><HtmlView html={r.content} /></Section>
        <Section title="Record">
          <Facts items={[['Created', fmtDateTime(r.createdAt)], ['Last updated', fmtDateTime(r.updatedAt)], ['ID', `#${r.id}`]]} />
        </Section>
      </Box>
    </Box>
  );
}

/** The language is Romanian for a new page, and shown read-only on edit. */
function LanguageField() {
  const r = useRecordContext<Rec>();
  const languages = useAll('languages');
  const { setValue, getValues } = useFormContext();
  const ro = languages?.find((l) => /^roman/i.test(String(l.name)) || /^RO/i.test(String(l.languageCode)));
  useEffect(() => {
    if (!r?.id && ro && getValues('languageId') !== ro.id) setValue('languageId', ro.id);
  }, [r?.id, ro, getValues, setValue]);
  if (!languages) return <Muted>Loading languages…</Muted>;
  const current = r?.id ? languages.find((l) => String(l.id) === String(r.languageId)) : ro;
  if (!current) {
    return r?.id
      ? <SelectInput source="languageId" label="Language" choices={languages.map((l) => ({ id: l.id, name: l.name }))} validate={required('Choose a language')} sx={{ minWidth: 260 }} />
      : <Alert severity="warning" sx={{ mb: 2 }}>Add Romanian under Languages first: it is the original language of About Us.</Alert>;
  }
  return <MuiTextField label="Language" value={`${current.emojiFlag ?? ''} ${current.name}${current.id === ro?.id ? ' (original)' : ''}`.trim()} disabled size="small" sx={{ minWidth: 260, mb: 2 }} helperText="Other languages are translated in the About Us language tabs" />;
}

function AboutUsForm() {
  return (
    <FormColumn>
      <Section title="About Us" subtitle="Saved changes are visible to students at once.">
        <LanguageField />
        <RichTextInput source="content" label="Text" max={5000} />
      </Section>
    </FormColumn>
  );
}

/** The title is not edited any more: existing titles stay as they are. */
const aboutTransform = (d: Rec) => ({ languageId: d.languageId, content: d.content });

export function AboutUsCreate() {
  return (
    <Create title="Write the Romanian About Us page" component="div" redirect={() => 'about_us'} transform={aboutTransform}>
      <SimpleForm toolbar={<FormButtons saveLabel="Create page" cancelTo="/about_us" />} sx={{ p: 0 }}>
        <AboutUsForm />
      </SimpleForm>
    </Create>
  );
}

const AboutTitle = ({ prefix }: { prefix: string }): ReactNode => {
  const r = useRecordContext<Rec>();
  return <span>{prefix}{r?.languageIdLabel ? ` · ${r.languageIdLabel}` : ''}</span>;
};

export function AboutUsEdit() {
  return (
    <Edit mutationMode="pessimistic" component="div" actions={false} redirect={() => 'about_us'} transform={aboutTransform} title={<AboutTitle prefix="Edit About Us" />}>
      <SimpleForm toolbar={<FormButtons saveLabel="Save changes" cancelTo="/about_us" />} sx={{ p: 0 }}>
        <AboutUsForm />
      </SimpleForm>
    </Edit>
  );
}

export function AboutUsShow() {
  return (
    <Show component="div" actions={false} title={<AboutTitle prefix="About Us" />}>
      <AboutUsDetails />
    </Show>
  );
}
