/**
 * Every notification a student can get: what it says, what it opens and whether the Notifications switch in Settings stops it. Free of the
 * database, so it can be tested on its own. A row keeps only its kind and its values (`data`); the text is made from them when the list is
 * read, in English. A new notification is one entry in TEXTS (and in SWITCHABLE / REMINDERS when it is one).
 */

/** The screens of the app a notification can open: the contract with the app (docs/APP_API.md, Notifications). */
export const SCREENS = ['home', 'competitions', 'periodic', 'special', 'weekly', 'tip', 'prize', 'titles', 'shields', 'subscription'] as const;
export type Screen = (typeof SCREENS)[number];

/** The app's prize ids: `periodic-55` and `special-55` (campaign_reward_allocations), `tip-12`, `monthly-3`. */
export type PrizeKey = `${'periodic' | 'special' | 'tip' | 'monthly'}-${number}`;

export interface NotificationData {
  arena_open: { arenaId: number; arena: string; arenaType: 'periodic' | 'special' };
  arena_last_day: { arenaId: number; arena: string; arenaType: 'periodic' | 'special'; attemptsLeft: number };
  arena_results: { arenaId: number; arena: string; arenaType: 'periodic' | 'special'; place: number; league: string | null; prizes?: PrizeKey[]; gift?: string | null; xp?: number };
  weekly_open: { challengeId: number; challenge: string | null };
  tip_open: { tipId: number; tip: string };
  tip_voting_open: { tipId: number; tip: string };
  tip_results: { tipId: number; tip: string; place: number | null; prizes?: PrizeKey[]; gift?: string | null; xp?: number };
  monthly_titles: { month: number; year: number; titles: string[]; prizes?: PrizeKey[]; gift?: string | null; xp?: number };
  /** `covers`: every prize that was looked at, so that none is reminded again. */
  prize_reminder: { prizes: PrizeKey[]; covers: PrizeKey[]; count: number; gift: string | null; askParent: boolean };
  parent_answered: { accepted: boolean };
  parent_link_expired: Record<string, never>;
  prize_shipped: { prizes: PrizeKey[]; gift: string | null; tracking: string | null };
  prize_delivered: { prizes: PrizeKey[]; gift: string | null };
  shield_complete: { shieldId: number; shield: string };
  learning_premium_on: { xp: number };
  learning_premium_off: { xp: number };
  welcome: Record<string, never>;
  report_resolved: { exerciseId: number | null; lesson: string | null };
  premium_active: { gift: boolean; until: string | null; amount: string | null };
  payment_problem: { until: string };
  price_question: { reminder: boolean; from: string };
  premium_renews: { on: string; amount: string };
  premium_ended: { learning: boolean };
  premium_ends_soon: { on: string };
  announcement: { title: string; text: string; button?: string | null; screen?: Screen | null };
}
export type NotificationKind = keyof NotificationData;

/** The Notifications switch in Settings stops these. An announcement: only news (see NotificationsService). */
export const SWITCHABLE: ReadonlySet<NotificationKind> = new Set<NotificationKind>(['arena_open', 'arena_last_day', 'weekly_open', 'tip_open', 'tip_voting_open']);
/** At most one of these a day for a student. */
export const REMINDERS: readonly NotificationKind[] = ['arena_last_day', 'prize_reminder'];

export interface Action {
  label: string;
  screen: Screen;
  params: Record<string, string | number>;
}
export interface Shown {
  title: string;
  body: string;
  action: Action | null;
}
/** What is known now about the prizes of a notification: some still wait to be claimed. */
export interface Now {
  toClaim?: ReadonlySet<string>;
}

