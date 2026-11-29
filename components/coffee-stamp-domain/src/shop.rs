//! The shop around the queue: accounts and roles, the kiosk QR sign-in, the menu, promos with
//! their inbox and email, the member's own endpoints, and the barista's confirm/reject handshake.

use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::*;
use crate::logic::{
    advance_order, apply_redeem, charge_cents, credit_stamps, date_string, default_menu,
    discount_cents, free_coffee_cents, menu_state, orderable, pairing_status, price_items,
    promo_state, promo_usable, release_benefits, summary, top_role, trends, validate_menu,
    Audience, InboxMessage, ItemRequest, ItemsFilter, MenuItem, OrderError, Pairing, Promo,
    TrendFilter, BIND_TTL_SECS, MODS, SIGNIN_TTL_SECS, SIZES,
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
    list_collection(collection)
        .into_iter()
        .filter_map(|e| Some((e.id, e.revision, serde_json::from_str::<T>(&e.data).ok()?)))
        .collect()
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

// --- kiosk pairing --------------------------------------------------------------------------
//
// One mechanism, two kinds. A `signin` pairing lets a phone sign the kiosk in as the customer.
// An `order` pairing is the QR on a guest order's screen: the phone binds that order to the
// account (stamps only). Both are one-time and short-lived.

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

fn bind_ttl() -> i64 {
    config_num("bind-window-secs", BIND_TTL_SECS, |n| (10..=900).contains(n))
}

fn new_pairing(kind: &str, ttl: i64, order_id: Option<String>) -> Result<Pairing, Reply> {
    let now = now_secs();
    let pairing = Pairing {
        id: ids::ulid(),
        created_at: now,
        expires_at: now + ttl,
        status: "pending".into(),
        kind: kind.to_string(),
        order_id,
        subject: None,
        name: None,
    };
    records::create(PAIRINGS, &serde_json::to_string(&pairing).unwrap_or_default(), &["id".into()])
        .map_err(|e| json_err(500, &format!("store error: {e:?}")))?;
    Ok(pairing)
}

fn pairing_json(p: &Pairing, origin: &str) -> Value {
    let phone_url = format!("{origin}/m/{}", p.id);
    let qr_svg = qr::svg(&phone_url, qr::Ecc::Medium, 2).unwrap_or_default();
    json!({
        "id": p.id, "expiresAt": p.expires_at, "ttlSecs": p.expires_at - p.created_at,
        "phoneUrl": phone_url, "qrSvg": qr_svg,
    })
}

#[derive(Deserialize, Default)]
struct PairStart {
    #[serde(default)]
    origin: Option<String>,
}

pub async fn pair_start(request: Request) -> Reply {
    let host = host_origin(&request);
    let said: PairStart = parse_json(request).await.unwrap_or_default();
    let pairing = match new_pairing("signin", SIGNIN_TTL_SECS, None) {
        Ok(p) => p,
        Err(r) => return r,
    };
    json_ok(201, pairing_json(&pairing, &public_origin(host, said.origin.as_deref())))
}

/// The kiosk polls this; the phone page reads it too. A sign-in session is handed over exactly
/// once: the poll that sees `approved` takes it, and the update is revision-checked, so two
/// kiosks (or a replay) cannot both get it.
pub fn pair_poll(id: &str) -> Reply {
    let Some((rec, rev, mut p)) = find_one::<Pairing>(PAIRINGS, "id", id) else {
        return json_err(404, "unknown_code");
    };
    let status = pairing_status(&p, now_secs()).to_string();
    if p.kind == "order" {
        let order = p.order_id.as_deref().and_then(find_order_record).map(|(_, _, o)| o);
        return json_ok(
            200,
            json!({
                "status": status, "kind": "order", "name": p.name,
                "order": order.map(|o| json!({
                    "orderNumber": o.order_number, "summary": summary(&o.items),
                    "chargeCents": charge_cents(&o), "paid": o.purchase_approved_at.is_some(),
                })),
            }),
        );
    }
    if status != "approved" {
        return json_ok(200, json!({ "status": status, "kind": "signin" }));
    }
    let Some(subject) = p.subject.clone() else {
        return json_err(500, "approved_without_account");
    };
    p.status = "consumed".into();
    if records::update(PAIRINGS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev).is_err()
    {
        return json_ok(200, json!({ "status": "consumed", "kind": "signin" }));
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
                "status": "approved", "kind": "signin", "name": p.name,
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

/// "It was me" from the customer's own phone. Only a customer account can sign a kiosk in or bind
/// an order. Binding gives stamps only (the price never changes after the order) and works only
/// on a guest order that is not paid yet.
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
    let name = user_of(&w.principal.subject).map(|u| u.name);
    if p.kind == "order" && a.approve {
        let Some((orec, orev, mut order)) = p.order_id.as_deref().and_then(find_order_record)
        else {
            return json_err(404, "order_not_found");
        };
        if order.purchase_approved_at.is_some() {
            return json_err(409, "order_already_paid");
        }
        if order.card_id.is_some() {
            return json_err(409, "order_already_bound");
        }
        let (_, _, card) = match my_card(&w) {
            Ok(c) => c,
            Err(r) => return r,
        };
        order.card_id = Some(card.id.clone());
        order.customer_name = card.customer_name.clone();
        order.bound_to = Some(card.customer_name.clone());
        if records::update(
            "orders",
            &orec,
            &serde_json::to_string(&order).unwrap_or_default(),
            orev,
        )
        .is_err()
        {
            return json_err(409, "order_concurrent_update");
        }
        emit_event(
            "order.bound",
            &card.id,
            format!("Order #{} bound to {}", order.order_number, card.customer_name),
            vec![
                ("order_number", order.order_number.to_string()),
                ("customer", card.customer_name),
            ],
        );
    }
    p.status = if a.approve { "approved" } else { "denied" }.into();
    p.subject = Some(w.principal.subject.clone());
    p.name = name.clone();
    if records::update(PAIRINGS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev).is_err()
    {
        return json_err(409, "code_already_used");
    }
    json_ok(200, json!({ "ok": true, "kind": p.kind, "boundTo": name }))
}

/// "Not you?" on the kiosk: the order goes back to a guest (an offer and a free coffee need an
/// identified customer, so they are dropped and the charge is the full price) and gets a fresh
/// QR. The pairing id is the kiosk's capability: only the screen that placed the order has it.
pub fn pair_reset(id: &str) -> Reply {
    let Some((rec, rev, mut p)) = find_one::<Pairing>(PAIRINGS, "id", id) else {
        return json_err(404, "unknown_code");
    };
    if p.kind != "order" {
        return json_err(400, "not_an_order_code");
    }
    let Some((orec, orev, mut order)) = p.order_id.as_deref().and_then(find_order_record) else {
        return json_err(404, "order_not_found");
    };
    if order.purchase_approved_at.is_some() {
        return json_err(409, "order_already_paid");
    }
    if p.status == "closed" {
        return json_err(410, "screen_closed");
    }
    release_benefits(&mut order);
    let fresh = match new_pairing("order", bind_ttl(), Some(order.id.clone())) {
        Ok(f) => f,
        Err(r) => return r,
    };
    order.bind_id = Some(fresh.id.clone());
    if records::update("orders", &orec, &serde_json::to_string(&order).unwrap_or_default(), orev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }
    p.status = "closed".into();
    let _ = records::update(PAIRINGS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev);
    emit_event(
        "order.released",
        &order.customer_name,
        format!("Order #{} released to a guest", order.order_number),
        vec![("order_number", order.order_number.to_string())],
    );
    json_ok(
        200,
        json!({ "bind": pairing_json(&fresh, &public_origin(String::new(), None)), "order": order_view(&order) }),
    )
}

/// The kiosk's order screen closed: the binding is frozen. Only a pending code needs closing.
pub fn pair_close(id: &str) -> Reply {
    if let Some((rec, rev, mut p)) = find_one::<Pairing>(PAIRINGS, "id", id) {
        if p.status == "pending" {
            p.status = "closed".into();
            let _ = records::update(
                PAIRINGS,
                &rec,
                &serde_json::to_string(&p).unwrap_or_default(),
                rev,
            );
        }
    }
    json_ok(200, json!({ "ok": true }))
}

// --- menu -----------------------------------------------------------------------------------
//
// The owner's menu lives in records. A shop that never edited it starts with five coffees, seeded
// once on first use (a flag record stops them coming back after the owner deletes them).

const MENU: &str = "menu";

fn ensure_menu() {
    let seeded = records::find_by("meta", "kind", &json!("menu-seeded").to_string())
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    if seeded {
        return;
    }
    let _ =
        records::create("meta", &json!({ "kind": "menu-seeded" }).to_string(), &["kind".into()]);
    for item in default_menu(now_secs()) {
        let _ = records::create(
            MENU,
            &serde_json::to_string(&item).unwrap_or_default(),
            &["id".into(), "name".into()],
        );
    }
}

fn menu_records() -> Vec<(String, u64, MenuItem)> {
    ensure_menu();
    list_all::<MenuItem>(MENU)
}

fn menu_items() -> Vec<MenuItem> {
    menu_records().into_iter().map(|(_, _, m)| m).collect()
}

/// Today's date in the shop's time, `YYYY-MM-DD`.
fn shop_today() -> String {
    date_string((now_secs() + i64::from(utc_offset_minutes()) * 60).div_euclid(86_400))
}

fn item_view(m: &MenuItem, today: &str) -> Value {
    let mut v = serde_json::to_value(m).unwrap_or(Value::Null);
    v["state"] = json!(menu_state(m, today));
    v
}

/// Public: only what can be ordered today (active, and in season if seasonal).
pub fn menu() -> Reply {
    let today = shop_today();
    let mut items: Vec<MenuItem> =
        menu_items().into_iter().filter(|m| orderable(m, &today)).collect();
    items.sort_by(|a, b| (a.created_at, &a.name).cmp(&(b.created_at, &b.name)));
    let pairs = |t: &[(&str, u32)]| -> Vec<Value> {
        t.iter().map(|(n, c)| json!({ "name": n, "extraCents": c })).collect()
    };
    json_ok(
        200,
        json!({
            "drinks": items.iter().map(|m| json!({
                "id": m.id, "name": m.name, "description": m.description, "priceCents": m.price_cents,
                "category": m.category, "seasonal": m.seasonal,
                "until": if m.seasonal { m.to.clone() } else { None },
            })).collect::<Vec<_>>(),
            "sizes": pairs(SIZES),
            "mods": pairs(MODS),
        }),
    )
}

/// Owner: every item with its state, so hidden and out-of-season ones can be managed.
pub fn menu_all(request: &Request) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let today = shop_today();
    let mut items = menu_items();
    items.sort_by(|a, b| {
        (&a.category, !a.seasonal, &a.name).cmp(&(&b.category, !b.seasonal, &b.name))
    });
    json_ok(
        200,
        json!({ "today": today, "items": items.iter().map(|m| item_view(m, &today)).collect::<Vec<_>>() }),
    )
}

/// `Some(None)` clears a field the client sent as null or "", `None` leaves it alone.
fn patch_text(body: &Value, key: &str) -> Option<Option<String>> {
    match body.get(key)? {
        Value::Null => Some(None),
        Value::String(s) if s.trim().is_empty() => Some(None),
        Value::String(s) => Some(Some(s.trim().to_string())),
        _ => None,
    }
}

/// Applies the fields a client sent onto an item.
fn apply_menu_fields(item: &mut MenuItem, body: &Value) {
    if let Some(Some(n)) = patch_text(body, "name") {
        item.name = n;
    }
    if let Some(d) = patch_text(body, "description") {
        item.description = d.unwrap_or_default();
    }
    if let Some(Some(c)) = patch_text(body, "category") {
        item.category = c;
    }
    if let Some(p) = body.get("priceCents").and_then(Value::as_u64) {
        item.price_cents = p.min(u64::from(u32::MAX)) as u32;
    }
    if let Some(b) = body.get("seasonal").and_then(Value::as_bool) {
        item.seasonal = b;
    }
    if let Some(b) = body.get("active").and_then(Value::as_bool) {
        item.active = b;
    }
    if let Some(f) = patch_text(body, "from") {
        item.from = f;
    }
    if let Some(t) = patch_text(body, "to") {
        item.to = t;
    }
    if !item.seasonal {
        // Turning seasonal off drops the dates with it.
        item.from = None;
        item.to = None;
    }
}

fn name_taken(items: &[(String, u64, MenuItem)], name: &str, except: Option<&str>) -> bool {
    items.iter().any(|(_, _, m)| {
        m.name.to_lowercase() == name.to_lowercase() && except != Some(m.id.as_str())
    })
}

pub async fn menu_create(request: Request) -> Reply {
    if let Err(r) = owner(&request) {
        return r;
    }
    let body: Value = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let mut item = MenuItem {
        id: ids::ulid(),
        name: String::new(),
        description: String::new(),
        price_cents: 0,
        category: "Coffee".into(),
        seasonal: false,
        from: None,
        to: None,
        active: true,
        created_at: now_secs(),
    };
    apply_menu_fields(&mut item, &body);
    if let Err(m) = validate_menu(&item) {
        return json_err(400, &m);
    }
    if name_taken(&menu_records(), &item.name, None) {
        return json_err(409, "that name is already on the menu");
    }
    if let Err(e) = records::create(
        MENU,
        &serde_json::to_string(&item).unwrap_or_default(),
        &["id".into(), "name".into()],
    ) {
        return json_err(500, &format!("store error: {e:?}"));
    }
    emit_event(
        "menu.created",
        "owner",
        format!("{} added to the menu (€{:.2})", item.name, f64::from(item.price_cents) / 100.0),
        vec![("drink", item.name.clone()), ("seasonal", item.seasonal.to_string())],
    );
    json_ok(201, json!({ "item": item_view(&item, &shop_today()) }))
}

pub async fn menu_update(request: Request, id: &str) -> Reply {
    if let Err(r) = owner(&request) {
        return r;
    }
    let body: Value = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let all = menu_records();
    let Some((rec, rev, mut item)) = all.iter().find(|(_, _, m)| m.id == id).cloned() else {
        return json_err(404, "menu_item_not_found");
    };
    apply_menu_fields(&mut item, &body);
    if let Err(m) = validate_menu(&item) {
        return json_err(400, &m);
    }
    if name_taken(&all, &item.name, Some(id)) {
        return json_err(409, "that name is already on the menu");
    }
    if records::update(MENU, &rec, &serde_json::to_string(&item).unwrap_or_default(), rev).is_err()
    {
        return json_err(409, "menu_concurrent_update");
    }
    emit_event(
        "menu.updated",
        "owner",
        format!("{} changed on the menu ({})", item.name, menu_state(&item, &shop_today())),
        vec![("drink", item.name.clone())],
    );
    json_ok(200, json!({ "item": item_view(&item, &shop_today()) }))
}

pub fn menu_delete(request: &Request, id: &str) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let Some((rec, _, item)) = menu_records().into_iter().find(|(_, _, m)| m.id == id) else {
        return json_err(404, "menu_item_not_found");
    };
    if records::delete(MENU, &rec).is_err() {
        return json_err(500, "store error");
    }
    emit_event(
        "menu.deleted",
        "owner",
        format!("{} removed from the menu", item.name),
        vec![("drink", item.name)],
    );
    json_ok(200, json!({ "ok": true }))
}

