import { readFileSync } from 'fs';
import { join } from 'path';
import { MailMessage } from './mail.service';

/**
 * The app's emails, rendered from the files in ./templates (HTML + plain text) with the images in
 * ./assets attached inline (cid:), the way Rails sends them. Design: the Figma "Activation Email";
 * the password email uses the same layout. To add an email: add <name>.html and <name>.txt (the
 * part between the logo and the footer), then an entry in EMAILS.
 *
 * `link` emails have a button (the link) that expires; `notice` emails only tell the user something happened;
 * `page` emails also have a button to a page of the app (no private link, nothing expires).
 *
 * Placeholders: {{name}} is HTML-escaped, {{{name}}} is inserted as is (only for our own HTML).
 * A placeholder without a value is an error, so a typo can't send "{{name}}" to a user.
 */

const TEMPLATE_DIR = join(__dirname, 'templates');
const ASSET_DIR = join(__dirname, 'assets');

/** Inline images: cid → file in ./assets (copied from the Rails app's email images). */
const IMAGES: Record<string, string> = {
  'tedix-logo': 'logo.png',
  'tedix-bear-wave': 'bear.png',
  'tedix-bear-notes': 'nerd_bear.png',
  'tedix-tiktok': 'tiktok.png',
  'tedix-x': 'x.png',
  'tedix-instagram': 'instagram.png',
};

export const EMAILS = {
  'verify-email': {
    kind: 'link',
    subject: 'Verify your email address',
    preheader: 'One tap to verify your email and start your Tedix journey.',
    buttonLabel: 'Verify',
  },
  'reset-password': {
    kind: 'link',
    subject: 'Reset your Tedix password',
    preheader: 'Choose a new password for your Tedix account.',
    buttonLabel: 'Reset password',
  },
  'confirm-email-change': {
    kind: 'link',
    subject: 'Confirm your new Tedix email',
    preheader: 'One tap to make this your Tedix sign-in email.',
    buttonLabel: 'Confirm email',
  },
  'parent-consent': {
    kind: 'link',
    subject: 'Please confirm your child\'s Tedix prize',
    preheader: 'Your child won a prize on Tedix: confirm so we can send it to you.',
    buttonLabel: 'Review and confirm',
  },
  'email-changed': {
    kind: 'notice',
    subject: 'Your Tedix sign-in email was changed',
    preheader: 'The email address of your Tedix account was changed.',
    buttonLabel: '',
  },
  'password-changed': {
    kind: 'notice',
    subject: 'Your Tedix password was changed',
    preheader: 'The password of your Tedix account was just changed.',
    buttonLabel: '',
  },
  'premium-active': {
    kind: 'notice',
    subject: 'Your Tedix Premium is active',
    preheader: 'Thank you! Your Tedix Premium is open.',
    buttonLabel: '',
  },
  'premium-payment-failed': {
    kind: 'notice',
    subject: 'Your Tedix Premium payment did not go through',
    preheader: 'Your Premium stays open for a few more days.',
    buttonLabel: '',
  },
  'premium-payment-ended': {
    kind: 'notice',
    subject: 'Your paid Tedix Premium has ended',
    preheader: 'The renewal was not paid.',
    buttonLabel: '',
  },
  'premium-dispute-ended': {
    kind: 'notice',
    subject: 'Your paid Tedix Premium has ended',
    preheader: 'The bank returned the payment.',
    buttonLabel: '',
  },
  'premium-gift': {
    kind: 'notice',
    subject: 'A gift: Tedix Premium',
    preheader: 'Tedix Premium is open for you.',
    buttonLabel: '',
  },
  'premium-price-change': {
    kind: 'link',
    subject: 'A new price for your Tedix Premium: your answer is needed',
    preheader: 'You pay the new price only if you accept it.',
    buttonLabel: 'See and answer',
  },
  'premium-price-reminder': {
    kind: 'link',
    subject: 'Reminder: a new price for your Tedix Premium',
    preheader: 'You have not answered yet.',
    buttonLabel: 'See and answer',
  },
  'premium-price-answer': {
    kind: 'notice',
    subject: 'Your answer about the new Tedix Premium price',
    preheader: 'We saved your answer.',
    buttonLabel: '',
  },
  'premium-renewal-off': {
    kind: 'notice',
    subject: 'Renewal of your Tedix Premium is off',
    preheader: 'Nothing more will be charged.',
    buttonLabel: '',
  },
  'premium-renewal-on': {
    kind: 'notice',
    subject: 'Renewal of your Tedix Premium is on',
    preheader: 'Your Tedix Premium renews again.',
    buttonLabel: '',
  },
  'account-deleted': {
    kind: 'notice',
    subject: 'Your Tedix account was deleted',
    preheader: 'Your Tedix account and its personal details were removed.',
    buttonLabel: '',
  },
  'prize-won': {
    kind: 'page',
    subject: 'You won a prize on Tedix',
    preheader: 'Tell us where to send it.',
    buttonLabel: 'Claim your prize',
  },
  'prize-reminder': {
    kind: 'page',
    subject: 'Your Tedix prize is waiting',
    preheader: 'One thing is missing before we can send it.',
    buttonLabel: 'Open Tedix',
  },
  'prize-shipped': {
    kind: 'page',
    subject: 'Your Tedix prize is on its way',
    preheader: 'We have sent your prize.',
    buttonLabel: 'See your prize',
  },
  'premium-renews-soon': {
    kind: 'page',
    subject: 'Your Tedix Premium renews soon',
    preheader: 'When we charge, how much, and how to stop it.',
    buttonLabel: 'See your subscription',
  },
  'account-suspended': {
    kind: 'notice',
    subject: 'Your Tedix account is suspended',
    preheader: 'You cannot sign in for now.',
    buttonLabel: '',
  },
  'account-reactivated': {
    kind: 'page',
    subject: 'Your Tedix account is active again',
    preheader: 'You can sign in as before.',
    buttonLabel: 'Open Tedix',
  },
  'admin-security': {
    kind: 'notice',
    subject: 'Your Tedix Admin sign-in was changed',
    preheader: 'Another admin changed how you sign in.',
    buttonLabel: '',
  },
  'admin-dispute': {
    kind: 'notice',
    subject: 'A bank dispute needs an answer',
    preheader: 'The bank waits for an answer in Stripe.',
    buttonLabel: '',
  },
  'announcement': {
    kind: 'notice',
    subject: 'A message from Tedix',
    preheader: 'A service message about your Tedix account.',
    buttonLabel: '',
  },
} as const;

