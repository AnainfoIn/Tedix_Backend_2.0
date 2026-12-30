import { loadEnv } from '../config/env';
import { EMAILS, EmailName, fill, renderEmail } from './email-templates';
import { MailService, SmtpTransport } from './mail.service';

const brand = { footerAddress: 'Tedix, Cluj-Napoca', websiteUrl: 'https://app.tedix.eu/', social: { tiktok: 'https://www.tiktok.com/@tedix', instagram: 'https://instagram.com/tedix' } };
const values = { name: 'Maria', url: 'https://app.tedix.eu/EmailLogin?token=ev_abc', validFor: '24 hours' };

describe('email templates', () => {
  it.each(Object.keys(EMAILS) as EmailName[])('%s: fills every placeholder and attaches only the images it shows', (name) => {
    const email = renderEmail(name, { ...values, detail: 'n***w@example.com', headline: 'What happened' }, brand);
    expect(email.subject).toBe(EMAILS[name].subject);
    expect(email.html).not.toMatch(/\{\{/);
    expect(email.text).not.toMatch(/\{\{/);
    // The parent's email greets the parent and names the child; an admin is greeted without a name; every other email greets the student.
    expect(email.html).toContain(name === 'parent-consent' ? 'Maria won a prize on Tedix' : name.startsWith('admin-') ? 'Hello!' : 'Hello, Maria!');
    expect(email.html).toContain('Tedix, Cluj-Napoca');
    if (EMAILS[name].kind === 'link') {
      expect(email.html).toContain('href="https://app.tedix.eu/EmailLogin?token=ev_abc"');
      expect(email.html).toContain(`>${EMAILS[name].buttonLabel}</a>`);
      expect(email.text).toContain('https://app.tedix.eu/EmailLogin?token=ev_abc');
      // The question about a price does not expire with its link: the text says until when.
      if (!name.startsWith('premium-price')) expect(email.text).toContain('24 hours');
    } else if (EMAILS[name].kind === 'page') {
      // A button to a page of the app: nothing that expires.
      expect(email.html).toContain(`>${EMAILS[name].buttonLabel}</a>`);
      expect(email.text).toContain(values.url);
      expect(email.text).not.toContain('expires');
    } else {
      // A notice has no button and no link with a token.
      expect(email.html).not.toContain('token=ev_abc');
      expect(email.text).not.toContain('token=ev_abc');
    }
    if (name === 'email-changed') expect(email.text).toContain('n***w@example.com');
    const cids = email.attachments!.map((a) => a.cid).sort();
    const hero = ['verify-email', 'premium-active', 'premium-gift', 'prize-won', 'prize-shipped', 'account-reactivated'].includes(name) ? 'tedix-bear-wave' : 'tedix-bear-notes';
    expect(cids).toEqual(['tedix-instagram', 'tedix-logo', 'tedix-tiktok', hero].sort()); // no X: its link isn't set
    for (const a of email.attachments!) expect(a.content.subarray(1, 4).toString()).toBe('PNG');
  });

  it('escapes values and refuses placeholders without a value', () => {
    const email = renderEmail('verify-email', { ...values, name: '<b>Ana</b>', url: 'https://x.eu/a?token=1&b="2"' }, brand);
    expect(email.html).toContain('Hello, &lt;b&gt;Ana&lt;/b&gt;!');
    expect(email.html).toContain('href="https://x.eu/a?token=1&amp;b=&quot;2&quot;"');
    expect(email.text).toContain('Hello, <b>Ana</b>!'); // plain text is not HTML
    expect(() => fill('Hi {{who}}', {}, true)).toThrow('placeholder without a value: who');
    expect(renderEmail('reset-password', values, { ...brand, social: {} }).html).not.toContain('cid:tedix-tiktok');
  });
});

describe('MailService', () => {
  const env = (extra: Record<string, string> = {}) =>
    loadEnv({ ADMIN_JWT_SECRET: 'admin-secret-admin-secret-admin-secret', DATABASE_URL: 'x', SMTP_ADDRESS: 'smtp.example.test', ...extra } as NodeJS.ProcessEnv);
  const capture = () => {
    const sent: Array<Record<string, unknown>> = [];
    const transport: SmtpTransport = { sendMail: async (m) => sent.push(m) };
    return { sent, transport };
  };
  const nodeEnv = process.env.NODE_ENV;
  afterEach(() => (process.env.NODE_ENV = nodeEnv));

  it('sends rendered emails over SMTP with the inline images', async () => {
    const mail = new MailService(env({ MAIL_FROM: 'Tedix <onboarding@resend.dev>' }));
    const { sent, transport } = capture();
    mail.useTransport(transport);
    expect(await mail.sendTemplate('student@example.com', 'verify-email', values)).toBe(true);
    expect(sent[0]).toMatchObject({ from: 'Tedix <onboarding@resend.dev>', to: 'student@example.com', subject: 'Verify your email address' });
    expect((sent[0].attachments as Array<{ cid: string }>).map((a) => a.cid)).toContain('tedix-logo');
  });

  it('sends every email to MAIL_REDIRECT_ALL_TO locally, but never in production', async () => {
    process.env.NODE_ENV = 'development';
    const local = new MailService(env({ MAIL_REDIRECT_ALL_TO: 'Me@Example.com' }));
    const a = capture();
    local.useTransport(a.transport);
    await local.sendTemplate('student@example.com', 'reset-password', values);
    expect(a.sent[0]).toMatchObject({ to: 'me@example.com', subject: '[to student@example.com] Reset your Tedix password' });

    process.env.NODE_ENV = 'production';
    const prod = new MailService(env({ MAIL_REDIRECT_ALL_TO: 'me@example.com' }));
    const b = capture();
    prod.useTransport(b.transport);
    await prod.sendTemplate('student@example.com', 'reset-password', values);
    expect(b.sent[0]).toMatchObject({ to: 'student@example.com', subject: 'Reset your Tedix password' });
  });

  it('reports a failed send instead of throwing', async () => {
    const mail = new MailService(env());
    mail.useTransport({ sendMail: async () => Promise.reject(new Error('535 auth failed')) });
    expect(await mail.sendTemplate('a@example.com', 'verify-email', values)).toBe(false);
  });

  it('only sends over SMTP when it is configured, and checks the footer links', () => {
    expect(loadEnv({ ADMIN_JWT_SECRET: 'admin-secret-admin-secret-admin-secret' } as NodeJS.ProcessEnv).mail.transport).toBe('log');
    expect(() => env({ MAIL_TIKTOK_URL: 'javascript:alert(1)' })).toThrow('MAIL_TIKTOK_URL must be an https:// link');
  });
});
