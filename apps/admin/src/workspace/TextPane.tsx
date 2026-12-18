import AutorenewIcon from '@mui/icons-material/Autorenew';
import { Alert, Box, Button, CircularProgress, Collapse, Link as MuiLink, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { useEffect, useState } from 'react';
import { useDataProvider, useNotify, useRefresh } from 'react-admin';
import { LatexPreview } from '../latex/LatexInput';
import { checkLatex } from '../latex/insertContent';
import { LatexEditor } from './LatexEditor';
import { Code, MICRO_LESSON, shortCode, ToneChip } from './workspaceUi';
import { indexTranslations, Language, saveTranslation, Status, STATUS_LABEL, STATUS_TONE, summarize, translateLesson, Workspace } from './types';
import { fmtDateTime } from '../resources/leadership/shared';

type Rec = Record<string, any>;

export function TextPane(props: {
  ws: Workspace; record: Rec; language: Language | null; original: Language | null; isOriginal: boolean; canEdit: boolean;
  onSaved: () => Promise<void> | void; onGoLanguage: (id: number) => void;
}) {
  return props.isOriginal ? <OriginalText {...props} /> : <TranslatedText {...props} language={props.language!} />;
}

function OriginalText({ ws, record, original, canEdit, onSaved, onGoLanguage }: Parameters<typeof TextPane>[0]) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const savedType: 0 | 1 = Number(record.microLessonType) === 0 ? 0 : 1;
  const saved = String(record.description ?? '');
  const [type, setType] = useState<0 | 1>(savedType);
  const [draft, setDraft] = useState(saved);
  const [video, setVideo] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(saved), [saved]);
  useEffect(() => { setType(savedType); setVideo(null); }, [savedType]);
  const isVideo = type === 0;
  const hasVideo = !!video || !!record.summaryVideo?.url;
  const dirty = type !== savedType || (isVideo ? !!video : draft !== saved);
  const problems = !isVideo && draft.trim() ? checkLatex(draft) : [];
  const others = ws.languages.filter((l) => l.id !== original?.id);
  const outdated = others.filter((l) => summarize(ws, l.id, (t) => t === 'micro_lesson').outdated > 0);
  const canSave = dirty && !busy && (isVideo ? hasVideo : !!draft.trim() && problems.length === 0);

  const save = async () => {
    setBusy(true);
    try {
      const data: Record<string, unknown> = { microLessonType: type };
      if (isVideo) { if (video) data.summaryVideo = { rawFile: video, title: video.name }; }
      else data.description = draft;
      await dataProvider.update('micro_lessons', { id: record.id, data, previousData: record });
      notify(isVideo ? 'Video content saved' : 'Text content saved', { type: 'info' });
      setVideo(null);
      refresh();
      await onSaved();
    } catch (e) {
      notify((e as Error).message || 'Could not save', { type: 'error' });
    } finally {
      setBusy(false);
    }
  };
  const discard = () => { setType(savedType); setDraft(saved); setVideo(null); };

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1} alignItems="center" flexWrap="wrap" useFlexGap>
        <KindPicker value={type} disabled={!canEdit} onChange={setType} />
        <Box sx={{ flex: 1 }} />
        <ToneChip tone="orig" label={`Original · ${original?.name ?? 'original language'}`} />
      </Stack>
      {isVideo ? (
        <Stack spacing={1.5}>
          <VideoDrop file={video} current={record.summaryVideo} disabled={!canEdit} onFile={setVideo} />
          {!video && record.summaryVideo?.url && <VideoBlock record={record} />}
        </Stack>
      ) : (
        <Stack spacing={0.75}>
          <Typography sx={LABEL}>TEXT</Typography>
          <LatexEditor
            phone value={draft} onChange={setDraft} imagesOf={MICRO_LESSON} label="Content (Text)" readOnly={!canEdit} minRows={12}
            languageName={`${original?.name ?? 'the original'} (original)`} title={record.name}
          />
        </Stack>
      )}
      {!isVideo && outdated.length > 0 && !dirty && (
        <Alert severity="info">
          You changed the {original?.name} text. <b>{outdated.map((l) => l.name).join(', ')}</b> still {outdated.length === 1 ? 'shows' : 'show'} the previous
          version.{' '}
          <MuiLink component="button" onClick={() => onGoLanguage(outdated[0].id)}>Update their translations</MuiLink>
        </Alert>
      )}
      {type !== savedType && (
        <Alert severity="warning">Saving switches this micro lesson to {isVideo ? 'video' : 'text'} content.</Alert>
      )}
      {problems.length > 0 && <Alert severity="error">Line {problems[0].line}: {problems[0].message}. Fix it to save.</Alert>}
      {canEdit && (
        <Stack direction="row" spacing={1} justifyContent="flex-end" alignItems="center">
          {dirty && !isVideo && others.length > 0 && (
            <Typography variant="caption" color="text.secondary" sx={{ flex: 1 }}>
              Saving changes the {original?.name} original. Translations of the text become <b>Outdated</b>.
            </Typography>
          )}
          <Button disabled={!dirty || busy} onClick={discard} color="inherit">Discard</Button>
          <Button variant="contained" disabled={!canSave} onClick={save} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>
            Save
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

const LABEL = { fontSize: 12, fontWeight: 600, color: 'text.secondary', letterSpacing: '.04em' };

/** Text / Image / Video, as in the design. The app has no image micro lessons yet, so Image is shown but off. */
export function KindPicker({ value, disabled, onChange }: { value: 0 | 1; disabled?: boolean; onChange?: (v: 0 | 1) => void }) {
  const opts: Array<[string, 0 | 1 | null]> = [['Text', 1], ['Image', null], ['Video', 0]];
  return (
    <Stack direction="row" spacing={0.75} role="radiogroup" aria-label="Content type">
      {opts.map(([name, v]) => {
        const on = v === value;
        const btn = (
          <Button
            key={name} role="radio" aria-checked={on} disabled={disabled || v == null} onClick={() => v != null && onChange?.(v)}
            variant="outlined" color="inherit"
            sx={{ minWidth: 84, fontWeight: 600, textTransform: 'none', borderColor: on ? 'primary.main' : 'divider', bgcolor: on ? '#EAF0FF' : '#fff', color: on ? 'primary.dark' : 'text.primary' }}
          >
            {name}
          </Button>
        );
        return v == null
          ? <Tooltip key={name} title="The app can't show image micro lessons yet. Add images inside a Text lesson."><span>{btn}</span></Tooltip>
          : btn;
      })}
    </Stack>
  );
}

/** Drop zone for the content video, as in the design. */
function VideoDrop({ file, current, disabled, onFile }: { file: File | null; current?: { url?: string; filename?: string }; disabled?: boolean; onFile: (f: File | null) => void }) {
  const [over, setOver] = useState(false);
  const pick = (f?: File | null) => { if (f && /^video\//.test(f.type)) onFile(f); };
  return (
    <Box
      component="label"
      onDragOver={(e: React.DragEvent) => { e.preventDefault(); if (!disabled) setOver(true); }}
      onDragLeave={() => setOver(false)}
      onDrop={(e: React.DragEvent) => { e.preventDefault(); setOver(false); if (!disabled) pick(e.dataTransfer.files?.[0]); }}
      sx={{ display: 'block', textAlign: 'center', border: '2px dashed', borderColor: over ? 'primary.main' : '#D6D6D0', bgcolor: over ? '#F4F7FF' : '#FAFAF8', borderRadius: 3, p: 4.5, color: 'text.secondary', cursor: disabled ? 'default' : 'pointer' }}
    >
      {file ? <>New video: <b>{file.name}</b>. Save to upload it.</>
        : <>{current?.url ? 'Drop a new video here or ' : 'Drop a video here or '}<Box component="span" sx={{ color: 'primary.main', fontWeight: 600 }}>choose a file</Box></>}
      <Typography component="span" sx={{ display: 'block', fontSize: 12, mt: 0.5 }}>MP4, 3GP or FLV, up to 50 MB</Typography>
      <input hidden type="file" disabled={disabled} accept="video/mp4,video/3gpp,video/x-flv" onChange={(e) => pick(e.target.files?.[0])} />
    </Box>
  );
}

export function VideoBlock({ record, note }: { record: Rec; note?: string }) {
  const url = record.summaryVideo?.url as string | undefined;
  return (
    <Stack spacing={1}>
      {url ? (
        <Box component="video" src={url} controls sx={{ width: '100%', maxWidth: 560, borderRadius: 1, bgcolor: '#263238' }} />
      ) : (
        <Alert severity="warning">No video uploaded yet.</Alert>
      )}
      {record.summaryVideo?.filename && <Typography variant="caption" color="text.secondary">{record.summaryVideo.filename}</Typography>}
      {note && <Typography variant="body2" color="text.secondary">{note}</Typography>}
    </Stack>
  );
}

function TranslatedText({ ws, record, language, original, canEdit, onSaved }: Parameters<typeof TextPane>[0] & { language: Language }) {
  const notify = useNotify();
  const isVideo = Number(record.microLessonType) === 0;
  const get = indexTranslations(ws.translations);
  const nameT = get('micro_lesson', ws.lesson.id, 'name', language.id);
  const textT = get('micro_lesson', ws.lesson.id, 'description', language.id);
  const [name, setName] = useState(nameT?.value ?? '');
  const [text, setText] = useState(textT?.value ?? '');
  const [showOriginal, setShowOriginal] = useState(false);
  const [busy, setBusy] = useState<null | 'save' | 'review' | 'ai'>(null);
  useEffect(() => { setName(nameT?.value ?? ''); setText(textT?.value ?? ''); }, [nameT?.value, textT?.value, language.id]);

  const dirty = name !== (nameT?.value ?? '') || text !== (textT?.value ?? '');
  const problems = text.trim() ? checkLatex(text) : [];
  const missing = !nameT && !textT;
  const status: Status | null = textT?.status ?? nameT?.status ?? null;
  const outdated = !!(textT?.outdated || nameT?.outdated);

  const persist = async (st: Status) => {
    setBusy(st === 'reviewed' ? 'review' : 'save');
    try {
      const base = { itemType: 'micro_lesson' as const, itemId: ws.lesson.id, languageId: language.id, status: st };
      await saveTranslation({ ...base, field: 'name', value: name });
      if (!isVideo) await saveTranslation({ ...base, field: 'description', value: text });
      notify(st === 'reviewed' ? `${language.name} marked as reviewed` : `${language.name} saved`, { type: 'info' });
      await onSaved();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const retranslate = async () => {
    setBusy('ai');
    try {
      const [r] = await translateLesson(ws.lesson.id, { languageIds: [language.id], include: { text: true, exercises: false }, replaceEdited: true });
      if (r?.error) notify(r.error, { type: 'error' });
      else notify(`${language.name} translated`, { type: 'info' });
      await onSaved();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Stack spacing={2}>
      <Stack direction="row" spacing={1.5} alignItems="center" flexWrap="wrap" useFlexGap>
        <KindPicker value={isVideo ? 0 : 1} disabled />
        <Typography sx={{ fontWeight: 600 }}>{language.name}</Typography>
        {status && <ToneChip tone={STATUS_TONE[status]} label={STATUS_LABEL[status]} />}
        {outdated && <ToneChip tone="old" label="Outdated" />}
        {missing && <ToneChip tone="miss" label="Missing" />}
        <Box sx={{ flex: 1 }} />
        {!isVideo && <Button size="small" onClick={() => setShowOriginal((v) => !v)}>{showOriginal ? 'Hide' : 'Show'} {original?.name}</Button>}
      </Stack>
      {missing && (
        <Alert severity="info" action={canEdit && ws.aiConfigured ? (
          <Button color="inherit" size="small" onClick={retranslate} disabled={!!busy}>Translate with AI</Button>
        ) : undefined}>
          Not in {language.name} yet. The app shows the {original?.name} version until a translation exists. Translate it with AI or write it below.
        </Alert>
      )}
      {outdated && !missing && (
        <Alert severity="warning">The {original?.name} text changed after this was translated. Translate it again or update it by hand.</Alert>
      )}
      {textT?.updatedBy && (
        <Typography variant="caption" color="text.secondary">
          {textT.status === 'auto' ? 'Translated by AI, requested by' : `${STATUS_LABEL[textT.status]} by`} {textT.updatedBy} · {fmtDateTime(textT.updatedAt)}
        </Typography>
      )}

      <Box>
        <TextField label={<>Name · {language.name}</>} value={name} onChange={(e) => setName(e.target.value)} fullWidth disabled={!canEdit} />
        <Typography variant="caption" color="text.secondary" sx={{ px: 1.5 }}>
          <Code>{original ? shortCode(original) : ''}</Code> {ws.lesson.name}
        </Typography>
      </Box>

      {isVideo ? (
        <VideoBlock record={record} note={`${language.name} learners see the ${original?.name} video for now. Subtitles, an AI voice-over or an own ${language.name} video per language come in a later update.`} />
      ) : (
        <>
          <Collapse in={showOriginal}>
            <Stack spacing={0.5}>
              <Typography variant="caption" color="text.secondary">{original?.name} original</Typography>
              {ws.lesson.description ? <LatexPreview latex={ws.lesson.description} imagesOf={MICRO_LESSON} /> : <Typography variant="body2">Empty</Typography>}
            </Stack>
          </Collapse>
          <LatexEditor phone value={text} onChange={setText} imagesOf={MICRO_LESSON} label={`Content (Text) · ${language.name}`} readOnly={!canEdit} languageName={language.name} minRows={16} title={name || ws.lesson.name} />
          {problems.length > 0 && <Alert severity="error">Line {problems[0].line}: {problems[0].message}. Fix it to save.</Alert>}
        </>
      )}

      {canEdit && (
        <Stack direction="row" spacing={1} justifyContent="flex-end" flexWrap="wrap" useFlexGap>
          <Typography variant="caption" color="text.secondary" sx={{ flex: '1 1 240px', alignSelf: 'center' }}>
            Saving keeps your {language.name} wording; the Auto label goes away.
          </Typography>
          {ws.aiConfigured && !missing && (
            <Button onClick={retranslate} disabled={!!busy} startIcon={busy === 'ai' ? <CircularProgress size={16} /> : <AutorenewIcon />}>Translate again</Button>
          )}
          <Button disabled={!dirty || !!busy} color="inherit" onClick={() => { setName(nameT?.value ?? ''); setText(textT?.value ?? ''); }}>Discard</Button>
          {!dirty && !missing && status !== 'reviewed' && (
            <Button variant="outlined" disabled={!!busy || problems.length > 0} onClick={() => persist('reviewed')}>Mark reviewed</Button>
          )}
          <Button variant="contained" disabled={!dirty || !!busy || problems.length > 0} onClick={() => persist('edited')}
            startIcon={busy === 'save' ? <CircularProgress size={16} /> : undefined}>
            Save {language.name}
          </Button>
        </Stack>
      )}
    </Stack>
  );
}
