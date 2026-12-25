import { z } from 'zod';
import { SUBSCRIPTION_STATES } from './subscription.rules';

export const planSchema = z.object({
  id: z.number().int().meta({ description: 'Send it as `planId`', example: 2 }),
  name: z.string().meta({ example: 'Premium' }),
  description: z.string().nullable().meta({ example: null }),
  amount: z.string().meta({ description: 'What is charged each period', example: '19.00' }),
  currency: z.string().meta({ example: 'EUR' }),
  interval: z.enum(['month', 'year']).meta({ example: 'year' }),
  intervalCount: z.number().int().meta({ description: '1: every month or year; 3 with `month`: every 3 months', example: 1 }),
  free: z.boolean().meta({ description: 'Nothing is charged and no card is asked for', example: false }),
  testAccountsOnly: z.boolean().meta({ description: 'Only accounts on the admins\' test list see it', example: false }),
});
export const plansSchema = z.object({
  available: z.boolean().meta({ description: 'false: buying is switched off; show no plan', example: true }),
  plans: z.array(planSchema.extend({ renewsAt: z.string().meta({ format: 'date-time', description: 'The first renewal, if bought now: "Automatic renewal: ..."' }) })),
});
export const priceChangeSchema = z.object({
  id: z.number().int().meta({ description: 'Send it back with the answer', example: 31 }),
  state: z.enum(['asked', 'accepted', 'declined', 'no_answer']).meta({ description: '`asked`: show the question; `accepted`: the new price from `from`; `declined`; `no_answer`: the time to answer is over', example: 'asked' }),
  currentAmount: z.string().meta({ example: '19.00' }),
  newAmount: z.string().meta({ description: 'Send it back with the answer: a yes counts for this amount only', example: '25.00' }),
  currency: z.string().meta({ example: 'EUR' }),
  from: z.string().meta({ format: 'date-time', description: 'The renewal the new price starts with. Until then nothing changes' }),
  answerBy: z.string().meta({ format: 'date-time' }),
  withoutAnswer: z.enum(['renewal_off', 'price_stays']).meta({ description: 'After a no, or no answer. `renewal_off`: nothing is charged, Premium stays until `from`; `price_stays`: the old price goes on', example: 'renewal_off' }),
  text: z.string().meta({ description: 'What the email said: show it as it is', example: 'Today you pay 19.00 EUR per year for Premium. ...' }),
  statement: z.string().meta({ description: 'What the student agrees to: show it next to "Accept", word for word. It is saved with the answer', example: 'I agree to pay 25.00 EUR per year for Premium from 25 December 2027, instead of 19.00 EUR per year.' }),
  pending: z.boolean().meta({ description: 'true: the answer is saved and Stripe still has to do it', example: false }),
  actions: z.object({ accept: z.boolean().meta({ example: true }), decline: z.boolean().meta({ example: true }) }),
});
export const priceAnswerSchema = z.strictObject({
  id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).meta({ description: '`priceChange.id`', example: 31 }),
  newAmount: z.string().max(20).meta({ description: '`priceChange.newAmount`, as it was shown', example: '25.00' }),
  currency: z.string().length(3).meta({ example: 'EUR' }),
});
export const subscriptionSchema = z.object({
  previousApp: z.boolean().meta({ description: 'Bought in the previous app. Shown and cancelled the same way; `renewsAt` and `endsAt` are days, `plan` can be null, and the card and the invoices are not here', example: false }),
  state: z.enum(SUBSCRIPTION_STATES).meta({
    description: '`none`; `processing`: the first payment is on its way; `active`: it renews; `renewing`: the paid period is over and Stripe has not charged the renewal yet, Premium stays; `cancelling`: renewal is off, Premium until `endsAt`; `payment_problem`: the renewal was refused, see `payment`; `checking`: an admin is looking at it; `ended`',
    example: 'active',
  }),
  plan: planSchema.nullable(),
  startedAt: z.string().nullable().meta({ format: 'date-time' }),
  renewsAt: z.string().nullable().meta({ format: 'date-time', description: 'The next charge; `active` only' }),
  endsAt: z.string().nullable().meta({ format: 'date-time', description: '`cancelling`: Premium stays until then; `ended`: when it ended' }),
  payment: z
    .object({
      premiumUntil: z.string().nullable().meta({ format: 'date-time', description: 'The grace period: paid Premium stays until then (in the past: it has ended). Paying opens it again', example: '2027-01-01T15:31:00.000Z' }),
      invoiceId: z.number().int().nullable().meta({ description: 'The unpaid invoice: GET /me/subscription/invoices/{id} gives the page to pay it', example: 14 }),
    })
    .nullable()
    .meta({ description: 'Only with `payment_problem`' }),
  disputed: z.boolean().meta({ description: 'The bank is deciding about a payment: renewal is off and cannot be switched on, and nothing can be bought, until then', example: false }),
  priceChange: priceChangeSchema.nullable().meta({ description: 'A higher price from the next renewal: it needs the student\'s answer. null: none' }),
  actions: z.object({
    cancel: z.boolean().meta({ description: 'Show "Turn renewal off"', example: true }),
    resume: z.boolean().meta({ description: 'Show "Turn renewal on"', example: false }),
    changeCard: z.boolean().meta({ description: 'Show the card and "Change card"', example: true }),
  }),
});
export const cardSchema = z
  .object({
    type: z.string().meta({ description: '`card`, or another way to pay (`link`): then the other fields are null', example: 'card' }),
    brand: z.string().nullable().meta({ example: 'visa' }),
    last4: z.string().nullable().meta({ example: '4242' }),
    expiryMonth: z.number().int().nullable().meta({ example: 8 }),
    expiryYear: z.number().int().nullable().meta({ example: 2028 }),
    expired: z.boolean().meta({ example: false }),
  })
  .nullable()
  .meta({ description: 'What will be charged; null: nothing saved (a free plan)' });
