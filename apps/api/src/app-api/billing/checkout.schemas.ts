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
  plans: z.array(planSchema),
});
export const subscriptionSchema = z.object({
  state: z.enum(SUBSCRIPTION_STATES).meta({
    description: '`none`; `processing`: the first payment is on its way; `active`: it renews; `cancelling`: renewal is off, Premium until `endsAt`; `payment_problem`: a renewal was not paid; `checking`: an admin is looking at it; `ended`',
    example: 'active',
  }),
  plan: planSchema.nullable(),
  startedAt: z.string().nullable().meta({ format: 'date-time' }),
  renewsAt: z.string().nullable().meta({ format: 'date-time', description: 'The next charge; `active` only' }),
  endsAt: z.string().nullable().meta({ format: 'date-time', description: '`cancelling`: Premium stays until then; `ended`: when it ended' }),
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
const PAGE = { id: '5f0c3a52-6c0e-4b51-9a5d-0c4a6f0e8a11', planId: 2, expiresAt: '2026-12-25T15:30:00.000Z' };
export const CHECKOUT_EXAMPLES = {
  plans: { available: true, plans: [PLAN] },
  subscription: { state: 'active', plan: PLAN, startedAt: '2026-12-25T14:31:00.000Z', renewsAt: '2027-12-25T14:31:00.000Z', endsAt: null },
  started: { ...PAGE, status: 'open', url: 'https://checkout.stripe.com/c/pay/cs_test_...' },
  status: { ...PAGE, status: 'completed' },
};
