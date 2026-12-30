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
    return (await this.attempt(original)).sent;
  }

  /** One try, with why it failed and whether another try makes sense (NotificationEmailsService tries again). */
  async attempt(original: MailMessage): Promise<{ sent: true } | { sent: false; reason: string; final: boolean }> {
    // Guest accounts (app-api/guest) have a reserved address that can never receive mail.
    if (/@guest\.invalid$/i.test(original.to)) {
      this.logger.warn('Email to a guest account address not sent');
      return { sent: false, reason: 'A guest has no email address', final: true };
    }
    const message = this.redirect(original);
    const transport = this.env.mail.transport;
    try {
      if (transport === 'memory') {
        this.sent.push(message);
        return { sent: true };
      }
      if (transport === 'log') {
        this.logger.log(`Email to ${message.to}: "${message.subject}"\n${message.text}`);
        return { sent: true };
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
      return { sent: true };
    } catch (e) {
      this.logger.error(`Email "${message.subject}" to ${message.to} failed: ${(e as Error).message}`);
      return { sent: false, ...failureOf(e) };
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

/**
 * Why an email was not sent, in words for Admin. `final`: the address itself was refused, so trying again cannot help. Everything else can pass:
 * a full mailbox, a server that does not answer, a wrong mail setting.
 */
export function failureOf(error: unknown): { reason: string; final: boolean } {
  const e = (error ?? {}) as { code?: string; responseCode?: number; response?: string };
  const code = Number(e.responseCode) || null;
  if (code === 452 || code === 552 || /mailbox (is )?full|quota/i.test(e.response ?? '')) return { reason: 'The mailbox is full', final: false };
  if (e.code === 'EENVELOPE' && code !== null && [550, 551, 553, 556].includes(code)) return { reason: 'The mail server says that this address does not exist or takes no email', final: true };
  if (e.code === 'EAUTH' || code === 535) return { reason: 'The mail server refused the sign-in of Tedix', final: false };
  if (['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND'].includes(e.code ?? '')) return { reason: 'The mail server did not answer', final: false };
  return { reason: code ? `The mail server refused the email (${code})` : 'The email could not be sent', final: false };
}
