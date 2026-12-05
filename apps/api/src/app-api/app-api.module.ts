import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AccountsRepository } from './accounts/accounts.repository';
import { DefaultUnitService } from './accounts/default-unit.service';
import { LoginEffectsService } from './accounts/login-effects.service';
import { SessionService } from './accounts/session.service';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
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

/**
 * The app API (/api/v1): what the Tedix app calls. Separate from the admin API (/admin/api):
 * its own tokens (APP_JWT_SECRET), guard, error format and Swagger groups.
 * New app areas: a folder with controller + service + schemas, registered here.
 */
@Module({
  imports: [MailModule],
  controllers: [MasterDataController, SignupController, AuthController],
  providers: [
    AccountsRepository,
    DefaultUnitService,
    LoginEffectsService,
    SessionService,
    AuthService,
    PasswordResetService,
    MasterDataService,
    SignupService,
    AccessTokenService,
    AuthTokensService,
    SignupTokenService,
    RateLimiterService,
    AppAuthGuard,
  ],
})
export class AppApiModule {}
