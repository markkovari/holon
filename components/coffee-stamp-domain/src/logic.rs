//! Pure domain rules for the coffee shop: the menu and prices, orders and their queue, who an order
//! is for, what a purchase approval credits, promos, kiosk pairing, and the owner's trends.
//! Tested natively without a host.

use serde::{Deserialize, Serialize};

pub const DEFAULT_STAMPS_REQUIRED: u32 = 8;
pub const EVENT_TOPIC: &str = "coffee.events";
pub const ANALYTICS_GROUP: &str = "analytics-projector";
pub const ANALYTICS_PROJECT: &str = "coffee-stamp";

/// Coffees in one order, and of one kind in one line: a cart is big, not unbounded.
pub const MAX_COFFEES_PER_ORDER: u32 = 12;
pub const MAX_QTY_PER_LINE: u32 = 10;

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
    /// The auth account that owns this card.
    #[serde(default)]
    pub subject: Option<String>,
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

/// One line of an order: `qty` coffees of the same kind.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OrderItem {
    pub drink: String,
    pub size: String,
    #[serde(default)]
    pub mods: Vec<String>,
    pub qty: u32,
    /// One coffee with its size and options, in cents.
    pub unit_cents: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoffeeOrder {
    pub id: String,
    pub order_number: u32,
    pub items: Vec<OrderItem>,
    /// Coffees in the order (the sum of the line quantities).
    pub item_count: u32,
    pub price_cents: u32,
    pub discount_cents: u32,
    #[serde(default)]
    pub promo_id: Option<String>,
    /// One unit of the first line is free, paid for by a voucher.
    #[serde(default)]
    pub free_coffee: bool,
    /// The card the order is for; `None` is a guest order.
    pub card_id: Option<String>,
    pub customer_name: String,
    #[serde(default)]
    pub bound_to: Option<String>,
    pub status: OrderStatus,
    pub barista: Option<String>,
    pub placed_at: i64,
    pub brewing_at: Option<i64>,
    pub ready_at: Option<i64>,
    pub picked_up_at: Option<i64>,
    /// When the barista (later: the till) approved the purchase. Stamps and offers count from here.
    #[serde(default)]
    pub purchase_approved_at: Option<i64>,
    /// The pairing that lets a phone bind a guest order; kept so it can be reset or closed.
    #[serde(default)]
    pub bind_id: Option<String>,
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

/// Adds a stamp to a card and returns how many free-coffee vouchers that unlocked; the remainder
/// rolls over.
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

// --- menu and pricing -----------------------------------------------------------------------

/// What a shop that has never edited its menu starts with: (name, description, cents, category).
pub const DEFAULT_MENU: &[(&str, &str, u32, &str)] = &[
    ("Oat Flat White", "Double ristretto, velvety oat milk", 420, "Milk coffee"),
    ("Double Espresso", "Two shots, nothing else", 300, "Espresso"),
    ("Iced Caramel Latte", "Cold milk, espresso, house caramel", 480, "Cold"),
    ("Pour-Over Single Origin", "Whatever is on the shelf this week", 450, "Filter"),
    ("Ceremonial Matcha", "Whisked to order", 520, "Tea"),
];
pub const SIZES: &[(&str, u32)] = &[("Regular", 0), ("Large", 60)];
pub const MODS: &[(&str, u32)] = &[("Extra shot", 50), ("Oat milk", 40), ("Decaf", 0)];

/// One coffee on the owner's menu.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MenuItem {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub price_cents: u32,
    pub category: String,
    /// A seasonal item is only offered between `from` and `to` (either may be open).
    #[serde(default)]
    pub seasonal: bool,
    /// YYYY-MM-DD in the shop's time.
    #[serde(default)]
    pub from: Option<String>,
    #[serde(default)]
    pub to: Option<String>,
    /// The owner can hide an item without deleting it.
    pub active: bool,
    pub created_at: i64,
}

/// `hidden`, `active` (always offered), `in-season`, `upcoming` or `ended`.
pub fn menu_state(item: &MenuItem, today: &str) -> &'static str {
    if !item.active {
        "hidden"
    } else if !item.seasonal {
        "active"
    } else if item.from.as_deref().is_some_and(|f| today < f) {
        "upcoming"
    } else if item.to.as_deref().is_some_and(|t| today > t) {
        "ended"
    } else {
        "in-season"
    }
}

/// Can a customer order it today?
pub fn orderable(item: &MenuItem, today: &str) -> bool {
    matches!(menu_state(item, today), "active" | "in-season")
}

