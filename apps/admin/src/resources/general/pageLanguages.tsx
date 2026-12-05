import TranslateIcon from '@mui/icons-material/Translate';
import {
  Alert, Box, Button, ButtonBase, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Stack, Tooltip, Typography,
} from '@mui/material';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { Form, useNotify } from 'react-admin';
import { useFormContext, useWatch } from 'react-hook-form';
import { ApiError, apiFetch } from '../../api';
import { C } from '../../theme';
import { Code, shortCode, ToneChip } from '../../workspace/MicroLessonWorkspace';
import { Language, STATUS_LABEL, STATUS_TONE, Status } from '../../workspace/types';
import { HtmlView, Rec, RichTextInput, plainText } from '../leadership/shared';

/**
 * Language tabs of Terms & Conditions, Authors & Contributors and About Us: the same workflow as
 * the curriculum levels and micro lessons. The original tab shows the page as written; every other
 * tab holds that language's translation with its status, and "Translate missing" fills the gaps.
 */

export type PageType = 'terms' | 'authors' | 'about_us';
interface PageTranslation { field: string; languageId: number; value: string; status: Status; outdated: boolean; updatedBy: string | null; updatedAt: string; legacy?: boolean }
export interface TermsPublishing {
  live: { description: string; publishedAt: string | null; translations: Array<{ languageId: number; value: string; status: Status }> };
  draft: { exists: boolean; changed: boolean; changes: Array<{ languageId: number; change: 'text' | 'added' | 'updated' | 'removed' | 'approved' }>; hash: string; updatedBy: string | null; updatedAt: string | null };
}
export interface PageLangs {
  item: Rec & { type: PageType; id: number | null };
  fields: string[];
  languages: Language[];
  /** Always Romanian. */
  originalLanguageId: number;
  aiConfigured: boolean;
  translations: PageTranslation[];
  record: { id: number; createdAt: string; updatedAt: string } | null;
  /** Terms & Conditions: the published version and the draft. */
  publishing?: TermsPublishing;
}

/** The text field of each page. */
export const TEXT_FIELD: Record<PageType, string> = { terms: 'description', authors: 'content', about_us: 'content' };
const MAX: Record<PageType, number> = { terms: 100000, authors: 5000, about_us: 5000 };

export function usePageLanguages(type: PageType, enabled = true) {
  const [data, setData] = useState<PageLangs | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(
    () =>
      apiFetch<{ data: PageLangs }>(`/workspace/pages/${type}`)
        .then((r) => { setData(r.data); setError(null); })
        .catch((e) => setError((e as Error).message)),
    [type],
  );
  useEffect(() => {
    if (enabled) void reload();
  }, [enabled, reload]);
  return { data, setData, error, reload };
}

const textIn = (d: PageLangs, type: PageType, languageId: number) => d.translations.find((t) => t.field === TEXT_FIELD[type] && t.languageId === languageId);

/** EN / RO / HU / DE tabs, with the Translate button on the right, same look as the micro lesson workspace. */
export function PageLanguageTabs(props: { type: PageType; data: PageLangs; selected: number | null; onSelect: (languageId: number | null) => void; canEdit: boolean; onTranslate: () => void; translating: boolean }) {
  const { data, type } = props;
  const original = data.languages.find((l) => l.id === data.originalLanguageId);
  const others = data.languages.filter((l) => l.id !== original?.id);
  const missing = others.filter((l) => !textIn(data, type, l.id)).length;
  return (
    <Box role="tablist" aria-label="Language" sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'stretch', borderBottom: `1px solid ${C.line}`, mb: 2 }}>
      {[...(original ? [original] : []), ...others].map((l) => {
        const isOrig = l.id === original?.id;
        const on = isOrig ? props.selected == null : props.selected === l.id;
        const t = isOrig ? null : textIn(data, type, l.id);
        const label = isOrig ? 'Written in this language' : !t ? 'Missing' : t.outdated ? 'Outdated' : STATUS_LABEL[t.status];
        const warn = !isOrig && (!t || t.outdated);
        return (
          <ButtonBase key={l.id} role="tab" aria-selected={on} onClick={() => props.onSelect(isOrig ? null : l.id)}
            sx={{ flexDirection: 'column', alignItems: 'flex-start', gap: '2px', px: 2, py: 1, minWidth: 130, textAlign: 'left',
              borderBottom: 3, borderColor: on ? C.blue : 'transparent', bgcolor: on ? C.blueSoft : 'transparent', color: on ? C.blueDark : C.text }}>
            <Stack direction="row" spacing={1} alignItems="center" sx={{ fontSize: 14, fontWeight: 500 }}>
              <Code>{shortCode(l)}</Code><span>{l.name}</span>{isOrig && <ToneChip tone="orig" label="Original" />}
            </Stack>
            <Typography sx={{ fontSize: 12, color: warn ? '#a33b00' : C.muted }}>{label}</Typography>
          </ButtonBase>
        );
      })}
      <Box sx={{ flex: 1 }} />
      {props.canEdit && others.length > 0 && (
        <Stack direction="row" alignItems="center" sx={{ px: 1.5 }}>
          <Tooltip title={data.aiConfigured ? 'Machine translation of the original into the languages that have no own wording. Edited and approved texts are kept.' : 'Translation needs the Claude key on the server.'}>
            <span>
              <Button variant="outlined" startIcon={props.translating ? <CircularProgress size={16} /> : <TranslateIcon />} onClick={props.onTranslate}
                disabled={!data.aiConfigured || props.translating || !plainText(data.item[TEXT_FIELD[type]])}>
                {missing ? `Translate ${missing} missing` : 'Translate again'}
              </Button>
            </span>
          </Tooltip>
        </Stack>
      )}
    </Box>
  );
}

