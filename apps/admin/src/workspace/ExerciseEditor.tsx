import { Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography } from '@mui/material';
import { ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { useNotify } from 'react-admin';
import { apiFetch, ApiError } from '../api';
import { AnswersEditor } from './AnswersEditor';
import { ExercisePhone, PhoneContent } from './ExercisePhone';
import {
  blankCount, bodyOf, DGroup, Draft, draftOf, flagLock, Flags, flagsOf, group, opt, problemsOf, sameDraft, TYPES, typeOf, withFlag,
} from './exerciseModel';
import { ChipTone, ContentField, FormRow, LangCode, Segmented, Shown, StatusChip, X } from './exerciseUi';
import { shortCode } from './MicroLessonWorkspace';
import {
  deleteExercise, indexTranslations, ItemType, Language, QUESTION_FIELDS, saveExercise, saveTranslation, Status, statusOf, summarize,
  translateLesson, Workspace,
} from './types';

type Props = {
  ws: Workspace; exerciseId: number; language: Language | null; original: Language | null; isOriginal: boolean; canEdit: boolean;
  onSaved: () => Promise<void> | void; onClose: () => void; onLanguage: (id: number) => void;
  /** Type picked in "Add exercise" for an exercise that has no question yet. */
  initialType?: number;
};

/**
 * The screen that opens when an exercise is clicked on the micro lesson page: on the left the phone
 * preview with the language pills above it (RO, HU, DE, GB...), on the right "Edit exercise N" with
 * its type, Delete and Close, the Name, the "Use as" ticks (Exercise, Challenge, AHA, Generate question)
 * and the content fields of its type, with the checks it must pass before saving.
 */
export function ExerciseEditor(props: Props) {
  const { ws, language, original, isOriginal } = props;
  const exercise = ws.exercises.find((e) => e.id === props.exerciseId);
  const index = ws.exercises.findIndex((e) => e.id === props.exerciseId);
  const [qIdx, setQIdx] = useState(0);
  if (!exercise) return null;
  const question = exercise.questions[Math.min(qIdx, Math.max(0, exercise.questions.length - 1))];

  const shell: Shell = (head, body, phone) => (
    <Box component="section" aria-label={`Exercise ${index + 1}`} sx={{ bgcolor: '#fff', borderTop: `1px solid ${X.blueLine}`, borderBottom: `1px solid ${X.line}`, ...EDITOR_SX }}>
      {exercise.questions.length > 1 && (
        <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', px: 3, pt: 2, flexWrap: 'wrap', fontSize: 13 }}>
          <Box component="span" sx={{ color: X.muted }}>This exercise has {exercise.questions.length} questions:</Box>
          {exercise.questions.map((q, i) => (
            <Box key={q.id} component="button" type="button" onClick={() => setQIdx(i)} aria-pressed={i === qIdx}
              sx={{ border: `1px solid ${i === qIdx ? X.blue : X.field}`, bgcolor: i === qIdx ? X.blueSoft : '#fff', color: i === qIdx ? X.blueDark : X.text, borderRadius: '8px', px: 1.25, height: 28, cursor: 'pointer', fontWeight: i === qIdx ? 600 : 400 }}>
              Question {i + 1} · {typeOf(q.questionType).name}
            </Box>
          ))}
        </Box>
      )}
      <Box sx={{ p: '22px 24px 26px', display: 'flex', flexWrap: 'wrap', gap: '36px', alignItems: 'flex-start' }}>
        {phone}
        <Box sx={{ flex: '1 1 440px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2.25 }}>
          {head}
          {body}
        </Box>
      </Box>
    </Box>
  );

  return isOriginal || !language ? (
    <OriginalEditor key={`${exercise.id}:${question?.id ?? 'new'}`} {...props} exercise={exercise} question={question} index={index} shell={shell} />
  ) : (
    <TranslationEditor key={`${exercise.id}:${language.id}:${question?.id ?? 'none'}`} {...props} exercise={exercise} question={question} index={index} shell={shell} />
  );
}

type Shell = (head: ReactNode, body: ReactNode, phone: ReactNode) => JSX.Element;
type Inner = Props & {
  exercise: Workspace['exercises'][number]; question: Workspace['exercises'][number]['questions'][number] | undefined; index: number;
  shell: Shell;
};

/** Field labels and section titles of the editor in the design's small caps ("NAME", "OPTIONS · SELECT THE CORRECT ONE"). */
const caps = { textTransform: 'uppercase', letterSpacing: '0.06em', fontSize: 13, fontWeight: 700, color: X.muted } as const;
const EDITOR_SX = { '& .xf-label': caps, '& .xf-note': { ...caps, ml: '-4px', '&::before': { content: '"· "' } } };

/* ------------------------------------------------------------------ header: title, Name, Use as */

const USE_AS: Array<[keyof Flags | 'generate', string, string]> = [
  ['isExercise', 'Exercise', 'Students get it in the lesson.'],
  ['isChallenge', 'Challenge', 'The app can pick it for challenges.'],
  ['isAha', 'AHA', 'An AHA moment: neither an exercise nor a challenge.'],
  ['generate', 'Generate question', 'New numbers each time: the question\'s variables in double braces ({{a}}) get new values for every student.'],
];

function Header(props: {
  title: ReactNode; nameLabel: string; name: string; onName?: (v: string) => void; nameNote?: ReactNode; questionType: number | null;
  flags: Flags; onFlags?: (v: Flags) => void; generate: boolean; onGenerate?: (v: boolean) => void; badge?: ReactNode; onDelete?: () => void; onClose: () => void;
}) {
  const t = props.questionType == null ? null : typeOf(props.questionType);
  return (
    <>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, flexWrap: 'wrap' }}>
        <Typography component="h3" sx={{ m: 0, fontSize: 24, fontWeight: 700, color: X.text, mr: 0.5 }}>{props.title}</Typography>
        {props.badge}
        <Box sx={{ flex: 1 }} />
        {t && <Box component="span" sx={{ px: 1.75, py: '6px', borderRadius: 999, bgcolor: '#F0F1F3', color: '#3C4250', fontWeight: 600, fontSize: 14, whiteSpace: 'nowrap' }}>{t.name}</Box>}
        {props.onDelete && (
          <Box component="button" type="button" onClick={props.onDelete}
            sx={{ height: 34, px: 1.75, border: '1px solid #F0C2BE', borderRadius: '8px', bgcolor: '#fff', color: '#B3261E', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>Delete</Box>
        )}
        <Box component="button" type="button" onClick={props.onClose}
          sx={{ height: 34, px: 2, border: 0, borderRadius: '8px', bgcolor: X.blue, color: '#fff', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}>Close</Box>
      </Box>
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box component="label" htmlFor="ex-name" className="xf-label">{props.nameLabel}</Box>
        <input id="ex-name" type="text" value={props.name} readOnly={!props.onName} onChange={(e) => props.onName?.(e.target.value)}
          style={{ height: 48, border: `1px solid ${X.field}`, borderRadius: 10, padding: '0 16px', font: '500 17px Inter, sans-serif', color: X.text, background: props.onName ? '#fff' : X.soft }} />
        {props.nameNote}
      </Box>
      <Box role="group" aria-labelledby="ex-use-as" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
        <Box id="ex-use-as" component="span" className="xf-label">Use as</Box>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          {USE_AS.map(([key, label, help]) => {
            const isGen = key === 'generate';
            const on = isGen ? props.generate : props.flags[key];
            const lock = isGen ? null : flagLock(props.flags, key);
            const disabled = isGen ? !props.onGenerate : !props.onFlags || !!lock;
            return (
              <Box key={key} component="label" title={lock ?? help}
                sx={{
                  display: 'flex', alignItems: 'center', gap: 1, height: 44, px: 1.5, borderRadius: '10px', fontSize: 15, whiteSpace: 'nowrap',
                  border: `1.5px solid ${on ? X.blue : X.line}`, bgcolor: on ? X.blueSoft : '#fff', color: disabled && !on ? X.muted : X.text,
                  cursor: disabled ? 'default' : 'pointer',
                }}>
                <input type="checkbox" checked={on} disabled={disabled}
                  onChange={(e) => (isGen ? props.onGenerate?.(e.target.checked) : props.onFlags?.(withFlag(props.flags, key, e.target.checked)))}
                  style={{ width: 18, height: 18, margin: 0, accentColor: X.blue }} />
                {label}
              </Box>
            );
          })}
        </Box>
      </Box>
    </>
  );
}

function exerciseFilter(e: Workspace['exercises'][number]) {
  const q = new Set(e.questions.map((x) => x.id));
  const o = new Set(e.questions.flatMap((x) => x.options.map((y) => y.id)));
  return (t: ItemType, id: number) => (t === 'exercise' && id === e.id) || (t === 'question' && q.has(id)) || (t === 'option' && o.has(id));
}

/** The language pills above the phone (original first), with the picked language's state and "Translate missing with AI". */
function LangPills(props: Props) {
  const { ws, language, original } = props;
  const notify = useNotify();
  const [busy, setBusy] = useState(false);
  const exercise = ws.exercises.find((e) => e.id === props.exerciseId)!;
  const others = ws.languages.filter((l) => l.id !== original?.id);
  const list = [...(original ? [original] : []), ...others];
  if (!list.length) return null;
  const current = list.find((l) => l.id === (language?.id ?? original?.id)) ?? list[0];
  const isOriginal = current.id === original?.id;
  const stateOf = (l: Language) => (l.id === original?.id ? 'Original' : statusOf(summarize(ws, l.id, exerciseFilter(exercise))).label);
  const warn = (label: string) => /missing|Not translated|Outdated/.test(label);

  const translateMissing = async () => {
    setBusy(true);
    try {
      const only: string[] = [`exercise:${exercise.id}:name`];
      for (const q of exercise.questions) {
        for (const { field } of QUESTION_FIELDS) if (q[field]?.trim()) only.push(`question:${q.id}:${field}`);
        for (const o of q.options) only.push(`option:${o.id}:option`);
      }
      const [r] = await translateLesson(ws.lesson.id, { languageIds: [current.id], include: { text: false, exercises: true }, replaceEdited: false, onlyMissing: true, only });
      if (r?.error) notify(r.error, { type: 'error' });
      else notify(`${r?.translated ?? 0} texts of this exercise translated into ${current.name}`, { type: 'info' });
      await props.onSaved();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(false);
    }
  };

  const state = stateOf(current);
  return (
    <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Box role="tablist" aria-label="Language" sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        {list.map((l) => {
          const on = l.id === current.id;
          const st = stateOf(l);
          return (
            <Box key={l.id} component="button" type="button" role="tab" aria-selected={on} title={`${l.name} · ${st}`} onClick={() => props.onLanguage(l.id)}
              sx={{
                position: 'relative', height: 38, minWidth: 56, px: 1.75, borderRadius: 999, cursor: 'pointer', font: '700 15px Inter, sans-serif',
                border: `1.5px solid ${on ? X.text : X.line}`, bgcolor: on ? X.text : '#fff', color: on ? '#fff' : X.text,
              }}>
              {shortCode(l)}
              {l.id !== original?.id && (
                <Box component="span" aria-hidden sx={{ position: 'absolute', top: 2, right: 4, width: 8, height: 8, borderRadius: '50%', border: '1.5px solid #fff', bgcolor: warn(st) ? '#E8710A' : '#1E7D4F' }} />
              )}
            </Box>
          );
        })}
      </Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap', fontSize: 12.5, color: X.muted, minHeight: 30 }}>
        <span>{current.name} · <Box component="span" sx={{ color: warn(state) ? '#A33B00' : isOriginal ? X.blueDark : X.muted, fontWeight: 600 }}>{isOriginal ? 'original' : state}</Box></span>
        {!isOriginal && props.canEdit && ws.aiConfigured && (
          <Box component="button" type="button" onClick={translateMissing} disabled={busy}
            sx={{ height: 28, px: 1.25, border: `1px solid ${X.blueLine}`, borderRadius: '8px', bgcolor: '#fff', color: X.blue, fontWeight: 600, fontSize: 12, cursor: 'pointer', display: 'flex', gap: 0.75, alignItems: 'center' }}>
            {busy && <CircularProgress size={12} />}Translate missing with AI
          </Box>
        )}
      </Box>
    </Box>
  );
}

/** The grey note under Use as: how the fields work. */
function InfoBox({ children }: { children: ReactNode }) {
  return <Box sx={{ bgcolor: '#F7F7F5', borderRadius: '10px', p: '12px 16px', fontSize: 14, lineHeight: 1.5, color: '#3C4250' }}>{children}</Box>;
}

/** Generate question: the exercise's saved variables and one sample of values, for the note and the phone preview. */
type Sample = { variables: string[]; values: Record<string, number | string>; problems: string[] };
function useSample(exerciseId: number, on: boolean, saved: boolean, version: unknown): Sample | null {
  const [sample, setSample] = useState<Sample | null>(null);
  useEffect(() => {
    if (!on || !saved) { setSample(null); return; }
    let live = true;
    Promise.all([
      apiFetch<{ data: { variables: string[]; problems: string[] } }>(`/workspace/exercises/${exerciseId}/template`),
      apiFetch<{ data: { questions: Array<{ values?: Record<string, number | string> }> } }>(`/workspace/exercises/${exerciseId}/questions?count=1&seed=1`).catch(() => null),
    ]).then(([t, q]) => {
      if (live) setSample({ variables: t.data.variables ?? [], problems: t.data.problems ?? [], values: q?.data.questions?.[0]?.values ?? {} });
    }).catch(() => live && setSample({ variables: [], problems: [], values: {} }));
    return () => { live = false; };
  }, [exerciseId, on, saved, version]);
  return sample;
}
const VAR = /\{\{\s*([A-Za-z_]\w*)\s*\}\}/g;
const withValues = (s: string, values: Record<string, number | string>) => s.replace(VAR, (m, k: string) => (k in values ? String(values[k]) : m));

function SaveBar({ note, children }: { note: ReactNode; children: ReactNode }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: '10px', pt: 1.5, borderTop: `1px solid ${X.line}`, flexWrap: 'wrap' }}>
      <Box component="span" sx={{ fontSize: 12, color: X.muted, flex: '1 1 240px' }}>{note}</Box>
      {children}
    </Box>
  );
}

const ghost = { height: 38, px: 2, border: 0, bgcolor: 'transparent', fontWeight: 600, fontSize: 14, color: X.text, borderRadius: '8px', cursor: 'pointer', '&:disabled': { color: '#9AA1AD', cursor: 'default' } };
const outline = { height: 38, px: 2, border: `1px solid ${X.blueLine}`, borderRadius: '8px', bgcolor: '#fff', color: X.blue, fontWeight: 600, fontSize: 14, cursor: 'pointer', '&:disabled': { color: '#9AA1AD', cursor: 'default' } };
const primary = { height: 38, px: 2.25, border: 0, borderRadius: '8px', bgcolor: X.blue, color: '#fff', fontWeight: 600, fontSize: 14, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 1, '&:disabled': { bgcolor: '#C9D6EE', cursor: 'not-allowed' } };

/* ------------------------------------------------------------------ original language */

function starter(questionType: number): DGroup[] {
  switch (typeOf(questionType).n) {
    case 1: return [group([opt('', false, 1), opt('', false, 2)]), group([opt('', false, 1), opt('', false, 2)])];
    case 2: return [group([opt('', true, 1), opt('', false, 2)])];
    case 3: return [group([opt('', true, 1), opt('', false, 2), opt('', false, 3)])];
    case 4: return [group([opt('', true, 1)])];
    case 5: return [group([opt('a', true, null), opt('b', true, null)])];
    case 6: return [group([opt('', false, 1), opt('', false, 2), opt('', false, 3), opt('', false, 4)])];
    case 7: return [group([opt('', true, 1), opt('', false, null)])];
    case 8: return [group([opt('', false, 1), opt('', true, 2), opt('', false, 3)]), group([opt('', true, 1), opt('', false, 2)])];
    case 10: return [group([opt('', false, 1), opt('', false, 2), opt('', false, 3), opt('', true, 4)])];
    case 11: return [group([opt('', false, 1), opt('', false, 2), opt('', true, 3)], 'triangle')];
    case 12: return [group([opt('', false, 1), opt('', false, 2)]), group([opt('', false, 1), opt('', true, 2)])];
    default: return [];
  }
}

function OriginalEditor(props: Inner) {
  const { exercise, question, original, canEdit } = props;
  const notify = useNotify();
  const initialType = question ? undefined : props.initialType;
  const base = useMemo(() => {
    const draft = draftOf(exercise, question);
    return initialType == null ? draft : { ...draft, questionType: initialType, groups: starter(initialType) };
  }, [exercise, question, initialType]);
  const [d, setD] = useState<Draft>(base);
  const [picked, setPicked] = useState<number | null>(question ? question.questionType : initialType ?? null);
  const [busy, setBusy] = useState<null | 'save' | 'delete'>(null);
  const [confirm, setConfirm] = useState<null | 'delete' | 'close'>(null);
  const [serverProblems, setServerProblems] = useState<string[]>([]);
  useEffect(() => setD(base), [base]);
  const readOnly = !canEdit;
  const dirty = !sameDraft(d, base);
  const problems = picked == null ? [] : problemsOf(d);
  const t = picked == null ? null : typeOf(d.questionType);
  const origName = original?.name ?? 'the original language';
  const origCode = original ? shortCode(original) : '';
  const set = (next: Draft) => { setD(next); setServerProblems([]); };
  const sample = useSample(exercise.id, d.generate, !!question, question);
  const sampleText = sample && Object.keys(sample.values).length ? Object.entries(sample.values).map(([k, x]) => `${k} = ${x}`).join(', ') : 'none';
  const noVariables = !question || (sample != null && sample.variables.length === 0);

  const save = async () => {
    setBusy('save');
    try {
      await saveExercise(exercise.id, bodyOf(d));
      notify('Exercise saved', { type: 'info' });
      await props.onSaved();
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { problems?: string[] } | null) : null;
      setServerProblems(body?.problems ?? [(e as Error).message]);
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy('delete');
    try {
      await deleteExercise(exercise.id);
      notify('Exercise deleted', { type: 'info' });
      props.onClose();
      await props.onSaved();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
      setBusy(null);
      setConfirm(null);
    }
  };

  const close = () => (dirty ? setConfirm('close') : props.onClose());

  const header = (
    <Header title={`Edit exercise ${props.index + 1}`} nameLabel="Name" name={d.name} onName={readOnly ? undefined : (v) => set({ ...d, name: v })} questionType={picked == null ? null : d.questionType}
      flags={{ isAha: d.isAha, isExercise: d.isExercise, isChallenge: d.isChallenge }} onFlags={readOnly ? undefined : (v) => set({ ...d, ...v })}
      generate={d.generate} onGenerate={readOnly ? undefined : (v) => set({ ...d, generate: v })}
      badge={dirty ? <StatusChip tone="New">Not saved</StatusChip> : undefined}
      onDelete={canEdit ? () => setConfirm('delete') : undefined} onClose={close} />
  );

  // No question yet: choose its type first (design board 2).
  if (picked == null) {
    return props.shell(header, (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
        <Typography sx={{ fontWeight: 600, fontSize: 18 }}>Pick the exercise type</Typography>
        <Typography sx={{ fontSize: 13, color: X.muted, mt: '-6px' }}>The type sets which answer fields the editor shows, and can't be changed later without clearing the answers.</Typography>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 1.25 }}>
          {TYPES.map((ty) => (
            <Box key={ty.n} component="button" type="button" disabled={!ty.legacy.length || readOnly}
              onClick={() => { const qt = ty.legacy[0]; setPicked(qt); set({ ...d, questionType: qt, groups: starter(qt) }); }}
              sx={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 1, textAlign: 'left', p: '14px 16px', borderRadius: '10px', border: `1px solid ${X.line}`, bgcolor: '#fff', cursor: 'pointer', font: 'inherit', color: X.text, '&:hover:not(:disabled)': { borderColor: X.blue, bgcolor: '#F5F9FF' }, '&:disabled': { opacity: 0.5, cursor: 'not-allowed' } }}>
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, fontWeight: 600 }}>
                <Box component="span" sx={{ width: 26, height: 26, borderRadius: '7px', bgcolor: X.blueSoft, color: X.blueDark, fontSize: 12, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{ty.n}</Box>
                {ty.name}
              </Box>
              <Box sx={{ fontSize: 12.5, color: X.muted }}>{ty.legacy.length ? ty.task : 'Not in the app yet'}</Box>
            </Box>
          ))}
        </Box>
      </Box>
    ), null);
  }

  const isBlank = t!.n === 7;
  const left = (
    <>
      <InfoBox>
        Fields are LaTeX. Text goes in {'\\text{...}'}. Paste into each field on its own; the LaTeX button turns maths in pasted text into LaTeX.
        {d.generate && (
          <> Variables in double braces (e.g. {'{{n}}'}) get new values each time; the preview uses sample values ({sampleText}).</>
        )}
      </InfoBox>
      {d.generate && noVariables && (
        <Box role="status" sx={{ border: `1px solid ${X.warnLine}`, bgcolor: X.warnBg, color: X.warnText, borderRadius: '10px', p: '10px 14px', fontSize: 13 }}>
          {question
            ? <>This exercise has no variables yet, so students get the same question each time. Add them in <a href={`#/question_banks/${question.id}/show`} style={{ color: 'inherit', fontWeight: 600 }}>Question bank · Variables</a>.</>
            : 'Save the exercise first, then add its variables so the question gets new numbers each time.'}
        </Box>
      )}
      {d.generate && sample && sample.problems.length > 0 && (
        <Box role="status" sx={{ border: `1px solid ${X.warnLine}`, bgcolor: X.warnBg, color: X.warnText, borderRadius: '10px', p: '10px 14px', fontSize: 13 }}>
          {sample.problems.join(' ')}
        </Box>
      )}
      {isBlank ? (
        <>
          <FormRow label="Mode">
            <Segmented label="Mode" value={d.questionType} maxWidth={440}
              options={[[-1, 'Drag & Drop', true], [5, 'Sequence', readOnly], [3, 'Fill in the Blank', readOnly]]}
              onChange={(v) => v >= 0 && set({ ...d, questionType: v })} />
          </FormRow>
          <FormRow label="Instruction" required note="Short line shown above the statement.">
            <ContentField id="q" single value={d.question} readOnly={readOnly} onChange={(v) => set({ ...d, question: v })} placeholder={`Paste or type the ${origName} instruction`}
              error={!d.question.trim() ? 'Instruction is required.' : null} />
          </FormRow>
          <FormRow label="Statement with blanks" required note="The app gets this line split at each blank.">
            <BlankStatement value={d.questionBody} readOnly={readOnly} onChange={(v) => set({ ...d, questionBody: v })} />
          </FormRow>
        </>
      ) : (
        <>
          <ContentField id="q" displayShown label={t!.n === 4 ? 'Question (front of the card)' : 'Question'} rows={2} value={d.question} readOnly={readOnly}
            onChange={(v) => set({ ...d, question: v })} placeholder={`Paste or type the ${origName} question`} error={!d.question.trim() ? 'Question is required.' : null} />
          {(base.questionBody || t!.n === 1) && (
            <ContentField id="qb" label={t!.n === 1 ? 'Instruction (optional)' : 'Question body'} rows={2} value={d.questionBody} readOnly={readOnly} onChange={(v) => set({ ...d, questionBody: v })} />
          )}
        </>
      )}
      <AnswersEditor d={d} set={set} readOnly={readOnly} originalCode={origCode} />
      <ContentField id="hint" label="Hint" rows={3} value={d.hint} readOnly={readOnly} onChange={(v) => set({ ...d, hint: v })}
        placeholder={`Paste or type the ${origName} hint`} error={!d.hint.trim() ? 'Hint is required.' : null} />
      <ContentField id="sol" label="Solution" rows={3} mono value={d.solution} readOnly={readOnly} onChange={(v) => set({ ...d, solution: v })}
        placeholder={`Paste or type the ${origName} solution`} error={!d.solution.trim() ? 'Solution is required.' : null} />
      {canEdit && (problems.length > 0 || serverProblems.length > 0) && (
        <Box role="alert" sx={{ border: `1px solid ${X.warnLine}`, bgcolor: X.warnBg, borderRadius: '10px', p: '12px 14px', display: 'flex', flexDirection: 'column', gap: 1 }}>
          <strong style={{ color: X.warnText }}>
            {serverProblems.length && !problems.length ? 'The exercise was not saved' : `Fix ${problems.length} problem${problems.length === 1 ? '' : 's'} to save`}
          </strong>
          {[...problems, ...serverProblems].map((p, i) => (
            <Box key={i} component="span" sx={{ display: 'flex', gap: 1, fontSize: 13 }}><Box component="span" sx={{ color: X.red, fontWeight: 700 }}>✕</Box>{p}</Box>
          ))}
        </Box>
      )}
      {canEdit && (
        <SaveBar note={`Saving changes the ${origName} original; translations of changed fields become Out of date.`}>
          <Box component="button" type="button" sx={ghost} disabled={!dirty || !!busy} onClick={() => set(base)}>Discard</Box>
          <Box component="button" type="button" sx={primary} disabled={!dirty || problems.length > 0 || !!busy} onClick={save}>
            {busy === 'save' && <CircularProgress size={14} sx={{ color: '#fff' }} />}Save exercise
          </Box>
        </SaveBar>
      )}
    </>
  );

  const v = d.generate && sample ? sample.values : null;
  const sub = (x: string) => (v ? withValues(x, v) : x);
  const content: PhoneContent = {
    ...d, question: sub(d.question), questionBody: sub(d.questionBody), hint: sub(d.hint), solution: sub(d.solution),
    groups: d.groups.map((g) => ({ ...g, options: g.options.map((o) => ({ ...o, option: sub(o.option) })) })), fallback: {},
  };
  const missingGap = isBlank && blankCount(d.questionBody) > 0 && Array.from({ length: blankCount(d.questionBody) }, (_, k) => k + 1).some((b) => !(d.groups[0]?.options ?? []).some((o) => o.sequenceNumber === b));

  return props.shell(header, (
    <>
      {left}
      <Dialog open={confirm === 'delete'} onClose={() => setConfirm(null)} aria-labelledby="del-title">
        <DialogTitle id="del-title">Delete this exercise?</DialogTitle>
        <DialogContent>
          <Typography variant="body2">"{exercise.name}" is deleted with its question, answers and translations in every language. This can't be undone.</Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)} color="inherit">Cancel</Button>
          <Button onClick={remove} color="error" variant="contained" disabled={busy === 'delete'}>Delete exercise</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={confirm === 'close'} onClose={() => setConfirm(null)} aria-labelledby="close-title">
        <DialogTitle id="close-title">Close without saving?</DialogTitle>
        <DialogContent><Typography variant="body2">Your changes to this exercise are lost.</Typography></DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirm(null)} color="inherit">Keep editing</Button>
          <Button onClick={() => { setConfirm(null); props.onClose(); }} color="error">Close without saving</Button>
        </DialogActions>
      </Dialog>
    </>
  ), (
    <ExercisePhone content={content} langCode={origCode} langName={origName} originalName={origName} index={props.index + 1} total={props.ws.exercises.length}
      top={<LangPills {...props} />} warning={missingGap ? "Students can't finish this: a gap has no tile." : null} />
  ));
}

