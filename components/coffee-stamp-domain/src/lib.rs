//! `coffee-stamp-domain` — event-driven coffee shop QR loyalty stamp card, order queue,
//! and analytics domain.
//!
//! Composes `records:store`, `id:generate`, `qr:encode`, `event:bus`, `analytics:telemetry`,
//! `wasi:config`, and `wasi:clocks` over WASI HTTP p3 (`0.3.0`).

#[allow(warnings)]
mod bindings {
    wit_bindgen::generate!({
        path: [
            "../../wit/p3",
            "../../wit/deps/wasi-io-0.2.0",
            "../../wit/deps/wasi-clocks-0.2.0",
            "../../wit/deps/wasi-keyvalue-0.2.0-draft",
            "../../wit/deps/wasi-config-0.2.0-rc.1",
            "../../wit/deps/wasi-cli-0.2.0",
            "../../wit/deps/wasi-random-0.2.0",
            "../../wit/deps/wasi-http-0.2.0",
            "../../host/wit/deps/comp-store",
            "../../wit/analytics-telemetry",
            "../../wit/deps/ratelimit-guard",
            "../audit-log/wit",
            "../../wit/auth.wit",
            "../../wit/deps/wasi-blobstore-0.2.0-draft",
            "../../wit/deps/wasmcloud-messaging-0.2.0",
            "../../host/wit/deps/comp-secrets",
            "../mail-http/wit",
            "../record-store/wit",
            "../id-generate/wit",
            "../qr/wit",
            "../event-bus/wit",
            "wit",
        ],
        world: "coffee:stamp/coffee-stamp-domain",
        generate_all,
    });
    pub mod p3 {
        pub use super::exports::wasi::http0_3_0::handler;
        pub use super::wasi::clocks0_3_0 as clocks;
        pub use super::wasi::http0_3_0 as http;
    }
}

mod logic;
mod shop;

use serde::Deserialize;

use bindings::analytics::telemetry::ingest as analytics_in;
use bindings::analytics::telemetry::query as analytics_q;
use bindings::analytics::telemetry::types as atypes;
use bindings::auth::identity::accounts;
use bindings::auth::identity::authorizer;
use bindings::auth::identity::rbac;
use bindings::auth::identity::session;
use bindings::auth::identity::types::{AuthError, Principal};
use bindings::event::bus::bus;
use bindings::id::generate::generator as ids;
use bindings::mail::send::sender as mail;
use bindings::p3::clocks::system_clock;
use bindings::p3::handler::Guest;
use bindings::p3::http::types::{ErrorCode, Method, Request, Response};
use bindings::qr::encode::encoder as qr;
use bindings::records::store::store as records;
use bindings::wasi::config::store as config;
use logic::{
    advance_order, apply_claim, apply_redeem, state_timing_stats, ClaimError, CoffeeOrder,
    DomainEvent, OrderError, OrderStatus, RedeemError, RewardVoucher, StampCard, StampToken,
    ANALYTICS_GROUP, ANALYTICS_PROJECT, DEFAULT_STAMPS_REQUIRED, DEFAULT_TOKEN_TTL_SECS,
    EVENT_TOPIC,
};

const KIOSK_HTML: &str = include_str!("kiosk.html");
const PHONE_HTML: &str = include_str!("phone.html");
const BARISTA_HTML: &str = include_str!("barista.html");
const OWNER_HTML: &str = include_str!("owner.html");
const MAX_BODY_BYTES: usize = 1024 * 1024;

guestio::guest_p3_read_body!(MAX_BODY_BYTES);
guestio::guest_p3_bearer!();
guestio::guest_p3_respond!();

struct Component;

fn shop_name() -> String {
    config::get("shop-name")
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Roast & Ritual Coffee".to_string())
}

fn stamps_required() -> u32 {
    config::get("stamps-required")
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<u32>().ok())
        .filter(|n| (1..=50).contains(n))
        .unwrap_or(DEFAULT_STAMPS_REQUIRED)
}

fn token_ttl_secs() -> i64 {
    config::get("token-ttl-secs")
        .ok()
        .flatten()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|n| (30..=86_400).contains(n))
        .unwrap_or(DEFAULT_TOKEN_TTL_SECS)
}