pub fn default_menu(now: i64) -> Vec<MenuItem> {
    DEFAULT_MENU
        .iter()
        .enumerate()
        .map(|(i, (name, description, price, category))| MenuItem {
            id: format!("menu_{i}"),
            name: (*name).into(),
            description: (*description).into(),
            price_cents: *price,
            category: (*category).into(),
            seasonal: false,
            from: None,
            to: None,
            active: true,
            created_at: now + i as i64,
        })
        .collect()
}

/// Days since 1970-01-01 for a `YYYY-MM-DD` date, or `None` when it is not a real date.
pub fn parse_date(s: &str) -> Option<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let (y, m, d): (i64, i64, i64) =
        (s[0..4].parse().ok()?, s[5..7].parse().ok()?, s[8..10].parse().ok()?);
    let days_in = [
        31,
        if y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=12).contains(&m) || d < 1 || d > days_in[(m - 1) as usize] {
        return None;
    }
    // Howard Hinnant's days_from_civil.
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    Some(era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468)
}

/// What an owner may put on the menu; the error is for a person.
pub fn validate_menu(item: &MenuItem) -> Result<(), String> {
    let name = item.name.trim();
    if name.is_empty() || name.chars().count() > 60 {
        return Err("a name of 1 to 60 characters is required".into());
    }
    if item.description.chars().count() > 140 {
        return Err("the description can be at most 140 characters".into());
    }
    if !(50..=10_000).contains(&item.price_cents) {
        return Err("the price must be between €0.50 and €100".into());
    }
    let cat = item.category.trim();
    if cat.is_empty() || cat.chars().count() > 30 {
        return Err("a category of 1 to 30 characters is required".into());
    }
    for (label, d) in [("from", &item.from), ("to", &item.to)] {
        if let Some(d) = d {
            if parse_date(d).is_none() {
                return Err(format!("“{label}” must be a real date like 2026-12-01"));
            }
        }
    }
    if let (Some(f), Some(t)) = (&item.from, &item.to) {
        if f > t {
            return Err("the season cannot end before it starts".into());
        }
    }
    if !item.seasonal && (item.from.is_some() || item.to.is_some()) {
        return Err("only a seasonal item has season dates".into());
    }
    Ok(())
}

/// Price of one coffee in cents from its menu price. Unknown sizes and options are refused rather
/// than priced at zero, so a typo in a client cannot give coffee away.
pub fn unit_cents(base: u32, size: &str, mods: &[String]) -> Result<u32, String> {
    let extra =
        SIZES.iter().find(|(n, _)| *n == size).ok_or_else(|| format!("unknown size: {size}"))?.1;
    let mut total = base + extra;
    for m in mods {
        total += MODS.iter().find(|(n, _)| n == m).ok_or_else(|| format!("unknown option: {m}"))?.1;
    }
    Ok(total)
}

/// A line as a client sends it.
#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
pub struct ItemRequest {
    pub drink: String,
    #[serde(default)]
    pub size: Option<String>,
    #[serde(default)]
    pub mods: Vec<String>,
    #[serde(default)]
    pub qty: Option<u32>,
}

/// Prices a cart against today's menu: validated lines, the number of coffees and the total in
/// cents. A drink that is hidden or out of season is not on the menu.
pub fn price_items(
    requests: &[ItemRequest],
    menu: &[MenuItem],
    today: &str,
) -> Result<(Vec<OrderItem>, u32, u32), String> {
    if requests.is_empty() {
        return Err("the order has no coffees".into());
    }
    let mut items = Vec::with_capacity(requests.len());
    let (mut count, mut price) = (0u32, 0u32);
    for r in requests {
        let qty = r.qty.unwrap_or(1);
        if !(1..=MAX_QTY_PER_LINE).contains(&qty) {
            return Err(format!("quantity must be 1 to {MAX_QTY_PER_LINE}"));
        }
        let size =
            r.size.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Regular".into());
        let name = r.drink.trim();
        let base = menu
            .iter()
            .find(|m| m.name == name && orderable(m, today))
            .ok_or_else(|| format!("{name} is not on the menu today"))?
            .price_cents;
        let unit_cents = unit_cents(base, &size, &r.mods)?;
        count += qty;
        price += unit_cents * qty;
        items.push(OrderItem {
            drink: name.to_string(),
            size,
            mods: r.mods.clone(),
            qty,
            unit_cents,
        });
    }
    if count > MAX_COFFEES_PER_ORDER {
        return Err(format!("at most {MAX_COFFEES_PER_ORDER} coffees per order"));
    }
    Ok((items, count, price))
}

/// Whole cents off, rounded down so a discount never exceeds what the percentage says.
pub fn discount_cents(price: u32, percent_off: u32) -> u32 {
    (u64::from(price) * u64::from(percent_off.min(100)) / 100) as u32
}

