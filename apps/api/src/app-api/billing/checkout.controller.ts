import { Body, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiParam } from '@nestjs/swagger';
import { z } from 'zod';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { AppError } from '../common/app-error';
import { ApiData, ApiErrors, ApiJsonBody, ZodPipe } from '../common/validation';
import { cardAnswerSchema, cardConfirmSchema, cardPageSchema, CHECKOUT_EXAMPLES as EX, checkoutStatusSchema, invoiceLinksSchema, invoicesSchema, plansSchema, priceAnswerSchema, startCheckoutSchema, startedCheckoutSchema, subscriptionSchema } from './checkout.schemas';
import { CheckoutService } from './checkout.service';
import { PriceChangeService } from './price-change.service';
import { SubscriptionManageService } from './subscription-manage.service';

const NONE: [number, 'NO_SUBSCRIPTION', string] = [404, 'NO_SUBSCRIPTION', 'No open subscription'];
const WAIT: [number, 'CHECKOUT_PROCESSING', string] = [409, 'CHECKOUT_PROCESSING', 'The first payment is still on its way'];
const DOWN: [number, 'STRIPE_UNAVAILABLE', string] = [502, 'STRIPE_UNAVAILABLE', 'Stripe did not answer: read the subscription again before saying anything, then try again'];

const PRICE_ERRORS: [number, 'NOT_FOUND' | 'PRICE_CHANGE_CLOSED' | 'PRICE_CHANGE_DIFFERENT' | 'NO_SUBSCRIPTION', string][] = [
  [404, 'NOT_FOUND', "No such question, or another student's"],
  [404, 'NO_SUBSCRIPTION', 'No open subscription'],
  [409, 'PRICE_CHANGE_CLOSED', 'The renewal has begun, or the question was taken back: read the subscription again'],
  [409, 'PRICE_CHANGE_DIFFERENT', 'Another amount than the one asked: read the subscription again and show it'],
];