fn now_secs() -> i64 {
    system_clock::now().seconds
}

fn emit_event(kind: &str, distinct_id: &str, summary: String, props: Vec<(&str, String)>) {
    let ev = DomainEvent {
        id: ids::ulid(),
        kind: kind.to_string(),
        distinct_id: distinct_id.to_string(),
        summary,
        at: now_secs(),
        props: props.into_iter().map(|(k, v)| (k.to_string(), v)).collect(),
    };
    let json = serde_json::to_string(&ev).unwrap_or_default();
    let _ = bus::publish(EVENT_TOPIC, json.as_bytes());
    let _ = records::create("events", &json, &["kind".to_string()]);
}

/// Pulls unacked events from `event:bus` for `analytics-projector`, ingests them into
/// `analytics:telemetry/ingest`, and acks the batch.
fn drain_analytics_consumer() -> usize {
    let Ok(batch) = bus::poll(EVENT_TOPIC, ANALYTICS_GROUP, 100) else {
        return 0;
    };
    if batch.is_empty() {
        return 0;
    }
    let mut ack_ids = Vec::with_capacity(batch.len());
    let mut to_ingest = Vec::with_capacity(batch.len());
    for raw in batch {
        if let Ok(ev) = serde_json::from_slice::<DomainEvent>(&raw.payload) {
            let properties =
                ev.props.into_iter().map(|(key, value)| atypes::Property { key, value }).collect();
            to_ingest.push(atypes::Event {
                name: ev.kind,
                distinct_id: ev.distinct_id,
                project: ANALYTICS_PROJECT.to_string(),
                timestamp_unix: ev.at.max(0) as u64,
                properties,
            });
        }
        ack_ids.push(raw.id);
    }
    let processed = to_ingest.len();
    if !to_ingest.is_empty() {
        let _ = analytics_in::capture_batch(&to_ingest);
    }
    let _ = bus::ack(EVENT_TOPIC, ANALYTICS_GROUP, &ack_ids);
    processed
}

