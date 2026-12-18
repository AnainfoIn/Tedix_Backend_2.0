import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppEnv } from '../config/env';
import { APP_ENV } from '../config/env.module';
import { EmailBrand, EmailName, EmailValues, renderEmail } from './email-templates';

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
  text: string;
  /** Inline images referenced in the HTML as cid:<cid>. */
  attachments?: Array<{ filename: string; content: Buffer; cid: string; contentType: string }>;
}

export interface SmtpTransport {
  sendMail(message: Record<string, unknown>): Promise<unknown>;
}

/**
 * Sends the app's emails. MAIL_TRANSPORT:
 * - smtp: through SMTP_ADDRESS / SMTP_PORT / SMTP_USERNAME / SMTP_PASSWORD with the `nodemailer`
 *   package (Dev/Prod: the same SMTP as Rails; local testing: see docs/APP_API.md, "Test emails");
 * - log: writes each email (with its links) to the server log;
 * - memory: keeps them in `sent`, for the tests.
 * Default: smtp when SMTP_ADDRESS is set, otherwise log, so nothing is sent until SMTP is configured.
 * MAIL_REDIRECT_ALL_TO (local only, ignored in production) sends every email to one test inbox.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger('Mail');
  private smtp: SmtpTransport | null = null;
  /** memory transport: the emails sent so far (tests read them). */
  readonly sent: MailMessage[] = [];

  constructor(@Inject(APP_ENV) private readonly env: AppEnv) {}

  onModuleInit() {
    const { transport, redirectAllTo } = this.env.mail;
    if (this.production && redirectAllTo) this.logger.warn('MAIL_REDIRECT_ALL_TO is ignored in production: emails go to their real recipients.');
    if (transport === 'log' && this.production) this.logger.warn('No SMTP_ADDRESS: emails are written to the log, not sent.');
    if (transport === 'smtp' && !this.production) {
      this.logger.warn(
        this.redirectTo
          ? `Local SMTP: every email goes to ${this.redirectTo} (MAIL_REDIRECT_ALL_TO).`
          : 'Local SMTP without MAIL_REDIRECT_ALL_TO: emails go to their real recipients. Set it when the database has real users.',
      );
    }
  }

  /** Footer and links of the app's emails. */
  brand(): EmailBrand {
    return { footerAddress: this.env.mail.footerAddress, websiteUrl: this.env.app.webUrl ?? 'https://tedix.eu', social: this.env.mail.social };
  }

  /** Renders a template email and sends it. */
  sendTemplate(to: string, name: EmailName, values: EmailValues): Promise<boolean> {
    return this.send({ to, ...renderEmail(name, values, this.brand()) });
  }

  /** Sends one email. Returns false (and logs why) instead of throwing, so a mail outage never loses an account. */
  async send(original: MailMessage): Promise<boolean> {
    // Guest accounts (app-api/guest) have a reserved address that can never receive mail.
    if (/@guest\.invalid$/i.test(original.to)) {
      this.logger.warn('Email to a guest account address not sent');
      return false;
    }
    const message = this.redirect(original);
    const transport = this.env.mail.transport;
    try {
      if (transport === 'memory') {
        this.sent.push(message);
        return true;
      }
      if (transport === 'log') {
        this.logger.log(`Email to ${message.to}: "${message.subject}"\n${message.text}`);
        return true;
      }
      await this.smtpTransport().sendMail({
        from: this.env.mail.from,
        to: message.to,
        subject: message.subject,
        html: message.html,
        text: message.text,
        attachments: message.attachments,
      });
      this.logger.log(`Email "${message.subject}" sent to ${message.to}`);
      return true;
    } catch (e) {
      this.logger.error(`Email "${message.subject}" to ${message.to} failed: ${(e as Error).message}`);
      return false;
    }
  }

  /** Tests: use this transport instead of nodemailer. */
  useTransport(transport: SmtpTransport) {
    this.smtp = transport;
  }

  private get production() {
    return process.env.NODE_ENV === 'production';
  }

  private get redirectTo(): string | null {
    return this.production ? null : this.env.mail.redirectAllTo;
  }

  private redirect(message: MailMessage): MailMessage {
    const to = this.redirectTo;
    if (!to || to === message.to.toLowerCase()) return message;
    return { ...message, to, subject: `[to ${message.to}] ${message.subject}` };
  }

  private smtpTransport(): SmtpTransport {
    if (this.smtp) return this.smtp;
    const { host, port, user, password, secure } = this.env.mail.smtp;
    if (!host) throw new Error('SMTP_ADDRESS is not set');
    let nodemailer: { createTransport(options: Record<string, unknown>): SmtpTransport };
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      nodemailer = require('nodemailer');
    } catch {
      throw new Error('The nodemailer package is not installed (npm install nodemailer -w apps/api)');
    }
    this.smtp = nodemailer.createTransport({ host, port, secure, auth: user ? { user, pass: password } : undefined });
    return this.smtp;
  }
}