interface Ctx { data: PageLangs; setData: (d: PageLangs) => void; reload: () => void }

/**
 * Tabs + translate action + the selected translation. `original` renders the Romanian tab;
 * `above` renders above the tabs (the Terms publishing bar). Romanian is always the original.
 */
export function PageLanguages({ type, original, above, canEdit = true, note }: { type: PageType; original: (ctx: Ctx) => ReactNode; above?: (ctx: Ctx) => ReactNode; canEdit?: boolean; note?: string }) {
  const notify = useNotify();
  const { data, setData, error, reload } = usePageLanguages(type);
  const [selected, setSelected] = useState<number | null>(null);
  const [translating, setTranslating] = useState(false);
  if (error) return <Alert severity="info">{error}</Alert>;
  if (!data) return <Typography variant="body2" color="text.secondary">Loading languages…</Typography>;
  const ctx: Ctx = { data, setData, reload: () => void reload() };

  const translate = async () => {
    setTranslating(true);
    try {
      const ids = data.languages.filter((l) => l.id !== data.originalLanguageId).map((l) => l.id);
      const r = await apiFetch<{ data: PageLangs; results: Array<{ languageId: number; translated: number; kept: number; error?: string }> }>(
        `/workspace/pages/${type}/translate`, { method: 'POST', body: JSON.stringify({ languageIds: ids }) });
      setData(r.data);
      const failed = r.results.filter((x) => x.error);
      const done = r.results.filter((x) => x.translated).length;
      const kept = r.results.filter((x) => x.kept).length;
      notify(failed.length ? `Translated ${done}. ${failed.length} failed: ${failed[0].error}` : `Translated into ${done} language${done === 1 ? '' : 's'}${kept ? `; kept your own wording in ${kept}` : ''}. Check them before approving.`,
        { type: failed.length ? 'warning' : 'info' });
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setTranslating(false);
    }
  };
  const lang = selected != null ? data.languages.find((l) => l.id === selected) : undefined;
  return (
    <Box>
      {above?.(ctx)}
      <PageLanguageTabs type={type} data={data} selected={selected} onSelect={setSelected} canEdit={canEdit && data.item.id != null} onTranslate={() => void translate()} translating={translating} />
      {note && <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: -1, mb: 1.5 }}>{note}</Typography>}
      {lang ? (
        <TranslationEditor key={lang.id} type={type} data={data} language={lang} canEdit={canEdit} onSaved={setData} />
      ) : (
        original(ctx)
      )}
    </Box>
  );
}

