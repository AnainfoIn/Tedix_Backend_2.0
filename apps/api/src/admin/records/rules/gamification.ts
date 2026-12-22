import { FIXED_REWARD_XP, PRIZE_XP_KEYS } from '../../../app-api/xp/xp.service';
import { registerHooks } from '../hooks';

/**
 * Event Points: the XP of the reward events (db change 023) is not an Admin setting.
 * - `shadow_fallback_xp` is fixed (50): the API credits that amount and the app's texts say it; another value (0, negative or
 *   higher) would make the event row disagree with what students get and read.
 * - The prize events (`campaign_reward_xp`, `tip_reward_xp`, `monthly_reward_xp`) are credited with each prize's own amount;
 *   their `xp` is not used and stays 0.
 * Every other event keeps its editable XP, as in Rails.
 */
registerHooks('event_points', {
  validate(_ctx, { values, current, add }) {
    const key = String(current?.key ?? values.key ?? '').trim().toLowerCase();
    const xp = Number(values.xp);
    const fixed = FIXED_REWARD_XP[key];
    if (fixed !== undefined && xp !== fixed) {
      add('xp', `XP of ${key} is fixed at ${fixed}: it is the amount students get instead of a Shadow and what the app says. It can't be changed here`);
    }
    if (PRIZE_XP_KEYS.has(key) && xp !== 0) {
      add('xp', `XP of ${key} is not used (each prize sets its own amount) and must stay 0`);
    }
  },
});
