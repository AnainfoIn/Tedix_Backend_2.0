import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';

/**
 * The one base avatar, a file of the API (assets/base-avatar.svg): accessories are never stored with it, only laid on it. Its
 * colours are CSS variables with the default blue, so the app can show another colour without touching any accessory.
 */
export const BASE_AVATAR_SVG = readFileSync(join(__dirname, 'assets', 'base-avatar.svg'), 'utf8');

const [, , , width, height] = BASE_AVATAR_SVG.match(/viewBox="(\S+) (\S+) (\S+) (\S+)"/)!;
/** In the address, so that a changed drawing is not taken from a browser's cache. */
const version = createHash('sha256').update(BASE_AVATAR_SVG).digest('hex').slice(0, 8);

const color = (name: string) => ({ variable: `--avatar-${name}`, default: BASE_AVATAR_SVG.match(new RegExp(`var\\(--avatar-${name},(#\\w+)\\)`))![1] });

export const baseAvatar = () => ({
  url: `/api/v1/avatar/base.svg?v=${version}`,
  width: Number(width),
  height: Number(height),
  colors: { body: color('body'), light: color('light'), accent: color('accent') },
});
