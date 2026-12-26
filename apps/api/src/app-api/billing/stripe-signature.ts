import { createHmac, timingSafeEqual } from 'crypto';

/** The signing secret of the webhook address (whsec_...), not a key. */
export const webhookSecret = (): string | null => process.env.STRIPE_WEBHOOK_SECRET?.trim() || null;

/** Stripe's own libraries accept 5 minutes between the signature and now. */
export const TOLERANCE_SECONDS = 300;

/**
 * Checks the Stripe-Signature header as docs.stripe.com/webhooks says: HMAC-SHA256 of `<t>.<raw body>` with the signing secret, compared in
 * constant time with every v1 (there are two while a secret is being replaced). Other entries (v0, secret, payload...) are ignored: they
 * prove nothing. `body`: the exact bytes received.
 */
export function validStripeSignature(body: Buffer, header: string | undefined, secret: string, now = Date.now()): boolean {
  let t: string | undefined;
  const v1: string[] = [];
  for (const entry of (header ?? '').split(',')) {
    const at = entry.indexOf('=');
    const key = entry.slice(0, at).trim();
    const value = entry.slice(at + 1).trim();
    if (key === 't') t = value;
    if (key === 'v1') v1.push(value);
  }
  if (!t || !/^\d{1,12}$/.test(t) || !v1.length) return false;
  const expected = createHmac('sha256', secret).update(`${t}.`).update(body).digest();
  const matches = v1.some((s) => /^[0-9a-f]{64}$/.test(s) && timingSafeEqual(Buffer.from(s, 'hex'), expected));
  return matches && Math.abs(now / 1000 - Number(t)) <= TOLERANCE_SECONDS;
}