impl Guest for Component {
    async fn handle(request: Request) -> Result<Response, ErrorCode> {
        let method = request.get_method();
        let path = request.get_path_with_query().unwrap_or_else(|| "/".to_string());
        let route = path.split('?').next().unwrap_or("/").to_string();
        let seg: Vec<&str> = route.trim_matches('/').split('/').collect();

        macro_rules! guard {
            ($check:expr, $body:expr) => {
                match $check {
                    Ok(_) => $body,
                    Err(denied) => denied,
                }
            };
        }
        match (&method, seg.as_slice()) {
            (Method::Get, [""]) | (Method::Get, ["index.html"]) => {
                respond(200, "text/html; charset=utf-8", KIOSK_HTML)
            }
            (Method::Get, ["barista"]) => respond(200, "text/html; charset=utf-8", BARISTA_HTML),
            (Method::Get, ["owner"]) => respond(200, "text/html; charset=utf-8", OWNER_HTML),
            (Method::Get, ["m", _]) => respond(200, "text/html; charset=utf-8", PHONE_HTML),
            (Method::Get, ["health"]) => respond(
                200,
                "application/json",
                serde_json::json!({ "ok": true, "app": "coffee-stamp" }).to_string(),
            ),
            (Method::Get, ["api", "config"]) => respond(
                200,
                "application/json",
                serde_json::json!({
                    "shopName": shop_name(),
                    "stampsRequired": stamps_required(),
                    "tokenTtlSecs": token_ttl_secs(),
                })
                .to_string(),
            ),
            (Method::Post, ["api", "register"]) => shop::register(request).await,
            (Method::Post, ["api", "login"]) => shop::login(request).await,
            (Method::Post, ["api", "logout"]) => shop::logout(&request),
            (Method::Get, ["api", "me"]) => shop::me(&request),
            (Method::Post, ["api", "staff", "bootstrap"]) => shop::bootstrap(request).await,
            (Method::Post, ["api", "staff"]) => shop::add_staff(request).await,
            (Method::Get, ["api", "staff"]) => shop::list_staff(&request),
            (Method::Post, ["api", "kiosk", "pair"]) => shop::pair_start(request).await,
            (Method::Get, ["api", "kiosk", "pair", id]) => shop::pair_poll(id),
            (Method::Post, ["api", "kiosk", "pair", id, "approve"]) => {
                shop::pair_approve(request, id).await
            }
            (Method::Get, ["api", "menu"]) => shop::menu(),
            (Method::Post, ["api", "orders"]) => shop::place_order(request).await,
            (Method::Get, ["api", "orders", id, "status"]) => shop::order_status(id),
            (Method::Get, ["api", "me", "orders"]) => shop::my_orders(&request),
            (Method::Post, ["api", "me", "orders", number, "claim"]) => {
                shop::claim_order(&request, number)
            }
            (Method::Get, ["api", "me", "card"]) => shop::my_card_detail(&request),
            (Method::Post, ["api", "me", "claim"]) => shop::my_claim(request).await,
            (Method::Get, ["api", "me", "offers"]) => shop::my_offers(&request),
            (Method::Get, ["api", "me", "inbox"]) => shop::my_inbox(&request),
            (Method::Post, ["api", "me", "inbox", "read"]) => shop::my_inbox_read(&request),
            (Method::Get, ["api", "orders"]) => guard!(shop::staff(&request), list_orders()),
            (Method::Post, ["api", "orders", id, "advance"]) => advance_order_ep(request, id).await,
            (Method::Post, ["api", "orders", id, "confirm"]) => {
                shop::confirm_order(request, id).await
            }
            (Method::Post, ["api", "barista", "stamp-qr"]) => {
                guard!(shop::staff(&request), issue_stamp_qr(request).await)
            }
            (Method::Post, ["api", "barista", "redeem"]) => {
                guard!(shop::staff(&request), redeem_voucher(request).await)
            }
            (Method::Get, ["api", "stats"]) => guard!(shop::staff(&request), get_stats()),
            (Method::Get, ["api", "analytics"]) => guard!(shop::owner(&request), get_analytics()),
            (Method::Get, ["api", "events"]) => guard!(shop::owner(&request), get_events()),
            (Method::Get, ["api", "customers"]) => shop::customers(&request),
            (Method::Post, ["api", "promos"]) => shop::create_promo(request).await,
            (Method::Get, ["api", "promos"]) => shop::list_promos(&request),
            (Method::Post, ["api", "promos", id, "send"]) => shop::send_promo(&request, id),
            (Method::Post, ["api", "promos", id, "end"]) => shop::end_promo(&request, id),
            (Method::Post, ["api", "tick"]) => tick_consumers(),
            _ => json_err(404, "not_found"),
        }
    }
}

fn json_ok(status: u16, v: serde_json::Value) -> Result<Response, ErrorCode> {
    respond(status, "application/json", v.to_string())
}

fn json_err(status: u16, msg: &str) -> Result<Response, ErrorCode> {
    respond(status, "application/json", serde_json::json!({ "error": msg }).to_string())
}

async fn parse_json<T: for<'de> Deserialize<'de>>(request: Request) -> Result<T, String> {
    let body = read_body(request).await.map_err(|_| "failed to read request body".to_string())?;
    serde_json::from_slice(&body).map_err(|e| format!("invalid json: {e}"))
}

