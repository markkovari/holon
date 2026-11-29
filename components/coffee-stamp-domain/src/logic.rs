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
    let goal = stamps_required.max(1);
    let added = token.stamps.max(1);
    token.claimed_by = Some(card.id.clone());
    token.claimed_at = Some(now_secs);

    let total = card.stamps.saturating_add(added);
    let vouchers_earned = total / goal;
    let remainder = total % goal;

    card.stamps = remainder;
    card.total_stamps_earned = card.total_stamps_earned.saturating_add(added);
    card.free_coffees_earned = card.free_coffees_earned.saturating_add(vouchers_earned);

    Ok(ClaimOutcome { new_stamps: remainder, vouchers_earned })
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
    InvalidTransition { from: OrderStatus, to: OrderStatus },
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
}
