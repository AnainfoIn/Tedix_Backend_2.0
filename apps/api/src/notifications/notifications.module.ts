import { Global, Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AnnouncementSenderService } from './announcement-sender.service';
import { NotificationEmailsService } from './notification-emails.service';
import { NotificationScheduleService } from './notification-schedule.service';
import { NotificationsService } from './notifications.service';

/** Notifications of students and admins (docs/APP_API.md, Notifications). Global: any feature of the app or the admin API can notify. */
@Global()
@Module({
  imports: [MailModule],
  providers: [NotificationsService, NotificationEmailsService, NotificationScheduleService, AnnouncementSenderService],
  exports: [NotificationsService, NotificationEmailsService, NotificationScheduleService, AnnouncementSenderService],
})
export class NotificationsModule {}
