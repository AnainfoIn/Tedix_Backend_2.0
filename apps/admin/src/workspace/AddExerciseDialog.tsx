import { Box, CircularProgress, Dialog, Typography } from '@mui/material';
import { useEffect, useMemo, useState } from 'react';
import { canBeTemplate, samplesOf } from '../../../api/src/generate-question/exercise-mode';
import { placeholdersIn } from '../../../api/src/generate-question/template';
import { ApiError } from '../api';
import { categoryTypeOf, DEFAULT_FLAGS, DVar, FLAG_LABELS, newKey, TYPES, withFlag } from './exerciseModel';

import { Shown, X } from './exerciseUi';
import { analysePaste, createExercise, ImportItem, ImportMode, ImportPreview, ImportQuestion, PasteAnalysis, previewImport, saveImport } from './types';

/** Types whose pasted plain sums ("2+3=5") are read as a Template with new numbers each time (Part A). Other types get variables in the editor. */
const TEMPLATE_TYPES = [2, 7, 10];

const PLACEHOLDER: Record<number, string> = {
  1: '1/2 = 0.5\n1/4 = 0.25',
  2: 'Cat face 7 × 8? Answer: 56\nCapitala Frantei? a) Paris b) Lyon. Answer: Paris',
  7: '2+3=5\n12 - ? = 7',
  10: '2, 4, 6, ?\n3, 6, 12, 24',
};

/** The answer of a read question, for the review list. */
function answerOf(q: ImportQuestion): string[] {
  const opts = q.groups.flatMap((g) => g.options);
  switch (q.questionType) {
    case 7: return [`${q.groups.length} pairs`];
    case 4: return [`${q.groups[0]?.options.length ?? 0} rows to match`];
    case 3: return opts.filter((o) => o.sequenceNumber != null).sort((a, b) => a.sequenceNumber! - b.sequenceNumber!).map((o) => o.option);
    case 12: return [`${q.groups.length} example rows`];
    case 11: return [`${q.groups.length} shapes`];
    case 13: return opts.filter((o) => o.isCorrect).map((o) => `${o.option} at ${o.sequenceNumber}`);
    default: return opts.filter((o) => o.isCorrect).map((o) => o.option);
  }
}

/** What each type asks the student, and the answer fields the editor shows for it (design board 2). */
const ABOUT: Record<number, [string, string]> = {
  1: ['Students tap two cards that belong together.', 'Pairs of cards'],
  2: ['One correct answer among the options. Also used for True / False.', 'Options, one correct'],
  3: ['Students select every correct option.', 'Options, one or more correct'],
  4: ['A card with the question on the front and the answer on the back.', 'Back of the card'],
  5: ['Place or read labelled points on a number line.', 'Range, points and their ticks'],
  6: ['Match each item on the left with one on the right.', 'Rows of left and right items'],
  7: ['Drag tiles into the [Blank] slots of the question.', 'Mode, tiles and which blank each fills'],
  8: ['Tap the wrong part of an expression, then answer a cross question.', 'Expression parts, cross question'],
  9: ['Build the expression from pieces, in the right order.', 'Pieces and their build order'],
  10: ['Find the missing term of a sequence.', 'Terms, hidden term marked'],
  11: ['Find the missing number in a set of shapes.', 'Shapes and their vertex values'],
  12: ['Find the rule from input → output examples.', 'Example rows, hidden output marked'],
};

/** The next name in the micro lesson's own pattern: "M1: Exercitiu 6" is followed by "M1: Exercitiu 7". */
export function suggestName(names: string[]): string {
  let best: { prefix: string; n: number } | null = null;
  for (const name of names) {
    const m = /^(.*?)(\d+)\s*$/.exec(name.trim());
    if (m && (!best || Number(m[2]) >= best.n)) best = { prefix: m[1], n: Number(m[2]) };
  }
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  let n = best ? best.n + 1 : names.length + 1;
  const make = (k: number) => (best ? `${best.prefix}${k}` : `Exercise ${k}`);
  while (taken.has(make(n).toLowerCase())) n += 1;
  return make(n);
}

