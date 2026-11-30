# coffee-stamp — a coffee shop with three surfaces for three roles

One component, three screens, three roles. Every state change is an event on `event:bus`, projected into
`analytics:telemetry`.

![A promo, a customer signing in with their phone, an order, the barista's ticket, the stamp landing](../media/coffee-stamp-demo.gif)

| role | screen | what it is for |
|---|---|---|
| customer | `/` the shop kiosk | big buttons, a cart of several coffees, no account needed; signed in it adds "order again", stamps, offers, a free coffee and an inbox |
| barista | `/barista` | the live queue (Queued → Brewing → Ready): who each ticket is for, what to charge, one button per step |
| owner | `/owner` | overview, **trends** (the busy hours), **menu** (the coffees on offer), promos, customers, staff |

The customer's own phone opens `/m/{pairId}` only to say "it was me" to the kiosk.

## Who an order is for

There is no payment in this system: the barista takes money elsewhere and approves the purchase. So the rule is
simple and visible: **the screen always says who the order is for, and the customer can fix it until the order's
screen closes.**

- **Signed in before ordering** (the sign-in QR "it was me", or email and password): everything works: stamps,
  offers, free coffee, "order again".
- **Guest**: order freely. Every order comes with a QR; scanning it with your own phone and tapping "it was me"
  binds the order to your account for **stamps only** (the price never changes after the order).
- **Someone scanning from behind** shows up as the wrong name on the kiosk. The customer taps **Not you?**, which
  unbinds the order, reprices it and shows a fresh QR.
- The QR works for 2 minutes or until the kiosk closes the order screen. After that nothing can be claimed: no
  claim by order number, no reassign. Customers who do not identify simply do not get the benefits.
- Kiosk sessions live in memory and end after 90 s idle. The first owner is set up once with
  `POST /api/staff/bootstrap`; the owner then adds baristas.

## The purchase approval

Stamps, offers and free coffees change in one place only: **`POST /api/orders/{id}/approve`** (the event
`purchase.approved`). Today the barista's queue raises it: the last button, **Paid ✓ and handed over**, approves the
purchase first if nobody has, and a smaller **Paid ✓** is there for customers who pay up front. A till screen will
call the same endpoint later and the queue button goes away.

- One stamp per order (a visit); 8 stamps unlock a free-coffee voucher. A free order is not a purchase and earns no
  stamp.
- A promo is used up, and a voucher redeemed, at approval. An order nobody approves changes nothing, so a customer
  who walks away keeps their offer.
- Approval is idempotent and saves the order first, then the card, so a retry never credits twice.

## Free coffee, offers, promos

- **Free coffee**: a member signed in before ordering, with an unredeemed voucher, can mark the order "free coffee":
  one unit of the first line is free. Guests cannot.
- **Promos**: the owner creates a draft nobody can see, then sends it: an inbox message and an email per member
  (email is best effort: with no mail gateway the result says how many failed and the inbox still works). A member
  uses each promo once, chosen at the kiosk before ordering. Browser Web Push is not built: it needs a VAPID
  component the repo does not have.

## The menu

The owner decides what the shop offers, on the **Menu** tab: add a coffee (name, one-line description, price,
category), edit it, hide it without deleting it, delete it. A **seasonal** coffee has a start and an end date (either
may be open): the kiosk offers it only inside its season, with a 🍂 badge and "until 31 Dec", and an upcoming
or ended one waits quietly on the owner's list ("Starts 1 Dec", "Season ended").

- The kiosk shows only what can be ordered today, grouped by category, and a cart or "order again" tile drops a
  coffee that has left the menu. The server enforces the same rule: ordering something hidden or out of season is a 400.
- Prices are copied onto the order when it is placed, so changing or deleting a coffee never changes what was
  already ordered, and the trends keep counting a deleted coffee in the history.
- A shop that has never edited its menu starts with five coffees, seeded once on first use. Sizes and extras are fixed
  for now. Seasons use the shop's clock (`utc-offset-minutes`).

## Trends

`GET /api/analytics/trends` answers "when are we busy, and what do people order?" from the order records
(`kv-analytics` answers `breakdown` with `NotSupported`, so the tallies are computed here):

- orders, coffees, revenue and average wait **by hour, from opening to closing** (the axis widens to any hour that
  has orders), a **weekday × hour heatmap**, **coffees per order**, the **drink mix**, and orders per day;
- filters: days (1 to 90), **a coffee**, **coffees per order** (`1`, `2`, `3+`), and members or guests.

The shop's clock and hours are config: `utc-offset-minutes`, `opening-hour`, `closing-hour`. A showcase shop can set
`demo-data = "on"`, which lets the owner load a fortnight of generated history once (`POST /api/owner/demo-data`).

## The UI

One single-page app (React, Tailwind, the [neobrutalism.dev](https://www.neobrutalism.dev) shadcn components on Base UI) in [`ui/`](../../components/coffee-stamp-domain/ui): the path picks the
screen (`/` kiosk, `/barista`, `/owner`, `/m/{pairId}` phone), and the component serves the same page for all four.
The built page `ui/dist/index.html` is committed because the wasm build embeds it with `include_str!` and needs no
Node. After a change under `ui/src`: `cd components/coffee-stamp-domain/ui && npm ci && npm run build`, and commit `dist`.

## Contract and checks

The routes are listed in the header of
[`wit/coffee.wit`](../../components/coffee-stamp-domain/wit/coffee.wit).

- `cargo test -p coffee-stamp-domain`: pricing, carts, the menu and its seasons, discounts, promo lifecycle, pairing, the trends maths.
- `e2e/tests/coffee-stamp.spec.js`: roles, carts, the menu, binding and "Not you?", the approval, free coffee, trends, over HTTP.
- `e2e/tests/coffee-stamp-screens.spec.js`: the kiosk, phone, barista and owner screens in a real browser.
  Both run against a fresh `cargo xtask host coffee-stamp`.
- `tools/screencast/coffee-roles.mjs` records a 1080p, 60 fps video of the three roles (`coffee-roles.sh` encodes it).
- `tools/screencast/coffee-promo.mjs` records the short cut (about a minute: promo, sign-in, order, barista, stamp; `coffee-promo.sh` encodes it).
  [`docs/media/coffee-promo.mp4`](../media/coffee-promo.mp4) is that cut.
