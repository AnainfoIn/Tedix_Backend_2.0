import {
  Alert, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, FormControlLabel, MenuItem, Radio, RadioGroup, TextField, Typography,
} from '@mui/material';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ApiError, apiFetch } from '../api';

type Draft = { id: number; title: string; weekStartDate: string | null; weekEndDate: string | null; exercises: number };
type Rec = Record<string, any>;

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
/** The micro lesson's place in the curriculum: the weekly challenge's lesson fields. */
const CHAIN = ['countryId', 'categoryId', 'subCategoryId', 'courseId', 'mainId', 'unitId', 'lessonId'] as const;

/** Next Monday 00:00 to the Sunday 23:59 after it, in the admin's time zone (as the week fields show it). */
export function nextWeek(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() + (((8 - start.getDay()) % 7) || 7));
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6, 23, 59);
  return { start, end };
}
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * Add the ticked exercises to a weekly challenge. Both choices open the weekly challenge form to
 * review everything before saving: a new Draft (this lesson, next Monday to Sunday, named after the
 * micro lesson, these exercises), or an existing Draft of this lesson with these exercises added.
 */
export function ExportToWeeklyDialog({ exerciseIds, microLessonName, lesson, onClose }: {
  exerciseIds: number[]; microLessonName: string; lesson: Rec; onClose: () => void;
}) {
  const navigate = useNavigate();
  const [target, setTarget] = useState<'new' | 'existing'>('new');
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [draftId, setDraftId] = useState<number | ''>('');
  const [error, setError] = useState<string | null>(null);
  const lessonId = Number(lesson.lessonId) || null;

  useEffect(() => {
    if (!lessonId) { setDrafts([]); return; }
    apiFetch<Draft[]>(`/weekly-challenge-exercises/drafts?lessonId=${lessonId}`)
      .then(setDrafts)
      .catch((e) => { setDrafts([]); setError(e instanceof ApiError ? e.message : 'Could not load the Draft weekly challenges'); });
  }, [lessonId]);

  const go = () => {
    if (target === 'existing') {
      navigate(`/weekly_challenges/${draftId}`, { state: { addExerciseIds: exerciseIds } });
      return;
    }
    const { start, end } = nextWeek();
    const record: Rec = {
      title: `${microLessonName} · week of ${isoDay(start)}`.slice(0, 100),
      weekStartDate: start.toISOString(),
      weekEndDate: end.toISOString(),
      status: 0,
      exerciseIds,
    };
    for (const f of CHAIN) record[f] = lesson[f] ?? null;
    navigate('/weekly_challenges/create', { state: { record } });
  };

  const n = exerciseIds.length;
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Add {n} exercise{n === 1 ? '' : 's'} to a weekly challenge</DialogTitle>
      <DialogContent>
        {error && <Alert severity="error" sx={{ mb: 2 }}>{error}</Alert>}
        {!lessonId && <Alert severity="warning" sx={{ mb: 2 }}>This micro lesson is not in a lesson, so it cannot be used for a weekly challenge.</Alert>}
        <RadioGroup value={target} onChange={(e) => setTarget(e.target.value as 'new' | 'existing')}>
          <FormControlLabel value="new" control={<Radio />} label={
            <span>New weekly challenge
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                Opens the form with this lesson, these exercises, next week and a name from “{microLessonName}”. Review and change anything, then create it as a Draft.
              </Typography>
            </span>
          } sx={{ alignItems: 'flex-start', mb: 1, '& .MuiRadio-root': { pt: 0.5 } }} />
          <FormControlLabel value="existing" disabled={!drafts?.length} control={<Radio />} label={
            <span>Add to an existing Draft
              <Typography component="span" variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                {drafts && !drafts.length ? 'No Draft weekly challenge of this lesson yet.' : 'Opens the Draft with these exercises added. Review the list, then save.'}
              </Typography>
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
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={go} disabled={!lessonId || (target === 'existing' && !draftId)}>
          Continue to review
        </Button>
      </DialogActions>
    </Dialog>
  );
}
