import { appPages } from './email-links';
import { PrizeKey } from './notification-types';
import { NewNotification } from './notifications.service';

/** What a student won with one result: for the notification of the result, and its email when a physical prize is among them. */
export interface Won {
  prizes: PrizeKey[];
  /** The names of the physical prizes. */
  gift: string | null;
  xp: number;
}

export function wonOf(rows: Array<{ key: PrizeKey; gift: string | null; xp: number | null }>): Won {
  const gifts = rows.filter((r) => r.gift !== null).map((r) => r.gift!.trim() || 'a prize');
  return { prizes: rows.map((r) => r.key), gift: gifts.length ? gifts.join(', ') : null, xp: rows.reduce((sum, r) => sum + (r.gift === null ? (r.xp ?? 0) : 0), 0) };
}

/** Only for a physical prize: an XP prize waits in the app without harm. */
export function wonEmail(won: Won | undefined, headline: string, webUrl: string): NewNotification['email'] | undefined {
  if (!won?.gift) return undefined;
  return { template: 'prize-won', values: { headline, detail: won.gift, url: appPages(webUrl).prizes } };
}

/** `email`: the address given with the delivery details, often a parent's. */
export function shippedMessage(p: { key: PrizeKey; accountId: bigint; gift: string | null; tracking: string | null; email: string | null }, webUrl: string): NewNotification {
  return {
    accountId: p.accountId, kind: 'prize_shipped', key: `prize_shipped:${p.key}`, data: { prizes: [p.key], gift: p.gift, tracking: p.tracking },
    email: {
      template: 'prize-shipped', ...(p.email?.trim() ? { to: p.email.trim() } : {}),
      values: { headline: p.gift ?? 'Your prize', detail: p.tracking ? `Tracking number: ${p.tracking}` : 'We sent it to the address you gave us.', url: appPages(webUrl).prizes },
    },
  };
}

export const deliveredMessage = (p: { key: PrizeKey; accountId: bigint; gift: string | null }): NewNotification => ({
  accountId: p.accountId, kind: 'prize_delivered', key: `prize_delivered:${p.key}`, data: { prizes: [p.key], gift: p.gift },
});
