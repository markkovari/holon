# coffee-stamp — a coffee shop with three surfaces for three roles

One component, three screens, three roles. Every state change is an event on `event:bus`, projected into
`analytics:telemetry`.

| role | screen | what it is for |
|---|---|---|
| customer | `/` the shop kiosk | big buttons, order in two taps, no account needed; signed in it adds history ("order again"), stamps, offers and an inbox |
| barista | `/barista` | the live queue (Queued → Brewing → Ready), the walk-in row, the counter (stamp QRs, free-coffee vouchers) |
| owner | `/owner` | analytics, promos, customers, staff |

The customer's own phone opens `/m/{pairId}` only to say "it was me" to the kiosk.

## Signing in

- **Anonymous**: order with an optional first name. No stamps, no offers.
- **Email + password**: `auth:identity` accounts in tenant `coffee`, roles `customer`, `barista`, `owner`.
- **The shop QR** (the low-friction path): the kiosk shows a QR; the customer scans it with their phone, taps
  **It was me**, and the kiosk signs in as them. The code lives 60 s, the session is handed to the kiosk exactly
  once (a revision-checked update), and only a customer account can approve. Kiosk tokens stay in memory and the
  kiosk signs out after 90 s idle.
- **First owner**: `POST /api/staff/bootstrap` works only while no owner exists; the owner then adds baristas.

## The handshake

Stamps and discounts never apply on the customer's say-so, so nobody can collect a stamp for a coffee that is
not theirs. An order has a `claimStatus`:

```
none ──(member orders, or claims a guest order)──▶ requested ──▶ confirmed   barista: "it's them"
                                                              └─▶ rejected    barista: "not them"
```

- A signed-in customer ordering at the kiosk **requests** the claim; a guest order can be claimed by a signed-in
  customer until it is picked up.
- At handover the barista sees who is claiming and the amount to charge. **Confirm** credits the stamp, uses the
  promo up and may unlock a free coffee. **Reject** means full price, no stamp, and the promo stays usable.
- A ready order with a requested claim cannot be handed over (`409 claim_pending`) until the barista decides.

## Promos and the inbox

The owner creates a promo (a draft nobody can see), then **sends** it: every member gets an inbox message and an
email. Email is best effort: with no mail gateway the result says how many failed and the inbox still works.
A member sees running, unused promos as offers at the kiosk; each can be used once per member, at confirmation.
Browser Web Push is not built: it needs a VAPID component the repo does not have yet.

## Contract and checks

Routes are listed in the header of [`wit/coffee.wit`](../../components/coffee-stamp-domain/wit/coffee.wit).

- `cargo test -p coffee-stamp-domain`: pricing, discounts, promo lifecycle, pairing expiry, the handshake rules.
- `e2e/tests/coffee-stamp.spec.js` against a fresh `cargo xtask host coffee-stamp`: roles, handshake, QR sign-in.
- `tools/screencast/coffee-roles.mjs` records the 60 fps three-role promo video.

`kv-analytics` answers `breakdown` with `NotSupported` (it needs a PostHog-style query provider), so the drink
tallies are computed from the order records.
