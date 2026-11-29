//! The shop around the queue: accounts and roles, the kiosk QR sign-in, the menu, promos with
//! their inbox and email, the member's own endpoints, and the barista's confirm/reject handshake.

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::*;
use crate::logic::{
    charge_cents, credit_stamps, decide_claim, discount_cents, pairing_status, promo_state,
    promo_usable, quote, request_claim, top_role, InboxMessage, Pairing, Promo, DRINKS, MODS,
    PAIR_TTL_SECS, SIZES,
};

pub const TENANT: &str = "coffee";
const USERS: &str = "users";
const PROMOS: &str = "promos";
const INBOX: &str = "inbox";
const PAIRINGS: &str = "pairings";

type Reply = Result<Response, ErrorCode>;

#[derive(Debug, Clone, serde::Serialize, Deserialize)]
struct User {
    subject: String,
    name: String,
    email: String,
    role: String,
}

pub struct Who {
    pub principal: Principal,
    pub role: &'static str,
}

fn auth_err(e: AuthError) -> Reply {
    match e {
        AuthError::InvalidToken(_) | AuthError::Expired | AuthError::InvalidCredentials => {
            json_err(401, "invalid_credentials")
        }
        AuthError::InsufficientScope(_) => json_err(403, "forbidden"),
        AuthError::AlreadyExists => json_err(409, "already_registered"),
        AuthError::RateLimited(_) => json_err(429, "too_many_attempts"),
        AuthError::Malformed(m) => json_err(400, &m),
        other => json_err(500, &format!("auth: {other:?}")),
    }
}

/// The signed-in caller, or the 401 to send back.
pub fn who(request: &Request) -> Result<Who, Reply> {
    let Some(token) = bearer(request) else {
        return Err(json_err(401, "sign_in_required"));
    };
    match authorizer::introspect(&token) {
        Ok(principal) => {
            let role = top_role(&principal.roles);
            Ok(Who { principal, role })
        }
        Err(_) => Err(json_err(401, "session_expired")),
    }
}

pub fn staff(request: &Request) -> Result<Who, Reply> {
    let w = who(request)?;
    if w.role == "customer" {
        return Err(json_err(403, "staff_only"));
    }
    Ok(w)
}

pub fn owner(request: &Request) -> Result<Who, Reply> {
    let w = who(request)?;
    if w.role != "owner" {
        return Err(json_err(403, "owner_only"));
    }
    Ok(w)
}

fn find_one<T: DeserializeOwned>(
    collection: &str,
    field: &str,
    value: &str,
) -> Option<(String, u64, T)> {
    let entries = records::find_by(collection, field, &json!(value).to_string()).ok()?;
    entries
        .into_iter()
        .find_map(|e| Some((e.id, e.revision, serde_json::from_str::<T>(&e.data).ok()?)))
}

fn list_all<T: DeserializeOwned>(collection: &str) -> Vec<(String, u64, T)> {
    records::list_records(collection, 0, "")
        .map(|p| {
            p.entries
                .into_iter()
                .filter_map(|e| Some((e.id, e.revision, serde_json::from_str::<T>(&e.data).ok()?)))
                .collect()
        })
        .unwrap_or_default()
}

fn user_of(subject: &str) -> Option<User> {
    find_one::<User>(USERS, "subject", subject).map(|(_, _, u)| u)
}

pub fn display_name(subject: &str) -> Option<String> {
    user_of(subject).map(|u| u.name)
}

fn card_of(subject: &str) -> Option<(String, u64, StampCard)> {
    find_one::<StampCard>("cards", "subject", subject)
}

/// The caller's own card, or the response to send back.
fn my_card(w: &Who) -> Result<(String, u64, StampCard), Reply> {
    card_of(&w.principal.subject).ok_or_else(|| json_err(404, "no_loyalty_card"))
}

fn open_card(name: &str, email: &str, subject: &str) -> Result<StampCard, Reply> {
    let card = StampCard {
        id: ids::ulid(),
        customer_name: name.to_string(),
        email: email.to_string(),
        stamps: 0,
        total_stamps_earned: 0,
        free_coffees_earned: 0,
        free_coffees_redeemed: 0,
        created_at: now_secs(),
        subject: Some(subject.to_string()),
    };
    let data = serde_json::to_string(&card).unwrap_or_default();
    records::create("cards", &data, &["id".into(), "email".into(), "subject".into()])
        .map_err(|e| json_err(500, &format!("store error: {e:?}")))?;
    emit_event(
        "card.opened",
        &card.id,
        format!("{} opened a loyalty stamp card", card.customer_name),
        vec![("customer", card.customer_name.clone()), ("email", email.to_string())],
    );
    Ok(card)
}