/**
 * "Add exercise" (design board 2): name, AHA / Challenge / Exercise ticks and one of the 12 types. Creating it adds the exercise
 * at the end of the micro lesson and opens the editor with that type's answer fields.
 */
export function AddExerciseDialog(props: {
  microLessonId: number; microLessonName: string; names: string[];
  onClose: () => void; onCreated: (id: number, questionType: number, mode: ImportMode, template?: { question: string; variables: DVar[] }) => Promise<void> | void;
}) {
  const [name, setName] = useState(() => suggestName(props.names));
  // AHA, Challenge and Exercise ticks: Challenge and Exercise ticked by default; AHA clears both.
  const [flags, setFlags] = useState(DEFAULT_FLAGS);
  const { isAha } = flags;
  const categoryType = categoryTypeOf(flags);
  const [picked, setPicked] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const type = TYPES.find((t) => t.n === picked)!;
  // Paste questions with their answers: read into exercises of the picked type, reviewed before saving.
  const [text, setText] = useState('');
  // Regular or Template. Not chosen yet: Template for pasted sums of the types read from examples, else Regular.
  const [modeChoice, setModeChoice] = useState<ImportMode | null>(null);
  /** Template variables picked here (name, min, max); the editor opens with them. */
  const [analysis, setAnalysis] = useState<PasteAnalysis | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [keep, setKeep] = useState<boolean[]>([]);
  const [firstMade, setFirstMade] = useState<number | null>(null);
  const pasting = !!text.trim();
  // Generate template (Template type): the question with {{a}}, {{b}}... and a min and max for each variable in it.
  const [tplOpen, setTplOpen] = useState(false);
  const [tplQ, setTplQ] = useState('');
  const [ranges, setRanges] = useState<Record<string, { min: string; max: string }>>({});
  const tplNames = useMemo(() => [...new Set(placeholdersIn(tplQ).filter((p) => !p.latexArgument || /[A-Za-z_]/.test(p.inner)).flatMap((p) => p.names))], [tplQ]);
  const tplVars: DVar[] = tplNames.map((n) => ({ key: newKey(), name: n, min: ranges[n]?.min ?? '1', max: ranges[n]?.max ?? '10', formula: '' }));
  const setRange = (n: string, k: 'min' | 'max', v: string) => setRanges({ ...ranges, [n]: { min: ranges[n]?.min ?? '1', max: ranges[n]?.max ?? '10', [k]: v } });
  const templateOk = canBeTemplate(type.legacy[0] ?? 0);
  const mode: ImportMode = !templateOk ? 'regular' : modeChoice ?? (pasting ? 'template' : 'regular');
  const templateNote = !canBeTemplate(type.legacy[0] ?? 0)
    ? `${type.name} can only be Regular.`
    : pasting ? 'Turns each pasted question into a template: its numbers become variables with a min and max.' : null;

  // Suggestions for what was pasted (type, Regular or Template), read by the API without Claude.
  useEffect(() => {
    if (!pasting) { setAnalysis(null); return; }
    const t = setTimeout(() => { analysePaste(text).then(setAnalysis, () => setAnalysis(null)); }, 400);
    return () => clearTimeout(t);
  }, [text, pasting]);
  const kept = preview ? preview.items.filter((_, i) => keep[i]) : [];

  const failText = (e: unknown) => {
    const body = e instanceof ApiError ? (e.body as { problems?: string[]; message?: string } | null) : null;
    return [body?.message, ...(body?.problems ?? [])].filter(Boolean).join('. ') || (e as Error).message;
  };

  const read = async (m: ImportMode) => {
    setModeChoice(m);
    setBusy(true);
    setError(null);
    try {
      const p = await previewImport({ type: picked, text, mode: m });
      setPreview(p);
      setKeep(p.items.map((it) => it.kind === 'template' || !it.problems.length));
    } catch (e) {
      setError(failText(e));
    } finally {
      setBusy(false);
    }
  };

  const saveAll = async () => {
    setBusy(true);
    setError(null);
    try {
      const used = [...props.names];
      const items = kept.map((it, i) => {
        const n = i === 0 ? name.trim() : suggestName(used);
        used.push(n);
        return { ...it, name: n };
      });
      const r = await saveImport({ microLessonId: props.microLessonId, isAha, categoryType, isExercise: flags.isExercise, isChallenge: flags.isChallenge, items });
      const first = firstMade ?? r.created[0]?.exerciseId ?? null;
      if (!r.failed.length && first != null) {
        await props.onCreated(first, type.legacy[0], mode);
        return;
      }
      // Keep only what could not be saved, with why; the rest is already in the micro lesson.
      const failedAt = new Set(r.failed.map((f) => f.index));
      const left = kept.filter((_, i) => failedAt.has(i));
      setFirstMade(first);
      setPreview(preview && { ...preview, items: left });
      setKeep(left.map(() => true));
      setError(`${r.created.length} created. Not saved: ${r.failed.map((f) => `${f.name}: ${f.problems.join(', ')}`).join('; ')}`);
      setBusy(false);
    } catch (e) {
      setError(failText(e));
      setBusy(false);
    }
  };

  const close = () => (firstMade != null ? props.onCreated(firstMade, type.legacy[0], mode) : props.onClose());

  /** Lines a Template could not read, read again as Regular (by Claude) and added to the list. */
  const readSkippedAsRegular = async () => {
    if (!preview) return;
    setBusy(true);
    setError(null);
    try {
      const p = await previewImport({ type: picked, text: preview.skipped.map((x) => x.text).join('\n'), mode: 'regular' });
      setPreview({ ...preview, items: [...preview.items, ...p.items], skipped: p.skipped });
      setKeep([...keep, ...p.items.map((it) => it.kind === 'template' || !it.problems.length)]);
    } catch (e) {
      setError(failText(e));
    } finally {
      setBusy(false);
    }
  };

  const create = async (m: ImportMode) => {
    setModeChoice(m);
    setBusy(true);
    setError(null);
    try {
      const { data } = await createExercise({ microLessonId: props.microLessonId, name, isAha, categoryType, isExercise: flags.isExercise, isChallenge: flags.isChallenge });
      await props.onCreated(data.id, type.legacy[0], m, m === 'template' ? { question: tplQ, variables: tplVars } : undefined);
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { problems?: string[] } | null) : null;
      setError(body?.problems?.join('. ') ?? (e as Error).message);
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={busy ? undefined : close} maxWidth={false} aria-labelledby="add-exercise-title"
      PaperProps={{ sx: { width: '100%', maxWidth: 1040, borderRadius: '14px', fontFamily: 'Inter, system-ui, sans-serif', color: X.text } }}>
      <Box sx={{ p: '20px 24px 12px', display: 'flex', alignItems: 'flex-start', gap: 1.5 }}>
        <Box sx={{ flex: 1 }}>
          <Typography id="add-exercise-title" component="h2" sx={{ m: 0, fontSize: 20, fontWeight: 700 }}>Add an exercise to {props.microLessonName}</Typography>
          <Typography sx={{ mt: 0.5, color: X.muted, fontSize: 14 }}>
            Pick its type. The type sets which answer fields the editor shows, and can't be changed later without clearing the answers.
          </Typography>
        </Box>
        <Box component="button" type="button" aria-label="Close" onClick={close} disabled={busy}
          sx={{ width: 36, height: 36, border: 0, bgcolor: 'transparent', borderRadius: '8px', color: X.muted, cursor: 'pointer', fontSize: 18 }}>✕</Box>
      </Box>

      <Box sx={{ p: '8px 24px 0', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'minmax(0, 2fr) minmax(0, 1fr)' }, gap: 2 }}>
        <Box component="label" sx={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: 13, fontWeight: 600 }}>
          Name
          <input type="text" value={name} onChange={(e) => { setName(e.target.value); setError(null); }} maxLength={100} autoFocus
            style={{ height: 38, border: '1px solid #C5CAD3', borderRadius: 8, padding: '0 12px', font: '400 14px Inter, sans-serif', color: X.text }} />
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', columnGap: 2.5, rowGap: 1, fontSize: 14, pt: { xs: 0, sm: '22px' } }}>
          {FLAG_LABELS.map(([key, label]) => {
            return (
              <Box key={key} component="label" sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                <input type="checkbox" checked={flags[key]} disabled={busy}
                  onChange={(e) => setFlags(withFlag(flags, key, e.target.checked))}
                  style={{ width: 18, height: 18, accentColor: X.blue }} />{label}
              </Box>
            );
          })}
        </Box>
      </Box>

      <Box role="radiogroup" aria-label="Exercise type"
        sx={{ p: '18px 24px', display: 'grid', gridTemplateColumns: { xs: '1fr', sm: 'repeat(2, minmax(0, 1fr))', md: 'repeat(3, minmax(0, 1fr))' }, gap: 1.5 }}>
        {TYPES.map((t) => {
          const on = t.n === picked;
          const off = !t.legacy.length;
          const [desc, fields] = ABOUT[t.n];
          return (
            <Box key={t.n} component="button" type="button" role="radio" aria-checked={on} disabled={off}
              title={off ? 'Not available yet: the student app does not support this type' : undefined}
              onClick={() => { setPicked(t.n); setPreview(null); setError(null); }}
              sx={{
                display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, textAlign: 'left', p: '14px 16px', borderRadius: '10px', minHeight: 140,
                font: 'inherit', color: X.text, cursor: 'pointer',
                ...(on ? { border: `2px solid ${X.blue}`, bgcolor: '#F5F9FF' } : { border: `1px solid ${X.line}`, bgcolor: '#fff', m: '1px' }),
                '&:hover:not(:disabled)': { borderColor: X.blue },
                '&:disabled': { opacity: 0.5, cursor: 'not-allowed' },
              }}>
              <Box component="span" sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                <Box component="span" sx={{ width: 28, height: 28, borderRadius: '7px', fontSize: 13, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', ...(on ? { bgcolor: X.blue, color: '#fff' } : { bgcolor: '#EAF1FD', color: '#174AA6' }) }}>{t.n}</Box>
                <Box component="span" sx={{ fontSize: 15, fontWeight: 600 }}>{t.name}</Box>
              </Box>
              <Box component="span" sx={{ fontSize: 13, color: X.muted, lineHeight: 1.45 }}>{desc}</Box>
              <Box component="span" sx={{ fontSize: 12, color: '#174AA6' }}>{off ? 'Not available yet in the student app' : `Answers: ${fields}`}</Box>
              {!off && (
                <Box component="span" sx={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <Badge>Regular</Badge>
                  {canBeTemplate(t.legacy[0]) && <Badge tone="t">Template</Badge>}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>

      {tplOpen && templateOk && !pasting && (
        <Box component="section" aria-label="Generate template" sx={{ m: '0 24px 18px', border: `1px solid #D9C2EE`, bgcolor: '#FBF7FE', borderRadius: '10px', p: '14px 16px', display: 'flex', flexDirection: 'column', gap: 1.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1.5, flexWrap: 'wrap' }}>
            <Box sx={{ fontWeight: 700, fontSize: 15, color: '#6A1B9A' }}>Generate template</Box>
            <Box component="span" sx={{ fontSize: 12.5, color: X.muted }}>Write the question with {'{{a}}'}, {'{{b}}'}... where a value goes. Each one becomes a variable: set its min and max.</Box>
          </Box>
          <Box component="label" htmlFor="tpl-question" sx={{ fontSize: 13, fontWeight: 600 }}>Question</Box>
          <textarea id="tpl-question" rows={2} value={tplQ} disabled={busy} autoFocus placeholder="Calculati: {{a}} + {{b}}"
            onChange={(e) => { setTplQ(e.target.value); setError(null); }}
            style={{ border: '1px solid #C5CAD3', borderRadius: 8, padding: '8px 12px', font: "400 14px 'JetBrains Mono', ui-monospace, monospace", color: X.text, resize: 'vertical' }} />
          {tplQ.trim() && (
            <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', fontSize: 13, color: X.muted }}>Students see e.g.: <Shown value={tplQ.replace(/\{\{\s*([A-Za-z_]\w*)\s*\}\}/g, (_, n) => ranges[n]?.min ?? '1')} size={14} /></Box>
          )}
          <Box sx={{ fontSize: 13, fontWeight: 600 }}>Variables</Box>
          {tplVars.length ? (
            <Box role="table" aria-label="Variables" sx={{ display: 'grid', gridTemplateColumns: '110px 100px 100px', gap: '6px 10px', alignItems: 'center', fontSize: 12 }}>
              {['Name', 'Min', 'Max'].map((h) => <Box key={h} role="columnheader" sx={{ color: X.muted, fontWeight: 600 }}>{h}</Box>)}
              {tplVars.map((v) => (
                <Box role="row" key={v.name} sx={{ display: 'contents' }}>
                  <Box sx={{ font: "500 13px 'JetBrains Mono', monospace", color: '#6A1B9A' }}>{`{{${v.name}}}`}</Box>
                  <input aria-label={`${v.name} min`} style={varCell} inputMode="decimal" value={v.min} disabled={busy} onChange={(e) => setRange(v.name, 'min', e.target.value)} />
                  <input aria-label={`${v.name} max`} style={varCell} inputMode="decimal" value={v.max} disabled={busy} onChange={(e) => setRange(v.name, 'max', e.target.value)} />
                </Box>
              ))}
            </Box>
          ) : (
            <Box sx={{ fontSize: 12.5, color: X.muted }}>No variables yet: type {'{{a}}'} in the question.</Box>
          )}
          <Box sx={{ fontSize: 12, color: X.muted }}>The editor opens with this question and these variables; add the answers, hint and solution there.</Box>
        </Box>
      )}
      <Box sx={{ p: '0 24px 18px', display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box component="label" htmlFor="paste-questions" sx={{ fontSize: 13, fontWeight: 600 }}>
          Paste questions with their answers <Box component="span" sx={{ fontWeight: 400, color: X.muted }}>(optional: one exercise is made for each question, as {type.name})</Box>
        </Box>
        <textarea id="paste-questions" rows={4} value={text} disabled={busy}
          placeholder={PLACEHOLDER[picked] ?? 'One question per line or paragraph, with its answer'}
          onChange={(e) => { setText(e.target.value); setPreview(null); setError(null); }}
          style={{ border: '1px solid #C5CAD3', borderRadius: 8, padding: '8px 12px', font: '400 14px Inter, sans-serif', color: X.text, resize: 'vertical' }} />
        {analysis?.overall && (
          <Box aria-label="Suggestions" sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', fontSize: 13 }}>
            <Box component="span" sx={{ color: X.muted }}>Looks like:</Box>
            {suggestionsOf(analysis).map((sg) => {
              const ty = TYPES.find((x) => x.n === sg.type);
              const on = sg.type === picked && sg.mode === mode;
              return (
                <Box key={`${sg.type}:${sg.mode}`} component="button" type="button" disabled={busy || on} title={sg.reason}
                  onClick={() => { setPicked(sg.type); setModeChoice(sg.mode); setPreview(null); setError(null); }}
                  sx={{ border: `1px solid ${on ? X.blue : X.blueLine}`, bgcolor: on ? X.blueSoft : '#fff', color: X.blueDark, borderRadius: 999, px: 1.25, height: 26, fontSize: 12.5, cursor: on ? 'default' : 'pointer', fontWeight: 600 }}>
                  {ty?.name ?? `Type ${sg.type}`} · {sg.mode === 'template' ? 'Template' : 'Regular'} <Box component="span" sx={{ fontWeight: 400 }}>({sg.lines} line{sg.lines === 1 ? '' : 's'})</Box>
                </Box>
              );
            })}
          </Box>
        )}
        {preview && (
          <Box role="list" aria-label="Questions read" sx={{ display: 'flex', flexDirection: 'column', gap: 1, maxHeight: 340, overflow: 'auto', border: `1px solid ${X.line}`, borderRadius: '10px', p: 1.25 }}>
            <Box sx={{ fontSize: 12, color: X.muted }}>
              {mode === 'template' && preview.source === 'claude'
                ? <Box component="span"><Box component="strong" sx={{ color: '#6A1B9A', fontSize: 14 }}>Generate template</Box>: the numbers of each question became variables ({'{{a}}'}, {'{{b}}'}...) and the answers follow from them. Check each one; min, max and answers can be changed in the editor.</Box>
                : mode === 'template'
                ? `Read as Template: each gives new numbers every time a student gets it. ${preview.skipped.length ? `${preview.skipped.length} line${preview.skipped.length === 1 ? '' : 's'} could not be read as a Template (below).` : ''}`
                : 'Read as Regular by Claude: shown to students exactly as saved. Check each one; you can edit them in the editor after saving.'}
            </Box>
            {preview.items.map((it: ImportItem, i) => (
              <Box role="listitem" key={i} component="label" sx={{ display: 'grid', gridTemplateColumns: '22px minmax(0,1fr)', gap: 1, alignItems: 'start', p: 1, borderRadius: '8px', bgcolor: keep[i] ? '#F5F9FF' : '#fff', border: `1px solid ${X.line}` }}>
                <input type="checkbox" checked={!!keep[i]} disabled={busy} aria-label={`Create exercise ${i + 1}`}
                  onChange={(e) => setKeep(keep.map((k, j) => (j === i ? e.target.checked : k)))} style={{ marginTop: 4, accentColor: X.blue }} />
                {it.kind === 'template' ? (
                  <Box sx={{ minWidth: 0, fontSize: 13 }}>
                    <Box sx={{ fontWeight: 600 }}>Template: {it.pattern}</Box>
                    <Box sx={{ color: X.muted }}>{it.variables.join('; ')}</Box>
                    {it.questions.map((q, k) => <Box key={k} sx={{ color: X.muted, display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>Example: <Shown value={q.questionBody ?? q.question} size={13} /> → <Shown value={q.answer} size={13} /></Box>)}
                  </Box>
                ) : (
                  <Box sx={{ minWidth: 0, fontSize: 13, display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <Shown value={it.question.question} size={14} />
                    {it.question.questionBody && <Shown value={it.question.questionBody} size={14} />}
                    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', color: '#1E7D4F' }}>
                      Answer: {answerOf(it.question).map((a, k) => <Shown key={k} value={a} size={13} />)}
                    </Box>
                    {it.variables && (
                      <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap', font: "500 12.5px 'JetBrains Mono', monospace", color: '#6A1B9A' }}>
                        Variables: {it.variables.map((v) => <span key={v.name}>{`{{${v.name}}}`} {v.min}–{v.max}</span>)}
                      </Box>
                    )}
                    {it.variables && (() => {
                      try {
                        const [s] = samplesOf(it.question as never, it.variables.map((v) => ({ ...v, formula: v.formula ?? null })) as never, 1, i + 1);
                        return s && <Box sx={{ color: X.muted, display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>Example: <Shown value={s.questionBody ?? s.question} size={13} /> → <Shown value={s.answer} size={13} /></Box>;
                      } catch {
                        return null;
                      }
                    })()}
                    {!!it.problems.length && <Box sx={{ color: '#B3261E', fontSize: 12 }}>To fix before it can be saved: {it.problems.join('; ')}</Box>}
                  </Box>
                )}
              </Box>
            ))}
            {preview.skipped.map((sk, i) => (
              <Box key={`s${i}`} sx={{ fontSize: 12.5, color: X.warnText, bgcolor: X.warnBg, border: `1px solid ${X.warnLine}`, borderRadius: '8px', p: '6px 10px' }}>
                {sk.line ? `Line ${sk.line}: ` : ''}“{sk.text}” was not used: {sk.reason}
              </Box>
            ))}
            {mode === 'template' && preview.skipped.length > 0 && (
              <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                <Box component="button" type="button" disabled={busy} onClick={readSkippedAsRegular}
                  sx={{ height: 30, px: 1.25, border: `1px solid ${X.blueLine}`, borderRadius: '7px', bgcolor: '#fff', color: X.blue, fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
                  Make {preview.skipped.length === 1 ? 'it' : 'them'} Regular
                </Box>
                <Box component="button" type="button" disabled={busy} onClick={() => { setText(preview.skipped.map((x) => x.text).join('\n')); setPreview(null); }}
                  sx={{ height: 30, px: 1.25, border: 0, borderRadius: '7px', bgcolor: 'transparent', color: X.text, fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>
                  Edit and read again
                </Box>
              </Box>
            )}
          </Box>
        )}
      </Box>

      <Box sx={{ p: '14px 24px', borderTop: `1px solid ${X.line}`, display: 'flex', alignItems: 'center', gap: 1.25, flexWrap: 'wrap' }}>
        <Box component="span" sx={{ color: X.muted, fontSize: 13 }}>Selected: <Box component="strong" sx={{ color: X.text }}>{type.name}</Box></Box>
        {error && <Box component="span" role="alert" sx={{ color: '#B3261E', fontSize: 13 }}>{error}</Box>}
        <Box sx={{ flex: 1 }} />
        <Box component="button" type="button" onClick={close} disabled={busy}
          sx={{ height: 38, px: 2, border: 0, bgcolor: 'transparent', color: X.text, fontWeight: 600, fontSize: 14, cursor: 'pointer', borderRadius: '8px' }}>Cancel</Box>
        {preview ? (
          <>
            <Box component="button" type="button" onClick={() => setPreview(null)} disabled={busy}
              sx={{ ...BTN, bgcolor: '#fff', color: X.blue, border: `1px solid ${X.blueLine}` }}>Back</Box>
            <Box component="button" type="button" onClick={saveAll} disabled={busy || name.trim().length < 2 || !kept.length}
              sx={{ ...BTN, bgcolor: X.blue, color: '#fff' }}>
              {busy && <CircularProgress size={14} sx={{ color: '#fff' }} />}
              {!kept.length ? 'Nothing selected' : `Create ${kept.length} ${mode === 'template' ? 'Template' : 'Regular'} exercise${kept.length === 1 ? '' : 's'}`}
            </Box>
          </>
        ) : (
          <>
            <Box component="button" type="button" onClick={() => (pasting ? read('regular') : create('regular'))} disabled={busy || name.trim().length < 2}
              title="Shown to students exactly as saved"
              sx={{ ...BTN, bgcolor: '#fff', color: X.blue, border: `1.5px solid ${X.blue}` }}>
              {busy && modeChoice !== 'template' && <CircularProgress size={14} />}Regular type
            </Box>
            <Box component="button" type="button" onClick={() => (pasting ? read('template') : !tplOpen ? setTplOpen(true) : create('template'))}
              disabled={busy || name.trim().length < 2 || !templateOk || (tplOpen && !pasting && !tplVars.length)}
              title={templateNote ?? 'Opens the template editor: write {{a}}, {{b}}... and set each variable\'s min and max'}
              sx={{ ...BTN, bgcolor: '#6A1B9A', color: '#fff' }}>
              {busy && modeChoice === 'template' && <CircularProgress size={14} sx={{ color: '#fff' }} />}{busy && pasting && modeChoice === 'template' ? 'Generating…' : tplOpen && !pasting ? 'Create Template exercise' : 'Generate template'}
            </Box>
          </>
        )}
      </Box>
    </Dialog>
  );
}

const varCell = { height: 30, border: '1px solid #C5CAD3', borderRadius: 6, padding: '0 8px', font: '400 13px Inter, sans-serif', width: '100%', boxSizing: 'border-box' as const };
const BTN = { height: 38, px: 2.25, border: 0, borderRadius: '8px', fontWeight: 600, fontSize: 14, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 1, '&:disabled': { opacity: 0.6, cursor: 'default' } };

function Badge({ children, tone }: { children: string; tone?: 't' }) {
  return (
    <Box component="span" sx={{ fontSize: 11, fontWeight: 600, px: '7px', py: '1px', borderRadius: 999, ...(tone ? { bgcolor: '#F3E5F5', color: '#6A1B9A' } : { bgcolor: '#F0F2F5', color: '#424242' }) }}>{children}</Box>
  );
}

/** The distinct first suggestions of the pasted lines, most lines first (at most 3). */
function suggestionsOf(a: PasteAnalysis): Array<{ type: number; mode: ImportMode; reason: string; lines: number }> {
  const by = new Map<string, { type: number; mode: ImportMode; reason: string; lines: number }>();
  for (const l of a.lines) {
    const s = l.suggestions[0];
    if (!s) continue;
    const k = `${s.type}:${s.mode}`;
    const cur = by.get(k) ?? { ...s, lines: 0 };
    cur.lines += 1;
    by.set(k, cur);
  }
  return [...by.values()].sort((x, y) => y.lines - x.lines).slice(0, 3);
}
