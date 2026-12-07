import ImageOutlinedIcon from '@mui/icons-material/ImageOutlined';
import PictureAsPdfOutlinedIcon from '@mui/icons-material/PictureAsPdfOutlined';
import PlayCircleOutlineIcon from '@mui/icons-material/PlayCircleOutline';
import { Alert, Box, Button, CircularProgress, Link as MuiLink, Stack, Typography } from '@mui/material';
import { ReactNode, useState } from 'react';
import { useDataProvider, useNotify, useRefresh } from 'react-admin';
import { ToneChip } from './MicroLessonWorkspace';
import { Language } from './types';

type Rec = Record<string, any>;
type Kind = 'image' | 'pdf' | 'video';

const FILES: Array<{ key: string; label: string; hint: string; kind: Kind; accept: string; maxMb: number }> = [
  { key: 'image', label: 'Display icon', hint: 'PNG or JPG, shown next to the name in the app', kind: 'image', accept: 'image/png,image/jpeg', maxMb: 5 },
  { key: 'cheatsheetPdf', label: 'Cheatsheet PDF', hint: 'PDF, up to 10 MB', kind: 'pdf', accept: 'application/pdf', maxMb: 10 },
  { key: 'summaryPdf', label: 'Summary PDF', hint: 'PDF, up to 10 MB', kind: 'pdf', accept: 'application/pdf', maxMb: 10 },
  { key: 'summaryVideo', label: 'Summary video', hint: 'MP4, 3GP or FLV, up to 50 MB', kind: 'video', accept: 'video/mp4,video/3gpp,video/x-flv', maxMb: 50 },
];

const ICON: Record<Kind, ReactNode> = {
  image: <ImageOutlinedIcon fontSize="large" />,
  pdf: <PictureAsPdfOutlinedIcon fontSize="large" />,
  video: <PlayCircleOutlineIcon fontSize="large" />,
};

/** Micro lesson files: display icon, cheatsheet, summary PDF and summary video, uploaded in place. */
export function FilesPane({ record, language, original, isOriginal, canEdit = true, onSaved }: {
  record: Rec; language: Language | null; original: Language | null; isOriginal: boolean; canEdit?: boolean; onSaved?: () => Promise<void> | void;
}) {
  const dataProvider = useDataProvider();
  const notify = useNotify();
  const refresh = useRefresh();
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const isVideoLesson = Number(record.microLessonType) === 0;

  const save = async (key: string, data: Record<string, unknown>, done: string) => {
    setBusy(key);
    try {
      await dataProvider.update('micro_lessons', { id: record.id, data, previousData: record });
      notify(done, { type: 'info' });
      refresh();
      await onSaved?.();
    } catch (e) {
      notify((e as Error).message || 'Could not save', { type: 'error' });
    } finally {
      setBusy(null);
    }
  };
  const upload = (f: (typeof FILES)[number], file: File | undefined) => {
    if (!file) return;
    if (file.size > f.maxMb * 1024 * 1024) { notify(`${f.label} must be under ${f.maxMb} MB`, { type: 'error' }); return; }
    void save(f.key, { [f.key]: { rawFile: file, title: file.name } }, `${f.label} uploaded`);
  };
  const remove = (f: (typeof FILES)[number]) => {
    if (!window.confirm(`Remove the ${f.label.toLowerCase()}?`)) return;
    void save(f.key, { [`remove${f.key[0].toUpperCase()}${f.key.slice(1)}`]: true }, `${f.label} removed`);
  };

  return (
    <Stack spacing={1.5}>
      {!isOriginal && (
        <Alert severity="info">
          {language?.name} learners see the {original?.name ?? 'original'} files. Files per language come in a later update.
        </Alert>
      )}
      <Box sx={{ border: 1, borderColor: 'divider', borderRadius: 2, bgcolor: '#fff', overflow: 'hidden' }}>
        {FILES.map((f, i) => {
          const file = record[f.key] as { url?: string; filename?: string } | undefined;
          const sameAsContent = f.key === 'summaryVideo' && isVideoLesson;
          const editable = canEdit && isOriginal && !sameAsContent;
          return (
            <Box key={f.key} sx={{ display: 'grid', gridTemplateColumns: '44px minmax(0,1fr) auto', gap: 2, alignItems: 'center', px: 2, py: 1.5, borderTop: i ? '1px solid #eee' : 0 }}>
              <Box sx={{ color: 'text.secondary', display: 'flex', justifyContent: 'center' }}>
                {f.kind === 'image' && file?.url
                  ? <Box component="img" src={file.url} alt="" sx={{ width: 36, height: 36, objectFit: 'contain', borderRadius: 1 }} />
                  : ICON[f.kind]}
              </Box>
              <Stack spacing={0.25} sx={{ minWidth: 0 }}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <Typography sx={{ fontWeight: 500 }}>{f.label}</Typography>
                  {!file?.url && <ToneChip tone="miss" label="Missing" />}
                </Stack>
                {file?.url
                  ? <MuiLink href={file.url} target="_blank" rel="noreferrer" noWrap sx={{ fontSize: 13 }}>{file.filename ?? 'Open file'}</MuiLink>
                  : <Typography variant="body2" color="text.secondary">{f.hint}</Typography>}
                {sameAsContent && <Typography variant="caption" color="text.secondary">Same file as the video content. Change it in the Content tab.</Typography>}
              </Stack>
              <Stack direction="row" spacing={0.5} alignItems="center">
                {busy === f.key && <CircularProgress size={18} />}
                {file?.url && f.kind !== 'image' && (
                  <Button size="small" onClick={() => setPreview((p) => (p === f.key ? null : f.key))}>{preview === f.key ? 'Hide' : 'Preview'}</Button>
                )}
                {editable && file?.url && <Button size="small" color="error" disabled={!!busy} onClick={() => remove(f)}>Remove</Button>}
                {editable && (
                  <Button component="label" size="small" variant="outlined" disabled={!!busy}>
                    {file?.url ? 'Replace' : 'Upload'}
                    <input hidden type="file" accept={f.accept} onChange={(e) => { upload(f, e.target.files?.[0]); e.target.value = ''; }} />
                  </Button>
                )}
              </Stack>
              {preview === f.key && file?.url && (
                <Box sx={{ gridColumn: '1 / -1' }}>
                  {f.kind === 'video'
                    ? <Box component="video" src={file.url} controls sx={{ width: '100%', maxWidth: 640, borderRadius: 1 }} />
                    : <Box component="iframe" src={file.url} title={f.label} sx={{ width: '100%', height: 560, border: 1, borderColor: 'divider', borderRadius: 1 }} />}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
    </Stack>
  );
}
