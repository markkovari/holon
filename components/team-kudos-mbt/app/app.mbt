///|
priv struct KudoItem {
  id : Int64
  recipient : String
  sender : String
  category : String
  message : String
  claps : Int64
  clapped : Bool
}

///|
fn parse_i64_ascii(s : String) -> Int64 {
  let mut acc = 0L
  let mut neg = false
  let mut started = false
  for i = 0; i < s.length(); i = i + 1 {
    let ch = s[i].to_int()
    if !started && ch == 45 {
      neg = true
      started = true
    } else if ch >= 48 && ch <= 57 {
      acc = acc * 10L + (ch - 48).to_int64()
      started = true
    } else if started {
      break
    }
  }
  if neg { -acc } else { acc }
}

///|
fn as_i64(v : @dbtypes.SqlValue) -> Int64 {
  match v {
    Int64(n) => n
    Float64(f) => f.to_int64()
    Text(s) => parse_i64_ascii(s)
    _ => 0L
  }
}

///|
fn as_str(v : @dbtypes.SqlValue) -> String {
  match v {
    Text(s) | Json(s) => s
    Int64(n) => n.to_string()
    Boolean(b) => b.to_string()
    _ => ""
  }
}

///|
fn as_bool(v : @dbtypes.SqlValue) -> Bool {
  match v {
    Boolean(b) => b
    Int64(n) => n != 0L
    _ => false
  }
}

///|
fn decode_rows(rows : Array[Array[@dbtypes.SqlValue]]) -> Array[KudoItem] {
  let out : Array[KudoItem] = []
  for r in rows {
    if r.length() >= 7 {
      out.push({
        id: as_i64(r[0]),
        recipient: as_str(r[1]),
        sender: as_str(r[2]),
        category: as_str(r[3]),
        message: as_str(r[4]),
        claps: as_i64(r[5]),
        clapped: as_bool(r[6]),
      })
    }
  }
  out
}

///|
fn seed_kudos() -> Unit {
  let seeds : Array[(String, String, String, String, Int64)] = [
    (
      "alice@holon",
      "mark@holon.ts.net",
      "Craft",
      "Ported our new edge component to MoonBit + wasm32-wasip2!",
      4L,
    ),
    (
      "bob@holon",
      "alice@holon",
      "Infra",
      "Wired holon-vm + Headscale mesh in under 1ms latency",
      3L,
    ),
    (
      "mark@holon.ts.net",
      "bob@holon",
      "Debugging",
      "Tracked down per-user toggle persistence in comp-datalake",
      5L,
    ),
  ]
  let stmts : Array[@dbtypes.Statement] = []
  for seed in seeds {
    let (recipient, sender, category, message, base_claps) = seed
    stmts.push({
      sql: "INSERT INTO kudos (recipient, sender, category, message, base_claps) VALUES (:recipient, :sender, :category, :message, :base_claps)",
      params: [
        { name: "recipient", value: @dbtypes.SqlValue::Text(recipient) },
        { name: "sender", value: @dbtypes.SqlValue::Text(sender) },
        { name: "category", value: @dbtypes.SqlValue::Text(category) },
        { name: "message", value: @dbtypes.SqlValue::Text(message) },
        { name: "base_claps", value: @dbtypes.SqlValue::Int64(base_claps) },
      ],
    })
  }
  ignore(@db.execute_batch(stmts))
}

///|
let list_sql : String =
  #|SELECT
  #|  k.id,
  #|  k.recipient,
  #|  k.sender,
  #|  k.category,
  #|  k.message,
  #|  (k.base_claps + count(c.voter))::bigint AS claps,
  #|  coalesce(bool_or(c.voter = current_setting('holon.caller', true)), false) AS clapped
  #|FROM kudos k
  #|LEFT JOIN kudo_claps c ON c.kudo_id = k.id
  #|GROUP BY k.id
  #|ORDER BY k.id DESC

///|
fn load_kudos() -> Array[KudoItem] {
  let rs = match @db.query(list_sql, [], Some(200U)) {
    Ok(r) => r
    Err(_) => return []
  }
  if !rs.rows.is_empty() {
    return decode_rows(rs.rows)
  }
  seed_kudos()
  match @db.query(list_sql, [], Some(200U)) {
    Ok(r2) => decode_rows(r2.rows)
    Err(_) => []
  }
}