#[derive(Deserialize)]
struct Signup {
    name: String,
    email: String,
    password: String,
}

fn create_account(s: &Signup, role: &str) -> Result<Principal, Reply> {
    let name = s.name.trim();
    let email = s.email.trim().to_lowercase();
    if name.is_empty() || !email.contains('@') {
        return Err(json_err(400, "a name and a valid email are required"));
    }
    if s.password.len() < 8 {
        return Err(json_err(400, "the password needs at least 8 characters"));
    }
    let p = accounts::register(&email, &s.password, TENANT).map_err(auth_err)?;
    rbac::assign_role(&p.tenant, &p.subject, role).map_err(auth_err)?;
    let user =
        User { subject: p.subject.clone(), name: name.to_string(), email, role: role.to_string() };
    records::create(
        USERS,
        &serde_json::to_string(&user).unwrap_or_default(),
        &["subject".into(), "email".into()],
    )
    .map_err(|e| json_err(500, &format!("store error: {e:?}")))?;
    Ok(p)
}

pub async fn register(request: Request) -> Reply {
    let s: Signup = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let p = match create_account(&s, "customer") {
        Ok(p) => p,
        Err(r) => return r,
    };
    match open_card(s.name.trim(), &s.email.trim().to_lowercase(), &p.subject) {
        Ok(card) => json_ok(201, json!({ "subject": p.subject, "card": card })),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct Credentials {
    email: String,
    password: String,
}

pub async fn login(request: Request) -> Reply {
    let c: Credentials = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let tp = match accounts::login(c.email.trim(), &c.password, TENANT) {
        Ok(tp) => tp,
        Err(e) => return auth_err(e),
    };
    let (role, name) = match authorizer::introspect(&tp.access_token) {
        Ok(p) => (top_role(&p.roles), user_of(&p.subject).map(|u| u.name).unwrap_or_default()),
        Err(_) => ("customer", String::new()),
    };
    json_ok(
        200,
        json!({
            "access_token": tp.access_token, "refresh_token": tp.refresh_token,
            "expires_in": tp.expires_in, "session_id": tp.session_id,
            "role": role, "name": name,
        }),
    )
}

pub fn logout(request: &Request) -> Reply {
    let Some(token) = bearer(request) else {
        return json_err(401, "sign_in_required");
    };
    match session::revoke(&token) {
        Ok(()) => json_ok(200, json!({ "ok": true })),
        Err(e) => auth_err(e),
    }
}

pub fn me(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let user = user_of(&w.principal.subject);
    json_ok(
        200,
        json!({
            "subject": w.principal.subject,
            "roles": w.principal.roles,
            "role": w.role,
            "name": user.as_ref().map(|u| u.name.clone()).unwrap_or_default(),
            "email": user.map(|u| u.email).unwrap_or_default(),
            "card": card_of(&w.principal.subject).map(|(_, _, c)| c),
        }),
    )
}

fn owner_exists() -> bool {
    list_all::<User>(USERS).iter().any(|(_, _, u)| u.role == "owner")
}

/// First-run setup: the shop's first owner. Refused once one exists, so it cannot be used to
/// take over a running shop.
pub async fn bootstrap(request: Request) -> Reply {
    let s: Signup = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    if owner_exists() {
        return json_err(409, "already_set_up");
    }
    match create_account(&s, "owner") {
        Ok(p) => json_ok(201, json!({ "subject": p.subject, "role": "owner" })),
        Err(r) => r,
    }
}

#[derive(Deserialize)]
struct NewStaff {
    name: String,
    email: String,
    password: String,
    role: String,
}

pub async fn add_staff(request: Request) -> Reply {
    if let Err(r) = owner(&request) {
        return r;
    }
    let s: NewStaff = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    if s.role != "barista" && s.role != "owner" {
        return json_err(400, "role must be barista or owner");
    }
    let signup = Signup { name: s.name, email: s.email, password: s.password };
    match create_account(&signup, &s.role) {
        Ok(p) => json_ok(201, json!({ "subject": p.subject, "role": s.role })),
        Err(r) => r,
    }
}

pub fn list_staff(request: &Request) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let staff: Vec<Value> = list_all::<User>(USERS)
        .into_iter()
        .filter(|(_, _, u)| u.role != "customer")
        .map(|(_, _, u)| json!({ "subject": u.subject, "name": u.name, "email": u.email, "role": u.role }))
        .collect();
    json_ok(200, json!({ "staff": staff }))
}

// --- kiosk QR sign-in -----------------------------------------------------------------------

/// The request's own host; the component cannot see the port it is served on.
fn host_origin(request: &Request) -> String {
    let host = request
        .get_headers()
        .get("host")
        .into_iter()
        .find_map(|v| String::from_utf8(v).ok())
        .unwrap_or_else(|| "localhost".to_string());
    format!("http://{host}")
}

/// Where a phone should open the pairing page: `public-url` if the shop sets one (behind a proxy),
/// else where the kiosk says it was loaded from, else the request's host.
fn public_origin(host_fallback: String, kiosk_says: Option<&str>) -> String {
    if let Some(u) = config::get("public-url").ok().flatten().filter(|u| !u.trim().is_empty()) {
        return u.trim_end_matches('/').to_string();
    }
    match kiosk_says.filter(|o| o.starts_with("http://") || o.starts_with("https://")) {
        Some(o) => o.trim_end_matches('/').to_string(),
        None => host_fallback,
    }
}

#[derive(Deserialize, Default)]
struct PairStart {
    #[serde(default)]
    origin: Option<String>,
}

pub async fn pair_start(request: Request) -> Reply {
    let host = host_origin(&request);
    let said: PairStart = parse_json(request).await.unwrap_or_default();
    let now = now_secs();
    let pairing = Pairing {
        id: ids::ulid(),
        created_at: now,
        expires_at: now + PAIR_TTL_SECS,
        status: "pending".into(),
        subject: None,
        name: None,
    };
    if let Err(e) = records::create(
        PAIRINGS,
        &serde_json::to_string(&pairing).unwrap_or_default(),
        &["id".into()],
    ) {
        return json_err(500, &format!("store error: {e:?}"));
    }
    let phone_url = format!("{}/m/{}", public_origin(host, said.origin.as_deref()), pairing.id);
    let qr_svg = qr::svg(&phone_url, qr::Ecc::Medium, 2).unwrap_or_default();
    json_ok(
        201,
        json!({
            "id": pairing.id, "expiresAt": pairing.expires_at, "ttlSecs": PAIR_TTL_SECS,
            "phoneUrl": phone_url, "qrSvg": qr_svg,
        }),
    )
}

/// The kiosk polls this. The one poll that sees `approved` takes the session; the update is
/// revision-checked, so two kiosks (or a replay) cannot both get it.
pub fn pair_poll(id: &str) -> Reply {
    let Some((rec, rev, mut p)) = find_one::<Pairing>(PAIRINGS, "id", id) else {
        return json_err(404, "unknown_code");
    };
    let status = pairing_status(&p, now_secs()).to_string();
    if status != "approved" {
        return json_ok(200, json!({ "status": status }));
    }
    let Some(subject) = p.subject.clone() else {
        return json_err(500, "approved_without_account");
    };
    p.status = "consumed".into();
    if records::update(PAIRINGS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev).is_err()
    {
        return json_ok(200, json!({ "status": "consumed" }));
    }
    let roles = rbac::roles_for(TENANT, &subject).unwrap_or_default();
    let principal = Principal {
        subject,
        tenant: TENANT.to_string(),
        roles,
        scopes: vec![],
        expires_at: (now_secs() + 3600) as u64,
    };
    match session::issue(&principal) {
        Ok(tp) => json_ok(
            200,
            json!({
                "status": "approved", "name": p.name,
                "access_token": tp.access_token, "refresh_token": tp.refresh_token,
            }),
        ),
        Err(e) => auth_err(e),
    }
}

#[derive(Deserialize)]
struct Approve {
    approve: bool,
}

/// "It was me" from the customer's own phone. Only a customer account can sign a kiosk in.
pub async fn pair_approve(request: Request, id: &str) -> Reply {
    let w = match who(&request) {
        Ok(w) if w.role == "customer" => w,
        Ok(_) => return json_err(403, "customers_only"),
        Err(r) => return r,
    };
    let a: Approve = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let Some((rec, rev, mut p)) = find_one::<Pairing>(PAIRINGS, "id", id) else {
        return json_err(404, "unknown_code");
    };
    if pairing_status(&p, now_secs()) != "pending" {
        return json_err(410, "code_expired");
    }
    p.status = if a.approve { "approved" } else { "denied" }.into();
    p.subject = Some(w.principal.subject.clone());
    p.name = user_of(&w.principal.subject).map(|u| u.name);
    if records::update(PAIRINGS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev).is_err()
    {
        return json_err(409, "code_already_used");
    }
    json_ok(200, json!({ "ok": true }))
}

// --- menu -----------------------------------------------------------------------------------

pub fn menu() -> Reply {
    let pairs = |t: &[(&str, u32)], key: &str| -> Vec<Value> {
        t.iter().map(|(n, c)| json!({ "name": n, key: c })).collect()
    };
    json_ok(
        200,
        json!({
            "drinks": pairs(DRINKS, "priceCents"),
            "sizes": pairs(SIZES, "extraCents"),
            "mods": pairs(MODS, "extraCents"),
        }),
    )
}

// --- ordering -------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OrderReq {
    drink: String,
    #[serde(default)]
    size: Option<String>,
    #[serde(default)]
    mods: Vec<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    promo_id: Option<String>,
    #[serde(default)]
    is_free_reward: bool,
}

