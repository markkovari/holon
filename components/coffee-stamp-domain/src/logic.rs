//! Pure loyalty stamp-card and order-queue state transitions (tested natively without a host).

use serde::{Deserialize, Serialize};

pub const DEFAULT_STAMPS_REQUIRED: u32 = 8;
pub const DEFAULT_TOKEN_TTL_SECS: i64 = 300;
pub const EVENT_TOPIC: &str = "coffee.events";
pub const ANALYTICS_GROUP: &str = "analytics-projector";
pub const ANALYTICS_PROJECT: &str = "coffee-stamp";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StampCard {
    pub id: String,
    pub customer_name: String,
    pub email: String,
    pub stamps: u32,
    pub total_stamps_earned: u32,
    pub free_coffees_earned: u32,
    pub free_coffees_redeemed: u32,
    pub created_at: i64,
    /// The auth account that owns this card; `None` for a card opened without a login.
    #[serde(default)]
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StampToken {
    pub id: String,
    pub code: String,
    pub drink: String,
    pub stamps: u32,
    pub issued_by: String,
    pub issued_at: i64,
    pub expires_at: i64,
    pub claimed_by: Option<String>,
    pub claimed_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RewardVoucher {
    pub id: String,
    pub code: String,
    pub card_id: String,
    pub customer_name: String,
    pub issued_at: i64,
    pub redeemed: bool,
    pub redeemed_at: Option<i64>,
    pub redeemed_by: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OrderStatus {
    Queued,
    Brewing,
    Ready,
    PickedUp,
}

impl OrderStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Queued => "queued",
            Self::Brewing => "brewing",
            Self::Ready => "ready",
            Self::PickedUp => "picked_up",
        }
    }

    pub fn next(self) -> Option<Self> {
        match self {
            Self::Queued => Some(Self::Brewing),
            Self::Brewing => Some(Self::Ready),
            Self::Ready => Some(Self::PickedUp),
            Self::PickedUp => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoffeeOrder {
    pub id: String,
    pub order_number: u32,
    pub drink: String,
    pub size: String,
    pub notes: String,
    pub stamps: u32,
    pub card_id: Option<String>,
    pub customer_name: String,
    pub is_free_reward: bool,
    pub status: OrderStatus,
    pub barista: Option<String>,
    pub stamp_code: Option<String>,
    pub claim_url: Option<String>,
    pub placed_at: i64,
    pub brewing_at: Option<i64>,
    pub ready_at: Option<i64>,
    pub picked_up_at: Option<i64>,
    #[serde(default)]
    pub mods: Vec<String>,
    #[serde(default)]
    pub price_cents: u32,
    #[serde(default)]
    pub discount_cents: u32,
    #[serde(default)]
    pub promo_id: Option<String>,
    /// `none`, `requested`, `confirmed` or `rejected`: who may collect stamps and the discount for
    /// this order is decided by the barista at handover, never by the customer alone.
    #[serde(default = "no_claim")]
    pub claim_status: String,
    #[serde(default)]
    pub claimant_name: Option<String>,
}

fn no_claim() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DomainEvent {
    pub id: String,
    pub kind: String,
    pub distinct_id: String,
    pub summary: String,
    pub at: i64,
    #[serde(default)]
    pub props: Vec<(String, String)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClaimError {
    AlreadyClaimed,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimOutcome {
    pub new_stamps: u32,
    pub vouchers_earned: u32,
}

/// Validates a stamp token and applies its stamps to `card`.
/// Returns how many free-coffee vouchers were unlocked (supports multi-stamp drops and rollover).
pub fn apply_claim(
    card: &mut StampCard,
    token: &mut StampToken,
    stamps_required: u32,
    now_secs: i64,
) -> Result<ClaimOutcome, ClaimError> {
    if token.claimed_by.is_some() {
        return Err(ClaimError::AlreadyClaimed);
    }
    if now_secs > token.expires_at {
        return Err(ClaimError::Expired);
    }
    token.claimed_by = Some(card.id.clone());
    token.claimed_at = Some(now_secs);
    let vouchers_earned = credit_stamps(card, token.stamps, stamps_required);
    Ok(ClaimOutcome { new_stamps: card.stamps, vouchers_earned })
}

/// Adds stamps to a card and returns how many free-coffee vouchers that unlocked; the remainder
/// rolls over, so a multi-stamp drop can unlock more than one.
pub fn credit_stamps(card: &mut StampCard, stamps: u32, stamps_required: u32) -> u32 {
    let goal = stamps_required.max(1);
    let added = stamps.max(1);
    let total = card.stamps.saturating_add(added);
    let vouchers_earned = total / goal;
    card.stamps = total % goal;
    card.total_stamps_earned = card.total_stamps_earned.saturating_add(added);
    card.free_coffees_earned = card.free_coffees_earned.saturating_add(vouchers_earned);
    vouchers_earned
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RedeemError {
    AlreadyRedeemed,
}

pub fn apply_redeem(
    voucher: &mut RewardVoucher,
    card: &mut StampCard,
    barista: &str,
    now_secs: i64,
) -> Result<(), RedeemError> {
    if voucher.redeemed {
        return Err(RedeemError::AlreadyRedeemed);
    }
    voucher.redeemed = true;
    voucher.redeemed_at = Some(now_secs);
    voucher.redeemed_by = Some(barista.to_string());
    card.free_coffees_redeemed = card.free_coffees_redeemed.saturating_add(1);
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum OrderError {
    InvalidTransition {
        from: OrderStatus,
        to: OrderStatus,
    },
    /// A member is claiming this order and the barista has not decided yet.
    ClaimPending,
}

/// Advances an order along `queued -> brewing -> ready -> picked_up`.
pub fn advance_order(
    order: &mut CoffeeOrder,
    target: Option<OrderStatus>,
    barista: &str,
    now_secs: i64,
) -> Result<OrderStatus, OrderError> {
    let next = match target {
        Some(t) => t,
        None => order.status.next().ok_or(OrderError::InvalidTransition {
            from: order.status,
            to: OrderStatus::PickedUp,
        })?,
    };
    if order.status.next() != Some(next) {
        return Err(OrderError::InvalidTransition { from: order.status, to: next });
    }
    if next == OrderStatus::PickedUp && order.claim_status == "requested" {
        return Err(OrderError::ClaimPending);
    }
    order.status = next;
    match next {
        OrderStatus::Brewing => {
            order.barista = Some(barista.to_string());
            order.brewing_at = Some(now_secs);
        }
        OrderStatus::Ready => {
            if order.barista.is_none() {
                order.barista = Some(barista.to_string());
            }
            order.ready_at = Some(now_secs);
        }
        OrderStatus::PickedUp => {
            order.picked_up_at = Some(now_secs);
        }
        OrderStatus::Queued => {}
    }
    Ok(next)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StateTimingStats {
    pub avg_queued_secs: u64,
    pub avg_brewing_secs: u64,
    pub avg_ready_secs: u64,
    pub avg_prep_secs: u64,
    pub avg_total_secs: u64,
}

fn avg_delta(pairs: impl Iterator<Item = Option<(i64, i64)>>) -> u64 {
    let mut total: u64 = 0;
    let mut count: u64 = 0;
    for pair in pairs.flatten() {
        total += (pair.1 - pair.0).max(0) as u64;
        count += 1;
    }
    total.checked_div(count).unwrap_or(0)
}

/// Average dwell times (seconds) for each order queue state across completed transitions.
pub fn state_timing_stats(orders: &[CoffeeOrder]) -> StateTimingStats {
    StateTimingStats {
        avg_queued_secs: avg_delta(orders.iter().map(|o| o.brewing_at.map(|b| (o.placed_at, b)))),
        avg_brewing_secs: avg_delta(orders.iter().map(|o| o.brewing_at.zip(o.ready_at))),
        avg_ready_secs: avg_delta(orders.iter().map(|o| o.ready_at.zip(o.picked_up_at))),
        avg_prep_secs: avg_delta(orders.iter().map(|o| o.ready_at.map(|r| (o.placed_at, r)))),
        avg_total_secs: avg_delta(orders.iter().map(|o| o.picked_up_at.map(|p| (o.placed_at, p)))),
    }
}

/// What the customer pays: the discount stands unless the barista rejected the claim.
pub fn charge_cents(order: &CoffeeOrder) -> u32 {
    if order.claim_status == "rejected" {
        order.price_cents
    } else {
        order.price_cents.saturating_sub(order.discount_cents)
    }
}

/// A member asks for stamps and the discount on this order. Only an order nobody has claimed and
/// that is not yet handed over can be claimed.
pub fn request_claim(
    order: &mut CoffeeOrder,
    card_id: &str,
    name: &str,
) -> Result<(), &'static str> {
    if order.status == OrderStatus::PickedUp || order.is_free_reward {
        return Err("order_not_claimable");
    }
    match (order.claim_status.as_str(), order.card_id.as_deref()) {
        ("none", None) => {}
        ("requested", Some(c)) if c == card_id => return Ok(()),
        _ => return Err("order_already_claimed"),
    }
    order.claim_status = "requested".into();
    order.card_id = Some(card_id.to_string());
    order.claimant_name = Some(name.to_string());
    Ok(())
}

/// The barista's decision at handover.
pub fn decide_claim(order: &mut CoffeeOrder, confirm: bool) -> Result<(), &'static str> {
    if order.claim_status != "requested" {
        return Err("no_claim_to_decide");
    }
    order.claim_status = if confirm { "confirmed" } else { "rejected" }.into();
    Ok(())
}

pub const DRINKS: &[(&str, u32)] = &[
    ("Oat Flat White", 420),
    ("Double Espresso", 300),
    ("Iced Caramel Latte", 480),
    ("Pour-Over Single Origin", 450),
    ("Ceremonial Matcha", 520),
];
pub const SIZES: &[(&str, u32)] = &[("Regular", 0), ("Large", 60)];
pub const MODS: &[(&str, u32)] = &[("Extra shot", 50), ("Oat milk", 40), ("Decaf", 0)];

/// Price of one drink in cents. Unknown drinks, sizes and mods are refused rather than priced at
/// zero, so a typo in a client cannot give coffee away.
pub fn quote(drink: &str, size: &str, mods: &[String]) -> Result<u32, String> {
    let base = DRINKS
        .iter()
        .find(|(n, _)| *n == drink)
        .ok_or_else(|| format!("unknown drink: {drink}"))?
        .1;
    let extra =
        SIZES.iter().find(|(n, _)| *n == size).ok_or_else(|| format!("unknown size: {size}"))?.1;
    let mut total = base + extra;
    for m in mods {
        total += MODS.iter().find(|(n, _)| n == m).ok_or_else(|| format!("unknown option: {m}"))?.1;
    }
    Ok(total)
}

/// Whole cents off, rounded down so a discount never exceeds what the percentage says.
pub fn discount_cents(price: u32, percent_off: u32) -> u32 {
    (u64::from(price) * u64::from(percent_off.min(100)) / 100) as u32
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Promo {
    pub id: String,
    pub title: String,
    pub percent_off: u32,
    pub created_at: i64,
    pub expires_at: i64,
    /// Set when the owner sends it; until then it is a draft and no customer can see or use it.
    #[serde(default)]
    pub sent_at: Option<i64>,
    #[serde(default)]
    pub ended: bool,
    #[serde(default)]
    pub recipients: u32,
    /// Card ids that have used it: one use per customer.
    #[serde(default)]
    pub used_by: Vec<String>,
}

pub fn promo_state(p: &Promo, now: i64) -> &'static str {
    if p.ended {
        "ended"
    } else if now > p.expires_at {
        "expired"
    } else if p.sent_at.is_some() {
        "sent"
    } else {
        "draft"
    }
}

pub fn promo_usable(p: &Promo, now: i64, card_id: &str) -> bool {
    promo_state(p, now) == "sent" && !p.used_by.iter().any(|c| c == card_id)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct InboxMessage {
    pub id: String,
    pub card_id: String,
    #[serde(default)]
    pub promo_id: Option<String>,
    pub title: String,
    pub body: String,
    pub at: i64,
    #[serde(default)]
    pub read: bool,
}

pub const PAIR_TTL_SECS: i64 = 60;

/// A kiosk waiting for a phone to say "it was me".
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: String,
    pub created_at: i64,
    pub expires_at: i64,
    /// `pending`, `approved`, `denied` or `consumed`; `expired` is derived from the clock.
    pub status: String,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

pub fn pairing_status(p: &Pairing, now: i64) -> &str {
    if p.status == "pending" && now > p.expires_at {
        "expired"
    } else {
        &p.status
    }
}

/// The one role a principal acts as: owner beats barista beats customer.
pub fn top_role(roles: &[String]) -> &'static str {
    if roles.iter().any(|r| r == "owner") {
        "owner"
    } else if roles.iter().any(|r| r == "barista") {
        "barista"
    } else {
        "customer"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_card(stamps: u32) -> StampCard {
        StampCard {
            id: "card_1".into(),
            customer_name: "Alice".into(),
            email: "alice@example.test".into(),
            stamps,
            total_stamps_earned: stamps,
            free_coffees_earned: 0,
            free_coffees_redeemed: 0,
            created_at: 1000,
            subject: None,
        }
    }

    fn sample_token(stamps: u32, expires_at: i64) -> StampToken {
        StampToken {
            id: "tok_1".into(),
            code: "STAMP-ABC123".into(),
            drink: "Oat Flat White".into(),
            stamps,
            issued_by: "barista-1".into(),
            issued_at: 1000,
            expires_at,
            claimed_by: None,
            claimed_at: None,
        }
    }

    fn sample_order() -> CoffeeOrder {
        CoffeeOrder {
            id: "ord_1".into(),
            order_number: 101,
            drink: "Oat Flat White".into(),
            size: "Regular".into(),
            notes: "Extra hot".into(),
            stamps: 1,
            card_id: Some("card_1".into()),
            customer_name: "Alice".into(),
            is_free_reward: false,
            status: OrderStatus::Queued,
            barista: None,
            stamp_code: None,
            claim_url: None,
            placed_at: 1000,
            brewing_at: None,
            ready_at: None,
            picked_up_at: None,
            mods: vec![],
            price_cents: 420,
            discount_cents: 0,
            promo_id: None,
            claim_status: "none".into(),
            claimant_name: None,
        }
    }

    #[test]
    fn collecting_x_stamps_unlocks_free_coffee_and_rolls_over() {
        let mut card = sample_card(7);
        let mut tok = sample_token(2, 2000);
        let out = apply_claim(&mut card, &mut tok, 8, 1200).unwrap();
        assert_eq!(out, ClaimOutcome { new_stamps: 1, vouchers_earned: 1 });
        assert_eq!(card.stamps, 1);
        assert_eq!(card.free_coffees_earned, 1);
        assert_eq!(card.total_stamps_earned, 9);
        assert_eq!(tok.claimed_by.as_deref(), Some("card_1"));
    }

    #[test]
    fn double_scan_of_same_qr_token_is_rejected() {
        let mut card = sample_card(0);
        let mut tok = sample_token(1, 2000);
        assert!(apply_claim(&mut card, &mut tok, 8, 1100).is_ok());
        assert_eq!(apply_claim(&mut card, &mut tok, 8, 1105), Err(ClaimError::AlreadyClaimed));
        assert_eq!(card.stamps, 1);
    }

    #[test]
    fn expired_qr_token_is_rejected() {
        let mut card = sample_card(3);
        let mut tok = sample_token(1, 1500);
        assert_eq!(apply_claim(&mut card, &mut tok, 8, 1501), Err(ClaimError::Expired));
        assert_eq!(card.stamps, 3);
    }

    #[test]
    fn voucher_redemption_is_single_use() {
        let mut card = sample_card(0);
        card.free_coffees_earned = 1;
        let mut v = RewardVoucher {
            id: "vch_1".into(),
            code: "FREE-XYZ".into(),
            card_id: "card_1".into(),
            customer_name: "Alice".into(),
            issued_at: 1200,
            redeemed: false,
            redeemed_at: None,
            redeemed_by: None,
        };
        assert!(apply_redeem(&mut v, &mut card, "barista-1", 1300).is_ok());
        assert_eq!(card.free_coffees_redeemed, 1);
        assert_eq!(
            apply_redeem(&mut v, &mut card, "barista-1", 1305),
            Err(RedeemError::AlreadyRedeemed)
        );
    }

    #[test]
    fn order_queue_lifecycle_enforces_sequence_and_tracks_prep_time() {
        let mut o = sample_order();
        assert_eq!(
            advance_order(&mut o, Some(OrderStatus::Ready), "Marco", 1020),
            Err(OrderError::InvalidTransition {
                from: OrderStatus::Queued,
                to: OrderStatus::Ready
            })
        );
        assert_eq!(advance_order(&mut o, None, "Marco", 1015), Ok(OrderStatus::Brewing));
        assert_eq!(o.barista.as_deref(), Some("Marco"));
        assert_eq!(advance_order(&mut o, None, "Marco", 1060), Ok(OrderStatus::Ready));
        assert_eq!(advance_order(&mut o, None, "Marco", 1090), Ok(OrderStatus::PickedUp));
        assert!(advance_order(&mut o, None, "Marco", 1100).is_err());

        // Second order only reached brewing (wait = 25s) to verify partial-stage averaging.
        let mut o2 = sample_order();
        o2.id = "ord_2".into();
        o2.placed_at = 2000;
        assert_eq!(advance_order(&mut o2, None, "Marco", 2025), Ok(OrderStatus::Brewing));

        let stats = state_timing_stats(&[o, o2]);
        assert_eq!(stats.avg_queued_secs, 20);
        assert_eq!(stats.avg_brewing_secs, 45);
        assert_eq!(stats.avg_ready_secs, 30);
        assert_eq!(stats.avg_prep_secs, 60);
        assert_eq!(stats.avg_total_secs, 90);
    }

    #[test]
    fn quote_prices_size_and_mods_and_refuses_unknowns() {
        assert_eq!(quote("Oat Flat White", "Regular", &[]), Ok(420));
        assert_eq!(
            quote("Oat Flat White", "Large", &["Extra shot".into(), "Oat milk".into()]),
            Ok(420 + 60 + 50 + 40)
        );
        assert!(quote("Free Coffee", "Regular", &[]).is_err());
        assert!(quote("Double Espresso", "Huge", &[]).is_err());
        assert!(quote("Double Espresso", "Regular", &["Gold leaf".into()]).is_err());
    }

    #[test]
    fn discount_rounds_down_and_caps_at_the_price() {
        assert_eq!(discount_cents(420, 20), 84);
        assert_eq!(discount_cents(333, 10), 33);
        assert_eq!(discount_cents(420, 250), 420);
    }

    fn promo(sent: Option<i64>) -> Promo {
        Promo {
            id: "p".into(),
            title: "T".into(),
            percent_off: 20,
            created_at: 0,
            expires_at: 1000,
            sent_at: sent,
            ended: false,
            recipients: 0,
            used_by: vec![],
        }
    }

    #[test]
    fn a_promo_is_usable_once_per_card_and_only_while_sent_and_running() {
        let mut p = promo(None);
        assert_eq!(promo_state(&p, 10), "draft");
        assert!(!promo_usable(&p, 10, "c1"));
        p.sent_at = Some(5);
        assert!(promo_usable(&p, 10, "c1"));
        p.used_by.push("c1".into());
        assert!(!promo_usable(&p, 10, "c1"));
        assert!(promo_usable(&p, 10, "c2"));
        assert_eq!(promo_state(&p, 1001), "expired");
        p.ended = true;
        assert_eq!(promo_state(&p, 10), "ended");
    }

    #[test]
    fn a_pending_pairing_expires_but_an_approved_one_does_not() {
        let mut p = Pairing {
            id: "x".into(),
            created_at: 0,
            expires_at: 60,
            status: "pending".into(),
            subject: None,
            name: None,
        };
        assert_eq!(pairing_status(&p, 59), "pending");
        assert_eq!(pairing_status(&p, 61), "expired");
        p.status = "approved".into();
        assert_eq!(pairing_status(&p, 61), "approved");
    }

    #[test]
    fn the_highest_role_wins() {
        assert_eq!(top_role(&["customer".into(), "owner".into()]), "owner");
        assert_eq!(top_role(&["barista".into()]), "barista");
        assert_eq!(top_role(&[]), "customer");
    }

    #[test]
    fn a_claim_must_be_confirmed_before_handover_and_a_reject_costs_the_discount() {
        let mut o = sample_order();
        o.card_id = None;
        o.discount_cents = 84;
        assert_eq!(charge_cents(&o), 336);
        request_claim(&mut o, "c1", "Maya").unwrap();
        assert_eq!(request_claim(&mut o, "c2", "Eve"), Err("order_already_claimed"));
        assert!(request_claim(&mut o, "c1", "Maya").is_ok(), "asking twice is harmless");
        o.status = OrderStatus::Ready;
        assert_eq!(advance_order(&mut o, None, "b", 5), Err(OrderError::ClaimPending));
        decide_claim(&mut o, false).unwrap();
        assert_eq!(charge_cents(&o), 420);
        assert_eq!(decide_claim(&mut o, true), Err("no_claim_to_decide"));
        assert_eq!(advance_order(&mut o, None, "b", 5), Ok(OrderStatus::PickedUp));
        assert_eq!(request_claim(&mut o, "c1", "Maya"), Err("order_not_claimable"));
    }
}
