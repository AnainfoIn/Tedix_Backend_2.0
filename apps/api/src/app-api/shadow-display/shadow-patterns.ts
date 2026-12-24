/**
 * How a Shadow shows itself during a flow (Shadow visibility). Pure data, no Nest or React imports: the API (shadow-display.service.ts),
 * the Admin's Shadow form and its preview all read this one list. It has nothing to do with unlocking a Shadow
 * (rewards/shadow-reward.service.ts): meeting one never unlocks it, and never changes answers, XP or progress.
 *
 * To add a pattern: add it here. An admin can then give it to a Shadow; no database change is needed.
 */
export const SHADOW_MOMENTS = ['BEFORE_START', 'ON_QUESTION', 'BEFORE_SUBMIT', 'AFTER_MISTAKE'] as const;
export type ShadowMoment = (typeof SHADOW_MOMENTS)[number];

export interface ShadowAction {
  /** For the app: what the button does (docs/APP_API.md, Shadow display). */
  key: string;
  label: string;
  style: 'primary' | 'secondary' | 'link';
  /** Said briefly after the tap. */
  reply: string | null;
}

export interface ShadowPattern {
  id: string;
  /** Admin: the name in the list and what it does. */
  name: string;
  description: string;
  moment: ShadowMoment;
  /** From the moment until the Shadow appears, and how long it stays by itself (null: until the student acts). */
  delayMs: number;
  durationMs: number | null;
  /** The student's time stops while it is on screen (the app calls pause, then start). */
  pausesTimer: boolean;
  /** It belongs to one question of the session (chosen when the session starts); else to the session. */
  onOneQuestion: boolean;
  actions: ShadowAction[];
}

const action = (key: string, label: string, style: ShadowAction['style'] = 'primary', reply: string | null = null): ShadowAction => ({ key, label, style, reply });

export const SHADOW_PATTERNS: ShadowPattern[] = [
  {
    id: 'SET_INTENTION',
    name: 'Set an intention (before the start)',
    description: 'On the intro screen the Shadow asks its question. Start works only after the student picks one of the two answers; none is picked in advance.',
    moment: 'BEFORE_START',
    delayMs: 0,
    durationMs: null,
    pausesTimer: false,
    onOneQuestion: false,
    actions: [action('focus', "I'm focusing", 'secondary'), action('pass', 'Just getting through them', 'secondary')],
  },
  {
    id: 'START_OR_LATER',
    name: 'Start now or later (before the start)',
    description: 'On the intro screen the start button says "Start now", with the temptation "Maybe later" below it. Later leaves the screen; nothing is lost.',
    moment: 'BEFORE_START',
    delayMs: 0,
    durationMs: null,
    pausesTimer: false,
    onOneQuestion: false,
    actions: [action('start', 'Start now'), action('later', 'Maybe later', 'link', "We'll be here when you're ready.")],
  },
  {
    id: 'DISTRACTION',
    name: 'Distraction (while thinking)',
    description: 'Shortly after a question appears, a bubble pops up over it. Close it, or ignore it until it leaves by itself. Tapping the bubble shows there was nothing.',
    moment: 'ON_QUESTION',
    delayMs: 1800,
    durationMs: 4500,
    pausesTimer: false,
    onOneQuestion: true,
    actions: [action('close', 'Close', 'secondary', 'You shut down the distraction.'), action('open', '', 'link', 'Hehe, it was nothing. Back to the problem!')],
  },
  {
    id: 'CONFIRM_ANSWER',
    name: 'Doubt the answer (before it is sent)',
    description: 'After the student answers a question, before the answer is sent, the Shadow asks for a second look, whether the answer is right or wrong. The timer stops meanwhile.',
    moment: 'BEFORE_SUBMIT',
    delayMs: 0,
    durationMs: null,
    pausesTimer: true,
    onOneQuestion: true,
    actions: [action('confirm', "I'm sure"), action('change', 'Let me try again!', 'secondary')],
  },
  {
    id: 'AFTER_MISTAKE',
    name: 'Tease after a mistake',
    description: 'About a second after the first wrong answer of the session, the Shadow teases. The button silences it; simply going on does the same. It never offers a way to give up.',
    moment: 'AFTER_MISTAKE',
    delayMs: 900,
    durationMs: null,
    pausesTimer: false,
    onOneQuestion: false,
    actions: [action('defy', 'Not giving up!', 'primary', 'Yes! Nothing left to say.')],
  },
];

export const shadowPattern = (id: string | null | undefined): ShadowPattern | undefined => SHADOW_PATTERNS.find((p) => p.id === id);
/** The line a Shadow says: a short bubble. */
export const SHADOW_LINE_MAX = 60;
