import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { AppError } from './app-error';

/**
 * Limits for the app API, kept in memory (one server). Each rule allows `limit` hits per `windowSeconds`
 * for one key (e.g. an IP or an email). Keys are counted whether or not the email has an account,
 * so the answers never reveal which emails are registered.
 * With several servers, move these counters to a shared store (Redis).
 */
export interface RateRule {
  name: string;
  limit: number;
  windowSeconds: number;
}

export const RATE_RULES = {
  loginPerIpEmail: { name: 'login:ip+email', limit: 10, windowSeconds: 15 * 60 },
  loginPerIp: { name: 'login:ip', limit: 50, windowSeconds: 15 * 60 },
  googlePerIp: { name: 'google:ip', limit: 30, windowSeconds: 15 * 60 },
  signupStartPerIp: { name: 'signup-start:ip', limit: 20, windowSeconds: 60 * 60 },
  signupCompletePerIp: { name: 'signup-complete:ip', limit: 20, windowSeconds: 60 * 60 },
  /** Verification / reset emails: one per minute and five per hour for an email, 20 per hour for an IP. */
  emailCooldown: { name: 'email:cooldown', limit: 1, windowSeconds: 60 },
  emailPerAddress: { name: 'email:address', limit: 5, windowSeconds: 60 * 60 },
  emailPerIp: { name: 'email:ip', limit: 20, windowSeconds: 60 * 60 },
  tokenCheckPerIp: { name: 'token:ip', limit: 30, windowSeconds: 15 * 60 },
  refreshPerIp: { name: 'refresh:ip', limit: 120, windowSeconds: 15 * 60 },
  /** Current-password checks of a signed-in account (email change, password change, deletion): 5 per 15 minutes. */
  passwordCheckPerAccount: { name: 'password-check:account', limit: 5, windowSeconds: 15 * 60 },
  /** Email change links: one per minute and three per hour for an account. */
  emailChangeCooldown: { name: 'email-change:cooldown', limit: 1, windowSeconds: 60 },
  emailChangePerAccount: { name: 'email-change:account', limit: 3, windowSeconds: 60 * 60 },
  /** Parent consent emails: one per minute and five per day for an account. */
  parentConsentCooldown: { name: 'parent-consent:cooldown', limit: 1, windowSeconds: 60 },
  parentConsentPerAccount: { name: 'parent-consent:account', limit: 5, windowSeconds: 24 * 60 * 60 },
  /** Profile saves: 30 per 15 minutes for an account. */
  profileUpdatePerAccount: { name: 'profile-update:account', limit: 30, windowSeconds: 15 * 60 },
  /** Payment pages: 10 per 15 minutes for an account. */
  checkoutPerAccount: { name: 'checkout:account', limit: 10, windowSeconds: 15 * 60 },
  /** Renewal off and on, card checks: 30 per 15 minutes for an account. */
  subscriptionPerAccount: { name: 'subscription:account', limit: 30, windowSeconds: 15 * 60 },
  /** Share images sent: 40 per 15 minutes for an account (the limit of new ones a day is counted in the database). */
  shareImagePerAccount: { name: 'share-image:account', limit: 40, windowSeconds: 15 * 60 },
  /** Guest starts and discards: generous, a whole class can share one school IP. */
  guestStartPerIp: { name: 'guest-start:ip', limit: 120, windowSeconds: 60 * 60 },
} satisfies Record<string, RateRule>;

interface Bucket {
  count: number;
  resetAt: number;
}

@Injectable()
export class RateLimiterService implements OnModuleDestroy {
  private readonly buckets = new Map<string, Bucket>();
  private readonly sweeper = setInterval(() => this.sweep(), 60_000);

  constructor() {
    this.sweeper.unref?.();
  }

  onModuleDestroy() {
    clearInterval(this.sweeper);
  }

  /** Throws 429 if any rule is already used up for its key; otherwise counts one hit on each. */
  hit(checks: Array<[RateRule, string]>, message = 'Too many attempts. Please wait and try again.'): void {
    const now = Date.now();
    let wait = 0;
    for (const [rule, key] of checks) {
      const bucket = this.bucket(rule, key, now);
      if (bucket.count >= rule.limit) wait = Math.max(wait, Math.ceil((bucket.resetAt - now) / 1000));
    }
    if (wait > 0) throw new AppError(429, 'RATE_LIMITED', message, undefined, wait);
    for (const [rule, key] of checks) this.bucket(rule, key, now).count++;
  }

  /** Counts a hit without checking (e.g. the sign-up email starts the resend cooldown). */
  record(rule: RateRule, key: string): void {
    this.bucket(rule, key, Date.now()).count++;
  }

  /** Seconds until the rule allows another hit for this key (0 = allowed now). */
  waitFor(rule: RateRule, key: string): number {
    const now = Date.now();
    const bucket = this.bucket(rule, key, now);
    return bucket.count >= rule.limit ? Math.ceil((bucket.resetAt - now) / 1000) : 0;
  }

  /** Forget a key (e.g. after a successful login). */
  reset(rule: RateRule, key: string): void {
    this.buckets.delete(`${rule.name}:${key}`);
  }

  private bucket(rule: RateRule, key: string, now: number): Bucket {
    const id = `${rule.name}:${key}`;
    let bucket = this.buckets.get(id);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + rule.windowSeconds * 1000 };
      this.buckets.set(id, bucket);
    }
    return bucket;
  }

  private sweep() {
    const now = Date.now();
    for (const [id, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(id);
  }
}