fn find_promo(id: &str) -> Option<(String, u64, Promo)> {
    find_one::<Promo>(PROMOS, "id", id)
}

/// Anyone can order. A signed-in customer *requests* the claim on the order; staff placing one
/// is a walk-in. Nothing here credits a stamp or uses up a promo: that is the handshake.
pub async fn place_order(request: Request) -> Reply {
    let caller = who(&request).ok();
    let req: OrderReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let size =
        req.size.clone().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "Regular".into());
    let price = match quote(req.drink.trim(), &size, &req.mods) {
        Ok(p) => p,
        Err(m) => return json_err(400, &m),
    };
    let staff_placed = caller.as_ref().is_some_and(|w| w.role != "customer");
    let member = caller
        .as_ref()
        .filter(|w| w.role == "customer")
        .and_then(|w| card_of(&w.principal.subject).map(|(_, _, c)| c));

    let mut discount = 0;
    let mut promo_id = None;
    if let Some(pid) = req.promo_id.as_deref().filter(|p| !p.is_empty()) {
        let Some(card) = member.as_ref() else {
            return json_err(403, "sign_in_to_use_offers");
        };
        match find_promo(pid) {
            Some((_, _, p)) if promo_usable(&p, now_secs(), &card.id) => {
                discount = discount_cents(price, p.percent_off);
                promo_id = Some(p.id);
            }
            _ => return json_err(409, "offer_not_available"),
        }
    }
    let is_free_reward = staff_placed && req.is_free_reward;
    let guest = req.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let customer_name = match (&member, guest) {
        (Some(c), _) => c.customer_name.clone(),
        (None, Some(n)) => n.to_string(),
        (None, None) => "Guest".to_string(),
    };

    let order_number = all_orders().iter().map(|o| o.order_number).max().unwrap_or(100) + 1;
    let order = CoffeeOrder {
        id: ids::ulid(),
        order_number,
        drink: req.drink.trim().to_string(),
        size: size.clone(),
        notes: String::new(),
        stamps: if is_free_reward { 0 } else { 1 },
        card_id: member.as_ref().map(|c| c.id.clone()),
        customer_name: customer_name.clone(),
        is_free_reward,
        status: OrderStatus::Queued,
        barista: None,
        stamp_code: None,
        claim_url: None,
        placed_at: now_secs(),
        brewing_at: None,
        ready_at: None,
        picked_up_at: None,
        mods: req.mods.clone(),
        price_cents: price,
        discount_cents: discount,
        promo_id,
        claim_status: if member.is_some() { "requested" } else { "none" }.into(),
        claimant_name: member.as_ref().map(|c| c.customer_name.clone()),
    };
    if let Err(e) = records::create(
        "orders",
        &serde_json::to_string(&order).unwrap_or_default(),
        &["status".into(), "orderNumber".into()],
    ) {
        return json_err(500, &format!("store error: {e:?}"));
    }
    let distinct = order.card_id.clone().unwrap_or_else(|| customer_name.clone());
    emit_event(
        "order.placed",
        &distinct,
        format!("Order #{} queued: {} ({}) for {}", order_number, order.drink, size, customer_name),
        vec![
            ("order_number", order_number.to_string()),
            ("drink", order.drink.clone()),
            ("size", size),
            ("customer", customer_name),
            ("member", member.is_some().to_string()),
            ("price_cents", price.to_string()),
        ],
    );
    json_ok(201, json!({ "order": order_view(&order) }))
}