// --- ordering -------------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OrderReq {
    items: Vec<ItemRequest>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    promo_id: Option<String>,
    #[serde(default)]
    free_coffee: bool,
}

fn find_promo(id: &str) -> Option<(String, u64, Promo)> {
    find_one::<Promo>(PROMOS, "id", id)
}

fn card_vouchers(card_id: &str) -> Vec<(String, u64, RewardVoucher)> {
    records::find_by("vouchers", "cardId", &json!(card_id).to_string())
        .map(|es| {
            es.into_iter()
                .filter_map(|e| {
                    Some((e.id, e.revision, serde_json::from_str::<RewardVoucher>(&e.data).ok()?))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn unredeemed_voucher(card_id: &str) -> Option<RewardVoucher> {
    card_vouchers(card_id).into_iter().map(|(_, _, v)| v).find(|v| !v.redeemed)
}

/// Anyone can order. A customer signed in before ordering gets everything; a guest gets a QR to
/// bind the order afterwards (stamps only). Nothing is credited here: that happens when the
/// purchase is approved.
pub async fn place_order(request: Request) -> Reply {
    let caller = who(&request).ok();
    let host = host_origin(&request);
    let req: OrderReq = match parse_json(request).await {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let (items, item_count, price) = match price_items(&req.items, &menu_items(), &shop_today()) {
        Ok(v) => v,
        Err(m) => return json_err(400, &m),
    };
    let member = caller
        .as_ref()
        .filter(|w| w.role == "customer")
        .and_then(|w| card_of(&w.principal.subject).map(|(_, _, c)| c));

    let mut discount = 0;
    let mut promo_id = None;
    let wants_promo = req.promo_id.as_deref().filter(|p| !p.is_empty());
    if wants_promo.is_some() && req.free_coffee {
        return json_err(400, "an offer and a free coffee cannot be combined");
    }
    if let Some(pid) = wants_promo {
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
    if req.free_coffee {
        let Some(card) = member.as_ref() else {
            return json_err(403, "sign_in_for_a_free_coffee");
        };
        if unredeemed_voucher(&card.id).is_none() {
            return json_err(409, "no_free_coffee_available");
        }
        discount = free_coffee_cents(&items);
    }
    let guest = req.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let customer_name = match (&member, guest) {
        (Some(c), _) => c.customer_name.clone(),
        (None, Some(n)) => n.to_string(),
        (None, None) => "Guest".to_string(),
    };

    let order_number = all_orders().iter().map(|o| o.order_number).max().unwrap_or(100) + 1;
    let id = ids::ulid();
    let pairing = match new_pairing("order", bind_ttl(), Some(id.clone())) {
        Ok(p) => p,
        Err(r) => return r,
    };
    let order = CoffeeOrder {
        id,
        order_number,
        items,
        item_count,
        price_cents: price,
        discount_cents: discount,
        promo_id,
        free_coffee: req.free_coffee,
        card_id: member.as_ref().map(|c| c.id.clone()),
        customer_name: customer_name.clone(),
        bound_to: member.as_ref().map(|c| c.customer_name.clone()),
        status: OrderStatus::Queued,
        barista: None,
        placed_at: now_secs(),
        brewing_at: None,
        ready_at: None,
        picked_up_at: None,
        purchase_approved_at: None,
        bind_id: Some(pairing.id.clone()),
    };
    if let Err(e) = records::create(
        "orders",
        &serde_json::to_string(&order).unwrap_or_default(),
        &["status".into(), "orderNumber".into(), "id".into()],
    ) {
        return json_err(500, &format!("store error: {e:?}"));
    }
    let distinct = order.card_id.clone().unwrap_or_else(|| customer_name.clone());
    emit_event(
        "order.placed",
        &distinct,
        format!("Order #{} queued: {} for {}", order_number, summary(&order.items), customer_name),
        vec![
            ("order_number", order_number.to_string()),
            ("coffees", item_count.to_string()),
            ("customer", customer_name),
            ("member", member.is_some().to_string()),
            ("price_cents", price.to_string()),
        ],
    );
    let origin = public_origin(host, None);
    json_ok(201, json!({ "order": order_view(&order), "bind": pairing_json(&pairing, &origin) }))
}

/// An order as the screens see it: the stored fields plus what to charge.
pub fn order_view(o: &CoffeeOrder) -> Value {
    let mut v = serde_json::to_value(o).unwrap_or(Value::Null);
    v["chargeCents"] = json!(charge_cents(o));
    v
}

/// Public and minimal: the kiosk shows a guest where their drink is and who it is for.
pub fn order_status(id: &str) -> Reply {
    let Some((_, _, o)) = find_order_record(id) else {
        return json_err(404, "order_not_found");
    };
    json_ok(
        200,
        json!({
            "orderNumber": o.order_number, "status": o.status.as_str(),
            "approved": o.purchase_approved_at.is_some(), "boundTo": o.bound_to,
            "chargeCents": charge_cents(&o),
        }),
    )
}

// --- the purchase approval ----------------------------------------------------------------------
//
// The one place stamps, offers and vouchers change. Today the barista's queue raises it; the till
// screen will call the same endpoint. The order is saved first (revision-checked) and the card,
// promo and voucher after, so a retry can never credit twice.

struct ApprovalPlan {
    card: Option<(String, u64, StampCard)>,
    promo: Option<(String, u64, Promo)>,
    voucher: Option<(String, u64, RewardVoucher)>,
}

/// Reads what the approval will touch and fixes the order's discount to what is still true: a
/// promo or voucher that is gone by now no longer takes anything off the bill.
fn prepare_approval(order: &mut CoffeeOrder, now: i64) -> ApprovalPlan {
    let card = order.card_id.as_deref().and_then(find_card_record);
    let mut promo = None;
    let mut voucher = None;
    if let (Some(pid), Some((_, _, c))) = (order.promo_id.clone(), card.as_ref()) {
        match find_promo(&pid) {
            Some((r, v, p)) if promo_usable(&p, now, &c.id) => promo = Some((r, v, p)),
            _ => {
                order.discount_cents = 0;
                order.promo_id = None;
            }
        }
    }
    if order.free_coffee {
        let found = card
            .as_ref()
            .and_then(|(_, _, c)| card_vouchers(&c.id).into_iter().find(|(_, _, v)| !v.redeemed));
        match found {
            Some(v) => voucher = Some(v),
            None => {
                order.discount_cents = 0;
                order.free_coffee = false;
            }
        }
    }
    order.purchase_approved_at = Some(now);
    ApprovalPlan { card, promo, voucher }
}

struct Approved {
    card: Option<StampCard>,
    vouchers: Vec<RewardVoucher>,
}

fn apply_approval(order: &CoffeeOrder, plan: ApprovalPlan, barista: &str) -> Approved {
    let now = now_secs();
    let mut out = Approved { card: None, vouchers: vec![] };
    emit_event(
        "purchase.approved",
        order.card_id.as_deref().unwrap_or(&order.customer_name),
        format!(
            "Order #{} paid: {} coffees, €{:.2}",
            order.order_number,
            order.item_count,
            f64::from(charge_cents(order)) / 100.0
        ),
        vec![
            ("order_number", order.order_number.to_string()),
            ("coffees", order.item_count.to_string()),
            ("charge_cents", charge_cents(order).to_string()),
            ("member", order.card_id.is_some().to_string()),
            ("barista", barista.to_string()),
        ],
    );
    if let Some((rec, rev, mut p)) = plan.promo {
        if let Some(c) = plan.card.as_ref() {
            p.used_by.push(c.2.id.clone());
        }
        let _ = records::update(PROMOS, &rec, &serde_json::to_string(&p).unwrap_or_default(), rev);
        emit_event(
            "promo.used",
            order.card_id.as_deref().unwrap_or_default(),
            format!("{} used “{}” on order #{}", order.customer_name, p.title, order.order_number),
            vec![("promo", p.title), ("saved_cents", order.discount_cents.to_string())],
        );
    }
    let Some((crec, crev, mut card)) = plan.card else {
        return out;
    };
    if let Some((vrec, vrev, mut v)) = plan.voucher {
        if apply_redeem(&mut v, &mut card, barista, now).is_ok() {
            let _ = records::update(
                "vouchers",
                &vrec,
                &serde_json::to_string(&v).unwrap_or_default(),
                vrev,
            );
            emit_event(
                "voucher.redeemed",
                &card.id,
                format!("{} redeemed Free Coffee {}", card.customer_name, v.code),
                vec![("code", v.code), ("customer", card.customer_name.clone())],
            );
        }
    }
    // A free order is not a purchase: no stamp for it.
    if charge_cents(order) > 0 {
        let goal = stamps_required();
        let earned = credit_stamps(&mut card, 1, goal);
        out.vouchers = issue_vouchers(&card, earned);
        emit_event(
            "stamp.claimed",
            &card.id,
            format!(
                "{} collected a stamp on order #{} ({}/{})",
                card.customer_name, order.order_number, card.stamps, goal
            ),
            vec![
                ("customer", card.customer_name.clone()),
                ("order_number", order.order_number.to_string()),
            ],
        );
    }
    let _ =
        records::update("cards", &crec, &serde_json::to_string(&card).unwrap_or_default(), crev);
    out.card = Some(card);
    out
}

fn barista_name(w: &Who) -> String {
    display_name(&w.principal.subject).unwrap_or_else(|| "Barista".to_string())
}

/// The purchase is approved (idempotent). The seam the till screen will call.
pub async fn approve(request: Request, id: &str) -> Reply {
    let w = match staff(&request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let Some((rec, rev, mut order)) = find_order_record(id) else {
        return json_err(404, "order_not_found");
    };
    if order.purchase_approved_at.is_some() {
        return json_ok(
            200,
            json!({ "order": order_view(&order), "card": null, "vouchersEarned": [] }),
        );
    }
    let barista = barista_name(&w);
    let plan = prepare_approval(&mut order, now_secs());
    if records::update("orders", &rec, &serde_json::to_string(&order).unwrap_or_default(), rev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }
    let done = apply_approval(&order, plan, &barista);
    json_ok(
        200,
        json!({ "order": order_view(&order), "card": done.card, "vouchersEarned": done.vouchers }),
    )
}

#[derive(Deserialize, Default)]
struct AdvanceReq {
    #[serde(default)]
    status: Option<OrderStatus>,
}

/// queued → brewing → ready → picked up. The last step approves the purchase first if nobody has:
/// handing a coffee over is the moment money changes hands at this counter.
pub async fn advance(request: Request, id: &str) -> Reply {
    let w = match staff(&request) {
        Ok(w) => w,
        Err(r) => return r,
    };
    let req: AdvanceReq = parse_json(request).await.unwrap_or_default();
    let Some((rec, rev, mut order)) = find_order_record(id) else {
        return json_err(404, "order_not_found");
    };
    let barista = barista_name(&w);
    let now = now_secs();
    let next = match advance_order(&mut order, req.status, &barista, now) {
        Ok(s) => s,
        Err(OrderError::InvalidTransition { from, to }) => {
            return json_err(409, &format!("cannot go from {} to {}", from.as_str(), to.as_str()))
        }
    };
    let plan = (next == OrderStatus::PickedUp && order.purchase_approved_at.is_none())
        .then(|| prepare_approval(&mut order, now));
    if records::update("orders", &rec, &serde_json::to_string(&order).unwrap_or_default(), rev)
        .is_err()
    {
        return json_err(409, "order_concurrent_update");
    }
    let done = plan.map(|p| apply_approval(&order, p, &barista));
    emit_event(
        &format!("order.{}", next.as_str()),
        order.card_id.as_deref().unwrap_or(&order.customer_name),
        format!("Order #{} {} ({})", order.order_number, next.as_str().replace('_', " "), barista),
        vec![
            ("order_number", order.order_number.to_string()),
            ("coffees", order.item_count.to_string()),
            ("barista", barista),
            ("customer", order.customer_name.clone()),
        ],
    );
    json_ok(
        200,
        json!({
            "order": order_view(&order),
            "card": done.as_ref().and_then(|d| d.card.clone()),
            "vouchersEarned": done.map(|d| d.vouchers).unwrap_or_default(),
        }),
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

// --- owner: customers, promos, trends -----------------------------------------------------------

pub fn customers(request: &Request) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let orders = all_orders();
    let mut rows: Vec<Value> = all_cards()
        .into_iter()
        .filter(|c| c.subject.is_some())
        .map(|c| {
            let paid: Vec<&CoffeeOrder> = orders
                .iter()
                .filter(|o| {
                    o.card_id.as_deref() == Some(c.id.as_str()) && o.purchase_approved_at.is_some()
                })
                .collect();
            let spend: u32 = paid.iter().map(|o| charge_cents(o)).sum();
            json!({
                "name": c.customer_name, "email": c.email, "orders": paid.len(),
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
            "{}% off your next coffee at {}. Sign in at the kiosk before you order, choose “Use −{}%”, and it comes off at the counter.",
            promo.percent_off,
            shop_name(),
            promo.percent_off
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

fn query_value<'a>(query: &'a str, key: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=')?;
        (k == key && !v.is_empty()).then_some(v)
    })
}

/// Percent-decoding for the drink name in a query string ("Oat%20Flat%20White", "+").
fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => match u8::from_str_radix(&s[i + 1..i + 3], 16) {
                Ok(b) => {
                    out.push(b);
                    i += 2;
                }
                Err(_) => out.push(b'%'),
            },
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The owner's time series: orders by hour of the shop's day, a weekday × hour heatmap, coffees
/// per order, the drink mix; all filterable. See the Trends paragraph of coffee.wit.
pub fn trends_ep(request: &Request, query: &str) -> Reply {
    if let Err(r) = owner(request) {
        return r;
    }
    let days = query_value(query, "days").and_then(|d| d.parse().ok()).unwrap_or(7u32).clamp(1, 90);
    let drink = query_value(query, "drink").map(decode).filter(|d| !d.trim().is_empty());
    let items =
        query_value(query, "items").map_or(ItemsFilter::Any, |s| ItemsFilter::parse(&decode(s)));
    let who_filter = query_value(query, "who").map_or(Audience::All, Audience::parse);
    let filter = TrendFilter { days, drink: drink.clone(), items, who: who_filter };
    let (offset, open, close) = (utc_offset_minutes(), opening_hour(), closing_hour());
    let t = trends(&all_orders(), &filter, now_secs(), offset, open, close);
    json_ok(
        200,
        json!({
            "filters": {
                "days": days, "drink": drink, "items": query_value(query, "items").map(decode),
                "who": query_value(query, "who").unwrap_or("all"),
            },
            "openHour": open, "closeHour": close, "utcOffsetMinutes": offset,
            "summary": t.summary, "byHour": t.by_hour, "byDay": t.by_day,
            "heatmap": t.heatmap, "itemsPerOrder": t.items_per_order, "drinkMix": t.drink_mix,
        }),
    )
}

// --- demo history -------------------------------------------------------------------------------

/// A small deterministic generator: a demo shop needs the same history every time.
struct Lcg(u64);

impl Lcg {
    fn next(&mut self) -> u64 {
        self.0 =
            self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }

    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }

    fn pick(&mut self, weights: &[u64]) -> usize {
        let total: u64 = weights.iter().sum();
        let mut r = self.below(total);
        for (i, w) in weights.iter().enumerate() {
            if r < *w {
                return i;
            }
            r -= *w;
        }
        weights.len() - 1
    }
}

#[derive(Deserialize, Default)]
struct DemoReq {
    #[serde(default)]
    days: Option<u32>,
}

/// History for a demo shop: a morning rush, a lunch bump, a quiet afternoon, busier Saturdays,
/// orders of one to four coffees. Only when the shop opts in (`demo-data = "on"`), only once.
pub async fn demo_data(request: Request) -> Reply {
    if let Err(r) = owner(&request) {
        return r;
    }
    if config::get("demo-data").ok().flatten().as_deref() != Some("on") {
        return json_err(403, "demo_data_off");
    }
    if records::find_by("meta", "kind", &json!("demo").to_string())
        .map(|v| !v.is_empty())
        .unwrap_or(false)
    {
        return json_err(409, "demo_data_already_loaded");
    }
    let req: DemoReq = parse_json(request).await.unwrap_or_default();
    let days = req.days.unwrap_or(14).clamp(1, 30);

    let (offset, open, close) = (utc_offset_minutes(), opening_hour(), closing_hour());
    let open_len = close.saturating_sub(open).max(1) as usize;
    // Relative weight of each opening hour: rush at the start, a lunch bump, a quiet afternoon.
    let shape = [3u64, 10, 8, 5, 4, 9, 8, 4, 3, 3, 2, 2, 2, 2, 2, 2];
    let hour_weights: Vec<u64> = (0..open_len).map(|i| shape[i.min(shape.len() - 1)]).collect();
    let on_menu: Vec<MenuItem> =
        menu_items().into_iter().filter(|m| orderable(m, &shop_today())).collect();
    if on_menu.is_empty() {
        return json_err(409, "the menu is empty");
    }
    // The first five coffees are the regulars; anything the owner added sells less.
    let drink_weights: Vec<u64> =
        (0..on_menu.len()).map(|i| [30u64, 22, 18, 12, 18].get(i).copied().unwrap_or(6)).collect();
    let size_weights = [55u64, 28, 12, 5];
    let members: Vec<StampCard> = all_cards().into_iter().filter(|c| c.subject.is_some()).collect();

    let now = now_secs();
    let today = (now + i64::from(offset) * 60).div_euclid(86_400);
    let mut number = all_orders().iter().map(|o| o.order_number).max().unwrap_or(100);
    let mut made = 0u32;
    let mut rng = Lcg(0x005e_edc0_ffee);
    for back in (1..=i64::from(days)).rev() {
        let day = today - back;
        let weekday = (day + 3).rem_euclid(7);
        let volume = match weekday {
            5 => 56,
            6 => 38,
            4 => 50,
            _ => 44,
        };
        for _ in 0..volume + rng.below(9) {
            let hour = open + rng.pick(&hour_weights) as u32;
            let placed = day * 86_400 + i64::from(hour) * 3600 + rng.below(3600) as i64
                - i64::from(offset) * 60;
            let mut lines: Vec<ItemRequest> = Vec::new();
            for _ in 0..=rng.pick(&size_weights) {
                let drink = on_menu[rng.pick(&drink_weights)].name.as_str();
                match lines.iter_mut().find(|l| l.drink == drink) {
                    Some(l) => l.qty = Some(l.qty.unwrap_or(1) + 1),
                    None => lines.push(ItemRequest {
                        drink: drink.into(),
                        size: None,
                        mods: vec![],
                        qty: Some(1),
                    }),
                }
            }
            let Ok((items, item_count, price)) = price_items(&lines, &on_menu, &shop_today())
            else {
                continue;
            };
            let member = (!members.is_empty() && rng.below(100) < 35)
                .then(|| &members[rng.below(members.len() as u64) as usize]);
            number += 1;
            let brewing = placed + 20 + rng.below(90) as i64;
            let ready = brewing + 60 + rng.below(150) as i64 + i64::from(item_count) * 15;
            let order = CoffeeOrder {
                id: ids::ulid(),
                order_number: number,
                items,
                item_count,
                price_cents: price,
                discount_cents: 0,
                promo_id: None,
                free_coffee: false,
                card_id: member.map(|c| c.id.clone()),
                customer_name: member.map_or("Guest".to_string(), |c| c.customer_name.clone()),
                bound_to: member.map(|c| c.customer_name.clone()),
                status: OrderStatus::PickedUp,
                barista: Some("Marco".into()),
                placed_at: placed,
                brewing_at: Some(brewing),
                ready_at: Some(ready),
                picked_up_at: Some(ready + 25),
                purchase_approved_at: Some(ready + 20),
                bind_id: None,
            };
            if records::create(
                "orders",
                &serde_json::to_string(&order).unwrap_or_default(),
                &["status".into(), "orderNumber".into(), "id".into()],
            )
            .is_ok()
            {
                made += 1;
            }
        }
    }
    let _ = records::create(
        "meta",
        &json!({ "kind": "demo", "orders": made }).to_string(),
        &["kind".into()],
    );
    json_ok(
        200,
        json!({ "orders": made, "days": days, "firstDay": date_string(today - i64::from(days)) }),
    )
}
