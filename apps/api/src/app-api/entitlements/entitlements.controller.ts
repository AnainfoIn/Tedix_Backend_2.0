import { Get } from '@nestjs/common';
import { ApiOperation } from '@nestjs/swagger';
import { MAX_ATTEMPTS } from '../campaign-arena/campaign-arena.rules';
import { CampaignArenaService } from '../campaign-arena/campaign-arena.service';
import { AppApiController, AppAuth, APP_TAGS } from '../common/app-api.decorators';
import { AppPrincipal, CurrentPrincipal } from '../common/app-auth.guard';
import { ApiData } from '../common/validation';
import { PREMIUM_EXAMPLE, premiumSchema } from './entitlements.schemas';
import { EntitlementsService } from './entitlements.service';

/** What the signed-in student has: always their own. Read only; guests need an account (403 ACCOUNT_REQUIRED). */
@AppApiController('me/premium', APP_TAGS.subscription)
@AppAuth()
export class EntitlementsController {
  constructor(
    private readonly entitlements: EntitlementsService,
    private readonly arenas: CampaignArenaService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'Freemium, Learning Premium or Paid Premium, and what it opens',
    description:
      'For the plan card and the benefits. Learning Premium (1,000 XP) and Paid Premium give the same. Premium changes two things only: ' +
      'Periodic Arena is unlimited (Freemium: 3 competitions in all, 3 attempts each) and Special Arena opens with 5 Shadows. Everything else is unlimited for everybody. ' +
      'The server checks the same rules again when a competition starts. Guests get 403 ACCOUNT_REQUIRED.',
  })
  @ApiData(200, 'What the student has now', premiumSchema, PREMIUM_EXAMPLE)
  async premium(@CurrentPrincipal() me: AppPrincipal) {
    const [e, periodic, special] = await Promise.all([this.entitlements.of(me.accountId), this.arenas.access('periodic', me.accountId), this.arenas.access('special', me.accountId)]);
    const { shadows, shadowsNeeded } = special.subscription.learningProgress;
    return {
      data: {
        ...e,
        paid: { ...e.paid, until: e.paid.until?.toISOString() ?? null },
        periodicArena: { unlimited: periodic.subscription.active, freeCompetitions: periodic.freeEntries, attemptsPerCompetition: MAX_ATTEMPTS },
        specialArena: { unlocked: special.subscription.active && shadows >= shadowsNeeded, shadows, shadowsNeeded },
      },
    };
  }
}
