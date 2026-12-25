import { Headers, HttpCode, Post, Req } from '@nestjs/common';
import { ApiHeader, ApiOperation } from '@nestjs/swagger';
import { Request } from 'express';
import { APP_TAGS, AppApiController } from '../common/app-api.decorators';
import { ApiErrors } from '../common/validation';
import { StripeEventsService } from './stripe-events.service';

/** The path whose body stays as the exact bytes received (setup-app.ts): the signature covers them. */
export const STRIPE_WEBHOOK_PATH = '/api/v1/webhooks/stripe';

@AppApiController('webhooks/stripe', APP_TAGS.subscription)
export class StripeWebhookController {
  constructor(private readonly events: StripeEventsService) {}

  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: 'Called by Stripe only', description: 'Stripe\'s signed messages. The app never calls it. Each message is saved once and answered at once; what it is about is then read from Stripe.' })
  @ApiHeader({ name: 'Stripe-Signature', required: true, description: 'Made by Stripe with the signing secret of this address' })
  @ApiErrors(
    [
      [400, 'STRIPE_SIGNATURE_INVALID', 'Not signed by Stripe, changed on the way, or older than 5 minutes'],
      [400, 'STRIPE_EVENT_INVALID', 'Signed, but not a snapshot event'],
      [400, 'STRIPE_WRONG_MODE', 'A Test message on a Live server, or the reverse'],
      [503, 'STRIPE_NOT_CONFIGURED', 'The key, the signing secret or DB change 031 is missing: Stripe sends it again later'],
    ],
    { validation: false },
  )
  async receive(@Req() req: Request, @Headers('stripe-signature') signature?: string) {
    await this.events.receive(req.body, signature);
    return { received: true };
  }
}