/** "15 January 2027", in UTC as the emails about Premium. */
export const dayText = (value: string | Date) => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthText = (year: number, month: number) => new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const ordinal = (n: number) => {
  const tens = n % 100;
  return `${n}${tens >= 11 && tens <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th')}`;
};
export const placeText = (place: number, competition: string) => `You finished ${ordinal(place)} in ${competition}`;
/** LEGEND, legend → Legend */
const name = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
const list = (items: string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const see = (label: string, screen: Screen, params: Action['params'] = {}): Action => ({ label, screen, params });

/** What was won, and what to do for it. */
function prizeText(d: { prizes?: PrizeKey[]; gift?: string | null; xp?: number }): string {
  const won = [d.gift, d.xp ? `${d.xp} XP` : null].filter((x): x is string => !!x);
  if (!d.prizes?.length || !won.length) return '';
  return `Your prize: ${list(won)}. ${d.gift ? 'Tell us where to send it.' : 'Claim it in Tedix.'}`;
}

/** One prize opens itself; several open the list. After the claim the button says "See prize". */
function prizeAction(prizes: PrizeKey[] | undefined, now: Now): Action | null {
  if (!prizes?.length) return null;
  const waiting = prizes.filter((p) => now.toClaim?.has(p));
  const shown = waiting.length ? waiting : prizes;
  return see(waiting.length ? (waiting.length > 1 ? 'Claim prizes' : 'Claim prize') : 'See prize', 'prize', shown.length === 1 ? { prizeId: shown[0] } : {});
}

type Texts = { [K in NotificationKind]: (d: NotificationData[K], now: Now) => Shown };

const TEXTS: Texts = {
  arena_open: (d) => ({ title: `${d.arena} is open`, body: 'You have 3 attempts. Your best score counts.', action: see('Open arena', d.arenaType, { id: d.arenaId }) }),
  arena_last_day: (d) => ({
    title: `Last day in ${d.arena}`,
    body: `You still have ${d.attemptsLeft} attempt${d.attemptsLeft === 1 ? '' : 's'} to improve your score.`,
    action: see('Open arena', d.arenaType, { id: d.arenaId }),
  }),
  arena_results: (d, now) => ({
    title: placeText(d.place, d.arena),
    body: prizeText(d) || (d.league ? `You are in the ${name(d.league)} league. See the full results.` : 'See the full results.'),
    action: prizeAction(d.prizes, now) ?? see('See results', d.arenaType, { id: d.arenaId }),
  }),
  weekly_open: (d) => ({ title: 'This week’s challenge is open', body: d.challenge ? `${d.challenge}. You can play it once.` : 'You can play it once.', action: see('Open challenge', 'weekly', { id: d.challengeId }) }),
  tip_open: (d) => ({ title: `New competition: ${d.tip}`, body: 'Send your entry before it closes.', action: see('Open competition', 'tip', { id: d.tipId }) }),
  tip_voting_open: (d) => ({ title: `Voting is open: ${d.tip}`, body: 'Choose your favourite entries.', action: see('Vote', 'tip', { id: d.tipId }) }),
  tip_results: (d, now) => ({
    title: d.place ? placeText(d.place, d.tip) : `The results of ${d.tip} are out`,
    body: prizeText(d) || 'Thank you for taking part. See the full results.',
    action: prizeAction(d.prizes, now) ?? see('See results', 'tip', { id: d.tipId }),
  }),
  monthly_titles: (d, now) => ({
    title: d.titles.length === 1 ? `You won a title: ${d.titles[0]}` : `You won ${d.titles.length} titles`,
    body: [d.titles.length > 1 ? `${list(d.titles)}, for ${monthText(d.year, d.month)}.` : `It is your title for ${monthText(d.year, d.month)}.`, prizeText(d)].filter(Boolean).join(' '),
    action: prizeAction(d.prizes, now) ?? see('See titles', 'titles', { year: d.year, month: d.month }),
  }),
  prize_reminder: (d, now) =>
    d.askParent
      ? { title: 'Ask a parent to confirm your prize', body: `We can send ${d.gift ? `your prize (${d.gift})` : 'your prize'} only after a parent agrees.`, action: { ...prizeAction(d.prizes, {})!, label: 'Ask a parent' } }
      : {
          title: d.count === 1 ? 'Your prize is waiting' : `${d.count} prizes are waiting`,
          body: d.gift ? `Tell us where to send your prize${d.count === 1 ? ` (${d.gift})` : 's'}.` : `Claim ${d.count === 1 ? 'it' : 'them'} in Tedix.`,
          action: prizeAction(d.prizes, now),
        },
  parent_answered: (d) =>
    d.accepted
      ? { title: 'Your parent said yes', body: 'We can now send your prize.', action: see('See prize', 'prize') }
      : { title: 'Your parent said no', body: 'We can’t send your prize. You can talk to your parent and ask again.', action: see('See prize', 'prize') },
  parent_link_expired: () => ({ title: 'Your parent has not answered', body: 'The link we sent has expired. Send a new one so that we can ship your prize.', action: see('Send again', 'prize') }),
  prize_shipped: (d) => ({ title: 'Your prize is on its way', body: [d.gift ? `${d.gift}.` : '', d.tracking ? `Tracking number: ${d.tracking}` : ''].filter(Boolean).join(' ') || 'We have sent it.', action: prizeAction(d.prizes, {}) }),
  prize_delivered: (d) => ({ title: 'Your prize was delivered', body: d.gift ? `Enjoy your prize: ${d.gift}.` : 'Enjoy your prize!', action: prizeAction(d.prizes, {}) }),
  shield_complete: (d) => ({ title: `${d.shield} is complete`, body: 'You found all its Shadows. Claim it in your Collection.', action: see('Open Collection', 'shields', { id: d.shieldId }) }),
  learning_premium_on: () => ({ title: 'Learning Premium is on', body: 'You reached 1,000 XP. Special Arena and unlimited Periodic Arena are open for you.', action: see('See Premium', 'subscription') }),
  learning_premium_off: () => ({ title: 'Learning Premium is off', body: 'You are below 1,000 XP. Reach it again and Learning Premium comes back.', action: see('See Premium', 'subscription') }),
  welcome: () => ({ title: 'Welcome to Tedix', body: 'Your first lesson is ready.', action: see('Start learning', 'home') }),
  report_resolved: (d) => ({ title: `You helped fix ${d.exerciseId ? 'an exercise' : 'a lesson'}`, body: `Thanks for your report${d.lesson ? ` in ${d.lesson}` : ''}.`, action: see('Keep learning', 'home') }),
  premium_active: (d) =>
    d.gift
      ? { title: 'A gift: Tedix Premium', body: `Premium is open for you${d.until ? ` until ${dayText(d.until)}` : ''}. You pay nothing.`, action: see('See Premium', 'subscription') }
      : { title: 'Your Premium is active', body: 'Thank you! Special Arena and unlimited Periodic Arena are open for you.', action: see('See Premium', 'subscription') },
  payment_problem: (d) => ({ title: 'Your payment did not go through', body: `Premium stays open until ${dayText(d.until)}. Change your card or pay the open invoice to keep it.`, action: see('Fix payment', 'subscription') }),
  price_question: (d) => ({ title: d.reminder ? 'We still need your answer' : 'A new price needs your answer', body: `The price of Premium changes from ${dayText(d.from)}. You pay it only if you accept it.`, action: see('See and answer', 'subscription') }),
  premium_renews: (d) => ({ title: 'Your Premium renews soon', body: `On ${dayText(d.on)} we charge ${d.amount}. To stop it, turn renewal off before that day.`, action: see('See Premium', 'subscription') }),
  premium_ended: (d) => ({
    title: 'Your Premium has ended',
    body: d.learning ? 'You still have Learning Premium, so everything stays open for you.' : 'Special Arena and unlimited Periodic Arena are closed. Lessons, Puzzle Mix and Training Arena stay open.',
    action: see('See Premium', 'subscription'),
  }),
  premium_ends_soon: (d) => ({ title: 'Your Premium ends soon', body: `It is open until ${dayText(d.on)}.`, action: see('See Premium', 'subscription') }),
  announcement: (d) => ({ title: d.title, body: d.text, action: d.screen ? see(d.button?.trim() || 'Open', d.screen) : null }),
};

export const NOTIFICATION_KINDS = Object.keys(TEXTS) as NotificationKind[];
export const isKind = (kind: string): kind is NotificationKind => Object.prototype.hasOwnProperty.call(TEXTS, kind);

/** The text and button of a stored notification; null for a kind this version does not know. */
export function show(kind: string, data: unknown, now: Now = {}): Shown | null {
  if (!isKind(kind)) return null;
  return (TEXTS[kind] as (d: unknown, now: Now) => Shown)(data ?? {}, now);
}

/** The prizes a stored notification speaks about, to read whether they still wait. */
export const prizesOf = (data: unknown): PrizeKey[] => {
  const p = (data as { prizes?: unknown } | null)?.prizes;
  return Array.isArray(p) ? p.filter((x): x is PrizeKey => typeof x === 'string' && /^(periodic|special|tip|monthly)-\d+$/.test(x)) : [];
};