/** One translated language: the original beside the editable translation; save, approve, discard or clear. */
function TranslationEditor({ type, data, language, canEdit, onSaved }: { type: PageType; data: PageLangs; language: Language; canEdit: boolean; onSaved: (d: PageLangs) => void }) {
  const field = TEXT_FIELD[type];
  const t = textIn(data, type, language.id);
  const original = data.languages.find((l) => l.id === data.originalLanguageId);
  const record = { value: t?.value ?? '' };
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '1fr 1fr' }, gap: 2, alignItems: 'start' }}>
      <Box sx={{ border: `1px solid ${C.line}`, borderRadius: 2, p: 2, bgcolor: '#FAFBFC' }}>
        <Typography variant="caption" color="text.secondary">Original · {original?.name ?? 'Romanian'}{type === 'terms' ? ' (draft)' : ''}</Typography>
        <Box sx={{ maxHeight: 560, overflowY: 'auto', mt: 1 }}><HtmlView html={data.item[field]} /></Box>
      </Box>
      <Form record={record} key={`${language.id}:${t?.value ?? ''}`} noValidate>
        <EditorBody type={type} data={data} language={language} t={t} canEdit={canEdit} onSaved={onSaved} />
      </Form>
    </Box>
  );
}

function EditorBody({ type, data, language, t, canEdit, onSaved }: { type: PageType; data: PageLangs; language: Language; t?: PageTranslation; canEdit: boolean; onSaved: (d: PageLangs) => void }) {
  const notify = useNotify();
  const { reset, formState } = useFormContext();
  const value = useWatch({ name: 'value' }) as string;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const original = data.languages.find((l) => l.id === data.originalLanguageId);
  const dirty = formState.isDirty;
  const isAbout = type === 'about_us';

  const send = async (status: Status, clear = false) => {
    setBusy(true);
    setError(null);
    try {
      const body = isAbout
        ? { languageId: language.id, content: clear ? '' : value, status }
        : { languageId: language.id, value: clear ? '' : value, status };
      const r = await apiFetch<{ data: PageLangs }>(`/workspace/pages/${type}/translations`, { method: 'PUT', body: JSON.stringify(body) });
      onSaved(r.data);
      notify(clear ? `${language.name} translation cleared` : status === 'reviewed' ? `${language.name} approved` : `${language.name} saved`, { type: 'info' });
    } catch (e) {
      const errors = e instanceof ApiError ? ((e.body as Rec)?.errors as Record<string, string[]> | undefined) : undefined;
      setError(errors ? Object.values(errors).flat().join(' ') : (e as Error).message);
    } finally {
      setBusy(false);
      setConfirmClear(false);
    }
  };
  const canSave = !!plainText(value);
  return (
    <Stack spacing={1.5}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <Typography variant="subtitle2">{language.name}</Typography>
        {t ? <ToneChip tone={t.outdated ? 'old' : STATUS_TONE[t.status]} label={t.outdated ? 'Outdated' : STATUS_LABEL[t.status]} /> : <ToneChip tone="old" label="Missing" />}
        {t?.updatedBy && <Typography variant="caption" color="text.secondary">by {t.updatedBy}</Typography>}
      </Stack>
      {t?.outdated && <Alert severity="warning">The {original?.name ?? 'original'} text changed after this was translated. Check it, then save or approve it.</Alert>}
      {!t && <Alert severity="info">No {language.name} translation yet. Write it here or use Translate.</Alert>}
      {t?.legacy && <Alert severity="info">This text comes from the old {language.name} About Us page. Save it (or Approve it) to keep it as the {language.name} translation of the Romanian page.</Alert>}
      {type === 'terms' && <Typography variant="caption" color="text.secondary">Changes go into the draft. Students see them after you publish.</Typography>}
      <RichTextInput source="value" label={`Text in ${language.name}`} max={MAX[type]} disabled={!canEdit || busy} />
      {error && <Alert severity="error">{error}</Alert>}
      {canEdit && (
        <Stack direction="row" spacing={1} flexWrap="wrap" useFlexGap alignItems="center">
          <Button variant="contained" disabled={!dirty || !canSave || busy} onClick={() => void send('edited')}>Save {language.name}</Button>
          {t && !dirty && t.status !== 'reviewed' && <Button variant="outlined" disabled={busy} onClick={() => void send('reviewed')}>Approve</Button>}
          {dirty && <Button color="inherit" disabled={busy} onClick={() => reset()}>Discard</Button>}
          {t && !dirty && !t.legacy && <Button color="error" disabled={busy} onClick={() => setConfirmClear(true)}>Clear</Button>}
        </Stack>
      )}
      <Dialog open={confirmClear} onClose={() => setConfirmClear(false)}>
        <DialogTitle>Clear the {language.name} translation?</DialogTitle>
        <DialogContent><Typography variant="body2">The tab goes back to Missing{type === 'terms' ? ' (in the draft; students see it after you publish)' : ''}.</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
          <Button color="error" variant="contained" disabled={busy} onClick={() => void send('edited', true)}>Clear</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
