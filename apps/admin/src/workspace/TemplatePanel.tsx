import { Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  canBeTemplate, checkExercise, ExerciseMode, ExerciseTexts, fixedValues, ModeCheck, modeOf, proposeTemplate, REGULAR_ONLY_REASON, samplesOf, usedVariables,
} from '../../../api/src/generate-question/exercise-mode';
import { compile, placeholdersIn } from '../../../api/src/generate-question/template';
import { DVar, Draft, newKey, textsOf, variablesOf, withTexts } from './exerciseModel';
import { Segmented, Shown, X } from './exerciseUi';
import { Question } from './types';

/** The Regular / Template checks of a draft: the same rules the API applies when it saves (exercise-mode.ts). */
export function modeCheckOf(d: Draft): ModeCheck {
  return checkExercise(textsOf(d), d.mode, d.mode === 'template' ? variablesOf(d) : d.variables.map((v) => ({ name: v.name.trim() })));
}

/** The draft as the phone shows it: a Template is previewed with its first sample, a Regular exercise as saved. */
export function previewOf(d: Draft, seed: number): Draft {
  if (d.mode !== 'template') return d;
  const [s] = samplesOf(textsOf(d), variablesOf(d), 1, seed);
  return s ? withTexts(d, s) : d;
}

const cell = { height: 32, border: `1px solid ${X.field}`, borderRadius: 6, padding: '0 8px', font: '400 13px Inter, sans-serif', color: X.text, width: '100%', boxSizing: 'border-box' as const };
const mono = { ...cell, font: "400 13px 'JetBrains Mono', ui-monospace, monospace" };
const small = { height: 30, px: 1.25, border: `1px solid ${X.blueLine}`, borderRadius: '7px', bgcolor: '#fff', color: X.blue, fontWeight: 600, fontSize: 13, cursor: 'pointer', '&:disabled': { color: '#9AA1AD', cursor: 'default' } };

/**
 * Regular or Template, in the editor (design board "Editor"). Regular: served exactly as saved, no {{placeholders}}.
 * Template: variables, placeholders to copy into the fields, the checks the save will apply and 3 sample questions,
 * rendered with KaTeX like the fields. Switching shows the conversion dialogs (boards "ToRegular" and "ToTemplate").
 * LaTeX is never rewritten here: numbers in double braces (\frac{{1}}{{2}}) stay LaTeX grouping.
 */
