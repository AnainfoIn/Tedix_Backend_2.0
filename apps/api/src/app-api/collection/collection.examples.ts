/** Swagger examples of the Collection (checked against their schemas in collection.spec.ts). */
const shadow = {
  id: 11,
  slot: 1,
  unlocked: true,
  unlockedAt: '2026-12-10T09:30:00.000Z',
  name: 'Mr. Doubt',
  tagline: 'Are you sure?',
  content: '<p>Makes you change good answers.</p>',
  imageUrl: 'https://files.tedix.eu/doubt.png?signature=...',
};
const second = { ...shadow, id: 12, slot: 2, unlockedAt: '2026-12-16T08:00:00.000Z', name: 'Pingster', tagline: 'Ping! Message!', content: '<p>Pulls you out of the exercise.</p>', imageUrl: 'https://files.tedix.eu/pingster.png?signature=...' };
const base = { id: 1, position: 1, name: 'Focus' };
const categories = (unlocked: 1 | 2) => [
  { id: 3, position: 1, name: 'Inner weakness', progress: { unlocked: 1, total: 1 }, shadows: [shadow] },
  { id: 4, position: 2, name: 'Outer noise', progress: { unlocked: unlocked - 1, total: 1 }, shadows: [unlocked === 2 ? second : { id: 12, slot: 2, unlocked: false }] },
];
const boost = { status: 'locked', canActivate: false, multiplier: 2, durationValue: 1, durationUnit: 'days', activatedAt: null, activeUntil: null, remainingSeconds: 0 };
const times = { activatedAt: '2026-12-16T09:05:00.000Z', activeUntil: '2026-12-17T09:05:00.000Z', remainingSeconds: 86400 };
const team = { id: 2, position: 2, name: 'Team Power', status: 'coming_soon', progress: { unlocked: 0, total: 0 }, unlockedAt: null, content: null, imageUrl: null, boost: { ...boost, multiplier: 3 }, categories: [] };

const claimed = {
  ...base,
  status: 'unlocked',
  progress: { unlocked: 2, total: 2 },
  unlockedAt: '2026-12-16T09:00:00.000Z',
  content: '<p>You learned to stay on one thing until it is done.</p>',
  imageUrl: 'https://files.tedix.eu/focus.png?signature=...',
  boost: { ...boost, status: 'available', canActivate: true },
  categories: categories(2),
};

export const COLLECTION_EXAMPLES = {
  collection: {
    summary: { shadows: { unlocked: 1, total: 2 }, shields: { unlocked: 0, total: 2 } },
    currentShieldId: 1,
    activeBoost: null,
    shields: [{ ...base, status: 'locked', progress: { unlocked: 1, total: 2 }, unlockedAt: null, content: null, imageUrl: null, boost, categories: categories(1) }, team],
  },
  claim: {
    newlyUnlocked: true,
    shield: claimed,
    summary: { shadows: { unlocked: 2, total: 2 }, shields: { unlocked: 1, total: 2 } },
  },
  activate: {
    newlyActivated: true,
    activeBoost: { shieldId: 1, name: 'Focus', multiplier: 2, ...times },
    shield: { ...claimed, boost: { ...boost, status: 'active', ...times } },
  },
};
