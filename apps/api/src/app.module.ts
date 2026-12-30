import { Module } from '@nestjs/common';
import { AdminModule } from './admin/admin.module';
import { AppApiModule } from './app-api/app-api.module';
import { EnvModule } from './config/env.module';
import { HealthController } from './health/health.controller';
import { NotificationsModule } from './notifications/notifications.module';
import { PrismaModule } from './prisma/prisma.module';
import { StorageModule } from './storage/storage.module';

@Module({
  imports: [EnvModule, PrismaModule, StorageModule, NotificationsModule, AdminModule, AppApiModule],
  controllers: [HealthController],
})
export class AppModule {}