export type EmailName = keyof typeof EMAILS;

export interface EmailBrand {
  /** Footer first line (MAIL_FOOTER_ADDRESS). */
  footerAddress: string;
  /** Footer link (the web app). */
  websiteUrl: string;
  /** Social icons are shown only for the links that are set (MAIL_TIKTOK_URL, MAIL_X_URL, MAIL_INSTAGRAM_URL). */
  social: { tiktok?: string; x?: string; instagram?: string };
}

export interface EmailValues {
  name: string;
  /** The button's link (verification or reset). */
  url: string;
  /** "24 hours", "30 minutes"... (link emails) */
  validFor: string;
  /** Extra text some emails show, e.g. the new address (partly hidden) in "email-changed". */
  detail?: string;
  /** The line under the greeting, for the emails whose first line depends on what happened. */
  headline?: string;
  /** Instead of the subject of EMAILS (announcements). */
  subject?: string;
}

const cache = new Map<string, string>();
function file(dir: string, name: string): string {
  const path = join(dir, name);
  let content = cache.get(path);
  if (content === undefined) {
    content = readFileSync(path, 'utf8');
    cache.set(path, content);
  }
  return content;
}

const images = new Map<string, Buffer>();
function image(name: string): Buffer {
  let content = images.get(name);
  if (!content) {
    content = readFileSync(join(ASSET_DIR, name));
    images.set(name, content);
  }
  return content;
}

export const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

/** Fills {{x}} (escaped when `escape`) and {{{x}}} (as is); throws on a placeholder without a value. */
export function fill(template: string, values: Record<string, string>, escape: boolean): string {
  return template.replace(/\{\{\{\s*(\w+)\s*\}\}\}|\{\{\s*(\w+)\s*\}\}/g, (_m, raw: string | undefined, plain: string | undefined) => {
    const key = (raw ?? plain)!;
    const value = values[key];
    if (value === undefined) throw new Error(`Email template placeholder without a value: ${key}`);
    return raw || !escape ? value : escapeHtml(value);
  });
}

function socialIcons(social: EmailBrand['social']): string {
  const icons: Array<[string | undefined, string, string]> = [
    [social.tiktok, 'tedix-tiktok', 'TikTok'],
    [social.x, 'tedix-x', 'X'],
    [social.instagram, 'tedix-instagram', 'Instagram'],
  ];
  return icons
    .filter(([url]) => url)
    .map(
      ([url, cid, label]) =>
        `<a href="${escapeHtml(url!)}" target="_blank" style="display:inline-block; margin-left:12px; text-decoration:none;"><img src="cid:${cid}" width="22" height="22" alt="${label}" style="display:block; width:22px; height:22px;"></a>`,
    )
    .join('');
}

/** Renders one email: subject, HTML, plain text and the inline images the HTML uses. */
export function renderEmail(name: EmailName, values: EmailValues, brand: EmailBrand): Omit<MailMessage, 'to'> {
  const meta = EMAILS[name];
  const subject = values.subject ?? meta.subject;
  const website = brand.websiteUrl.replace(/\/+$/, '');
  const shared: Record<string, string> = {
    subject,
    preheader: meta.preheader,
    name: values.name,
    validFor: values.validFor,
    detail: values.detail ?? '',
    detailLines: escapeHtml(values.detail ?? '').replace(/\r?\n/g, '<br>'),
    headline: values.headline ?? '',
    buttonUrl: values.url,
    buttonLabel: meta.buttonLabel,
    footerAddress: brand.footerAddress,
    websiteUrl: website,
    websiteLabel: website.replace(/^https?:\/\//, ''),
  };
  const button = fill(file(TEMPLATE_DIR, 'partials/button.html'), shared, true);
  const content = fill(file(TEMPLATE_DIR, `${name}.html`), { ...shared, button }, true);
  const html = fill(file(TEMPLATE_DIR, 'layout.html'), { ...shared, content, socialIcons: socialIcons(brand.social) }, true);
  const text = fill(file(TEMPLATE_DIR, 'layout.txt'), { ...shared, content: fill(file(TEMPLATE_DIR, `${name}.txt`), shared, false) }, false);

  const used = [...new Set([...html.matchAll(/cid:([\w-]+)/g)].map((m) => m[1]))];
  const attachments = used.map((cid) => {
    const filename = IMAGES[cid];
    if (!filename) throw new Error(`Email image not found: ${cid}`);
    return { cid, filename, contentType: 'image/png', content: image(filename) };
  });
  return { subject, html, text, attachments };
}