export function TemplatePanel({ d, set, readOnly, seed, onSeed, hideSwitch, request }: {
  d: Draft; set: (d: Draft) => void; readOnly: boolean; seed: number; onSeed: () => void;
  /** The editor's "Generate question" tick switches instead of the Regular / Template control; a Regular exercise then shows no panel. */
  hideSwitch?: boolean;
  /** A switch asked from outside (the Generate question tick): applied once per new `n`. */
  request?: { mode: ExerciseMode; n: number } | null;
}) {
  const [dialog, setDialog] = useState<null | 'toRegular' | 'toTemplate'>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const allowed = canBeTemplate(d.questionType);
  const texts = useMemo(() => textsOf(d), [d]);
  const vars = useMemo(() => variablesOf(d), [d]);
  const check = useMemo(() => modeCheckOf(d), [d]);
  const used = useMemo(() => usedVariables(texts, vars), [texts, vars]);
  const samples = useMemo(() => (d.mode === 'template' && !check.problems.length ? samplesOf(texts, vars, 3, seed) : []), [d.mode, check, texts, vars, seed]);
  const randomNames = useMemo(() => {
    try {
      return new Set(compile({ ...texts, variables: vars }, false).random.map((v) => v.name));
    } catch {
      return new Set<string>();
    }
  }, [texts, vars]);

  const switchTo = (m: ExerciseMode) => {
    if (m === d.mode) return;
    if (m === 'regular') {
      // Nothing to fill: no placeholder of a variable left in any field.
      const fields = [texts.question, texts.questionBody, texts.hint, texts.solution, ...texts.groups.flatMap((g) => g.options.map((o) => o.option))];
      const has = fields.some((f) => placeholdersIn(f).some((p) => !p.latexArgument || p.names.some((n) => vars.some((v) => v.name === n))));
      return has && vars.length ? setDialog('toRegular') : set({ ...d, mode: 'regular' });
    }
    return d.variables.length ? set({ ...d, mode: 'template', deleteVariables: false }) : setDialog('toTemplate');
  };
  const handled = useRef(request?.n ?? 0);
  useEffect(() => {
    if (!request || request.n === handled.current) return;
    handled.current = request.n;
    if (allowed || request.mode === 'regular') switchTo(request.mode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.n]);
  const setVar = (key: string, patch: Partial<DVar>) => set({ ...d, variables: d.variables.map((v) => (v.key === key ? { ...v, ...patch } : v)) });
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => undefined);
    setCopied(text);
    setTimeout(() => setCopied((c) => (c === text ? null : c)), 1500);
  };
  const usesOf = (name: string) =>
    [texts.question, texts.questionBody, texts.hint, texts.solution, ...texts.groups.flatMap((g) => g.options.map((o) => o.option))]
      .reduce((n, f) => n + placeholdersIn(f).filter((p) => p.names.includes(name)).length, 0);

  // Variables follow the question (editor): every {{name}} written in a field gets a variable (min 1, max 10) to set up,
  // and one added that way goes again when its {{name}} is gone and it was left as added.
  const auto = useRef(new Set<string>());
  const wanted = useMemo(() => {
    const fields = [texts.question, texts.questionBody, texts.hint, texts.solution, ...texts.groups.flatMap((g) => g.options.map((o) => o.option))];
    return [...new Set(fields.flatMap((f) => placeholdersIn(f).filter((p) => !p.latexArgument || /[A-Za-z_]/.test(p.inner)).flatMap((p) => p.names)))];
  }, [texts]);
  useEffect(() => {
    if (readOnly || d.mode !== 'template') return;
    const have = new Set(d.variables.map((v) => v.name.trim()));
    const missing = wanted.filter((n) => !have.has(n));
    const stale = d.variables.filter((v) => auto.current.has(v.key) && !wanted.includes(v.name.trim()) && v.min === '1' && v.max === '10' && !v.formula.trim());
    if (!missing.length && !stale.length) return;
    const added = missing.map((name) => ({ key: newKey(), name, min: '1', max: '10', formula: '' }));
    added.forEach((v) => auto.current.add(v.key));
    set({ ...d, variables: [...d.variables.filter((v) => !stale.includes(v)), ...added] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, readOnly, d.mode, d.variables]);

  if (hideSwitch && d.mode !== 'template') {
    return (
      <>
        {dialog === 'toRegular' && (
          <ToRegularDialog d={d} randomNames={randomNames} first={samplesOf(texts, vars, 1, seed)[0]?.values ?? {}}
            onCancel={() => setDialog(null)} onApply={(next) => { setDialog(null); set(next); }} />
        )}
        {dialog === 'toTemplate' && (
          <ToTemplateDialog d={d} onCancel={() => setDialog(null)} onApply={(next) => { setDialog(null); set(next); }} />
        )}
      </>
    );
  }

  return (
    <Box component="section" aria-label="Regular or Template" sx={{ border: `1px solid ${d.mode === 'template' ? X.blueLine : X.line}`, bgcolor: d.mode === 'template' ? '#F7FAFF' : X.soft, borderRadius: '10px', p: '12px 14px', display: 'flex', flexDirection: 'column', gap: 1.25 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box sx={{ fontWeight: 600 }}>{hideSwitch ? 'Generate template' : 'Question type'}</Box>
        {!hideSwitch && <Box sx={{ width: 260 }}>
          <Segmented label="Regular or Template" value={d.mode} maxWidth={260}
            options={[['regular', 'Regular', readOnly], ['template', 'Template', readOnly || !allowed]]} onChange={switchTo} />
        </Box>}
        <Box component="span" sx={{ fontSize: 12.5, color: X.muted, flex: '1 1 260px' }}>
          {!allowed ? REGULAR_ONLY_REASON
            : d.mode === 'regular' ? 'Students see exactly what is saved, in every lesson, challenge and AHA.'
              : hideSwitch ? 'Made from the question: write {{a}}, {{b}}... where a value goes and each one appears here to set its min and max. LaTeX like \\frac{{a}}{{b}} works.'
                : 'New values from the variables every time a student gets it. Write {{a}} where a value goes; LaTeX like \\frac{{a}}{{b}} works.'}
        </Box>
      </Box>

      {d.mode === 'template' && (
        <>
          <Box role="table" aria-label="Variables" sx={{ display: 'grid', gridTemplateColumns: '110px 80px 80px minmax(140px, 1fr) 96px 30px', gap: '6px 8px', alignItems: 'center', fontSize: 12 }}>
            {['Name', 'Min', 'Max', 'Formula (optional)', 'Placeholder', ''].map((h) => <Box key={h} role="columnheader" sx={{ color: X.muted, fontWeight: 600 }}>{h}</Box>)}
            {d.variables.map((v, i) => {
              const name = v.name.trim();
              const n = name ? usesOf(name) : 0;
              return (
                <Box role="row" key={v.key} sx={{ display: 'contents' }}>
                  <input aria-label={`Variable ${i + 1} name`} style={mono} value={v.name} disabled={readOnly} onChange={(e) => setVar(v.key, { name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') })} />
                  <input aria-label={`${name || `Variable ${i + 1}`} min`} style={cell} inputMode="decimal" value={v.min} disabled={readOnly} onChange={(e) => setVar(v.key, { min: e.target.value })} />
                  <input aria-label={`${name || `Variable ${i + 1}`} max`} style={cell} inputMode="decimal" value={v.max} disabled={readOnly} onChange={(e) => setVar(v.key, { max: e.target.value })} />
                  <input aria-label={`${name || `Variable ${i + 1}`} formula`} style={mono} value={v.formula} placeholder="e.g. a + b" disabled={readOnly} onChange={(e) => setVar(v.key, { formula: e.target.value })} />
                  <Box component="button" type="button" disabled={!name} onClick={() => copy(`{{${name}}}`)} title={name ? `Copy {{${name}}} to paste into a field` : undefined}
                    sx={{ height: 28, border: `1px dashed ${used.has(name) ? X.blueLine : X.redLine}`, borderRadius: '6px', bgcolor: '#fff', cursor: 'pointer', font: "500 12px 'JetBrains Mono', monospace", color: used.has(name) ? X.blueDark : X.red }}>
                    {copied === `{{${name}}}` ? 'Copied' : name ? `{{${name}}} ×${n}` : '—'}
                  </Box>
                  <Box component="button" type="button" aria-label={`Remove ${name || `variable ${i + 1}`}`} disabled={readOnly}
                    onClick={() => set({ ...d, variables: d.variables.filter((x) => x.key !== v.key) })}
                    sx={{ width: 28, height: 28, border: 0, bgcolor: 'transparent', color: X.muted, cursor: 'pointer', borderRadius: '6px', '&:hover': { color: X.red } }}>✕</Box>
                </Box>
              );
            })}
          </Box>
          {!readOnly && (
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>
              <Box component="button" type="button" sx={small} onClick={() => {
                const taken = new Set(d.variables.map((v) => v.name));
                const name = 'abcdefghijkmnpqrstuvwxyz'.split('').find((c) => !taken.has(c)) ?? `v${d.variables.length + 1}`;
                set({ ...d, variables: [...d.variables, { key: newKey(), name, min: '1', max: '10', formula: '' }] });
              }}>+ Add variable</Box>
              <Box component="span" sx={{ fontSize: 12, color: X.muted }}>Min and max for a random value; a formula (a + b) computes it, and min/max then limit which values are used.</Box>
            </Box>
          )}

          {(check.problems.length > 0 || check.warnings.length > 0) && (
            <Box role="status" aria-label="Template checks" sx={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: 13 }}>
              {check.problems.map((p, i) => <Box key={`p${i}`} sx={{ display: 'flex', gap: 1 }}><Box component="span" sx={{ color: X.red, fontWeight: 700 }}>✕</Box>{p}</Box>)}
              {check.warnings.map((w, i) => <Box key={`w${i}`} sx={{ display: 'flex', gap: 1, color: X.warnText }}><Box component="span" sx={{ fontWeight: 700 }}>!</Box>{w}</Box>)}
            </Box>
          )}

          {samples.length > 0 && (
            <Box aria-label="Sample questions" sx={{ display: 'flex', flexDirection: 'column', gap: 0.75 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box sx={{ fontWeight: 600, fontSize: 13 }}>Students could get</Box>
                <Box component="span" sx={{ fontSize: 12, color: X.muted }}>{check.possible != null && (check.possible >= 50 ? '50+ different questions' : `${check.possible} different questions`)}</Box>
                <Box sx={{ flex: 1 }} />
                <Box component="button" type="button" sx={small} onClick={onSeed}>New samples</Box>
              </Box>
              {samples.map((s, i) => (
                <Box key={i} sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 1.5, alignItems: 'center', bgcolor: '#fff', border: `1px solid ${X.line}`, borderRadius: '8px', p: '8px 10px' }}>
                  <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <Shown value={s.question} size={14} />
                    {s.questionBody && <Shown value={s.questionBody} size={14} />}
                    <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', color: '#1E7D4F', fontSize: 13 }}>Answer: <Shown value={s.answer} size={13} /></Box>
                  </Box>
                  <Box sx={{ font: "400 11.5px 'JetBrains Mono', monospace", color: X.muted, textAlign: 'right' }}>
                    {Object.entries(s.values).map(([k, v]) => `${k}=${v}`).join('  ')}
                  </Box>
                </Box>
              ))}
            </Box>
          )}
        </>
      )}

      {dialog === 'toRegular' && (
        <ToRegularDialog d={d} randomNames={randomNames} first={samplesOf(texts, vars, 1, seed)[0]?.values ?? {}}
          onCancel={() => setDialog(null)} onApply={(next) => { setDialog(null); set(next); }} />
      )}
      {dialog === 'toTemplate' && (
        <ToTemplateDialog d={d} onCancel={() => setDialog(null)} onApply={(next) => { setDialog(null); set(next); }} />
      )}
    </Box>
  );
}

/** Template -> Regular: pick the values once; every field gets them (formulas computed, LaTeX kept valid). */
function ToRegularDialog({ d, randomNames, first, onCancel, onApply }: {
  d: Draft; randomNames: Set<string>; first: Record<string, number>; onCancel: () => void; onApply: (d: Draft) => void;
}) {
  const vars = variablesOf(d);
  const [picked, setPicked] = useState<Record<string, string>>(() => Object.fromEntries([...randomNames].map((n) => [n, first[n] == null ? '' : String(first[n])])));
  const [drop, setDrop] = useState(false);
  const r = fixedValues(textsOf(d), vars, Object.fromEntries(Object.entries(picked).map(([k, v]) => [k, v.trim() === '' ? NaN : Number(v)])));
  return (
    <Dialog open onClose={onCancel} aria-labelledby="to-regular-title" maxWidth="sm" fullWidth>
      <DialogTitle id="to-regular-title">Make it Regular</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography variant="body2">A Regular exercise is shown exactly as saved. Choose the values once: every {'{{placeholder}}'} is replaced in the question, answers, hint and solution.</Typography>
        <Box sx={{ display: 'flex', gap: 1.5, flexWrap: 'wrap' }}>
          {[...randomNames].map((n) => {
            const v = vars.find((x) => x.name === n);
            return (
              <Box key={n} component="label" sx={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: 12, fontWeight: 600 }}>
                {n} <Box component="span" sx={{ fontWeight: 400, color: X.muted }}>{v?.min ?? '…'} to {v?.max ?? '…'}</Box>
                <input aria-label={`Value of ${n}`} inputMode="decimal" value={picked[n] ?? ''} onChange={(e) => setPicked({ ...picked, [n]: e.target.value })} style={{ ...cell, width: 90 }} />
              </Box>
            );
          })}
        </Box>
        {r ? (
          <Box sx={{ border: `1px solid ${X.okLine}`, bgcolor: X.okBg, borderRadius: '8px', p: '8px 10px', display: 'flex', flexDirection: 'column', gap: '4px', fontSize: 13 }}>
            <Box sx={{ color: X.muted, fontSize: 12 }}>{Object.entries(r.values).map(([k, v]) => `${k} = ${v}`).join(', ')}</Box>
            <Shown value={r.texts.question} size={14} />
            {r.texts.questionBody && <Shown value={r.texts.questionBody} size={14} />}
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }}>Answers: {r.texts.groups.flatMap((g) => g.options).map((o, i) => <Shown key={i} value={o.option} size={13} />)}</Box>
          </Box>
        ) : (
          <Box role="alert" sx={{ color: X.red, fontSize: 13 }}>These values are outside a variable's range or condition. Choose others.</Box>
        )}
        <Box component="label" sx={{ display: 'flex', gap: 1, alignItems: 'center', fontSize: 13 }}>
          <input type="checkbox" checked={drop} onChange={(e) => setDrop(e.target.checked)} style={{ accentColor: X.blue }} />
          Delete the variables too (otherwise they are kept, so you can switch back to Template)
        </Box>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} color="inherit">Keep Template</Button>
        <Button variant="contained" disabled={!r} onClick={() => r && onApply({ ...withTexts(d, r.texts), mode: 'regular', deleteVariables: drop, variables: drop ? [] : d.variables })}>Use these values</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Regular -> Template: a proposal read from the arithmetic, or empty variables to add by hand. Nothing changes until applied. */
function ToTemplateDialog({ d, onCancel, onApply }: { d: Draft; onCancel: () => void; onApply: (d: Draft) => void }) {
  const p = useMemo(() => proposeTemplate(textsOf(d)), [d]);
  const empty = () => onApply({ ...d, mode: 'template', deleteVariables: false });
  return (
    <Dialog open onClose={onCancel} aria-labelledby="to-template-title" maxWidth="sm" fullWidth>
      <DialogTitle id="to-template-title">Make it a Template</DialogTitle>
      <DialogContent sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        {'template' in p ? (
          <>
            <Typography variant="body2">The numbers of this exercise can become variables. Check the proposal; you can change the ranges after.</Typography>
            <Box sx={{ font: "500 13px 'JetBrains Mono', monospace", bgcolor: X.soft, borderRadius: '8px', p: '8px 10px' }}>{p.pattern}</Box>
            <Box sx={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: '2px' }}>
              {p.template.variables.map((v) => <Box key={v.name}><b>{v.name}</b>: {v.formula ? `= ${v.formula}` : `${v.min} to ${v.max}`}</Box>)}
            </Box>
            <Box sx={{ fontSize: 12, color: X.muted }}>Question becomes: <Shown value={p.template.questionBody ?? p.template.question} size={13} /></Box>
          </>
        ) : (
          <Typography variant="body2">{p.reason} Add variables, then write {'{{name}}'} in the fields where each value goes.</Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} color="inherit">Keep Regular</Button>
        {'template' in p && <Button onClick={empty} color="inherit">Add variables myself</Button>}
        <Button variant="contained" onClick={() => ('template' in p
          ? onApply({
            ...withTexts(d, p.template), mode: 'template', deleteVariables: false,
            variables: p.template.variables.map((v) => ({ key: newKey(), name: v.name, min: v.min == null ? '' : String(v.min), max: v.max == null ? '' : String(v.max), formula: v.formula ?? '' })),
          })
          : empty())}>
          {'template' in p ? 'Use this template' : 'Add variables'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The list tag of a question: "Template", "Template needs fixing" (it can't make a question: students won't get it),
 * or "Needs fixed values" (Regular with {{placeholders}} left: left out of lessons until fixed or made a Template).
 */
export function modeTagOf(q: Question): null | { label: string; problem: boolean; title?: string } {
  const texts: ExerciseTexts = {
    questionType: q.questionType, question: q.question ?? '', questionBody: q.questionBody, hint: q.hint ?? '', solution: q.solution ?? '',
    groups: Object.values(q.options.reduce<Record<number, ExerciseTexts['groups'][number]>>((acc, o) => {
      (acc[o.groupId] ??= { options: [] }).options.push({ option: o.option ?? '', isCorrect: !!o.isCorrect, sequenceNumber: o.sequenceNumber });
      return acc;
    }, {})),
  };
  const vars = (q.variables ?? []).map((v) => ({ name: v.name, min: v.min, max: v.max, formula: v.formula }));
  const mode = modeOf(q.questionbankType);
  // Quick: the tag only needs to know whether the Template can make a question (the editor shows the full check).
  const c = checkExercise(texts, mode, mode === 'template' ? vars : vars.map((v) => ({ name: v.name })), { quick: true });
  if (mode === 'template') return c.problems.length ? { label: 'Template needs fixing', problem: true, title: c.problems.join('\n') } : { label: 'Template', problem: false };
  return c.problems.length ? { label: 'Needs fixed values', problem: true, title: c.problems.join('\n') } : null;
}
