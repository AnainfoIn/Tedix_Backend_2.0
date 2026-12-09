import {
  Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Radio, RadioGroup, TextField, Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../api';

type Draft = { id: number; title: string; weekStartDate: string | null; weekEndDate: string | null; exercises: number };
export type ExportResult = { id: number; created: boolean; added: number; skipped: number };

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');

/**
 * Export the ticked exercises to a weekly challenge: a new Draft (lesson taken from the
 * exercises, next Monday to Sunday, name from the micro lesson) or an existing Draft.
 */
export function ExportToWeeklyDialog({ exerciseIds, microLessonName, onClose, onDone }: {
  exerciseIds: number[]; microLessonName: string; onClose: () => void; onDone: (r: ExportResult) => void;
}) {
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [draftId, setDraftId] = useState<number | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<Draft[]>('/weekly-challenge-exercises/drafts').then(setDrafts).catch(() => setDrafts([]));
  }, []);

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<ExportResult>('/weekly-challenge-exercises/export', {
        method: 'POST',
        body: JSON.stringify({ exerciseIds, ...(target === 'existing' ? { weeklyChallengeId: draftId } : {}) }),
      });
      onDone(r);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not export the exercises');
      setBusy(false);
    }
  };

  const n = exerciseIds.length;
  return (
    <Dialog open onClose={busy ? undefined : onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Export {n} exercise{n === 1 ? '' : 's'} to a weekly challenge</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        <RadioGroup value={target} onChange={(e) => setTarget(e.target.value as 'new' | 'existing')}>
          <FormControlLabel value="new" control={<Radio />} label={
            <span>New Draft weekly challenge
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                Named after “{microLessonName}”, for next week, with this lesson. You can change the name, week and lesson before publishing.
              </Typography>
            </span>
          } sx={{ alignItems: 'flex-start', mb: 1, '& .MuiRadio-root': { pt: 0.5 } }} />
          <FormControlLabel value="existing" disabled={!drafts?.length} control={<Radio />} label={
            <span>Add to an existing Draft
              {drafts && !drafts.length && <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>No Draft weekly challenges yet.</Typography>}
            </span>
          } sx={{ alignItems: 'flex-start', '& .MuiRadio-root': { pt: 0.5 } }} />
        </RadioGroup>
        {!drafts && <CircularProgress size={18} sx={{ ml: 4 }} />}
        {target === 'existing' && drafts && drafts.length > 0 && (
          <TextField select size="small" label="Draft weekly challenge" value={draftId} onChange={(e) => setDraftId(Number(e.target.value))} fullWidth sx={{ mt: 1.5 }}>
            {drafts.map((d) => (
              <MenuItem key={d.id} value={d.id}>{d.title} · {day(d.weekStartDate)} – {day(d.weekEndDate)} · {d.exercises} exercises</MenuItem>
            ))}
          </TextField>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose} disabled={busy}>Cancel</Button>
        <Button variant="contained" onClick={go} disabled={busy || (target === 'existing' && !draftId)}>
          {busy ? 'Exporting…' : 'Export as Draft'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
