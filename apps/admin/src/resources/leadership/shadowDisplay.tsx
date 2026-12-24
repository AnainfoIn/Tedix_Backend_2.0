/**
 * Shadows > "During a flow": the pattern a Shadow shows itself with, its line and silhouette, and a preview that plays it as the app
 * does. The patterns are the API's own list (app-api/shadow-display/shadow-patterns.ts): one added there appears here too.
 */
import ReplayIcon from '@mui/icons-material/Replay';
import { Box, Button, Typography } from '@mui/material';
import { ReactNode, useEffect, useState } from 'react';
import { SelectInput, TextInput, maxLength, minLength } from 'react-admin';
import { useWatch } from 'react-hook-form';
import { SHADOW_LINE_MAX, SHADOW_PATTERNS, ShadowAction, shadowPattern } from '../../../../api/src/app-api/shadow-display/shadow-patterns';
import { Facts, ImagePicker, ImageRule, ImageView, Muted, Rec, Section } from './shared';

const SILHOUETTE_RULE: ImageRule = { types: ['image/png'], maxMb: 5 };
export const PATTERN_CHOICES = SHADOW_PATTERNS.map((p) => ({ id: p.id, name: p.name }));
export const patternName = (id?: string | null) => shadowPattern(id)?.name ?? null;

const PURPLE = '#534AB7';
const DARK = '#26215C';

/** One answer button of the sample question. */
function Answer({ text, state }: { text: string; state?: 'picked' | 'wrong' }) {
  const look = state === 'wrong' ? { bgcolor: '#FCEBEB', color: '#A32D2D', borderColor: '#F0A5A5' } : { bgcolor: '#EEEDFE', color: DARK, borderColor: state === 'picked' ? PURPLE : '#CECBF6' };
  return <Box sx={{ flex: 1, py: 1, borderRadius: 2, border: 2, textAlign: 'center', fontWeight: 800, fontSize: 14, ...look }}>{text}</Box>;
}

