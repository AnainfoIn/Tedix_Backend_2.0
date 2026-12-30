import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { DEFAULT_APP_WEB_URL } from '../config/env';
import { EMAILS, EmailName, renderEmail } from '../mail/email-templates';

/**
 * Writes every app email as an HTML file (images inlined) and its plain-text copy to a temp folder,
 * to check the design in a browser. Sends nothing and needs no database or .env.
 * Usage: npm run mail:preview -w apps/api
 */
const dir = mkdtempSync(join(tmpdir(), 'tedix-emails-'));
const brand = {
  footerAddress: process.env.MAIL_FOOTER_ADDRESS || 'Tedix',
  websiteUrl: (process.env.APP_WEB_URL || DEFAULT_APP_WEB_URL).replace(/\/+$/, ''),
  social: { tiktok: 'https://www.tiktok.com/', x: 'https://x.com/', instagram: 'https://www.instagram.com/' },
};
const samples: Record<EmailName, { path: string; validFor: string; detail?: string; headline?: string; subject?: string }> = {
  'verify-email': { path: '/EmailLogin?token=ev_preview', validFor: '24 hours' },
  'reset-password': { path: '/CreateNewPassword?token=pr_preview', validFor: '30 minutes' },
  'confirm-email-change': { path: '/ConfirmEmailChange?token=ec_preview', validFor: '24 hours' },
  'parent-consent': { path: '/ParentConsent?token=pc_preview', validFor: '14 days' },
  'email-changed': { path: '', validFor: '' },
  'password-changed': { path: '', validFor: '' },
  'premium-active': { path: '', validFor: '', detail: '19.00 EUR per year. It renews on 25 December 2027, until you turn renewal off.' },
  'premium-payment-failed': { path: '', validFor: '', detail: 'The renewal payment of 19.00 EUR did not go through. Your paid Premium stays open until 1 January 2028.' },
  'premium-payment-ended': { path: '', validFor: '', detail: 'The renewal payment of 19.00 EUR did not go through, and your paid Premium has ended.' },
  'premium-dispute-ended': { path: '', validFor: '', detail: 'The bank returned the payment of 19.00 EUR, so the paid Premium of that payment has ended. Nothing more will be charged.' },
  'premium-gift': { path: '', validFor: '', detail: 'Premium is open for you until 25 March 2027, a gift from Tedix. You pay nothing and nothing renews.' },
  'premium-price-change': { path: '/Subscription', validFor: '', detail: 'Today you pay 19.00 EUR per year for Premium. From 25 December 2027 the price is 25.00 EUR per year. You pay it only if you accept it, by 24 December 2027. Without your answer your Premium is not renewed and nothing is charged: it stays open until 25 December 2027.' },
  'premium-price-reminder': { path: '/Subscription', validFor: '', detail: 'Today you pay 19.00 EUR per year for Premium. From 25 December 2027 the price is 25.00 EUR per year. You pay it only if you accept it, by 24 December 2027. Without your answer your Premium is not renewed and nothing is charged: it stays open until 25 December 2027.' },
  'premium-price-answer': { path: '', validFor: '', detail: 'You accepted the new price: 25.00 EUR per year from 25 December 2027. Nothing was charged today. You can change your mind until then.' },
  'premium-renewal-off': { path: '', validFor: '', detail: 'What you paid for stays yours until 25 December 2027. Nothing more will be charged.' },
  'premium-renewal-on': { path: '', validFor: '', detail: 'The next charge is 19.00 EUR on 25 December 2027. Nothing was charged today.' },
  'account-deleted': { path: '', validFor: '', detail: 'As you asked, your account and its personal details were removed and you were signed out everywhere. We’re sorry to see you go!' },
  'prize-won': { path: '/profile', validFor: '', headline: 'You finished 2nd in Winter Arena', detail: 'Headphones' },
  'prize-reminder': { path: '/profile', validFor: '', headline: 'Your prize is waiting', detail: 'Tell us where to send your prize (Headphones), and ask a parent to confirm.' },
  'prize-shipped': { path: '/profile', validFor: '', headline: 'Headphones', detail: 'Tracking number: RO 123 456 789' },
  'premium-renews-soon': { path: '/profile/subscription', validFor: '', detail: 'On 15 January 2028 we charge 19.00 EUR for the next period.' },
  'account-suspended': { path: '', validFor: '', detail: 'You can’t sign in until 15 January 2028. The day after, your account opens again by itself.' },
  'account-reactivated': { path: '', validFor: '' },
  'admin-security': { path: '', validFor: '', headline: 'Your password was reset', detail: 'Another admin set a new password for your Tedix Admin account, and you were signed out everywhere. Ask them for it, then change it in My Account.' },
  'admin-dispute': { path: '', validFor: '', headline: 'A bank dispute needs an answer', detail: 'andrei.pop, 19.00 EUR. The bank wants the answer by 12 January 2028. Answer it in Stripe. The subscriber is in Tedix Admin, under Subscriptions, Subscribers.' },
  announcement: { path: '', validFor: '', subject: 'Tedix is closed for an hour on Sunday', headline: 'Tedix is closed for an hour on Sunday', detail: 'We are improving the app on Sunday from 07:00 to 08:00.\nYour lessons and XP are safe.' },
};
for (const name of Object.keys(EMAILS) as EmailName[]) {
  const email = renderEmail(name, { name: 'Maria', url: brand.websiteUrl + samples[name].path, validFor: samples[name].validFor, detail: samples[name].detail ?? 'n***w@example.com', headline: samples[name].headline, subject: samples[name].subject }, brand);
  let html = email.html;
  for (const a of email.attachments ?? []) html = html.split(`cid:${a.cid}`).join(`data:${a.contentType};base64,${a.content.toString('base64')}`);
  writeFileSync(join(dir, `${name}.html`), html);
  writeFileSync(join(dir, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}`);
}
console.log(`Emails written to ${dir}`);