/// An order as the screens see it: the stored fields plus what to charge.
pub fn order_view(o: &CoffeeOrder) -> Value {
    let mut v = serde_json::to_value(o).unwrap_or(Value::Null);
    v["chargeCents"] = json!(charge_cents(o));
    v
}

/// Public and minimal: the kiosk shows a guest where their drink is.
pub fn order_status(id: &str) -> Reply {
    let Some((_, _, o)) = find_order_record(id) else {
        return json_err(404, "order_not_found");
    };
    json_ok(
        200,
        json!({
            "orderNumber": o.order_number, "drink": o.drink, "status": o.status.as_str(),
            "claimStatus": o.claim_status,
        }),
    )
}

// --- the handshake --------------------------------------------------------------------------

/// A signed-in customer asks for the stamps and discount on an order they ordered as a guest.
pub fn claim_order(request: &Request, order_number: &str) -> Reply {
    let w = match who(request) {
        Ok(w) if w.role == "customer" => w,
        Ok(_) => return json_err(403, "customers_only"),
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let Ok(n) = order_number.parse::<u32>() else {
        return json_err(400, "bad_order_number");
    };
    let found = list_all::<CoffeeOrder>("orders").into_iter().find(|(_, _, o)| o.order_number == n);
    let Some((rec, rev, mut order)) = found else {
        return json_err(404, "order_not_found");
    };
    if let Err(code) = request_claim(&mut order, &card.id, &card.customer_name) {
        return json_err(409, code);
    }
    if records::update("orders", &rec, &serde_json::to_string(&order).unwrap_or_default(), rev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }
    emit_event(
        "claim.requested",
        &card.id,
        format!("{} asked to collect stamps for order #{}", card.customer_name, order.order_number),
        vec![
            ("order_number", order.order_number.to_string()),
            ("customer", card.customer_name.clone()),
        ],
    );
    json_ok(200, json!({ "order": order_view(&order) }))
}

#[derive(Deserialize)]
struct Decision {
    confirm: bool,
}

/// The barista's half of the handshake: it is them (stamps credited, promo used up) or it is
/// not (full price, no stamps, the promo stays usable).
pub async fn confirm_order(request: Request, id: &str) -> Reply {
    let w = match staff(&request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let d: Decision = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let Some((rec, rev, mut order)) = find_order_record(id) else {
        return json_err(404, "order_not_found");
    };
    if let Err(code) = decide_claim(&mut order, d.confirm) {
        return json_err(409, code);
    }
    let barista = user_of(&w.principal.subject).map(|u| u.name).unwrap_or_else(|| "Barista".into());
    let mut card_out = None;
    let mut vouchers = Vec::new();

    if d.confirm {
        let Some((crec, crev, mut card)) = order.card_id.as_deref().and_then(find_card_record)
        else {
            return json_err(404, "card_not_found");
        };
        // The discount shown at checkout stands only if the promo is still this member's to use.
        if let Some(pid) = order.promo_id.clone() {
            match find_promo(&pid) {
                Some((prec, prev, mut p)) if promo_usable(&p, now_secs(), &card.id) => {
                    p.used_by.push(card.id.clone());
                    let _ = records::update(
                        PROMOS,
                        &prec,
                        &serde_json::to_string(&p).unwrap_or_default(),
                        prev,
                    );
                    emit_event(
                        "promo.used",
                        &card.id,
                        format!(
                            "{} used “{}” on order #{}",
                            card.customer_name, p.title, order.order_number
                        ),
                        vec![("promo", p.title), ("saved_cents", order.discount_cents.to_string())],
                    );
                }
                _ => order.discount_cents = 0,
            }
        }
        let goal = stamps_required();
        let earned = credit_stamps(&mut card, order.stamps, goal);
        vouchers = issue_vouchers(&card, earned);
        if records::update("cards", &crec, &serde_json::to_string(&card).unwrap_or_default(), crev)
            .is_err()
        {
            return json_err(409, "card_concurrent_update");
        }
        emit_event(
            "stamp.claimed",
            &card.id,
            format!(
                "{} collected +{} stamp for {} ({}/{})",
                card.customer_name, order.stamps, order.drink, card.stamps, goal
            ),
            vec![
                ("drink", order.drink.clone()),
                ("stamps", order.stamps.to_string()),
                ("customer", card.customer_name.clone()),
            ],
        );
        card_out = Some(card);
    }
    if records::update("orders", &rec, &serde_json::to_string(&order).unwrap_or_default(), rev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }
    emit_event(
        if d.confirm { "claim.confirmed" } else { "claim.rejected" },
        order.card_id.as_deref().unwrap_or(&order.customer_name),
        format!(
            "{} {} order #{} for {}",
            barista,
            if d.confirm { "confirmed" } else { "rejected the claim on" },
            order.order_number,
            order.claimant_name.clone().unwrap_or_default()
        ),
        vec![("order_number", order.order_number.to_string()), ("barista", barista)],
    );
    json_ok(
        200,
        json!({ "order": order_view(&order), "card": card_out, "vouchersEarned": vouchers }),
    )
}

// --- the member's own endpoints ---------------------------------------------------------------

pub fn my_orders(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut orders: Vec<CoffeeOrder> = all_orders()
        .into_iter()
        .filter(|o| o.card_id.as_deref() == Some(card.id.as_str()))
        .collect();
    orders.sort_by_key(|o| std::cmp::Reverse(o.placed_at));
    orders.truncate(20);
    json_ok(200, json!({ "orders": orders.iter().map(order_view).collect::<Vec<_>>() }))
}

pub fn my_card_detail(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let goal = stamps_required();
    let vouchers: Vec<RewardVoucher> =
        all_vouchers().into_iter().filter(|v| v.card_id == card.id).collect();
    json_ok(
        200,
        json!({
            "card": card, "stampsRequired": goal,
            "stampsRemaining": goal.saturating_sub(card.stamps), "vouchers": vouchers,
        }),
    )
}

pub async fn my_claim(request: Request) -> Reply {
    let w = match who(&request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    claim_stamp(request, &card.id).await
}

fn offer_json(p: &Promo) -> Value {
    json!({ "id": p.id, "title": p.title, "percentOff": p.percent_off, "expiresAt": p.expires_at })
}

pub fn my_offers(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let now = now_secs();
    let offers: Vec<Value> = list_all::<Promo>(PROMOS)
        .into_iter()
        .filter(|(_, _, p)| promo_usable(p, now, &card.id))
        .map(|(_, _, p)| offer_json(&p))
        .collect();
    json_ok(200, json!({ "offers": offers }))
}

pub fn my_inbox(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    let mut messages: Vec<InboxMessage> = list_all::<InboxMessage>(INBOX)
        .into_iter()
        .map(|(_, _, m)| m)
        .filter(|m| m.card_id == card.id)
        .collect();
    messages.sort_by_key(|m| std::cmp::Reverse(m.at));
    let unread = messages.iter().filter(|m| !m.read).count();
    json_ok(200, json!({ "messages": messages, "unread": unread }))
}

pub fn my_inbox_read(request: &Request) -> Reply {
    let w = match who(request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let (_, _, card) = match my_card(&w) {
        Ok(c) => c,
        Err(r) => return r,
    };
    for (rec, rev, mut m) in list_all::<InboxMessage>(INBOX) {
        if m.card_id == card.id && !m.read {
            m.read = true;
            let _ =
                records::update(INBOX, &rec, &serde_json::to_string(&m).unwrap_or_default(), rev);
        }
    }
    json_ok(200, json!({ "ok": true }))
}

// --- owner: customers and promos --------------------------------------------------------------

pub fn customers(request: &Request) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let orders = all_orders();
    let mut rows: Vec<Value> = all_cards()
        .into_iter()
        .filter(|c| c.subject.is_some())
        .map(|c| {
            let mine: Vec<&CoffeeOrder> = orders
                .iter()
                .filter(|o| {
                    o.card_id.as_deref() == Some(c.id.as_str()) && o.claim_status == "confirmed"
                })
                .collect();
            let spend: u32 = mine.iter().map(|o| charge_cents(o)).sum();
            json!({
                "name": c.customer_name, "email": c.email, "orders": mine.len(),
                "spendCents": spend, "stamps": c.stamps,
            })
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r["spendCents"].as_u64().unwrap_or(0)));
    json_ok(200, json!({ "customers": rows }))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NewPromo {
    title: String,
    percent_off: u32,
    valid_days: i64,
}

pub async fn create_promo(request: Request) -> Reply {
    if let Err(r) = owner(&request) {
        return r;
    }
    let n: NewPromo = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let title = n.title.trim();
    if title.is_empty() || title.len() > 80 {
        return json_err(400, "a title of up to 80 characters is required");
    }
    let now = now_secs();
    let promo = Promo {
        id: ids::ulid(),
        title: title.to_string(),
        percent_off: n.percent_off.clamp(1, 90),
        created_at: now,
        expires_at: now + n.valid_days.clamp(1, 90) * 86_400,
        sent_at: None,
        ended: false,
        recipients: 0,
        used_by: vec![],
    };
    match records::create(
        PROMOS,
        &serde_json::to_string(&promo).unwrap_or_default(),
        &["id".into()],
    ) {
        Ok(_) => json_ok(201, json!({ "promo": promo_view(&promo, now) })),
        Err(e) => json_err(500, &format!("store error: {e:?}")),
    }
}

fn promo_view(p: &Promo, now: i64) -> Value {
    let mut v = serde_json::to_value(p).unwrap_or(Value::Null);
    v["state"] = json!(promo_state(p, now));
    v["uses"] = json!(p.used_by.len());
    v
}

pub fn list_promos(request: &Request) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let now = now_secs();
    let mut promos: Vec<Promo> = list_all::<Promo>(PROMOS).into_iter().map(|(_, _, p)| p).collect();
    promos.sort_by_key(|p| std::cmp::Reverse(p.created_at));
    json_ok(200, json!({ "promos": promos.iter().map(|p| promo_view(p, now)).collect::<Vec<_>>() }))
}

/// Sends a draft to every member: an inbox message each, and an email where a gateway is set up.
pub fn send_promo(request: &Request, id: &str) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let Some((rec, rev, mut promo)) = find_promo(id) else {
        return json_err(404, "promo_not_found");
    };
    let now = now_secs();
    if matches!(promo_state(&promo, now), "ended" | "expired") {
        return json_err(409, "promo_not_running");
    }
    let members: Vec<StampCard> = all_cards().into_iter().filter(|c| c.subject.is_some()).collect();
    let (mut inboxed, mut emailed, mut email_failed) = (0, 0, 0);
    for card in &members {
        let body = format!(
            "{}% off your next coffee at {}. Order at the kiosk, choose “Use −{}%”, and the barista will confirm it's you at pickup.",
            promo.percent_off, shop_name(), promo.percent_off
        );
        let msg = InboxMessage {
            id: ids::ulid(),
            card_id: card.id.clone(),
            promo_id: Some(promo.id.clone()),
            title: promo.title.clone(),
            body: body.clone(),
            at: now,
            read: false,
        };
        if records::create(
            INBOX,
            &serde_json::to_string(&msg).unwrap_or_default(),
            &["cardId".into()],
        )
        .is_ok()
        {
            inboxed += 1;
        }
        let mail_msg = mail::Email {
            to: card.email.clone(),
            subject: format!("{} — {}% off", promo.title, promo.percent_off),
            body,
        };
        match mail::send(&mail_msg) {
            Ok(_) => emailed += 1,
            Err(_) => email_failed += 1,
        }
    }
    promo.sent_at = Some(now);
    promo.recipients = members.len() as u32;
    let _ = records::update(PROMOS, &rec, &serde_json::to_string(&promo).unwrap_or_default(), rev);
    emit_event(
        "promo.sent",
        "owner",
        format!("“{}” ({}% off) sent to {} members", promo.title, promo.percent_off, members.len()),
        vec![("promo", promo.title.clone()), ("recipients", members.len().to_string())],
    );
    json_ok(
        200,
        json!({ "recipients": members.len(), "inboxed": inboxed, "emailed": emailed, "emailFailed": email_failed }),
    )
}

pub fn end_promo(request: &Request, id: &str) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let Some((rec, rev, mut promo)) = find_promo(id) else {
        return json_err(404, "promo_not_found");
    };
    promo.ended = true;
    let _ = records::update(PROMOS, &rec, &serde_json::to_string(&promo).unwrap_or_default(), rev);
    json_ok(200, json!({ "promo": promo_view(&promo, now_secs()) }))
}
