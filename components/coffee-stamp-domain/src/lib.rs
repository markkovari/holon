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

use serde::Deserialize;

use bindings::analytics::telemetry::ingest as analytics_in;
use bindings::analytics::telemetry::query as analytics_q;
use bindings::analytics::telemetry::types as atypes;
use bindings::event::bus::bus;
use bindings::id::generate::generator as ids;
use bindings::p3::clocks::system_clock;
use bindings::p3::handler::Guest;
use bindings::p3::http::types::{ErrorCode, Method, Request, Response};
use bindings::qr::encode::encoder as qr;
use bindings::records::store::store as records;
use bindings::wasi::config::store as config;
use logic::{
    advance_order, apply_claim, apply_redeem, state_timing_stats, ClaimError, CoffeeOrder,
    DomainEvent, OrderStatus, RedeemError, RewardVoucher, StampCard, StampToken, ANALYTICS_GROUP,
    ANALYTICS_PROJECT, DEFAULT_STAMPS_REQUIRED, DEFAULT_TOKEN_TTL_SECS, EVENT_TOPIC,
};

const APP_HTML: &str = include_str!("app.html");
const MAX_BODY_BYTES: usize = 1024 * 1024;

guestio::guest_p3_read_body!(MAX_BODY_BYTES);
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
        let (route, query) = match path.split_once('?') {
            Some((r, q)) => (r.to_string(), q.to_string()),
            None => (path, String::new()),
        };
        let seg: Vec<&str> = route.trim_matches('/').split('/').collect();

        match (&method, seg.as_slice()) {
            (Method::Get, [""]) | (Method::Get, ["index.html"]) => {
                respond(200, "text/html; charset=utf-8", APP_HTML)
            }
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
            (Method::Get, ["api", "stats"]) => get_stats(),
            (Method::Get, ["api", "cards"]) => list_cards(),
            (Method::Post, ["api", "cards"]) => create_or_get_card(request).await,
            (Method::Get, ["api", "cards", id]) => get_card_detail(id),
            (Method::Post, ["api", "cards", id, "claim"]) => claim_stamp(request, id).await,
            (Method::Post, ["api", "barista", "stamp-qr"]) => issue_stamp_qr(request).await,
            (Method::Post, ["api", "barista", "redeem"]) => redeem_voucher(request).await,
            (Method::Get, ["api", "vouchers", code, "qr.svg"]) => voucher_qr_svg(code),
            (Method::Get, ["api", "orders"]) => list_orders(&query),
            (Method::Post, ["api", "orders"]) => place_order(request).await,
            (Method::Post, ["api", "orders", id, "advance"]) => advance_order_ep(request, id).await,
            (Method::Get, ["api", "orders", id, "qr.svg"]) => order_qr_svg(id),
            (Method::Get, ["api", "analytics"]) => get_analytics(),
            (Method::Get, ["api", "events"]) => get_events(),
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

fn query_param<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        if k == key && !v.is_empty() {
            Some(v)
        } else {
            None
        }
    })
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

