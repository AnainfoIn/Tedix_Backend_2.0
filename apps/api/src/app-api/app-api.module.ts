import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AccountsRepository } from './accounts/accounts.repository';
import { DefaultUnitService } from './accounts/default-unit.service';
import { LoginEffectsService } from './accounts/login-effects.service';
import { SessionService } from './accounts/session.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { AppNotificationsController } from './notifications/app-notifications.controller';
import { AppNotificationsService } from './notifications/app-notifications.service';
import { RenewalReminderService } from './billing/renewal-reminder.service';
import { ParentConsentController } from './parent-consent/parent-consent.controller';
import { ParentConsentService } from './parent-consent/parent-consent.service';
import { TipCompetitionsController } from './tip-competitions/tip-competitions.controller';
import { TipCompetitionsService } from './tip-competitions/tip-competitions.service';
import { GoogleAuthService } from './auth/google-auth.service';
import { GoogleIdTokenService, GoogleKeysService } from './auth/google-id-token.service';
import { PasswordResetService } from './auth/password-reset.service';
import { AppAuthGuard } from './common/app-auth.guard';
import { RateLimiterService } from './common/rate-limiter.service';
import { MasterDataController } from './master-data/master-data.controller';
import { MasterDataService } from './master-data/master-data.service';
import { SignupController } from './signup/signup.controller';
import { SignupService } from './signup/signup.service';
import { AccessTokenService } from './tokens/access-token.service';
import { AuthTokensService } from './tokens/auth-tokens.service';
import { SignupTokenService } from './tokens/signup-token.service';
import { ContentVersionsService } from './lesson/content-versions.service';
import { LessonController } from './lesson/lesson.controller';
import { LessonService } from './lesson/lesson.service';
import { XpService } from './xp/xp.service';
import { CurriculumController } from './curriculum/curriculum.controller';
import { CurriculumSearchService } from './curriculum/curriculum-search.service';
import { CurriculumService } from './curriculum/curriculum.service';
import { AccountDeletionService } from './account/account-deletion.service';
import { AccountController, EmailChangeLinkController } from './account/account.controller';
import { EmailChangeService } from './account/email-change.service';
import { PasswordChangeService } from './account/password-change.service';
import { ProfileUpdateService } from './account/profile-update.service';
import { StripeCustomerService } from './account/stripe-customer.service';
import { ContactService } from './info/contact.service';
import { ContactController, PagesController } from './info/info.controller';
import { PagesService } from './info/pages.service';
import { BananaRewardsController, BaseAvatarController } from './banana-rewards/banana-rewards.controller';
import { BananaRewardsService } from './banana-rewards/banana-rewards.service';
import { ShadowDisplayService } from './shadow-display/shadow-display.service';
import { CollectionController } from './collection/collection.controller';
import { ShareImageFilesService } from './shares-and-feedback/share-image-files.service';
import { PublicSharesController, ShareImagesController } from './shares-and-feedback/share-images.controller';
import { ShareImagesService } from './shares-and-feedback/share-images.service';
import { SharingController } from './shares-and-feedback/sharing.controller';
import { SharingService } from './shares-and-feedback/sharing.service';
import { StudentFeedbackController } from './shares-and-feedback/student-feedback.controller';
import { StudentFeedbackService } from './shares-and-feedback/student-feedback.service';
import { CollectionService } from './collection/collection.service';
import { ProfileController } from './profile/profile.controller';
import { StatsController } from './stats/stats.controller';
import { StatsService } from './stats/stats.service';
import { StreakController } from './streak/streak.controller';
import { StreakService } from './streak/streak.service';
import { EntitlementsController } from './entitlements/entitlements.controller';
import { EntitlementsService } from './entitlements/entitlements.service';
import { PremiumGrantsService } from './entitlements/premium-grants.service';
import { CheckoutController } from './billing/checkout.controller';
import { CheckoutService } from './billing/checkout.service';
import { DisputeService } from './billing/dispute.service';
import { PreviousAppService } from './billing/previous-app.service';
import { PriceChangeService } from './billing/price-change.service';
import { SubscriptionManageService } from './billing/subscription-manage.service';
import { StripeWriter } from './billing/stripe-writer';
import { SubscriptionSyncService } from './billing/subscription-sync.service';
import { CatalogueSyncService } from './billing/catalogue-sync.service';
import { StripeEventsService } from './billing/stripe-events.service';
import { StripeReader } from './billing/stripe-reader';
import { StripeWebhookController } from './billing/stripe-webhook.controller';
import { ProfileService } from './profile/profile.service';
import { PuzzleMixController } from './puzzle-mix/puzzle-mix.controller';
import { PuzzleMixService } from './puzzle-mix/puzzle-mix.service';
import { ShadowRewardService } from './rewards/shadow-reward.service';
import { TrainingArenaController } from './training-arena/training-arena.controller';
import { TrainingArenaService } from './training-arena/training-arena.service';
import { PracticeService } from './practice/practice.service';
import { WeeklyChallengeController } from './weekly-challenge/weekly-challenge.controller';
import { WeeklyChallengeService } from './weekly-challenge/weekly-challenge.service';
import { PeriodicArenaController, SpecialArenaController } from './campaign-arena/campaign-arena.controller';
import { CampaignResultsService } from './campaign-arena/campaign-results.service';
import { CampaignArenaService } from './campaign-arena/campaign-arena.service';
import { SponsorsController } from './sponsors/sponsors.controller';
import { SponsorsService } from './sponsors/sponsors.service';
import { GuestAccountsRepository } from './guest/guest-accounts.repository';
import { GuestAhaService } from './guest/guest-aha.service';
import { GuestCleanupService } from './guest/guest-cleanup.service';
import { GuestController } from './guest/guest.controller';
import { GuestDefaultsService } from './guest/guest-defaults.service';
import { GuestService } from './guest/guest.service';
import { MonthlyAchievementsController } from './achievements/monthly-achievements.controller';
import { MonthlyAchievementsService } from './achievements/monthly-achievements.service';
import { MonthlyJobService } from './achievements/monthly-job.service';
import { CompetitionPrizesService } from './prizes/competition-prizes.service';
import { MonthlyPrizesService } from './prizes/monthly-prizes.service';
import { PrizeClaimService } from './prizes/prize-claims.service';
import { CompetitionPrizesController, MonthlyPrizesController } from './prizes/prizes.controller';

