# Checking subscriptions in Stripe Test Mode

What the automated tests cannot prove, because they use a simulated Stripe: that the real one answers as its documentation says. **Buying stays off until
every row below was seen.** Everything here is Test Mode: no real money, no Live key.

Card numbers and simulations are the ones of docs.stripe.com/testing and docs.stripe.com/billing/testing (read on 2026-12-25).

## Before you start

| | What | Who |
| --- | --- | --- |
| 1 | Database changes 030 to 034 and 036 (035 for the price increase) on the database of the server used for the check, with their review document | you, after approval |
| 2 | In the Stripe Dashboard, Test mode: a restricted key. **Read**: Products, Prices, Subscriptions, Invoices, Customers, Checkout Sessions, Payment Methods, Setup Intents, Charges, Disputes. **Write**: Customers, Checkout Sessions, Subscriptions, and Prices (only for "New amount") | the account's owner |
| 3 | A Test webhook to `https://<server>/api/v1/webhooks/stripe` with the events below, as snapshot events; or on a laptop `stripe listen --all-snapshot --forward-to localhost:<port>/api/v1/webhooks/stripe` | the account's owner |
| 4 | On that server only: `STRIPE_SECRET_KEY` (the Test key), `STRIPE_WEBHOOK_SECRET` (of that webhook), `BILLING_CHECKOUT_ENABLED=true`, `APP_WEB_URL` (where the web app of the check runs) | you |
| 5 | In the Dashboard, Billing > Revenue recovery > Retries: note after how many days Stripe gives up, and what it does then. It must not be shorter than the grace period in Admin | the account's owner |
| 6 | `npm run stripe:check -w apps/api`. It only reads, refuses a Live key and says what is missing | you |

Events: `product.created`, `product.updated`, `product.deleted`, `price.created`, `price.updated`, `price.deleted`, `checkout.session.completed`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `customer.subscription.created`,
`customer.subscription.updated`, `customer.subscription.deleted`, `customer.subscription.paused`, `customer.subscription.resumed`, `invoice.paid`,
`invoice.payment_failed`, `invoice.payment_action_required`, `invoice.finalization_failed`, `charge.dispute.created`, `charge.dispute.updated`,
`charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`.

Then in Admin > Subscriptions: **Read from Stripe**; check that the amount of Premium is right (the old plan stores "19", which can be 0.19 in Stripe); put
Premium and ZeroTest on sale. What is on sale is for every student of that server.

## The checks

Card: any future date, any 3 digits. For the simulated time: Dashboard > Subscriptions > the subscription > **Run simulation** > Advance time (at most two
periods at once). It works on a subscription bought from the app. Finishing the simulation deletes that customer and subscription in Test Mode.

| | Do | Must happen |
| --- | --- | --- |
| 1 | Buy with `4242 4242 4242 4242` | Stripe's page shows the right amount and currency; the app says "Premium is open"; one email; Admin > Subscribers shows it; one invoice |
| 2 | Buy, and close the browser right after paying | Premium opens within a minute, from the webhook alone |
| 3 | Buy, press back on Stripe's page | "Nothing was charged", and buying works again |
| 4 | Buy with `4000 0000 0000 0002` | Declined on Stripe's page; no Premium; another card works |
| 5 | Buy with `4000 0027 6000 3184` (3D Secure) | The bank's window; Premium only after confirming it |
| 6 | Open the buy page in two tabs, pay in one | The second one says that a subscription exists; one subscription in Stripe |
| 7 | ZeroTest with any account; then Premium with the same account | No card is asked and Premium opens; the second one says that a subscription exists |
| 8 | Renewal off, then on | Stripe shows "Cancels at period end", then not; Premium stays; one email each |
| 9 | Change the card to `4000 0000 0000 0341` | The new last 4 digits are shown; nothing is charged |
| 10 | After 9: simulate until 2 hours after the renewal | Payment problem, with the date until which Premium stays; the email; the invoice's page opens |
| 11 | After 10: pay the invoice on its page with `4242...` | Premium goes on; the payment problem disappears |
| 12 | With a good card: simulate until 2 hours after the renewal | Renewed, a second invoice, the new date |
| 13 | Renewal off, simulate past the end | Ended; Freemium; no charge |
| 14 | Buy with `4000 0000 0000 1976` (a question of the bank), and another account with `4061 2199 4639 3810` (a dispute) | 1: only shown in Admin. 2: renewal off, Premium stays, "Needs attention" |
| 15 | Answer the dispute in the Dashboard with the text `losing_evidence` | That Premium ends, one email. With `winning_evidence`: it stays |
| 16 | Suspend a paying test student with "Turn renewal off" | Stripe shows it; the paid time stays |
| 17 | Admin: "New amount" for Premium | A new price in Stripe, not on sale; the old one unchanged |
| 18 | Stop the API, buy nothing, change something in Stripe (cancel at period end), start the API | Stripe sends the message again, or the regular check finds it: Tedix shows the change |
| 19 | Admin > Previous app > Compare with Stripe | Every subscription of the old app that belongs to this Test account, with its differences. Nothing changes |

**The price increase** needs a renewal 30 to 37 real days away, which a simulation cannot give (it moves Stripe's time, not Tedix's). Check the one thing
that depends on Stripe on a simulated subscription, with the Stripe CLI in Test Mode:

```sh
stripe subscriptions update sub_... -d "items[0][id]=si_..." -d "items[0][price]=price_NEW" -d proration_behavior=none
```

Must happen: no new invoice, the same renewal date. Then advance the time past the renewal: one invoice with the new amount. In Tedix this
subscription must be under "Needs attention" at once, because there is no yes for it.

## Afterwards

Switch `BILLING_CHECKOUT_ENABLED` off again on that server. Write down for each row: seen, or what happened instead.

**Before Live** also: prices, texts and languages approved by the client; the points of the lawyer (withdrawal right, price increases, students under 18) and
of the accountant (VAT, e-Factura); a Live key and webhook of their own, never the Test ones; the client knows that ZeroTest gives Premium to every student for free; "Compare with Stripe" done with the
Live key and each difference explained; the old app no longer sells; one real purchase and cancellation.