/** Statement with [Blank] slots: a preview with numbered blank chips, "+ Add blank" at the cursor, and the raw text. */
function BlankStatement({ value, onChange, readOnly }: { value: string; onChange: (v: string) => void; readOnly: boolean }) {
  const cursor = useRef<number | null>(null);
  let b = 0;
  const addBlank = () => {
    const at = cursor.current ?? value.length;
    const before = value.slice(0, at);
    const after = value.slice(at);
    onChange(`${before}${before && !/\s$/.test(before) ? ' ' : ''}[Blank]${after && !/^\s/.test(after) ? ' ' : ''}${after}`);
  };
  return (
    <>
      <Box sx={{ border: `1px solid ${blankCount(value) ? X.field : '#D9534F'}`, borderRadius: '8px', p: '9px 12px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px', minHeight: 44 }}>
        {value.split(/(\[Blank\])/).map((p, i) => {
          if (p !== '[Blank]') return p.trim() ? <Shown key={i} value={p} size={16} /> : null;
          b++;
          return <Box key={i} component="span" sx={{ fontSize: 11, px: 1, py: '3px', borderRadius: '6px', bgcolor: X.blue, color: '#fff' }}>Blank {b}</Box>;
        })}
        {!value.trim() && <Box component="span" sx={{ color: X.muted, fontSize: 13 }}>Type the statement below.</Box>}
        <Box sx={{ flex: 1 }} />
        {!readOnly && (
          <Box component="button" type="button" onClick={addBlank} sx={{ height: 26, px: 1, border: `1px solid ${X.line}`, borderRadius: '6px', bgcolor: '#fff', fontSize: 12, color: X.blue, cursor: 'pointer' }}>+ Add blank</Box>
        )}
      </Box>
      <textarea aria-label="Statement with blanks" rows={2} value={value} readOnly={readOnly}
        onChange={(e) => onChange(e.target.value.replace(/_{3,}/g, '[Blank]'))}
        onSelect={(e) => { cursor.current = (e.target as HTMLTextAreaElement).selectionStart; }}
        style={{ border: `1px solid ${X.field}`, borderRadius: 8, padding: '8px 12px', font: "13px/1.5 'JetBrains Mono', ui-monospace, monospace", resize: 'vertical' }} />
      <Box component="span" sx={{ fontSize: 12, color: blankCount(value) ? X.muted : X.red }}>
        {blankCount(value) ? 'Put the cursor where a gap goes and press Add blank (or type ___).' : 'The statement needs at least one blank: put the cursor where a gap goes and press Add blank (or type ___).'}
      </Box>
    </>
  );
}