export const cardAnswerSchema = z.object({ card: cardSchema });
export const cardPageSchema = z.object({ url: z.string().meta({ description: "Stripe's page: send the browser there. Do not store it" }), expiresAt: z.string().meta({ format: 'date-time' }) });
export const cardConfirmSchema = z.object({ updated: z.boolean().meta({ description: 'true: the new card will be charged from now on; false: no finished card page was found', example: true }), card: cardSchema });
export const invoicesSchema = z.object({
  invoices: z.array(z.object({
    id: z.number().int().meta({ example: 12 }),
    number: z.string().nullable().meta({ example: 'A1B2C3D4-0001' }),
    date: z.string().meta({ format: 'date-time' }),
    amount: z.string().nullable().meta({ example: '19.00' }),
    currency: z.string().meta({ example: 'EUR' }),
    status: z.enum(['paid', 'unpaid', 'cancelled']).meta({ example: 'paid' }),
    paidAt: z.string().nullable().meta({ format: 'date-time' }),
    plan: z.string().nullable().meta({ example: 'Premium' }),
  })),
});
export const invoiceLinksSchema = z.object({
  id: z.number().int(),
  url: z.string().nullable().meta({ description: "The invoice on Stripe's page; an unpaid one can be paid there" }),
  pdf: z.string().nullable().meta({ description: 'The PDF' }),
});
export const startCheckoutSchema = z.strictObject({
  planId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).meta({ description: 'From GET /billing/plans', example: 2 }),
  confirmAlreadyPremium: z.boolean().optional().meta({ description: 'true: the student was told that they already have Premium (1,000 XP, a gift, a prize) and still wants to buy', example: false }),
});
export const checkoutStatusSchema = z.object({
  id: z.string().meta({ format: 'uuid', example: '5f0c3a52-6c0e-4b51-9a5d-0c4a6f0e8a11' }),
  status: z.enum(['open', 'processing', 'completed', 'expired', 'failed', 'review']).meta({
    description: '`open`: not paid yet; `processing`: the payment is on its way; `completed`: Premium is open; `expired`: closed without paying; `failed`: the payment did not succeed; `review`: paid, an admin is checking it',
    example: 'completed',
  }),
  planId: z.number().int().meta({ example: 2 }),
  expiresAt: z.string().meta({ format: 'date-time', description: 'The page can be paid until then' }),
});
export const startedCheckoutSchema = checkoutStatusSchema.extend({ url: z.string().meta({ description: "Stripe's payment page: send the browser there. Do not store it", example: 'https://checkout.stripe.com/c/pay/cs_test_...' }) });

const PLAN = { id: 2, name: 'Premium', description: null, amount: '19.00', currency: 'EUR', interval: 'year', intervalCount: 1, free: false, testAccountsOnly: false };
const CARD = { type: 'card', brand: 'visa', last4: '4242', expiryMonth: 8, expiryYear: 2028, expired: false };
const PAGE = { id: '5f0c3a52-6c0e-4b51-9a5d-0c4a6f0e8a11', planId: 2, expiresAt: '2026-12-25T15:30:00.000Z' };
export const CHECKOUT_EXAMPLES = {
  plans: { available: true, plans: [{ ...PLAN, renewsAt: '2027-12-25T14:31:00.000Z' }] },
  subscription: { state: 'active', previousApp: false, plan: PLAN, startedAt: '2026-12-25T14:31:00.000Z', renewsAt: '2027-12-25T14:31:00.000Z', endsAt: null, payment: null, disputed: false, priceChange: null, actions: { cancel: true, resume: false, changeCard: true } },
  cancelled: { state: 'cancelling', previousApp: false, plan: PLAN, startedAt: '2026-12-25T14:31:00.000Z', renewsAt: null, endsAt: '2027-12-25T14:31:00.000Z', payment: null, disputed: false, priceChange: null, actions: { cancel: false, resume: true, changeCard: true } },
  card: { card: CARD },
  cardPage: { url: 'https://checkout.stripe.com/c/setup/cs_test_...', expiresAt: '2026-12-25T15:30:00.000Z' },
  cardConfirmed: { updated: true, card: CARD },
  invoices: { invoices: [{ id: 12, number: 'A1B2C3D4-0001', date: '2026-12-25T14:31:00.000Z', amount: '19.00', currency: 'EUR', status: 'paid', paidAt: '2026-12-25T14:31:05.000Z', plan: 'Premium' }] },
  invoice: { id: 12, url: 'https://invoice.stripe.com/i/...', pdf: 'https://pay.stripe.com/invoice/.../pdf' },
  started: { ...PAGE, status: 'open', url: 'https://checkout.stripe.com/c/pay/cs_test_...' },
  status: { ...PAGE, status: 'completed' },
};