fn all_cards() -> Vec<StampCard> {
    records::list_records("cards", 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| serde_json::from_str::<StampCard>(&e.data).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn all_vouchers() -> Vec<RewardVoucher> {
    records::list_records("vouchers", 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| serde_json::from_str::<RewardVoucher>(&e.data).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn all_orders() -> Vec<CoffeeOrder> {
    records::list_records("orders", 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| serde_json::from_str::<CoffeeOrder>(&e.data).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn all_events() -> Vec<DomainEvent> {
    records::list_records("events", 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| serde_json::from_str::<DomainEvent>(&e.data).ok())
                .collect()
        })
        .unwrap_or_default()
}

fn mint_stamp_token(
    drink: String,
    stamps: u32,
    issued_by: String,
    origin: Option<&str>,
) -> Result<(StampToken, String, String), String> {
    let id = ids::ulid();
    let suffix = &id[id.len().saturating_sub(8)..];
    let code = format!("STAMP-{suffix}");
    let now = now_secs();
    let ttl = token_ttl_secs();
    let token = StampToken {
        id,
        code: code.clone(),
        drink: drink.clone(),
        stamps,
        issued_by: issued_by.clone(),
        issued_at: now,
        expires_at: now + ttl,
        claimed_by: None,
        claimed_at: None,
    };
    let data = serde_json::to_string(&token).unwrap_or_default();
    records::create("tokens", &data, &["code".to_string()])
        .map_err(|e| format!("store error: {e:?}"))?;

    let claim_url = match origin.filter(|o| !o.trim().is_empty()) {
        Some(o) => format!("{}/?claim={code}", o.trim_end_matches('/')),
        None => format!("coffee-stamp://claim/{code}"),
    };
    let qr_svg = qr::svg(&claim_url, qr::Ecc::Medium, 2).unwrap_or_default();
    emit_event(
        "stamp.issued",
        &issued_by,
        format!("Minted {code} (+{stamps} stamp for {drink})"),
        vec![("code", code), ("drink", drink), ("stamps", stamps.to_string())],
    );
    Ok((token, claim_url, qr_svg))
}

fn find_card_record(card_id: &str) -> Option<(String, u64, StampCard)> {
    let entries = records::list_records("cards", 0, "").ok()?.entries;
    for e in entries {
        if let Ok(card) = serde_json::from_str::<StampCard>(&e.data) {
            if card.id == card_id {
                return Some((e.id, e.revision, card));
            }
        }
    }
    None
}

fn find_order_record(order_id: &str) -> Option<(String, u64, CoffeeOrder)> {
    let entries = records::list_records("orders", 0, "").ok()?.entries;
    for e in entries {
        if let Ok(order) = serde_json::from_str::<CoffeeOrder>(&e.data) {
            if order.id == order_id {
                return Some((e.id, e.revision, order));
            }
        }
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct IssueStampReq {
    #[serde(default)]
    drink: Option<String>,
    #[serde(default)]
    stamps: Option<u32>,
    #[serde(default)]
    issued_by: Option<String>,
    #[serde(default)]
    origin: Option<String>,
}

async fn issue_stamp_qr(request: Request) -> Result<Response, ErrorCode> {
    let req: IssueStampReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let drink = req
        .drink
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Artisan Espresso".to_string());
    let stamps = req.stamps.unwrap_or(1).clamp(1, 5);
    let issued_by = req
        .issued_by
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Barista Counter".to_string());

    let (token, claim_url, qr_svg) =
        match mint_stamp_token(drink, stamps, issued_by, req.origin.as_deref()) {
            Ok(v) => v,
            Err(m) => return json_err(500, &m),
        };

    json_ok(
        201,
        serde_json::json!({
            "token": token,
            "claimUrl": claim_url,
            "qrSvg": qr_svg,
        }),
    )
}

/// Mints `n` free-coffee vouchers for a card.
pub(crate) fn issue_vouchers(card: &StampCard, n: u32) -> Vec<RewardVoucher> {
    let mut out = Vec::new();
    for _ in 0..n {
        let vid = ids::ulid();
        let code = format!("FREE-{}", &vid[vid.len().saturating_sub(8)..]);
        let voucher = RewardVoucher {
            id: vid,
            code: code.clone(),
            card_id: card.id.clone(),
            customer_name: card.customer_name.clone(),
            issued_at: now_secs(),
            redeemed: false,
            redeemed_at: None,
            redeemed_by: None,
        };
        let _ = records::create(
            "vouchers",
            &serde_json::to_string(&voucher).unwrap_or_default(),
            &["code".to_string(), "cardId".to_string()],
        );
        emit_event(
            "voucher.unlocked",
            &card.id,
            format!("{} unlocked Free Coffee voucher {}", card.customer_name, code),
            vec![("code", code), ("customer", card.customer_name.clone())],
        );
        out.push(voucher);
    }
    out
}

#[derive(Deserialize)]
struct ClaimReq {
    code: String,
}

async fn claim_stamp(request: Request, card_id: &str) -> Result<Response, ErrorCode> {
    let req: ClaimReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let code = req.code.trim().to_string();
    if code.is_empty() {
        return json_err(400, "code is required");
    }
    let Some((card_rec_id, card_rev, mut card)) = find_card_record(card_id) else {
        return json_err(404, "card_not_found");
    };
    let token_entry = records::list_records("tokens", 0, "").ok().and_then(|p| {
        p.entries.into_iter().find_map(|e| {
            let t = serde_json::from_str::<StampToken>(&e.data).ok()?;
            if t.code == code {
                Some((e.id, e.revision, t))
            } else {
                None
            }
        })
    });
    let Some((tok_rec_id, tok_rev, mut token)) = token_entry else {
        return json_err(404, "stamp_code_not_found");
    };

    let now = now_secs();
    let goal = stamps_required();
    let outcome = match apply_claim(&mut card, &mut token, goal, now) {
        Ok(o) => o,
        Err(ClaimError::AlreadyClaimed) => return json_err(409, "stamp_already_claimed"),
        Err(ClaimError::Expired) => return json_err(410, "stamp_code_expired"),
    };

    if records::update(
        "tokens",
        &tok_rec_id,
        &serde_json::to_string(&token).unwrap_or_default(),
        tok_rev,
    )
    .is_err()
    {
        return json_err(409, "stamp_already_claimed");
    }
    let _ = records::update(
        "cards",
        &card_rec_id,
        &serde_json::to_string(&card).unwrap_or_default(),
        card_rev,
    );

    emit_event(
        "stamp.claimed",
        &card.id,
        format!(
            "{} claimed +{} stamp for {} ({}/{})",
            card.customer_name, token.stamps, token.drink, card.stamps, goal
        ),
        vec![
            ("code", token.code.clone()),
            ("drink", token.drink.clone()),
            ("stamps", token.stamps.to_string()),
            ("customer", card.customer_name.clone()),
        ],
    );

    let new_vouchers = issue_vouchers(&card, outcome.vouchers_earned);

    json_ok(
        200,
        serde_json::json!({
            "card": card,
            "stampsAdded": token.stamps,
            "stampsRequired": goal,
            "stampsRemaining": goal.saturating_sub(card.stamps),
            "vouchersEarned": new_vouchers,
        }),
    )
}

#[derive(Deserialize)]
struct RedeemReq {
    code: String,
    #[serde(default)]
    barista: Option<String>,
}

async fn redeem_voucher(request: Request) -> Result<Response, ErrorCode> {
    let req: RedeemReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let code = req.code.trim().to_string();
    let barista = req
        .barista
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "Barista Counter".to_string());

    let voucher_entry = records::list_records("vouchers", 0, "").ok().and_then(|p| {
        p.entries.into_iter().find_map(|e| {
            let v = serde_json::from_str::<RewardVoucher>(&e.data).ok()?;
            if v.code == code {
                Some((e.id, e.revision, v))
            } else {
                None
            }
        })
    });
    let Some((v_rec_id, v_rev, mut voucher)) = voucher_entry else {
        return json_err(404, "voucher_not_found");
    };
    let Some((card_rec_id, card_rev, mut card)) = find_card_record(&voucher.card_id) else {
        return json_err(404, "card_not_found");
    };

    if let Err(RedeemError::AlreadyRedeemed) =
        apply_redeem(&mut voucher, &mut card, &barista, now_secs())
    {
        return json_err(409, "voucher_already_redeemed");
    }

    if records::update(
        "vouchers",
        &v_rec_id,
        &serde_json::to_string(&voucher).unwrap_or_default(),
        v_rev,
    )
    .is_err()
    {
        return json_err(409, "voucher_already_redeemed");
    }
    let _ = records::update(
        "cards",
        &card_rec_id,
        &serde_json::to_string(&card).unwrap_or_default(),
        card_rev,
    );

    emit_event(
        "voucher.redeemed",
        &card.id,
        format!("{} redeemed Free Coffee {} ({})", card.customer_name, voucher.code, barista),
        vec![
            ("code", voucher.code.clone()),
            ("customer", card.customer_name.clone()),
            ("barista", barista),
        ],
    );

    json_ok(200, serde_json::json!({ "voucher": voucher, "card": card }))
}

fn list_orders() -> Result<Response, ErrorCode> {
    let mut orders = all_orders();
    orders.sort_by_key(|o| o.order_number);

    let queued = orders.iter().filter(|o| o.status == OrderStatus::Queued).count();
    let brewing = orders.iter().filter(|o| o.status == OrderStatus::Brewing).count();
    let ready = orders.iter().filter(|o| o.status == OrderStatus::Ready).count();
    let picked_up = orders.iter().filter(|o| o.status == OrderStatus::PickedUp).count();
    let timings = state_timing_stats(&orders);

    json_ok(
        200,
        serde_json::json!({
            "orders": orders.iter().map(shop::order_view).collect::<Vec<_>>(),
            "counts": {
                "queued": queued,
                "brewing": brewing,
                "ready": ready,
                "pickedUp": picked_up,
            },
            "avgPrepSecs": timings.avg_prep_secs,
            "stateTimings": timings,
        }),
    )
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct AdvanceOrderReq {
    #[serde(default)]
    status: Option<OrderStatus>,
}

async fn advance_order_ep(request: Request, order_id: &str) -> Result<Response, ErrorCode> {
    let who = match shop::staff(&request) {
        Ok(w) => w,
        Err(denied) => return denied,
    };
    let req: AdvanceOrderReq = parse_json(request).await.unwrap_or_default();
    let Some((rec_id, rev, mut order)) = find_order_record(order_id) else {
        return json_err(404, "order_not_found");
    };
    let barista =
        shop::display_name(&who.principal.subject).unwrap_or_else(|| "Barista".to_string());
    let next = match advance_order(&mut order, req.status, &barista, now_secs()) {
        Ok(s) => s,
        Err(OrderError::ClaimPending) => return json_err(409, "claim_pending"),
        Err(e) => return json_err(409, &format!("{e:?}")),
    };

    if records::update("orders", &rec_id, &serde_json::to_string(&order).unwrap_or_default(), rev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }

    let distinct = order.card_id.clone().unwrap_or_else(|| order.customer_name.clone());
    let event_kind = format!("order.{}", next.as_str());
    let summary = match next {
        OrderStatus::Brewing => {
            format!("Order #{} ({}) brewing by {}", order.order_number, order.drink, barista)
        }
        OrderStatus::Ready => {
            format!(
                "Order #{} ({}) ready for {}",
                order.order_number, order.drink, order.customer_name
            )
        }
        OrderStatus::PickedUp => {
            format!(
                "Order #{} ({}) picked up by {}",
                order.order_number, order.drink, order.customer_name
            )
        }
        OrderStatus::Queued => format!("Order #{} queued", order.order_number),
    };
    emit_event(
        &event_kind,
        &distinct,
        summary,
        vec![
            ("order_number", order.order_number.to_string()),
            ("drink", order.drink.clone()),
            ("barista", barista),
            ("customer", order.customer_name.clone()),
        ],
    );

    json_ok(200, serde_json::json!({ "order": shop::order_view(&order) }))
}

fn tick_consumers() -> Result<Response, ErrorCode> {
    let processed = drain_analytics_consumer();
    let pending = bus::pending(EVENT_TOPIC, ANALYTICS_GROUP).unwrap_or(0);
    json_ok(
        200,
        serde_json::json!({
            "processed": processed,
            "pending": pending,
            "topic": EVENT_TOPIC,
            "group": ANALYTICS_GROUP,
        }),
    )
}

fn get_events() -> Result<Response, ErrorCode> {
    let mut events = all_events();
    events.sort_by_key(|e| std::cmp::Reverse(e.at));
    events.truncate(40);
    let pending = bus::pending(EVENT_TOPIC, ANALYTICS_GROUP).unwrap_or(0);
    let topics = bus::topics().unwrap_or_default();
    json_ok(
        200,
        serde_json::json!({
            "topic": EVENT_TOPIC,
            "topics": topics,
            "consumerGroup": ANALYTICS_GROUP,
            "pending": pending,
            "events": events,
        }),
    )
}

fn get_analytics() -> Result<Response, ErrorCode> {
    let drained_now = drain_analytics_consumer();
    let window = atypes::TimeWindow { from_unix: 0, to_unix: 0 };
    let filter = |name: &str| atypes::EventFilter {
        event_name: name.to_string(),
        project: ANALYTICS_PROJECT.to_string(),
        property_filters: Vec::new(),
        window,
    };

    let funnel_steps = vec![
        atypes::FunnelStep { event_name: "card.opened".to_string(), property_filters: Vec::new() },
        atypes::FunnelStep { event_name: "order.placed".to_string(), property_filters: Vec::new() },
        atypes::FunnelStep {
            event_name: "stamp.claimed".to_string(),
            property_filters: Vec::new(),
        },
        atypes::FunnelStep {
            event_name: "voucher.unlocked".to_string(),
            property_filters: Vec::new(),
        },
        atypes::FunnelStep {
            event_name: "voucher.redeemed".to_string(),
            property_filters: Vec::new(),
        },
    ];
    let funnel: Vec<serde_json::Value> =
        analytics_q::funnel(ANALYTICS_PROJECT, &funnel_steps, window)
            .unwrap_or_default()
            .into_iter()
            .map(|s| {
                serde_json::json!({
                    "eventName": s.event_name,
                    "count": s.count,
                    "uniqueUsers": s.unique_users,
                    "conversionRate": s.conversion_rate,
                })
            })
            .collect();

    // kv-analytics answers `breakdown` with NotSupported (it needs a PostHog-style query provider),
    // so the drink tallies come from the order records themselves.
    let orders = all_orders();
    let tally = |keep: &dyn Fn(&CoffeeOrder) -> bool| -> Vec<serde_json::Value> {
        let mut counts: Vec<(String, u64)> = Vec::new();
        for o in orders.iter().filter(|o| keep(o)) {
            match counts.iter_mut().find(|(d, _)| *d == o.drink) {
                Some((_, n)) => *n += 1,
                None => counts.push((o.drink.clone(), 1)),
            }
        }
        counts.sort_by_key(|(d, n)| (std::cmp::Reverse(*n), d.clone()));
        counts.truncate(8);
        counts
            .into_iter()
            .map(|(drink, count)| serde_json::json!({ "drink": drink, "count": count }))
            .collect()
    };
    let top_drinks = tally(&|_| true);
    let stamped_drinks = tally(&|o| o.claim_status == "confirmed");

    let total_orders = analytics_q::count(&filter("order.placed")).unwrap_or(0);
    let unique_orderers = analytics_q::unique_users(&filter("order.placed")).unwrap_or(0);
    let total_claims = analytics_q::count(&filter("stamp.claimed")).unwrap_or(0);
    let total_redeemed = analytics_q::count(&filter("voucher.redeemed")).unwrap_or(0);

    let timings = state_timing_stats(&orders);
    let pending = bus::pending(EVENT_TOPIC, ANALYTICS_GROUP).unwrap_or(0);
    let total_events = all_events().len();

    json_ok(
        200,
        serde_json::json!({
            "project": ANALYTICS_PROJECT,
            "drainedNow": drained_now,
            "bus": {
                "topic": EVENT_TOPIC,
                "consumerGroup": ANALYTICS_GROUP,
                "pending": pending,
                "totalPublished": total_events,
            },
            "kpis": {
                "totalOrders": total_orders,
                "uniqueCustomers": unique_orderers,
                "stampClaims": total_claims,
                "freeCoffeesRedeemed": total_redeemed,
                "avgPrepSecs": timings.avg_prep_secs,
            },
            "stateTimings": timings,
            "funnel": funnel,
            "topDrinks": top_drinks,
            "stampedDrinks": stamped_drinks,
        }),
    )
}

fn get_stats() -> Result<Response, ErrorCode> {
    let cards = all_cards();
    let vouchers = all_vouchers();
    let orders = all_orders();
    let total_stamps: u32 = cards.iter().map(|c| c.total_stamps_earned).sum();
    let earned: u32 = vouchers.len() as u32;
    let redeemed: u32 = vouchers.iter().filter(|v| v.redeemed).count() as u32;
    let active_orders = orders.iter().filter(|o| o.status != OrderStatus::PickedUp).count();
    json_ok(
        200,
        serde_json::json!({
            "shopName": shop_name(),
            "stampsRequired": stamps_required(),
            "totalMembers": cards.len(),
            "totalStampsIssued": total_stamps,
            "freeCoffeesEarned": earned,
            "freeCoffeesRedeemed": redeemed,
            "activeVouchers": earned.saturating_sub(redeemed),
            "activeOrders": active_orders,
        }),
    )
}

bindings::export!(Component with_types_in bindings);
