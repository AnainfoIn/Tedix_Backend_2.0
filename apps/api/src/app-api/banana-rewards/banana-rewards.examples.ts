/** Swagger examples of Banana Rewards (checked against their schemas in banana-rewards.spec.ts). */
const baseAvatar = {
  url: '/api/v1/avatar/base.svg?v=1a2b3c4d',
  width: 80,
  height: 80,
  colors: { body: { variable: '--avatar-body', default: '#5BB8E8' }, light: { variable: '--avatar-light', default: '#A8D8F0' }, accent: { variable: '--avatar-accent', default: '#2d7ab0' } },
};
const glasses = {
  id: 1,
  name: 'Boss Glasses',
  label: 'Cool',
  imageUrl: 'https://files.tedix.eu/glasses.png?signature=...',
  overlay: { imageUrl: 'https://files.tedix.eu/glasses-overlay.svg?signature=...', x: 50, y: 32.5, width: 48, rotation: 0 },
  claimed: true,
  claimedAt: '2026-12-22T09:30:00.000Z',
  worn: true,
};
const helmet = {
  ...glasses,
  id: 4,
  name: 'Viking Helmet',
  label: 'Epic',
  imageUrl: 'https://files.tedix.eu/viking.png?signature=...',
  overlay: { imageUrl: 'https://files.tedix.eu/viking-overlay.png?signature=...', x: 50, y: 12, width: 95, rotation: 0 },
  claimed: false,
  claimedAt: null,
  worn: false,
};

export const BANANA_EXAMPLES = {
  accessories: { summary: { claimed: 1, total: 2 }, baseAvatar, accessories: [glasses, helmet] },
  claim: { newlyClaimed: true, accessory: { ...helmet, claimed: true, claimedAt: '2026-12-23T10:05:00.000Z' }, summary: { claimed: 2, total: 2 } },
  wear: { accessory: glasses },
};