/** Plays the pattern of `record` (displayPattern, displayLine, silhouette) on a small phone. Nothing is saved or sent. */
export function ShadowDisplayPreview({ record }: { record: Rec }) {
  const pattern = shadowPattern(record.displayPattern);
  const [run, setRun] = useState(0);
  const [visible, setVisible] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null>(null);
  const before = pattern?.moment === 'BEFORE_START';

  // The app's timing, after a short look at the question; `run` plays it again.
  useEffect(() => {
    setVisible(false);
    setPicked(null);
    setReply(null);
    if (!pattern) return;
    if (before) return setVisible(true);
    const appear = 700 + pattern.delayMs;
    const timers = [setTimeout(() => setVisible(true), appear)];
    if (pattern.durationMs) timers.push(setTimeout(() => setVisible(false), appear + pattern.durationMs));
    return () => timers.forEach(clearTimeout);
  }, [pattern, before, run]);

  if (!pattern) return null;
  const src = record.silhouette?.src ?? record.silhouette?.url;
  // A silhouette can be half see-through: on the dark parts of the screen it stands on a light disc.
  const shadow = (size: number, disc = false) =>
    src ? <img src={src} alt="Silhouette" style={{ width: size, height: size, objectFit: 'contain', flexShrink: 0, ...(disc ? { background: '#E4E1FA', borderRadius: '50%', padding: size / 10, boxSizing: 'border-box' } : {}) }} />
      : <Box sx={{ width: size, height: size, borderRadius: '50%', bgcolor: '#9F9CB0', flexShrink: 0, display: 'grid', placeItems: 'center', color: '#fff', fontWeight: 800 }}>?</Box>;
  const tap = (a: ShadowAction) => {
    setPicked(a.key);
    if (!before) setVisible(false);
    setReply(a.reply);
  };
  const button = (a: ShadowAction): ReactNode => (
    <Button key={a.key} size="small" onClick={() => tap(a)} disableElevation variant={a.style === 'link' ? 'text' : 'contained'}
      sx={{ textTransform: 'none', fontWeight: 800, borderRadius: 2, ...(a.style === 'primary' ? { bgcolor: PURPLE, color: '#fff', '&:hover': { bgcolor: '#3C3489' } } : a.style === 'secondary' ? { bgcolor: picked === a.key ? PURPLE : '#EEEDFE', color: picked === a.key ? '#fff' : PURPLE, '&:hover': { bgcolor: '#DAD7FB' } } : { color: '#fff' }) }}>
      {a.label}
    </Button>
  );
  const said = (
    <Box sx={{ flex: 1, minWidth: 0 }}>
      <Typography sx={{ fontSize: 11, fontWeight: 700, opacity: 0.75 }}>{record.name}</Typography>
      <Typography sx={{ fontSize: 14, fontWeight: 800, overflowWrap: 'anywhere' }}>{record.displayLine || '…'}</Typography>
    </Box>
  );
  const buttons = pattern.actions.filter((a) => a.label);
  const bubbleTap = pattern.actions.find((a) => !a.label);
  const onTop = pattern.moment === 'ON_QUESTION';
  const wrong = pattern.moment === 'AFTER_MISTAKE';
  const answered = wrong || pattern.moment === 'BEFORE_SUBMIT';
  const bubble = (
    <Box role={bubbleTap ? 'button' : undefined} onClick={bubbleTap ? () => tap(bubbleTap) : undefined}
      sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, p: 1.25, borderRadius: 3, cursor: bubbleTap ? 'pointer' : undefined, ...(onTop ? { position: 'absolute', left: 12, right: 12, top: 44, zIndex: 1, bgcolor: '#1a1640', color: '#fff', boxShadow: 6 } : { mt: 1.5, bgcolor: wrong ? '#FCEBEB' : '#fff', color: wrong ? '#501313' : DARK }) }}>
      {shadow(onTop ? 40 : 56, onTop)}
      {said}
      <Box sx={{ display: 'flex', gap: 0.75 }} onClick={(e) => e.stopPropagation()}>{buttons.map(button)}</Box>
    </Box>
  );
  const startsItself = pattern.actions.some((a) => a.key === 'start');

  return (
    <Box sx={{ width: '100%', maxWidth: 320 }}>
      <Box aria-label="Preview" sx={{ position: 'relative', height: 420, p: 1.5, borderRadius: 5, border: '6px solid #1d1b2e', overflow: 'hidden', color: '#fff', display: 'flex', flexDirection: 'column', background: `linear-gradient(${DARK}, ${PURPLE} 70%, #9F98E6)` }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', mb: 1.5, fontSize: 13, fontWeight: 700 }}>
          <span>Weekly Challenge</span>
          {!before && <span>{visible && pattern.pausesTimer ? '4:32 · stopped' : '4:32'}</span>}
        </Box>
        {before ? (
          <>
            <Box sx={{ display: 'grid', placeItems: 'center', gap: 1 }}>
              {shadow(120, true)}
              <Typography sx={{ fontWeight: 800, fontSize: 20 }}>Ready for a challenge?</Typography>
            </Box>
            <Box sx={{ mt: 1.5, p: 1.25, borderRadius: 3, bgcolor: '#fff', color: DARK }}>
              {said}
              {!startsItself && <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75, mt: 1 }}>{buttons.map(button)}</Box>}
            </Box>
            <Box sx={{ mt: 'auto', display: 'grid', gap: 0.5 }}>
              {startsItself ? buttons.map(button) : <Box sx={{ py: 1, borderRadius: 2, textAlign: 'center', fontWeight: 800, bgcolor: '#7F77DD', opacity: picked ? 1 : 0.4 }}>Start</Box>}
            </Box>
          </>
        ) : (
          <>
            <Box sx={{ p: 1.5, borderRadius: 3, bgcolor: '#fff', textAlign: 'center' }}>
              <Typography sx={{ fontSize: 12, color: '#5F5E5A' }}>Work it out in your head</Typography>
              <Typography sx={{ fontSize: 24, fontWeight: 800, color: DARK, mb: 1 }}>101 × 23 − 23</Typography>
              <Box sx={{ display: 'flex', gap: 0.75 }}>
                <Answer text="2277" state={wrong ? 'wrong' : undefined} />
                <Answer text="2300" state={answered && !wrong ? 'picked' : undefined} />
                <Answer text="2323" />
              </Box>
            </Box>
            {visible && bubble}
          </>
        )}
        {reply && <Box sx={{ position: 'absolute', left: 16, right: 16, bottom: before ? 100 : 16, p: 1, borderRadius: 2, bgcolor: 'rgba(0,0,0,.75)', textAlign: 'center', fontSize: 13, fontWeight: 700 }}>{reply}</Box>}
      </Box>
      <Button size="small" startIcon={<ReplayIcon />} onClick={() => setRun((n) => n + 1)} sx={{ mt: 1 }}>Play again</Button>
    </Box>
  );
}