///|
fn items_to_json(items : Array[KudoItem], caller : String) -> String {
  let arr : Array[Json] = items.map(fn(item) {
    {
      "id": Json::number(item.id.to_double()),
      "recipient": Json::string(well_formed(item.recipient)),
      "sender": Json::string(well_formed(item.sender)),
      "category": Json::string(well_formed(item.category)),
      "message": Json::string(well_formed(item.message)),
      "claps": Json::number(item.claps.to_double()),
      "clapped": Json::boolean(item.clapped),
    }
  })
  let doc : Json = {
    "runtime": Json::string("moonbit-wasip2"),
    "wit": Json::string("holon:datalake/app-db@0.1.0"),
    "user": Json::string(well_formed(caller)),
    "items": Json::array(arr),
  }
  doc.stringify()
}

///|
pub fn handle_request(
  request : @types.IncomingRequest,
  response_out : @types.ResponseOutparam,
) -> Unit {
  let meth = request.method_()
  let raw_path = match request.path_with_query() {
    Some(p) => p
    None => "/"
  }
  let path = strip_query(raw_path)
  let caller = header_caller(request)
  let body_bytes = match request.consume() {
    Ok(b) => read_incoming_body(b)
    Err(_) => b""
  }
  request.drop()

  if path == "/healthz" || path == "/apps/team-kudos/healthz" {
    send_response(
      response_out,
      200U,
      "application/json",
      b"{\"status\":\"ok\",\"runtime\":\"moonbit\",\"wit\":\"holon:datalake/app-db\"}",
    )
    return
  }

  if path == "/api/kudos" || path == "/apps/team-kudos/api/kudos" {
    if meth is @types.Method::Get {
      let items = load_kudos()
      send_response(
        response_out,
        200U,
        "application/json",
        utf8_bytes(items_to_json(items, caller)),
      )
      return
    }
    if meth is @types.Method::Post {
      let text = @utf8.decode(body_bytes) catch { _ => "" }
      let parsed = @json.parse(text) catch { _ => Json::null() }
      if parsed is { "recipient": String(r), "message": String(m), .. } {
        let recipient = r.trim().to_owned()
        let message = m.trim().to_owned()
        let category = match parsed {
          { "category": String(c), .. } => c.trim().to_owned()
          _ => "Shipping"
        }
        if !recipient.is_empty() && !message.is_empty() {
          ignore(
            @db.execute(
              "INSERT INTO kudos (recipient, sender, category, message, base_claps) VALUES (:recipient, current_setting('holon.caller', true), :category, :message, 0)",
              [
                { name: "recipient", value: @dbtypes.SqlValue::Text(recipient) },
                {
                  name: "category",
                  value: @dbtypes.SqlValue::Text(
                    if category.is_empty() { "Shipping" } else { category },
                  ),
                },
                { name: "message", value: @dbtypes.SqlValue::Text(message) },
              ],
            ),
          )
        }
      }
      send_response(response_out, 201U, "application/json", b"{\"ok\":true}")
      return
    }
  }

  if path == "/api/kudos/clap" || path == "/apps/team-kudos/api/kudos/clap" {
    if meth is @types.Method::Post {
      let text = @utf8.decode(body_bytes) catch { _ => "" }
      let parsed = @json.parse(text) catch { _ => Json::null() }
      if parsed is { "id": Number(raw_id, ..), .. } {
        let kudo_id = raw_id.to_int64()
        ignore(
          @db.execute(
            "WITH del AS (DELETE FROM kudo_claps WHERE kudo_id = :id AND voter = current_setting('holon.caller', true) RETURNING 1) INSERT INTO kudo_claps (kudo_id, voter) SELECT :id, current_setting('holon.caller', true) WHERE NOT EXISTS (SELECT 1 FROM del)",
            [{ name: "id", value: @dbtypes.SqlValue::Int64(kudo_id) }],
          ),
        )
      }
      send_response(response_out, 200U, "application/json", b"{\"ok\":true}")
      return
    }
  }

  send_response(
    response_out,
    200U,
    "text/html; charset=utf-8",
    utf8_bytes(index_html),
  )
}

///|
test "decode_rows decodes typed sql values" {
  let rows : Array[Array[@dbtypes.SqlValue]] = [
    [
      @dbtypes.SqlValue::Int64(7L),
      @dbtypes.SqlValue::Text("alice@holon"),
      @dbtypes.SqlValue::Text("mark@holon.ts.net"),
      @dbtypes.SqlValue::Text("Craft"),
      @dbtypes.SqlValue::Text("Pure WIT datalake in MoonBit!"),
      @dbtypes.SqlValue::Int64(5L),
      @dbtypes.SqlValue::Boolean(true),
    ],
  ]
  let decoded = decode_rows(rows)
  inspect(decoded.length(), content="1")
  inspect(decoded[0].id, content="7")
  inspect(decoded[0].claps, content="5")
  inspect(decoded[0].clapped, content="true")
}
