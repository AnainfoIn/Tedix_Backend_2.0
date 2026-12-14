import { Box, Chip } from '@mui/material';
import { ReactNode } from 'react';
import { Language, Tone, TONES } from './types';

/**
 * Small pieces shared by the workspace and the curriculum / language screens. Kept apart from MicroLessonWorkspace so
 * importing them does not load the whole workspace (editors, LaTeX) with the panel.
 */
export const MICRO_LESSON = 'BxBlockProfile::MicroLesson';

export function ToneChip({ tone, label, sx }: { tone: Tone; label: ReactNode; sx?: object }) {
  const c = TONES[tone];
  return <Chip size="small" label={label} sx={{ bgcolor: c.bg, color: c.fg, fontWeight: 500, height: 22, ...sx }} />;
}

export function Code({ children }: { children: ReactNode }) {
  return (
    <Box component="span" sx={{ font: "500 11px 'Roboto Mono', ui-monospace, monospace", bgcolor: '#eceff1', color: '#263238', borderRadius: '3px', px: '5px', py: '1px' }}>
      {children}
    </Box>
  );
}

export const shortCode = (l: Language) => (l.code ?? '').slice(0, 2).toUpperCase();
