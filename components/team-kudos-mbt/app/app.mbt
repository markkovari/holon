///|
priv struct KudoItem {
  id : Int
  recipient : String
  sender : String
  category : String
  message : String
  mut claps : Int
  mut clapped : Bool
}

///|
fn parse_records_array(bytes : Bytes) -> Array[Json] {
  let text = @utf8.decode(bytes) catch { _ => return [] }
  let parsed = @json.parse(text) catch { _ => return [] }
  guard parsed is { "records": Array(records), .. } else { return [] }
  records
}

///|
fn fold_kudos(records : Array[Json], caller : String) -> Array[KudoItem] {
  let order : Array[Int] = []
  let items : Map[Int, KudoItem] = Map([])
  let clap_states : Map[String, (Int, String, Bool)] = Map([])

  // comp-datalake returns newest first; replay chronologically so toggles match order
  let mut i = records.length() - 1
  while i >= 0 {
    let rec = records[i]
    if rec is { "id": Number(raw_id, ..), "data": data, .. } {
      let rec_id = raw_id.to_int()
      let kind = match data {
        { "kind": String(k), .. } => k
        _ => "kudo"
      }
      if kind == "clap" {
        if data is { "kudo_id": Number(raw_tid, ..), .. } {
          let tid = raw_tid.to_int()
          let actor = match data {
            { "sender": String(s), .. } => s
            _ => "team@holon"
          }
          let key = "\{tid}|\{actor}"
          let next_active = match clap_states.get(key) {
            Some((_, _, cur)) => !cur
            None => true
          }
          clap_states[key] = (tid, actor, next_active)
        }
      } else {
        let recipient = match data {
          { "recipient": String(r), .. } => r
          _ => "team"
        }
        let sender = match data {
          { "sender": String(s), .. } => s
          _ => "team@holon"
        }
        let category = match data {
          { "category": String(c), .. } => c
          _ => "Shipping"
        }
        let message = match data {
          { "message": String(m), .. } => m
          _ => ""
        }
        let initial_claps = match data {
          { "base_claps": Number(n, ..), .. } => n.to_int()
          _ => 0
        }
        order.push(rec_id)
        items[rec_id] = {
          id: rec_id,
          recipient,
          sender,
          category,
          message,
          claps: initial_claps,
          clapped: false,
        }
      }
    }
    i -= 1
  }

  for _k, entry in clap_states {
    let (tid, actor, active) = entry
    if active {
      if items.get(tid) is Some(item) {
        item.claps += 1
        if actor == caller {
          item.clapped = true
        }
      }
    }
  }

  let out : Array[KudoItem] = []
  let mut j = order.length() - 1
  while j >= 0 {
    let id = order[j]
    if items.get(id) is Some(item) {
      out.push(item)
    }
    j -= 1
  }
  out
}

///|
fn seed_kudos(caller : String) -> Unit {
  let seeds : Array[(String, String, String, String, Int)] = [
    (
      "alice@holon",
      "mark@holon.ts.net",
      "Craft",
      "Ported our new edge component to MoonBit + wasm32-wasip2!",
      4,
    ),
    (
      "bob@holon",
      "alice@holon",
      "Infra",
      "Wired holon-vm + Headscale mesh in under 1ms latency",
      3,
    ),
    (
      "mark@holon.ts.net",
      "bob@holon",
      "Debugging",
      "Tracked down per-user toggle persistence in comp-datalake",
      5,
    ),
  ]
  for seed in seeds {
    let (recipient, sender, category, message, base_claps) = seed
    let payload : Json = {
      "kind": Json::string("kudo"),
      "recipient": Json::string(recipient),
      "sender": Json::string(sender),
      "category": Json::string(category),
      "message": Json::string(message),
      "base_claps": Json::number(base_claps.to_double()),
    }
    let _ = datalake_request(
      @types.Method::Post,
      "/v1/app/team-kudos/records",
      caller,
      utf8_bytes(payload.stringify()),
    )
  }
}

///|
fn load_kudos(caller : String) -> Array[KudoItem] {
  let (status, bytes) = datalake_request(
    @types.Method::Get,
    "/v1/app/team-kudos/records",
    caller,
    b"",
  )
  let mut records = if status >= 200U && status < 300U {
    parse_records_array(bytes)
  } else {
    []
  }
  if records.is_empty() {
    seed_kudos(caller)
    let (s2, b2) = datalake_request(
      @types.Method::Get,
      "/v1/app/team-kudos/records",
      caller,
      b"",
    )
    if s2 >= 200U && s2 < 300U {
      records = parse_records_array(b2)
    }
  }
  fold_kudos(records, caller)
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
      b"{\"status\":\"ok\",\"runtime\":\"moonbit\"}",
    )
    return
  }

  if path == "/api/kudos" || path == "/apps/team-kudos/api/kudos" {
    if meth is @types.Method::Get {
      let items = load_kudos(caller)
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
          let payload : Json = {
            "kind": Json::string("kudo"),
            "recipient": Json::string(recipient),
            "sender": Json::string(caller),
            "category": Json::string(
              if category.is_empty() { "Shipping" } else { category },
            ),
            "message": Json::string(message),
            "base_claps": Json::number(0.0),
          }
          let _ = datalake_request(
            @types.Method::Post,
            "/v1/app/team-kudos/records",
            caller,
            utf8_bytes(payload.stringify()),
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
        let payload : Json = {
          "kind": Json::string("clap"),
          "kudo_id": Json::number(raw_id),
          "sender": Json::string(caller),
        }
        let _ = datalake_request(
          @types.Method::Post,
          "/v1/app/team-kudos/records",
          caller,
          utf8_bytes(payload.stringify()),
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
test "fold_kudos toggles claps per caller" {
  let recs : Array[Json] = [
    {
      "id": Json::number(2.0),
      "data": {
        "kind": Json::string("clap"),
        "kudo_id": Json::number(1.0),
        "sender": Json::string("mark@holon.ts.net"),
      },
    },
    {
      "id": Json::number(1.0),
      "data": {
        "kind": Json::string("kudo"),
        "recipient": Json::string("alice@holon"),
        "sender": Json::string("bob@holon"),
        "category": Json::string("Craft"),
        "message": Json::string("Nice MoonBit app!"),
        "base_claps": Json::number(2.0),
      },
    },
  ]
  let once = fold_kudos(recs, "mark@holon.ts.net")
  inspect(once.length(), content="1")
  inspect(once[0].claps, content="3")
  inspect(once[0].clapped, content="true")

  let twice : Array[Json] = [
    {
      "id": Json::number(3.0),
      "data": {
        "kind": Json::string("clap"),
        "kudo_id": Json::number(1.0),
        "sender": Json::string("mark@holon.ts.net"),
      },
    },
    ..recs,
  ]
  let unclap = fold_kudos(twice, "mark@holon.ts.net")
  inspect(unclap[0].claps, content="2")
  inspect(unclap[0].clapped, content="false")
}