/**
 * The app API (/api/v1): what the Tedix app calls. Separate from the admin API (/admin/api):
 * its own tokens (APP_JWT_SECRET), guard, error format and Swagger groups.
 * New app areas: a folder with controller + service + schemas, registered here.
 */
@Module({
  imports: [MailModule],
  controllers: [AppNotificationsController, MasterDataController, SignupController, AuthController, ProfileController, EntitlementsController, StripeWebhookController, CheckoutController, StreakController, CurriculumController, LessonController, PuzzleMixController, TrainingArenaController, WeeklyChallengeController, PeriodicArenaController, SpecialArenaController, SponsorsController, TipCompetitionsController, ParentConsentController, AccountController, EmailChangeLinkController, PagesController, ContactController, GuestController, CollectionController, StatsController, BananaRewardsController, BaseAvatarController, SharingController, ShareImagesController, PublicSharesController, StudentFeedbackController, MonthlyAchievementsController, CompetitionPrizesController, MonthlyPrizesController],
  providers: [
    AccountsRepository,
    DefaultUnitService,
    LoginEffectsService,
    SessionService,
    AuthService,
    TipCompetitionsService,
    ParentConsentService,
    GoogleAuthService,
    GoogleIdTokenService,
    GoogleKeysService,
    PasswordResetService,
    MasterDataService,
    SignupService,
    AccessTokenService,
    AuthTokensService,
    SignupTokenService,
    RateLimiterService,
    AppAuthGuard,
    ContentVersionsService,
    LessonService,
    XpService,
    EntitlementsService,
    PremiumGrantsService,
    StripeReader,
    CatalogueSyncService,
    StripeEventsService,
    StripeWriter,
    SubscriptionSyncService,
    CheckoutService,
    SubscriptionManageService,
    DisputeService,
    PriceChangeService,
    PreviousAppService,
    ProfileService,
    StreakService,
    ProfileUpdateService,
    EmailChangeService,
    PasswordChangeService,
    AccountDeletionService,
    StripeCustomerService,
    PagesService,
    ContactService,
    PracticeService,
    PuzzleMixService,
    TrainingArenaService,
    WeeklyChallengeService,
    CampaignArenaService,
    CampaignResultsService,
    SponsorsService,
    ShadowRewardService,
    CollectionService,
    BananaRewardsService,
    ShadowDisplayService,
    StatsService,
    SharingService,
    ShareImagesService,
    ShareImageFilesService,
    StudentFeedbackService,
    MonthlyAchievementsService,
    MonthlyJobService,
    PrizeClaimService,
    CompetitionPrizesService,
    MonthlyPrizesService,
    CurriculumService,
    CurriculumSearchService,
    GuestAccountsRepository,
    GuestDefaultsService,
    GuestCleanupService,
    GuestService,
    GuestAhaService,
    AppNotificationsService,
    RenewalReminderService,
  ],
  // The admin panel's App Users reuse the account rules and flows of the app (one implementation of each).
  exports: [EntitlementsService, PremiumGrantsService, StripeReader, StripeWriter, CatalogueSyncService, SubscriptionSyncService, SubscriptionManageService, CheckoutService, PriceChangeService, PreviousAppService, StripeEventsService, XpService, AccountsRepository, AuthTokensService, PasswordResetService, SignupService, AccountDeletionService, ShareImagesService, StripeCustomerService, GuestAccountsRepository, MonthlyJobService, ParentConsentService],
})
export class AppApiModule {}