/// A free coffee takes one unit of the first line off the bill.
pub fn free_coffee_cents(items: &[OrderItem]) -> u32 {
    items.first().map_or(0, |i| i.unit_cents)
}

/// What the customer pays.
pub fn charge_cents(order: &CoffeeOrder) -> u32 {
    order.price_cents.saturating_sub(order.discount_cents)
}

/// A one-line description for the phone page and the barista: "Oat Flat White ×2, Double Espresso".
pub fn summary(items: &[OrderItem]) -> String {
    items
        .iter()
        .map(|i| if i.qty > 1 { format!("{} ×{}", i.drink, i.qty) } else { i.drink.clone() })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Reprices an order for a guest: a discount and a free coffee need an identified customer, so
/// they are dropped when the identity is released.
pub fn release_benefits(order: &mut CoffeeOrder) {
    order.card_id = None;
    order.bound_to = None;
    order.customer_name =
        if order.customer_name.is_empty() { "Guest".into() } else { order.customer_name.clone() };
    order.discount_cents = 0;
    order.promo_id = None;
    order.free_coffee = false;
}

// --- promos ---------------------------------------------------------------------------------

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

// --- kiosk pairing --------------------------------------------------------------------------

pub const SIGNIN_TTL_SECS: i64 = 60;
pub const BIND_TTL_SECS: i64 = 120;

/// A kiosk waiting for a phone: to sign the kiosk in (`signin`) or to bind one order (`order`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: String,
    pub created_at: i64,
    pub expires_at: i64,
    /// `pending`, `approved`, `denied`, `consumed` or `closed`; `expired` is derived from the clock.
    pub status: String,
    #[serde(default = "signin_kind")]
    pub kind: String,
    /// For `order` pairings, the order it binds.
    #[serde(default)]
    pub order_id: Option<String>,
    #[serde(default)]
    pub subject: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

fn signin_kind() -> String {
    "signin".to_string()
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

// --- trends ---------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ItemsFilter {
    Any,
    Exactly(u32),
    AtLeast(u32),
}

impl ItemsFilter {
    /// `1`, `2` or `3+`; anything else is no filter.
    pub fn parse(s: &str) -> Self {
        let s = s.trim();
        if let Some(n) = s.strip_suffix('+').and_then(|n| n.parse().ok()) {
            return Self::AtLeast(n);
        }
        s.parse().map_or(Self::Any, Self::Exactly)
    }

    fn matches(&self, coffees: u32) -> bool {
        match self {
            Self::Any => true,
            Self::Exactly(n) => coffees == *n,
            Self::AtLeast(n) => coffees >= *n,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Audience {
    All,
    Member,
    Guest,
}

impl Audience {
    pub fn parse(s: &str) -> Self {
        match s {
            "member" => Self::Member,
            "guest" => Self::Guest,
            _ => Self::All,
        }
    }
}

#[derive(Debug, Clone)]
pub struct TrendFilter {
    pub days: u32,
    pub drink: Option<String>,
    pub items: ItemsFilter,
    pub who: Audience,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrendSummary {
    pub orders: u32,
    pub coffees: u32,
    pub revenue_cents: u64,
    pub avg_coffees_per_order: f64,
    pub avg_wait_secs: u64,
    pub member_share: f64,
    pub peak_hour: Option<u32>,
    pub busiest_weekday: Option<&'static str>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HourBucket {
    pub hour: u32,
    pub orders: u32,
    pub coffees: u32,
    pub revenue_cents: u64,
    pub avg_wait_secs: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DayBucket {
    pub date: String,
    pub orders: u32,
    pub coffees: u32,
    pub revenue_cents: u64,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Heatmap {
    pub weekdays: Vec<&'static str>,
    pub hours: Vec<u32>,
    pub cells: Vec<Vec<u32>>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct ItemsBucket {
    pub items: u32,
    pub orders: u32,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct DrinkBucket {
    pub drink: String,
    pub coffees: u32,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Trends {
    pub summary: TrendSummary,
    pub by_hour: Vec<HourBucket>,
    pub by_day: Vec<DayBucket>,
    pub heatmap: Heatmap,
    pub items_per_order: Vec<ItemsBucket>,
    pub drink_mix: Vec<DrinkBucket>,
}

pub const WEEKDAYS: [&str; 7] = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/// Days since 1970-01-01 → (year, month, day) in the proleptic Gregorian calendar.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

pub fn date_string(day: i64) -> String {
    let (y, m, d) = civil_from_days(day);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Monday = 0. 1970-01-01 was a Thursday.
fn weekday(day: i64) -> usize {
    (day + 3).rem_euclid(7) as usize
}

/// Orders by hour of the shop's day, from opening to closing, and the other things an owner asks
/// ("when are we busy, what do they order, how many coffees at a time"). Times are in the shop's
/// local time: `utc_offset_min` minutes from UTC. An order counts when it is placed; revenue only
/// when the purchase was approved.
pub fn trends(
    orders: &[CoffeeOrder],
    f: &TrendFilter,
    now: i64,
    utc_offset_min: i32,
    open_hour: u32,
    close_hour: u32,
) -> Trends {
    let local = |t: i64| t + i64::from(utc_offset_min) * 60;
    let today = local(now).div_euclid(86_400);
    let first_day = today - i64::from(f.days.clamp(1, 90)) + 1;

    let picked: Vec<&CoffeeOrder> = orders
        .iter()
        .filter(|o| local(o.placed_at).div_euclid(86_400) >= first_day)
        .filter(|o| local(o.placed_at).div_euclid(86_400) <= today)
        .filter(|o| f.items.matches(o.item_count))
        .filter(|o| match f.who {
            Audience::All => true,
            Audience::Member => o.card_id.is_some(),
            Audience::Guest => o.card_id.is_none(),
        })
        .filter(|o| f.drink.as_deref().is_none_or(|d| o.items.iter().any(|i| i.drink == d)))
        .collect();

    // Coffees and money of an order, counting only the chosen drink when one is chosen.
    let coffees_of = |o: &CoffeeOrder| -> u32 {
        match f.drink.as_deref() {
            Some(d) => o.items.iter().filter(|i| i.drink == d).map(|i| i.qty).sum(),
            None => o.item_count,
        }
    };
    let revenue_of = |o: &CoffeeOrder| -> u64 {
        if o.purchase_approved_at.is_none() {
            return 0;
        }
        match f.drink.as_deref() {
            Some(d) => o
                .items
                .iter()
                .filter(|i| i.drink == d)
                .map(|i| u64::from(i.unit_cents * i.qty))
                .sum(),
            None => u64::from(charge_cents(o)),
        }
    };

    // The hour axis is the shop's opening hours, widened to any hour that has orders.
    let (mut lo, mut hi) =
        if close_hour > open_hour { (open_hour, close_hour - 1) } else { (0, 23) };
    for o in &picked {
        let h = (local(o.placed_at).rem_euclid(86_400) / 3600) as u32;
        lo = lo.min(h);
        hi = hi.max(h);
    }
    let hours: Vec<u32> = (lo..=hi).collect();
    let col = |h: u32| (h - lo) as usize;

    let mut by_hour: Vec<HourBucket> =
        hours.iter().map(|&hour| HourBucket { hour, ..Default::default() }).collect();
    let mut wait_sum = vec![0u64; hours.len()];
    let mut wait_n = vec![0u64; hours.len()];
    let mut cells = vec![vec![0u32; hours.len()]; 7];
    let mut by_day: Vec<DayBucket> = (first_day..=today)
        .map(|d| DayBucket { date: date_string(d), ..Default::default() })
        .collect();
    let mut sizes: Vec<u32> = Vec::new();
    let mut mix: Vec<(String, u32)> = Vec::new();
    let (mut coffees, mut revenue, mut members, mut item_total) = (0u32, 0u64, 0u32, 0u32);
    let (mut wait_total, mut wait_count) = (0u64, 0u64);

    for o in &picked {
        let l = local(o.placed_at);
        let day = l.div_euclid(86_400);
        let hour = (l.rem_euclid(86_400) / 3600) as u32;
        let c = coffees_of(o);
        let rev = revenue_of(o);
        let b = &mut by_hour[col(hour)];
        b.orders += 1;
        b.coffees += c;
        b.revenue_cents += rev;
        if let Some(r) = o.ready_at {
            let w = (r - o.placed_at).max(0) as u64;
            wait_sum[col(hour)] += w;
            wait_n[col(hour)] += 1;
            wait_total += w;
            wait_count += 1;
        }
        cells[weekday(day)][col(hour)] += 1;
        let d = &mut by_day[(day - first_day) as usize];
        d.orders += 1;
        d.coffees += c;
        d.revenue_cents += rev;
        coffees += c;
        revenue += rev;
        item_total += o.item_count;
        members += u32::from(o.card_id.is_some());
        sizes.push(o.item_count);
        for i in &o.items {
            match mix.iter_mut().find(|(n, _)| *n == i.drink) {
                Some((_, n)) => *n += i.qty,
                None => mix.push((i.drink.clone(), i.qty)),
            }
        }
    }
    for (i, b) in by_hour.iter_mut().enumerate() {
        b.avg_wait_secs = wait_sum[i].checked_div(wait_n[i]).unwrap_or(0);
    }

    let n = picked.len() as u32;
    let peak = by_hour
        .iter()
        .filter(|b| b.orders > 0)
        .max_by_key(|b| (b.orders, std::cmp::Reverse(b.hour)));
    let busiest = (0..7)
        .map(|w| (w, cells[w].iter().sum::<u32>()))
        .filter(|(_, t)| *t > 0)
        .max_by_key(|(w, t)| (*t, std::cmp::Reverse(*w)))
        .map(|(w, _)| WEEKDAYS[w]);
    let biggest = sizes.iter().copied().max().unwrap_or(0);
    mix.sort_by_key(|(d, c)| (std::cmp::Reverse(*c), d.clone()));

    Trends {
        summary: TrendSummary {
            orders: n,
            coffees,
            revenue_cents: revenue,
            avg_coffees_per_order: if n == 0 { 0.0 } else { f64::from(item_total) / f64::from(n) },
            avg_wait_secs: wait_total.checked_div(wait_count).unwrap_or(0),
            member_share: if n == 0 { 0.0 } else { f64::from(members) / f64::from(n) },
            peak_hour: peak.map(|b| b.hour),
            busiest_weekday: busiest,
        },
        by_hour,
        by_day,
        heatmap: Heatmap { weekdays: WEEKDAYS.to_vec(), hours, cells },
        items_per_order: (1..=biggest)
            .map(|items| ItemsBucket {
                items,
                orders: sizes.iter().filter(|&&s| s == items).count() as u32,
            })
            .collect(),
        drink_mix: mix.into_iter().map(|(drink, coffees)| DrinkBucket { drink, coffees }).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn card(stamps: u32) -> StampCard {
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

    fn item(drink: &str, qty: u32) -> OrderItem {
        OrderItem {
            drink: drink.into(),
            size: "Regular".into(),
            mods: vec![],
            qty,
            unit_cents: 400,
        }
    }

    /// An order placed at `placed_at` (UTC seconds) with the given lines.
    fn order(placed_at: i64, items: Vec<OrderItem>, member: bool) -> CoffeeOrder {
        let count = items.iter().map(|i| i.qty).sum();
        let price = items.iter().map(|i| i.qty * i.unit_cents).sum();
        CoffeeOrder {
            id: format!("o{placed_at}"),
            order_number: 101,
            items,
            item_count: count,
            price_cents: price,
            discount_cents: 0,
            promo_id: None,
            free_coffee: false,
            card_id: member.then(|| "card_1".to_string()),
            customer_name: "Alice".into(),
            bound_to: None,
            status: OrderStatus::Queued,
            barista: None,
            placed_at,
            brewing_at: None,
            ready_at: Some(placed_at + 120),
            picked_up_at: None,
            purchase_approved_at: Some(placed_at + 150),
            bind_id: None,
        }
    }

    // 2026-03-02 was a Monday: 1772409600 is its UTC midnight.
    const MON: i64 = 1_772_409_600;
    const H: i64 = 3600;

    #[test]
    fn stamps_roll_over_into_vouchers() {
        let mut c = card(7);
        assert_eq!(credit_stamps(&mut c, 1, 8), 1);
        assert_eq!((c.stamps, c.total_stamps_earned, c.free_coffees_earned), (0, 8, 1));
        assert_eq!(credit_stamps(&mut c, 3, 8), 0);
        assert_eq!(c.stamps, 3);
    }

    #[test]
    fn a_voucher_is_redeemed_once() {
        let mut c = card(0);
        let mut v = RewardVoucher {
            id: "v".into(),
            code: "FREE-1".into(),
            card_id: "card_1".into(),
            customer_name: "Alice".into(),
            issued_at: 0,
            redeemed: false,
            redeemed_at: None,
            redeemed_by: None,
        };
        assert!(apply_redeem(&mut v, &mut c, "marco", 5).is_ok());
        assert_eq!(apply_redeem(&mut v, &mut c, "marco", 6), Err(RedeemError::AlreadyRedeemed));
        assert_eq!(c.free_coffees_redeemed, 1);
    }

    #[test]
    fn the_queue_runs_in_order_and_tracks_times() {
        let mut o = order(1000, vec![item("Double Espresso", 1)], false);
        assert!(advance_order(&mut o, Some(OrderStatus::Ready), "m", 1010).is_err());
        assert_eq!(advance_order(&mut o, None, "m", 1010), Ok(OrderStatus::Brewing));
        assert_eq!(advance_order(&mut o, None, "m", 1070), Ok(OrderStatus::Ready));
        assert_eq!(advance_order(&mut o, None, "m", 1100), Ok(OrderStatus::PickedUp));
        assert!(advance_order(&mut o, None, "m", 1200).is_err());
        let t = state_timing_stats(&[o]);
        assert_eq!((t.avg_queued_secs, t.avg_brewing_secs, t.avg_ready_secs), (10, 60, 30));
    }

    fn req(drink: &str, qty: Option<u32>) -> ItemRequest {
        ItemRequest { drink: drink.into(), size: None, mods: vec![], qty }
    }

    const TODAY: &str = "2026-03-02";

    fn menu() -> Vec<MenuItem> {
        default_menu(0)
    }

    fn priced(requests: &[ItemRequest]) -> Result<(Vec<OrderItem>, u32, u32), String> {
        price_items(requests, &menu(), TODAY)
    }

    #[test]
    fn a_cart_is_priced_per_line_and_refuses_what_is_not_on_the_menu() {
        let (items, count, price) = priced(&[
            ItemRequest {
                drink: "Oat Flat White".into(),
                size: Some("Large".into()),
                mods: vec!["Extra shot".into()],
                qty: Some(2),
            },
            req("Double Espresso", None),
        ])
        .unwrap();
        assert_eq!((count, price), (3, 2 * (420 + 60 + 50) + 300));
        assert_eq!(items[0].unit_cents, 530);
        assert_eq!(summary(&items), "Oat Flat White ×2, Double Espresso");
        assert!(priced(&[]).is_err());
        assert!(priced(&[req("Free Stuff", None)]).is_err());
        assert!(priced(&[req("Double Espresso", Some(0))]).is_err());
        assert!(priced(&[req("Double Espresso", Some(11))]).is_err());
        assert!(
            priced(&[req("Double Espresso", Some(10)), req("Ceremonial Matcha", Some(3))]).is_err()
        );
        let bad_size = ItemRequest { size: Some("Huge".into()), ..req("Double Espresso", None) };
        assert!(priced(&[bad_size]).is_err());
        let bad_mod =
            ItemRequest { mods: vec!["Gold leaf".into()], ..req("Double Espresso", None) };
        assert!(priced(&[bad_mod]).is_err());
    }

    fn seasonal(from: Option<&str>, to: Option<&str>) -> MenuItem {
        MenuItem {
            id: "s".into(),
            name: "Gingerbread Latte".into(),
            description: String::new(),
            price_cents: 540,
            category: "Seasonal".into(),
            seasonal: true,
            from: from.map(Into::into),
            to: to.map(Into::into),
            active: true,
            created_at: 0,
        }
    }

    #[test]
    fn a_seasonal_item_is_orderable_only_inside_its_season_and_a_hidden_one_never() {
        let s = seasonal(Some("2026-12-01"), Some("2027-01-06"));
        assert_eq!(menu_state(&s, "2026-11-29"), "upcoming");
        assert_eq!(menu_state(&s, "2026-12-01"), "in-season");
        assert_eq!(menu_state(&s, "2027-01-06"), "in-season");
        assert_eq!(menu_state(&s, "2027-01-07"), "ended");
        assert!(
            orderable(&s, "2026-12-24")
                && !orderable(&s, "2026-11-29")
                && !orderable(&s, "2027-02-01")
        );
        assert!(orderable(&seasonal(None, None), "2030-01-01"), "no dates means always in season");
        let mut hidden = seasonal(None, None);
        hidden.active = false;
        assert_eq!((menu_state(&hidden, TODAY), orderable(&hidden, TODAY)), ("hidden", false));
        assert_eq!(menu_state(&menu()[0], TODAY), "active");
    }

    #[test]
    fn a_cart_cannot_hold_a_coffee_that_is_not_on_the_menu_today() {
        let mut m = menu();
        m.push(seasonal(Some("2026-12-01"), Some("2027-01-06")));
        assert!(price_items(&[req("Gingerbread Latte", None)], &m, "2026-11-29").is_err());
        let (_, _, price) =
            price_items(&[req("Gingerbread Latte", Some(2))], &m, "2026-12-02").unwrap();
        assert_eq!(price, 1080);
    }

    #[test]
    fn menu_items_are_validated_for_a_person_to_read() {
        let ok = seasonal(Some("2026-12-01"), Some("2027-01-06"));
        assert!(validate_menu(&ok).is_ok());
        let bad = |f: &dyn Fn(&mut MenuItem)| {
            let mut m = ok.clone();
            f(&mut m);
            validate_menu(&m).unwrap_err()
        };
        assert!(bad(&|m| m.name = "  ".into()).contains("name"));
        assert!(bad(&|m| m.price_cents = 10).contains("price"));
        assert!(bad(&|m| m.price_cents = 99_999).contains("price"));
        assert!(bad(&|m| m.category = String::new()).contains("category"));
        assert!(bad(&|m| m.from = Some("2026-02-30".into())).contains("real date"));
        assert!(bad(&|m| m.to = Some("tomorrow".into())).contains("real date"));
        assert!(bad(&|m| m.to = Some("2026-11-30".into())).contains("before it starts"));
        assert!(bad(&|m| m.seasonal = false).contains("seasonal"));
        assert!(bad(&|m| m.description = "x".repeat(141)).contains("140"));
    }

    #[test]
    fn dates_parse_to_day_numbers() {
        assert_eq!(parse_date("1970-01-01"), Some(0));
        assert_eq!(parse_date("2026-03-02"), Some(MON / 86_400));
        assert_eq!(parse_date("2028-02-29").map(date_string), Some("2028-02-29".into()));
        assert_eq!(parse_date("2027-02-29"), None);
        assert_eq!(parse_date("2026-13-01"), None);
        assert_eq!(parse_date("26-1-1"), None);
    }

    #[test]
    fn discounts_round_down_and_a_free_coffee_is_one_unit_of_the_first_line() {
        assert_eq!(discount_cents(420, 20), 84);
        assert_eq!(discount_cents(333, 10), 33);
        assert_eq!(discount_cents(420, 250), 420);
        let (items, _, _) =
            priced(&[req("Ceremonial Matcha", Some(2)), req("Double Espresso", None)]).unwrap();
        assert_eq!(free_coffee_cents(&items), 520);
        assert_eq!(free_coffee_cents(&[]), 0);
    }

    #[test]
    fn releasing_an_order_to_a_guest_drops_the_offer_and_the_free_coffee() {
        let mut o = order(1000, vec![item("Oat Flat White", 1)], true);
        o.bound_to = Some("Alice".into());
        o.discount_cents = 84;
        o.promo_id = Some("p".into());
        o.free_coffee = true;
        release_benefits(&mut o);
        assert_eq!(charge_cents(&o), 400);
        assert_eq!(
            (o.card_id, o.bound_to, o.discount_cents, o.promo_id, o.free_coffee),
            (None, None, 0, None, false)
        );
    }

    #[test]
    fn a_promo_is_usable_once_per_card_and_only_while_sent_and_running() {
        let mut p = Promo {
            id: "p".into(),
            title: "T".into(),
            percent_off: 20,
            created_at: 0,
            expires_at: 1000,
            sent_at: None,
            ended: false,
            recipients: 0,
            used_by: vec![],
        };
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
            kind: "signin".into(),
            order_id: None,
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

    fn filter(days: u32) -> TrendFilter {
        TrendFilter { days, drink: None, items: ItemsFilter::Any, who: Audience::All }
    }

    #[test]
    fn dates_and_weekdays_come_out_right() {
        assert_eq!(date_string(MON / 86_400), "2026-03-02");
        assert_eq!(WEEKDAYS[weekday(MON / 86_400)], "Mon");
        assert_eq!(date_string(0), "1970-01-01");
        assert_eq!(date_string(11_016), "2000-02-29");
    }

    #[test]
    fn orders_land_in_the_shops_local_hour_and_the_axis_spans_opening_to_closing() {
        // 08:10 UTC is 09:10 at +60.
        let orders = vec![order(MON + 8 * H + 600, vec![item("Double Espresso", 1)], false)];
        let t = trends(&orders, &filter(1), MON + 12 * H, 60, 7, 18);
        let hours: Vec<u32> = t.by_hour.iter().map(|b| b.hour).collect();
        assert_eq!(hours, (7..=17).collect::<Vec<_>>());
        assert_eq!(t.by_hour[2].orders, 1);
        assert_eq!(t.summary.peak_hour, Some(9));
        // An order outside opening hours widens the axis rather than vanishing.
        let late = vec![order(MON + 20 * H, vec![item("Double Espresso", 1)], false)];
        let t = trends(&late, &filter(1), MON + 22 * H, 0, 7, 18);
        assert_eq!(t.by_hour.last().unwrap().hour, 20);
    }

    #[test]
    fn the_window_is_calendar_days_ending_today() {
        let orders = vec![
            order(MON + 9 * H, vec![item("Double Espresso", 1)], false),
            order(MON + 24 * H + 9 * H, vec![item("Double Espresso", 1)], false),
            order(MON + 2 * 24 * H + 9 * H, vec![item("Double Espresso", 1)], false),
        ];
        let now = MON + 2 * 24 * H + 12 * H; // Wednesday noon
        assert_eq!(trends(&orders, &filter(1), now, 0, 7, 18).summary.orders, 1);
        assert_eq!(trends(&orders, &filter(2), now, 0, 7, 18).summary.orders, 2);
        let t = trends(&orders, &filter(7), now, 0, 7, 18);
        assert_eq!(t.summary.orders, 3);
        assert_eq!(t.by_day.len(), 7);
        assert_eq!(
            t.by_day.iter().map(|d| d.orders).collect::<Vec<_>>(),
            vec![0, 0, 0, 0, 1, 1, 1]
        );
        assert_eq!(t.by_day.last().unwrap().date, "2026-03-04");
    }

    #[test]
    fn filters_narrow_by_drink_coffees_per_order_and_member() {
        let orders = vec![
            order(MON + 8 * H, vec![item("Double Espresso", 1)], false),
            order(
                MON + 8 * H + 60,
                vec![item("Double Espresso", 2), item("Ceremonial Matcha", 1)],
                true,
            ),
            order(MON + 12 * H, vec![item("Ceremonial Matcha", 3)], true),
        ];
        let now = MON + 18 * H;
        let all = trends(&orders, &filter(1), now, 0, 7, 18);
        assert_eq!((all.summary.orders, all.summary.coffees), (3, 7));
        assert_eq!(all.drink_mix[0], DrinkBucket { drink: "Ceremonial Matcha".into(), coffees: 4 });
        assert_eq!(
            all.items_per_order,
            vec![
                ItemsBucket { items: 1, orders: 1 },
                ItemsBucket { items: 2, orders: 0 },
                ItemsBucket { items: 3, orders: 2 },
            ]
        );

        let matcha = TrendFilter { drink: Some("Ceremonial Matcha".into()), ..filter(1) };
        let t = trends(&orders, &matcha, now, 0, 7, 18);
        assert_eq!((t.summary.orders, t.summary.coffees), (2, 4));
        assert_eq!(
            t.summary.avg_coffees_per_order, 3.0,
            "how big the orders with it are, not just its own coffees"
        );

        let big = TrendFilter { items: ItemsFilter::parse("3+"), ..filter(1) };
        assert_eq!(trends(&orders, &big, now, 0, 7, 18).summary.orders, 2);
        let one = TrendFilter { items: ItemsFilter::parse("1"), ..filter(1) };
        assert_eq!(trends(&orders, &one, now, 0, 7, 18).summary.orders, 1);

        let members = TrendFilter { who: Audience::parse("member"), ..filter(1) };
        let t = trends(&orders, &members, now, 0, 7, 18);
        assert_eq!(t.summary.orders, 2);
        assert_eq!(t.summary.member_share, 1.0);
        assert_eq!(
            trends(&orders, &TrendFilter { who: Audience::Guest, ..filter(1) }, now, 0, 7, 18)
                .summary
                .orders,
            1
        );
    }

    #[test]
    fn peak_hour_busiest_day_heatmap_wait_and_revenue() {
        let orders = vec![
            order(MON + 8 * H, vec![item("Double Espresso", 1)], false),
            order(MON + 8 * H + 100, vec![item("Double Espresso", 1)], false),
            order(MON + 12 * H, vec![item("Double Espresso", 1)], false),
            order(MON + 24 * H + 8 * H, vec![item("Double Espresso", 1)], false),
        ];
        let t = trends(&orders, &filter(7), MON + 24 * H + 18 * H, 0, 7, 18);
        assert_eq!(t.summary.peak_hour, Some(8));
        assert_eq!(t.summary.busiest_weekday, Some("Mon"));
        assert_eq!(t.heatmap.cells[0][1], 2, "Monday 08");
        assert_eq!(t.heatmap.cells[1][1], 1, "Tuesday 08");
        assert_eq!(t.by_hour[1].avg_wait_secs, 120);
        assert_eq!(t.summary.revenue_cents, 1600);
        let mut unpaid = orders.clone();
        unpaid[0].purchase_approved_at = None;
        assert_eq!(
            trends(&unpaid, &filter(7), MON + 24 * H + 18 * H, 0, 7, 18).summary.revenue_cents,
            1200
        );
    }

    #[test]
    fn no_orders_is_an_empty_but_complete_answer() {
        let t = trends(&[], &filter(7), MON + 12 * H, 0, 7, 18);
        assert_eq!(t.summary.orders, 0);
        assert_eq!(t.summary.peak_hour, None);
        assert_eq!(t.by_hour.len(), 11);
        assert_eq!(t.heatmap.cells.len(), 7);
        assert!(t.items_per_order.is_empty());
    }
}