/* ------------------------------------------------------------------ translations */

type Key = string;
const MATH_WORDS = new Set(['sin', 'cos', 'tan', 'cot', 'ctg', 'sec', 'csc', 'log', 'lim', 'max', 'min', 'exp', 'det', 'mod', 'gcd', 'arg', 'deg', 'dim', 'sup', 'inf']);
/** True when a text is only maths (formulas, numbers, symbols): it stays the same in every language. */
const isFormulaOnly = (s: string) => {
  if (/\\text\{\s*[^}\s]/.test(s)) return false;
  const rest = s.replace(/<[^>]+>/g, ' ').replace(/\\(operatorname|mathrm|mathbb|mathbf|mathit)\{[^}]*\}/g, ' ').replace(/\\[a-zA-Z]+/g, ' ');
  return !(rest.match(/[A-Za-zÀ-ɏ]{3,}/g) ?? []).some((w) => !MATH_WORDS.has(w.toLowerCase()));
};

function TranslationEditor(props: Inner) {
  const { ws, exercise, question, language, original, canEdit } = props;
  const notify = useNotify();
  const lang = language!;
  const get = indexTranslations(ws.translations);
  const origName = original?.name ?? 'the original language';
  const origCode = original ? shortCode(original) : '';
  const t = typeOf(question?.questionType ?? 6);

  const fields = useMemo(() => {
    const out: Array<{ key: Key; type: ItemType; id: number; field: string; source: string }> = [{ key: `exercise:${exercise.id}:name`, type: 'exercise', id: exercise.id, field: 'name', source: exercise.name }];
    if (question) {
      for (const { field } of QUESTION_FIELDS) if (question[field]?.trim()) out.push({ key: `question:${question.id}:${field}`, type: 'question', id: question.id, field, source: question[field]! });
      for (const o of question.options) if (o.option?.trim()) out.push({ key: `option:${o.id}:option`, type: 'option', id: o.id, field: 'option', source: o.option });
    }
    return out;
  }, [exercise, question]);
  const initial = useMemo(
    () => Object.fromEntries(fields.map((f) => [f.key, get(f.type, f.id, f.field, lang.id)?.value ?? ''])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [fields, ws.translations, lang.id],
  );
  const [draft, setDraft] = useState<Record<Key, string>>(initial);
  const [busy, setBusy] = useState<null | 'save' | 'review'>(null);
  useEffect(() => setDraft(initial), [initial]);
  const changed = fields.filter((f) => (draft[f.key] ?? '') !== (initial[f.key] ?? ''));
  const summary = summarize(ws, lang.id, exerciseFilter(exercise));

  const chipOf = (f: { type: ItemType; id: number; field: string; source: string }): ChipTone => {
    if (isFormulaOnly(f.source) && f.type === 'option') return 'Formulas';
    const tr = get(f.type, f.id, f.field, lang.id);
    if (!tr) return 'Missing';
    if (tr.outdated) return 'Outdated';
    return ({ auto: 'Auto', edited: 'Edited', reviewed: 'Reviewed' } as const)[tr.status];
  };

  const persist = async (status: Status) => {
    setBusy(status === 'reviewed' ? 'review' : 'save');
    try {
      const list = status === 'reviewed' ? fields.filter((f) => draft[f.key]?.trim()) : changed;
      for (const f of list) await saveTranslation({ itemType: f.type, itemId: f.id, field: f.field, languageId: lang.id, value: draft[f.key] ?? '', status });
      notify(status === 'reviewed' ? `${lang.name} exercise marked as reviewed` : `${lang.name} exercise saved`, { type: 'info' });
      await props.onSaved();
    } catch (e) {
      notify((e as Error).message, { type: 'error' });
    } finally {
      setBusy(null);
    }
  };

  const field = (key: Key, label: string, rows = 2, opts?: { mono?: boolean; single?: boolean; display?: boolean }) => {
    const f = fields.find((x) => x.key === key);
    if (!f) return null;
    const formulas = isFormulaOnly(f.source);
    return (
      <ContentField key={key} id={key} label={label} rows={rows} mono={opts?.mono} single={opts?.single} displayShown={opts?.display} chip={formulas ? 'Formulas' : chipOf(f)}
        value={formulas && !draft[key] ? f.source : draft[key] ?? ''} readOnly={!canEdit || formulas}
        onChange={formulas ? undefined : (v) => setDraft((x) => ({ ...x, [key]: v }))}
        placeholder={`Paste or type the ${lang.name} ${label.toLowerCase()}`} original={formulas ? null : { code: origCode, text: f.source }} />
    );
  };

  const optionFields = question ? fields.filter((f) => f.type === 'option') : [];
  const groupsOfQ = (() => {
    const m = new Map<number, typeof optionFields>();
    for (const o of question?.options ?? []) {
      const f = optionFields.find((x) => x.id === o.id);
      if (f) m.set(o.groupId, [...(m.get(o.groupId) ?? []), f]);
    }
    return [...m.values()];
  })();
  const translatable = optionFields.filter((f) => !isFormulaOnly(f.source));

  const qKey = question ? `question:${question.id}:question` : '';
  const val = (key: Key, src: string | null | undefined) => (draft[key]?.trim() ? draft[key] : src ?? '');
  const content: PhoneContent = {
    questionType: question?.questionType ?? 6,
    question: val(qKey, question?.question),
    questionBody: question ? val(`question:${question.id}:questionBody`, question.questionBody) : '',
    hint: question ? val(`question:${question.id}:hint`, question.hint) : '',
    solution: question ? val(`question:${question.id}:solution`, question.solution) : '',
    groups: question ? draftOf(exercise, { ...question, options: question.options.map((o) => ({ ...o, option: val(`option:${o.id}:option`, o.option) })) }).groups : [],
    fallback: {
      question: !!question?.question?.trim() && !draft[qKey]?.trim() && !isFormulaOnly(question.question ?? ''),
      hint: !!question?.hint?.trim() && !draft[`question:${question?.id}:hint`]?.trim() && !isFormulaOnly(question?.hint ?? ''),
      solution: !!question?.solution?.trim() && !draft[`question:${question?.id}:solution`]?.trim() && !isFormulaOnly(question?.solution ?? ''),
    },
  };

  const nameKey = `exercise:${exercise.id}:name`;
  const header = (
    <Header title={`Translate exercise ${props.index + 1}`} nameLabel={`Name · ${lang.name}`} name={draft[nameKey] ?? ''} onName={canEdit ? (v) => setDraft((x) => ({ ...x, [nameKey]: v })) : undefined}
      nameNote={<Box component="span" sx={{ fontSize: 12, color: X.muted, display: 'flex', gap: '6px', alignItems: 'center' }}><LangCode small>{origCode}</LangCode>{exercise.name}</Box>}
      questionType={question?.questionType ?? null} flags={flagsOf(exercise.categoryType, exercise.isAha)} generate={question?.questionbankType === 'template'}
      badge={changed.length ? <StatusChip tone="New">Not saved</StatusChip> : undefined}
      onClose={props.onClose} />
  );

  const left = (
    <>
      <InfoBox>
        Type or paste the {lang.name} text into each field. The {origName} original is shown under it. Correct answers, formulas and the Use as ticks stay the same in every language.
      </InfoBox>
      {!question && <Box sx={{ color: X.muted, fontSize: 13 }}>This exercise has no question yet. Add it in {origName} first.</Box>}
      {question && (
        <>
          {field(qKey, t.n === 7 ? 'Instruction' : 'Question', 2, { display: t.n !== 7 })}
          {field(`question:${question.id}:questionBody`, t.n === 7 ? 'Statement with blanks' : 'Question body')}
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: '10px' }}>
              <Box component="span" className="xf-label" sx={{ fontWeight: 600 }}>Options</Box>
              <Box component="span" className="xf-note" sx={{ fontSize: 12, color: X.muted }}>
                {translatable.length ? `Only words need ${lang.name}; formulas stay the same in every language` : 'Formulas only: same in every language'}
              </Box>
            </Box>
            {groupsOfQ.map((g, gi) => (
              <Box key={gi} sx={{ display: 'flex', flexDirection: 'column', gap: 1, ...(groupsOfQ.length > 1 ? { pl: 1.5, borderLeft: `2px solid ${X.line}` } : {}) }}>
                {groupsOfQ.length > 1 && <Box sx={{ fontSize: 12, color: X.muted }}>Group {gi + 1}</Box>}
                {g.map((f) => {
                  const o = question.options.find((x) => x.id === f.id)!;
                  const formulas = isFormulaOnly(f.source);
                  return (
                    <Box key={f.key} sx={{ display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr)', gap: '10px', alignItems: 'start' }}>
                      <Box sx={{ pt: '9px' }}><input type="checkbox" checked={o.isCorrect} disabled aria-label="Correct (same in every language)" style={{ width: 17, height: 17, accentColor: '#1E7D4F' }} /></Box>
                      <ContentField id={f.key} ariaLabel={`Answer ${f.id}`} single mono ok={o.isCorrect} chip={null}
                        value={formulas ? f.source : draft[f.key] ?? ''} readOnly={!canEdit || formulas}
                        onChange={formulas ? undefined : (v) => setDraft((x) => ({ ...x, [f.key]: v }))}
                        placeholder={`${lang.name} text`} original={formulas ? null : { code: origCode, text: f.source }} />
                    </Box>
                  );
                })}
              </Box>
            ))}
            {!groupsOfQ.length && <Box sx={{ fontSize: 13, color: X.muted }}>No answers to translate.</Box>}
          </Box>
          {field(`question:${question.id}:hint`, 'Hint', 3)}
          {field(`question:${question.id}:solution`, 'Solution', 3, { mono: true })}
        </>
      )}
      {canEdit && (
        <SaveBar note={`Saves the ${lang.name} text only. Until a field is translated, the app shows it in ${origName}.`}>
          <Box component="button" type="button" sx={ghost} disabled={!changed.length || !!busy} onClick={() => setDraft(initial)}>Discard</Box>
          {!changed.length && summary.missing < summary.total && (
            <Box component="button" type="button" sx={outline} disabled={!!busy} onClick={() => persist('reviewed')}>Mark as reviewed</Box>
          )}
          <Box component="button" type="button" sx={primary} disabled={!changed.length || !!busy} onClick={() => persist('edited')}>
            {busy === 'save' && <CircularProgress size={14} sx={{ color: '#fff' }} />}Save {lang.name}
          </Box>
        </SaveBar>
      )}
    </>
  );

  return props.shell(header, (
    <>{left}</>
  ), (
    <ExercisePhone content={content} langCode={shortCode(lang)} langName={lang.name} originalName={origName} index={props.index + 1} total={ws.exercises.length}
      top={<LangPills {...props} />} />
  ));
}