fn all_tokens() -> Vec<StampToken> {
    records::list_records("tokens", 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| serde_json::from_str::<StampToken>(&e.data).ok())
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

#[derive(Deserialize)]
struct CreateCardReq {
    name: String,
    email: String,
}

async fn create_or_get_card(request: Request) -> Result<Response, ErrorCode> {
    let req: CreateCardReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let name = req.name.trim();
    let email = req.email.trim().to_lowercase();
    if name.is_empty() || email.is_empty() {
        return json_err(400, "name and email are required");
    }
    if let Some(existing) = all_cards().into_iter().find(|c| c.email == email) {
        return json_ok(200, serde_json::json!({ "card": existing, "created": false }));
    }
    let id = ids::ulid();
    let card = StampCard {
        id: id.clone(),
        customer_name: name.to_string(),
        email: email.clone(),
        stamps: 0,
        total_stamps_earned: 0,
        free_coffees_earned: 0,
        free_coffees_redeemed: 0,
        created_at: now_secs(),
    };
    let data = serde_json::to_string(&card).unwrap_or_default();
    if let Err(e) = records::create("cards", &data, &["id".to_string(), "email".to_string()]) {
        return json_err(500, &format!("store error: {e:?}"));
    }
    emit_event(
        "card.opened",
        &card.id,
        format!("{} opened a loyalty stamp card", card.customer_name),
        vec![("customer", card.customer_name.clone()), ("email", email)],
    );
    json_ok(201, serde_json::json!({ "card": card, "created": true }))
}

fn list_cards() -> Result<Response, ErrorCode> {
    let mut cards = all_cards();
    cards.sort_by_key(|a| std::cmp::Reverse(a.total_stamps_earned));
    json_ok(
        200,
        serde_json::json!({
            "cards": cards,
            "stampsRequired": stamps_required(),
        }),
    )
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

fn get_card_detail(card_id: &str) -> Result<Response, ErrorCode> {
    let Some((_, _, card)) = find_card_record(card_id) else {
        return json_err(404, "card_not_found");
    };
    let mut vouchers: Vec<RewardVoucher> =
        all_vouchers().into_iter().filter(|v| v.card_id == card_id).collect();
    vouchers.sort_by_key(|a| std::cmp::Reverse(a.issued_at));
    let mut history: Vec<StampToken> =
        all_tokens().into_iter().filter(|t| t.claimed_by.as_deref() == Some(card_id)).collect();
    history.sort_by_key(|a| std::cmp::Reverse(a.claimed_at));
    let mut orders: Vec<CoffeeOrder> =
        all_orders().into_iter().filter(|o| o.card_id.as_deref() == Some(card_id)).collect();
    orders.sort_by_key(|a| std::cmp::Reverse(a.placed_at));

    let goal = stamps_required();
    let remaining = goal.saturating_sub(card.stamps);
    json_ok(
        200,
        serde_json::json!({
            "card": card,
            "stampsRequired": goal,
            "stampsRemaining": remaining,
            "vouchers": vouchers,
            "history": history,
            "orders": orders,
        }),
    )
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

    let mut new_vouchers = Vec::new();
    for _ in 0..outcome.vouchers_earned {
        let vid = ids::ulid();
        let vcode = format!("FREE-{}", &vid[vid.len().saturating_sub(8)..]);
        let voucher = RewardVoucher {
            id: vid,
            code: vcode.clone(),
            card_id: card.id.clone(),
            customer_name: card.customer_name.clone(),
            issued_at: now,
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
            format!("{} unlocked Free Coffee voucher {}", card.customer_name, vcode),
            vec![("code", vcode), ("customer", card.customer_name.clone())],
        );
        new_vouchers.push(voucher);
    }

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

fn voucher_qr_svg(code: &str) -> Result<Response, ErrorCode> {
    let payload = format!("coffee-stamp://redeem/{code}");
    match qr::svg(&payload, qr::Ecc::Medium, 2) {
        Ok(svg) => respond(200, "image/svg+xml; charset=utf-8", svg),
        Err(e) => json_err(500, &format!("qr error: {e:?}")),
    }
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlaceOrderReq {
    drink: String,
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    stamps: Option<u32>,
    #[serde(default)]
    card_id: Option<String>,
    #[serde(default)]
    customer_name: Option<String>,
    #[serde(default)]
    is_free_reward: bool,
}

async fn place_order(request: Request) -> Result<Response, ErrorCode> {
    let req: PlaceOrderReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let drink = req.drink.trim().to_string();
    if drink.is_empty() {
        return json_err(400, "drink is required");
    }
    let size = req.size.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Regular".to_string());
    let notes = req.notes.unwrap_or_default().trim().to_string();
    let stamps = if req.is_free_reward { 0 } else { req.stamps.unwrap_or(1).clamp(1, 5) };
    let customer_name = match (&req.customer_name, &req.card_id) {
        (Some(n), _) if !n.trim().is_empty() => n.trim().to_string(),
        (_, Some(cid)) => find_card_record(cid)
            .map(|(_, _, c)| c.customer_name)
            .unwrap_or_else(|| "Walk-in Guest".to_string()),
        _ => "Walk-in Guest".to_string(),
    };

    let existing = all_orders();
    let order_number = existing.iter().map(|o| o.order_number).max().unwrap_or(100) + 1;
    let id = ids::ulid();
    let order = CoffeeOrder {
        id: id.clone(),
        order_number,
        drink: drink.clone(),
        size: size.clone(),
        notes,
        stamps,
        card_id: req.card_id.clone(),
        customer_name: customer_name.clone(),
        is_free_reward: req.is_free_reward,
        status: OrderStatus::Queued,
        barista: None,
        stamp_code: None,
        claim_url: None,
        placed_at: now_secs(),
        brewing_at: None,
        ready_at: None,
        picked_up_at: None,
    };
    if let Err(e) = records::create(
        "orders",
        &serde_json::to_string(&order).unwrap_or_default(),
        &["status".to_string()],
    ) {
        return json_err(500, &format!("store error: {e:?}"));
    }

    let distinct = req.card_id.unwrap_or_else(|| customer_name.clone());
    emit_event(
        "order.placed",
        &distinct,
        format!("Order #{} queued: {} ({}) for {}", order_number, drink, size, customer_name),
        vec![
            ("order_number", order_number.to_string()),
            ("drink", drink),
            ("size", size),
            ("stamps", stamps.to_string()),
            ("customer", customer_name),
        ],
    );

    json_ok(201, serde_json::json!({ "order": order }))
}

fn list_orders(query: &str) -> Result<Response, ErrorCode> {
    let card_filter = query_param(query, "cardId");
    let mut orders = all_orders();
    if let Some(cid) = card_filter {
        orders.retain(|o| o.card_id.as_deref() == Some(cid));
    }
    orders.sort_by_key(|o| o.order_number);

    let queued = orders.iter().filter(|o| o.status == OrderStatus::Queued).count();
    let brewing = orders.iter().filter(|o| o.status == OrderStatus::Brewing).count();
    let ready = orders.iter().filter(|o| o.status == OrderStatus::Ready).count();
    let picked_up = orders.iter().filter(|o| o.status == OrderStatus::PickedUp).count();
    let timings = state_timing_stats(&orders);

    json_ok(
        200,
        serde_json::json!({
            "orders": orders,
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
    #[serde(default)]
    barista: Option<String>,
    #[serde(default)]
    origin: Option<String>,
}

async fn advance_order_ep(request: Request, order_id: &str) -> Result<Response, ErrorCode> {
    let req: AdvanceOrderReq = parse_json(request).await.unwrap_or_default();
    let Some((rec_id, rev, mut order)) = find_order_record(order_id) else {
        return json_err(404, "order_not_found");
    };
    let barista =
        req.barista.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Barista Marco".to_string());
    let next = match advance_order(&mut order, req.status, &barista, now_secs()) {
        Ok(s) => s,
        Err(e) => return json_err(409, &format!("{e:?}")),
    };

    // When a paid order becomes Ready, automatically mint its pickup Stamp QR.
    let mut minted_qr_svg: Option<String> = None;
    if next == OrderStatus::Ready && !order.is_free_reward && order.stamps > 0 {
        if let Ok((tok, url, svg)) = mint_stamp_token(
            order.drink.clone(),
            order.stamps,
            barista.clone(),
            req.origin.as_deref(),
        ) {
            order.stamp_code = Some(tok.code);
            order.claim_url = Some(url);
            minted_qr_svg = Some(svg);
        }
    }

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
        OrderStatus::Ready => match &order.stamp_code {
            Some(code) => format!(
                "Order #{} ({}) ready for {} — pickup QR {}",
                order.order_number, order.drink, order.customer_name, code
            ),
            None => format!(
                "Order #{} ({}) ready for {}",
                order.order_number, order.drink, order.customer_name
            ),
        },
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

    json_ok(
        200,
        serde_json::json!({
            "order": order,
            "qrSvg": minted_qr_svg,
        }),
    )
}

fn order_qr_svg(order_id: &str) -> Result<Response, ErrorCode> {
    let Some((_, _, order)) = find_order_record(order_id) else {
        return json_err(404, "order_not_found");
    };
    let payload = order
        .claim_url
        .or_else(|| order.stamp_code.map(|c| format!("coffee-stamp://claim/{c}")))
        .unwrap_or_else(|| format!("coffee-stamp://order/{}", order.order_number));
    match qr::svg(&payload, qr::Ecc::Medium, 2) {
        Ok(svg) => respond(200, "image/svg+xml; charset=utf-8", svg),
        Err(e) => json_err(500, &format!("qr error: {e:?}")),
    }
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

    let top_drinks: Vec<serde_json::Value> =
        analytics_q::breakdown(&filter("order.placed"), "drink", 8)
            .unwrap_or_default()
            .into_iter()
            .map(|(drink, count)| serde_json::json!({ "drink": drink, "count": count }))
            .collect();

    let stamped_drinks: Vec<serde_json::Value> =
        analytics_q::breakdown(&filter("stamp.claimed"), "drink", 8)
            .unwrap_or_default()
            .into_iter()
            .map(|(drink, count)| serde_json::json!({ "drink": drink, "count": count }))
            .collect();

    let total_orders = analytics_q::count(&filter("order.placed")).unwrap_or(0);
    let unique_orderers = analytics_q::unique_users(&filter("order.placed")).unwrap_or(0);
    let total_claims = analytics_q::count(&filter("stamp.claimed")).unwrap_or(0);
    let total_redeemed = analytics_q::count(&filter("voucher.redeemed")).unwrap_or(0);

    let orders = all_orders();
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