/** Buying Premium: always for the signed-in student. Guests need an account (403 ACCOUNT_REQUIRED). */
@AppApiController('', APP_TAGS.subscription)
@AppAuth()
export class CheckoutController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly manage: SubscriptionManageService,
    private readonly priceChanges: PriceChangeService,
  ) {}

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
      [409, 'PAYMENT_DISPUTED', 'The bank is deciding about an earlier payment'],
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

  @Post('me/subscription/cancel')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Turn renewal off',
    description:
      'Premium stays until the end of the paid period (`state: cancelling`, `endsAt`) and nothing more is charged. When the current period is not paid (a refused renewal), the subscription ends now (`state: ended`). ' +
      'Asking again changes nothing. An email confirms it.',
  })
  @ApiData(200, 'The subscription', subscriptionSchema, EX.cancelled)
  @ApiErrors([NONE, WAIT, DOWN], { validation: false, rateLimit: true })
  async cancel(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.cancel(me.accountId) };
  }

  @Post('me/subscription/resume')
  @HttpCode(200)
  @ApiOperation({ summary: 'Turn renewal on again', description: 'Until the paid period ends, at the price the student already has. Nothing is charged now. After the end, the student buys again.' })
  @ApiData(200, 'The subscription', subscriptionSchema, EX.subscription)
  @ApiErrors([NONE, WAIT, [409, 'RESUME_NOT_POSSIBLE', 'It is over, its end was set by Tedix, or a payment is disputed'], [409, 'PRICE_ANSWER_NEEDED', 'It only renews at the new price: show `priceChange` and its "Accept"'], DOWN], { validation: false, rateLimit: true })
  async resume(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.resume(me.accountId) };
  }

  @Post('me/subscription/price-change/accept')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Accept a higher price',
    description:
      'Only from a button next to `priceChange.statement`, never by itself or from a link. Nothing is charged now: the new price starts with the renewal at `priceChange.from`. It also switches the renewal on. ' +
      'It can be taken back with decline until then. `priceChange.pending: true`: saved, Stripe is asked again by itself.',
  })
  @ApiJsonBody(priceAnswerSchema)
  @ApiData(200, 'The subscription', subscriptionSchema, EX.subscription)
  @ApiErrors([...PRICE_ERRORS, [409, 'RESUME_NOT_POSSIBLE', 'A payment is disputed']], { rateLimit: true })
  async acceptPrice(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(priceAnswerSchema)) body: z.output<typeof priceAnswerSchema>) {
    return { data: await this.priceChanges.answer(me.accountId, true, body) };
  }

  @Post('me/subscription/price-change/decline')
  @HttpCode(200)
  @ApiOperation({ summary: 'Do not accept a higher price', description: 'With `withoutAnswer: renewal_off` the renewal goes off and Premium stays until the paid period ends; with `price_stays` the old price goes on. Also takes an accepted price back, until the renewal.' })
  @ApiJsonBody(priceAnswerSchema)
  @ApiData(200, 'The subscription', subscriptionSchema, EX.cancelled)
  @ApiErrors(PRICE_ERRORS, { rateLimit: true })
  async declinePrice(@CurrentPrincipal() me: AppPrincipal, @Body(new ZodPipe(priceAnswerSchema)) body: z.output<typeof priceAnswerSchema>) {
    return { data: await this.priceChanges.answer(me.accountId, false, body) };
  }

  @Get('me/subscription/card')
  @ApiOperation({ summary: 'The card that will be charged', description: 'Read from Stripe each time; Tedix stores nothing of it. Never the full number or the security code.' })
  @ApiData(200, 'The card', cardAnswerSchema, EX.card)
  @ApiErrors([NONE, WAIT, DOWN], { validation: false })
  async card(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.card(me.accountId) };
  }

  @Post('me/subscription/card')
  @HttpCode(200)
  @ApiOperation({ summary: "Change the card: opens Stripe's page", description: 'Send the browser to `url`. Nothing is charged there. Stripe returns to the web app with `?card=success` or `?card=cancelled`; after `success` call POST /me/subscription/card/confirm.' })
  @ApiData(200, 'The page', cardPageSchema, EX.cardPage)
  @ApiErrors([NONE, WAIT, DOWN], { validation: false, rateLimit: true })
  async cardPage(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.cardPage(me.accountId) };
  }

  @Post('me/subscription/card/confirm')
  @HttpCode(200)
  @ApiOperation({ summary: 'After the card page: use the new card', description: 'No body: the server finds the finished page itself. It also happens from the message of Stripe when the student never comes back.' })
  @ApiData(200, 'The card in use now', cardConfirmSchema, EX.cardConfirmed)
  @ApiErrors([NONE, WAIT, DOWN], { validation: false, rateLimit: true })
  async confirmCard(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.confirmCard(me.accountId) };
  }

  @Get('me/subscription/invoices')
  @ApiOperation({ summary: "The student's invoices, the latest first", description: 'Of every subscription bought here, also ended ones. The links come from GET /me/subscription/invoices/{id}.' })
  @ApiData(200, 'The invoices', invoicesSchema, EX.invoices)
  async invoices(@CurrentPrincipal() me: AppPrincipal) {
    return { data: await this.manage.invoices(me.accountId) };
  }

  @Get('me/subscription/invoices/:id')
  @ApiParam({ name: 'id', type: Number, example: 12 })
  @ApiOperation({ summary: 'The links of one invoice', description: 'Ask when the student taps it and open the link at once: links expire, and anybody who has one can open the invoice.' })
  @ApiData(200, 'The links', invoiceLinksSchema, EX.invoice)
  @ApiErrors([[404, 'NOT_FOUND', "No such invoice, or another student's"], DOWN], { validation: false })
  async invoice(@CurrentPrincipal() me: AppPrincipal, @Param('id') id: string) {
    if (!/^[1-9]\d{0,15}$/.test(id)) throw new AppError(404, 'NOT_FOUND');
    return { data: await this.manage.invoice(me.accountId, Number(id)) };
  }
}
