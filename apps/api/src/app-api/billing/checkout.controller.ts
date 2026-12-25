import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { AppError } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { CHECKOUT_EXAMPLES as EX, checkoutStatusSchema, plansSchema, startCheckoutSchema, startedCheckoutSchema, subscriptionSchema } from './checkout.schemas';
import { CheckoutService } from './checkout.service';

/** Buying Premium: always for the signed-in student. Guests need an account (403 ACCOUNT_REQUIRED). */
@AppApiController('', APP_TAGS.subscription)
@AppAuth()
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Get('billing/plans')
  @ApiOperation({ summary: 'The plans this student can buy', description: 'Only prices an admin put on sale. Accounts on the admins\' test list also see the ones for test accounts (`testAccountsOnly`).' })
  @ApiData(200, 'The plans', plansSchema, EX.plans)
  async plans(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.checkout.plans(me.accountId) };
  }

  @Get('me/subscription')
  @ApiOperation({ summary: "The student's subscription", description: 'The open one, else the last one. Whether the student has Premium, and why, is GET /me/premium: a gift, a prize or 1,000 XP are not subscriptions.' })
  @ApiData(200, 'The subscription', subscriptionSchema, EX.subscription)
  async subscription(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.checkout.subscription(me.accountId) };
  }

  @Post('me/subscription/checkout')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Buy a plan: opens a payment page of Stripe',
    description:
      'Send the browser to `url`. The card is typed there and never reaches Tedix. Stripe sends the student back to the web app with `?checkout=<id>&result=success` or `result=cancelled`: ' +
      '**never open anything because of `result`**, ask GET /me/subscription/checkout/{id}. Asking again while a page is open answers the same page; another plan closes it and opens a new one. A page can be paid for one hour.',
  })
  @ApiJsonBody(startCheckoutSchema)
  @ApiData(200, 'The payment page', startedCheckoutSchema, EX.started)
  @ApiErrors(
    [
      [404, 'PLAN_NOT_AVAILABLE', 'Not on sale, or not for this account'],
      [409, 'SUBSCRIPTION_EXISTS', 'The student already has a subscription: show it'],
      [409, 'CHECKOUT_PROCESSING', 'A payment is on its way: wait for it'],
      [409, 'ALREADY_PREMIUM', 'Premium from 1,000 XP, a gift or a prize: tell the student, then send `confirmAlreadyPremium: true`'],
      [502, 'STRIPE_UNAVAILABLE', 'Stripe did not answer: nothing was charged, try again'],
      [503, 'CHECKOUT_NOT_AVAILABLE', 'Buying is switched off'],
    ],
    { rateLimit: true },
  )
  async start(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(startCheckoutSchema)) body: z.output<typeof startCheckoutSchema>) {
    return { data: await this.checkout.start(me.accountId, body) };
  }

  @Get('me/subscription/checkout/:id')
  @ApiParam({ name: 'id', type: String, example: EX.status.id })
  @ApiOperation({
    summary: 'After the payment page: is Premium open?',
    description: 'Ask every 3 seconds while `open` or `processing`, for about a minute; then say "Your payment is on its way, we will email you". The server asks Stripe itself. `completed`: read GET /me/premium again.',
  })
  @ApiData(200, 'Where the payment is', checkoutStatusSchema, EX.status)
  @ApiErrors([[404, 'NOT_FOUND', "No such payment page, or another student's"]], { validation: false })
  async status(@CurrentPrincipal() me: AppPrincipal, @Param('id') id: string) {
    if (!z.uuid().safeParse(id).success) throw new AppError(404, 'NOT_FOUND');
    return { data: await this.checkout.status(me.accountId, id) };
  }
}
