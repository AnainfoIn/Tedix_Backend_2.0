import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AppApiModule } from '../app-api/app-api.module';
import { AppUsersController } from './app-users/app-users.controller';
import { AppUsersService } from './app-users/app-users.service';
import { MonthlyJobAdminController } from './monthly-job/monthly-job-admin.controller';
import { MonthlyJobAdminService } from './monthly-job/monthly-job-admin.service';
import { AdminUsersController } from './admin-users/admin-users.controller';
import { AdminUsersService } from './admin-users/admin-users.service';
import { AdminAuthController } from './auth/admin-auth.controller';
import { AdminAuthGuard } from './auth/admin-auth.guard';
import { AdminAuthService } from './auth/admin-auth.service';
import { AdminTokenService } from './auth/admin-token.service';
import { LoginRateLimiter } from './auth/login-rate-limiter';
import { CONTENT_CONTROLLERS } from './contents/contents.controller';
import { ContentsService } from './contents/contents.service';
import { AnalyticsController } from './analytics/analytics.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { ContentStatsService } from './dashboard/content-stats.service';
import { NotificationsController } from './notifications/notifications.controller';
import { AnnouncementsService } from './notifications/notifications.service';
import { AlertsController } from './alerts/alerts.controller';
import { AlertsService } from './alerts/alerts.service';
import { LatexController } from './latex/latex.controller';
import { LatexService } from './latex/latex.service';
import { CurriculumController } from './curriculum/curriculum.controller';
import { CurriculumService } from './curriculum/curriculum.service';
import { WeeklyChallengeExercisesController } from './weekly-challenges/weekly-challenge-exercises.controller';
import { WeeklyChallengeExercisesService } from './weekly-challenges/weekly-challenge-exercises.service';
import { CampaignPlanController } from './campaigns/campaign-plan.controller';
import { CampaignPlanService } from './campaigns/campaign-plan.service';
import { ExerciseEditorController } from './exercises/exercise-editor.controller';
import { ExerciseEditorService } from './exercises/exercise-editor.service';
import { TranslationsController } from './translations/translations.controller';
import { TranslationsService } from './translations/translations.service';
import { PageTranslationsController } from './translations/page-translations.controller';
import { PageTranslationsService } from './translations/page-translations.service';
import { GenerateQuestionController } from '../generate-question/generate-question.controller';
import { GenerateQuestionService } from '../generate-question/generate-question.service';
import { ExerciseWriter } from '../generate-question/exercise-writer';
import { RolesController } from './roles/roles.controller';
import { RolesService } from './roles/roles.service';
import { RatingSummaryController } from './records/rating-summary.controller';
import { ShareImageController } from './records/share-image.controller';
import { RECORD_CONTROLLERS } from './records/records.controller';
import { RecordsService } from './records/records.service';
import { TipRewardsController } from './tip-rewards/tip-rewards.controller';
import { TipRewardsService } from './tip-rewards/tip-rewards.service';
import { CampaignRewardsController, MonthlyRewardWinnersController } from './reward-claims/reward-claims.controller';
import { RewardClaimsService } from './reward-claims/reward-claims.service';
import { LanguageUsageController } from './languages/language-usage.controller';
import { LanguageUsageService } from './languages/language-usage.service';
import { AccountController } from './account/account.controller';
import { AccountService } from './account/account.service';
import { BillingCatalogueController } from './billing/billing-catalogue.controller';
import { BillingCatalogueService } from './billing/billing-catalogue.service';
import { BillingPremiumController } from './billing/billing-premium.controller';
import { BillingPremiumService } from './billing/billing-premium.service';
import { BillingPriceChangesController } from './billing/billing-price-changes.controller';
import { BillingPriceChangesService } from './billing/billing-price-changes.service';
import { BillingSubscribersController } from './billing/billing-subscribers.controller';
import { BillingSubscribersService } from './billing/billing-subscribers.service';

/** Admin panel API (replaces ActiveAdmin). Each migrated module adds its admin controllers here. */
@Module({
  // App Users reuse the app's account services (exported by AppApiModule).
  imports: [MailModule, AppApiModule],
  controllers: [AdminAuthController, AccountController, DashboardController, AnalyticsController, RolesController, ShareImageController, AdminUsersController, NotificationsController, AlertsController, LatexController, TranslationsController, PageTranslationsController, ExerciseEditorController, GenerateQuestionController, CurriculumController, WeeklyChallengeExercisesController, CampaignPlanController, TipRewardsController, CampaignRewardsController, MonthlyRewardWinnersController, MonthlyJobAdminController, BillingCatalogueController, BillingSubscribersController, BillingPriceChangesController, BillingPremiumController, LanguageUsageController, AppUsersController, RatingSummaryController, ...CONTENT_CONTROLLERS, ...RECORD_CONTROLLERS],
  providers: [AdminTokenService, AdminAuthGuard, AdminAuthService, LoginRateLimiter, RolesService, AdminUsersService, ContentsService, RecordsService, AnnouncementsService, AlertsService, LatexService, TranslationsService, ExerciseEditorService, GenerateQuestionService, ExerciseWriter, CurriculumService, WeeklyChallengeExercisesService, CampaignPlanService, ContentStatsService, TipRewardsService, RewardClaimsService, LanguageUsageService, PageTranslationsService, AccountService, AppUsersService, MonthlyJobAdminService, BillingCatalogueService, BillingSubscribersService, BillingPriceChangesService, BillingPremiumService],
})
export class AdminModule {}