const needsLine = (value: unknown, all: Rec) => (all.displayPattern && !String(value ?? '').trim() ? 'Write what the Shadow says' : undefined);
const needsSilhouette = (value: unknown, all: Rec) => (all.displayPattern && !value ? 'Choose the silhouette' : undefined);

/** The optional part of the Shadow form. */
export function ShadowDisplayInputs() {
  const [name, displayPattern, displayLine, silhouette] = useWatch({ name: ['name', 'displayPattern', 'displayLine', 'silhouette'] });
  const pattern = shadowPattern(displayPattern);
  return (
    <Section title="During a flow" subtitle="Optional: how this Shadow shows itself while a student plays. For now in the Weekly Challenge. It does not unlock the Shadow and does not change the order students unlock Shadows in.">
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', md: 'row' }, gap: 3, alignItems: 'flex-start' }}>
        <Box sx={{ flex: 1, width: '100%' }}>
          <SelectInput source="displayPattern" label="Display pattern" choices={PATTERN_CHOICES} emptyText="None: not shown during a flow" helperText={pattern?.description ?? 'Without a pattern the Shadow is only a reward.'} fullWidth />
          <TextInput source="displayLine" label="Line" validate={[needsLine, minLength(2, 'At least 2 characters'), maxLength(SHADOW_LINE_MAX)]} helperText={`What it says, in English. Up to ${SHADOW_LINE_MAX} characters. The buttons belong to the pattern.`} fullWidth />
          <ImagePicker source="silhouette" label="Silhouette" rule={SILHOUETTE_RULE} validate={needsSilhouette} helperText="Shown instead of the display image, so a Shadow the student has not unlocked stays a surprise. PNG with a transparent background, up to 5 MB." asData />
        </Box>
        {pattern && <ShadowDisplayPreview record={{ name, displayPattern, displayLine, silhouette }} />}
      </Box>
    </Section>
  );
}

/** On the Shadow's page. */
export function ShadowDisplaySection({ record }: { record: Rec }) {
  const pattern = shadowPattern(record.displayPattern);
  return (
    <Section title="During a flow" subtitle="How it shows itself in the Weekly Challenge. Separate from unlocking.">
      {!pattern ? <Muted>No display pattern: it is not shown during a flow.</Muted> : (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
          <Box sx={{ flex: 1, minWidth: 200 }}>
            <Facts columns={1} items={[
              ['Pattern', pattern.name],
              ['What happens', pattern.description],
              ['Line', record.displayLine],
              ['Silhouette', record.silhouette ? <ImageView key="s" value={record.silhouette} maxWidth={140} /> : 'Missing: students do not see this Shadow during a flow. Edit it and choose one.'],
            ]} />
          </Box>
          <ShadowDisplayPreview record={record} />
        </Box>
      )}
    </Section>
  );
}
