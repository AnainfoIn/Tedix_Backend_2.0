import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { amountText, factsOf, StripePrice, StripeProduct, unsupportedReasons, UNSUPPORTED } from '../app-api/billing/catalogue.rules';
import { USED_EVENTS } from '../app-api/billing/stripe-events.service';
import { explain, parseStripeKey, STRIPE_API_VERSION } from '../app-api/billing/stripe-reader';
import { hasDbChange } from '../common/db-changes';

/**
 * Is everything ready for the check in Stripe Test Mode (docs/STRIPE_TEST_MODE.md)? It only reads: GET requests to Stripe and SELECTs. It
 * refuses a Live key, and never prints a key, a secret, a customer or an email.
 * Usage: npm run stripe:check -w apps/api
 */
let bad = 0;
const ok = (text: string) => console.log(`  ok      ${text}`);
const no = (text: string) => { bad++; console.log(`  MISSING ${text}`); };
const note = (text: string) => console.log(`  note    ${text}`);

async function get(path: string): Promise<{ status: number; body: any }> {
  try {
    const res = await fetch(`https://api.stripe.com/v1/${path}`, { headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY!.trim()}`, 'Stripe-Version': STRIPE_API_VERSION }, signal: AbortSignal.timeout(20_000) });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClient(); // reads apps/api/.env, as the API does
  try {
    console.log('\n1. Settings of this server (values are not shown)');
    const key = parseStripeKey(process.env.STRIPE_SECRET_KEY);
    if (key?.mode === 'live') {
      console.log('  STOP    STRIPE_SECRET_KEY is a LIVE key. This check is for Test Mode only: nothing was asked.');
      process.exitCode = 1;
      return;
    }
    if (key) ok(`STRIPE_SECRET_KEY: a Test key, ${key.kind === 'restricted' ? 'restricted' : 'with full access (a restricted one is safer)'}`);
    else no('STRIPE_SECRET_KEY: a Test key (rk_test_... or sk_test_...)');
    if (/^whsec_\w+$/.test(process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? '')) ok('STRIPE_WEBHOOK_SECRET');
    else no('STRIPE_WEBHOOK_SECRET: the signing secret of the Test webhook, or the one "stripe listen" prints');
    if (process.env.BILLING_CHECKOUT_ENABLED === 'true') ok('BILLING_CHECKOUT_ENABLED=true: buying is ON on this server');
    else note('BILLING_CHECKOUT_ENABLED is not true: buying is off. Needed only on the server used for this check');
    note(`After paying, Stripe sends the browser to APP_WEB_URL${process.env.APP_WEB_URL ? '' : ' (not set: the default Dev address)'}`);

    console.log('\n2. Database changes');
    try {
      for (const [n, change] of [['030', 'premiumGrants'], ['031', 'stripeCatalogue'], ['032', 'stripePurchases'], ['033', 'paymentProblems'], ['034', 'disputes'], ['035', 'priceChanges'], ['036', 'plansForEveryone']] as const) {
        if (await hasDbChange(prisma, change)) ok(n);
        else if (n === '035') note('035 is not applied: only needed for a price increase');
        else if (n === '036') no('036 is not applied: a free price (ZeroTest) cannot be put on sale');
        else no(`${n} is not applied`);
      }
    } catch {
      no('The database of DATABASE_URL does not answer');
    }

    if (!key) return;
    console.log('\n3. What the key may read');
    const permissions = [['products', 'Products'], ['prices', 'Prices'], ['subscriptions', 'Subscriptions'], ['invoices', 'Invoices'], ['customers', 'Customers'], ['checkout/sessions', 'Checkout Sessions'], ['charges', 'Charges'], ['disputes', 'Disputes'], ['setup_intents', 'Setup Intents'], ['invoice_payments', 'Invoice payments (part of Invoices)']];
    for (const [path, name] of permissions) {
      const r = await get(`${path}?limit=1`);
      if (r.status === 200) ok(name);
      else no(`${name}: ${r.status ? explain(r.status, r.body?.error?.message) : 'Stripe could not be reached'}`);
    }
    note('Write permission cannot be checked without writing: Customers, Checkout Sessions, Subscriptions, and Prices for "New amount"');

    console.log('\n4. Prices in this Test account');
    const [prices, products] = [await get('prices?active=true&limit=100&expand[]=data.currency_options'), await get('products?limit=100')];
    for (const p of (prices.body?.data ?? []) as StripePrice[]) {
      const f = factsOf(p);
      const product = ((products.body?.data ?? []) as StripeProduct[]).find((x) => x.id === (typeof p.product === 'string' ? p.product : p.product.id));
      const reasons = unsupportedReasons(f, true).map((r) => UNSUPPORTED[r]);
      console.log(`  ${product?.name ?? 'Unknown product'}: ${amountText(f.unitAmount, f.currency) ?? '?'} ${f.currency.toUpperCase()} per ${f.intervalCount === 1 ? '' : `${f.intervalCount} `}${f.interval ?? 'purchase'} (${p.id})${product?.active === false ? ', its product is archived' : ''}${reasons.length ? `. Tedix cannot sell it: ${reasons.join('; ')}` : ''}`);
    }
    if (!prices.body?.data?.length) no('No active price: the check needs Premium and ZeroTest in Test Mode');

    console.log('\n5. The webhook address in Stripe');
    const hooks = await get('webhook_endpoints?limit=100');
    if (hooks.status !== 200) note('The key may not read webhook addresses (not needed by the app): check the list of docs/STRIPE_TEST_MODE.md in the Dashboard');
    else {
      const ours = (hooks.body.data as Array<{ url: string; status: string; enabled_events: string[] }>).filter((h) => h.url.endsWith('/api/v1/webhooks/stripe'));
      if (!ours.length) note('No address ends with /api/v1/webhooks/stripe. With "stripe listen" on a laptop none is needed');
      for (const h of ours) {
        const missing = h.enabled_events.includes('*') ? [] : USED_EVENTS.filter((e) => !h.enabled_events.includes(e));
        console.log(`  ${h.url} (${h.status})`);
        if (h.status !== 'enabled') no('It is switched off in Stripe');
        if (missing.length) no(`Events to add: ${missing.join(', ')}`);
        else ok('It sends every event that is used');
      }
    }
  } finally {
    await prisma.$disconnect();
    if (process.exitCode !== 1) console.log(bad ? `\n${bad} thing(s) missing before the check can start.\n` : '\nReady for docs/STRIPE_TEST_MODE.md.\n');
  }
}

void main();
