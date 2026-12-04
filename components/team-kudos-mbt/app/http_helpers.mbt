///|
const MAX_BODY : Int = 1048576

///|
fn is_high(u : Int) -> Bool {
  u >= 0xD800 && u <= 0xDBFF
}

///|
fn is_low(u : Int) -> Bool {
  u >= 0xDC00 && u <= 0xDFFF
}

///|
pub fn well_formed(s : String) -> String {
  let n = s.length()
  let mut ok = true
  let mut i = 0
  while i < n {
    let u = s[i].to_int()
    if is_high(u) && i + 1 < n && is_low(s[i + 1].to_int()) {
      i += 2
    } else if is_high(u) || is_low(u) {
      ok = false
      break
    } else {
      i += 1
    }
  }
  if ok {
    return s
  }
  let buf = StringBuilder()
  i = 0
  while i < n {
    let u = s[i].to_int()
    if is_high(u) && i + 1 < n && is_low(s[i + 1].to_int()) {
      let lo = s[i + 1].to_int()
      buf.write_char(
        (0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00)).unsafe_to_char(),
      )
      i += 2
    } else if is_high(u) || is_low(u) {
      buf.write_char('\u{FFFD}')
      i += 1
    } else {
      buf.write_char(u.unsafe_to_char())
      i += 1
    }
  }
  buf.to_string()
}

///|
pub fn utf8_bytes(s : String) -> Bytes {
  @utf8.encode(well_formed(s))
}

///|
fn to_fixed(b : Bytes) -> FixedArray[Byte] {
  FixedArray::makei(b.length(), fn(i) { b[i] })
}

///|
fn from_fixed_chunks(chunks : Array[FixedArray[Byte]]) -> Bytes {
  let mut total = 0
  for c in chunks {
    total += c.length()
  }
  let out = FixedArray::make(total, b'\x00')
  let mut pos = 0
  for c in chunks {
    for i = 0; i < c.length(); i = i + 1 {
      out[pos] = c[i]
      pos += 1
    }
  }
  Bytes::from_array(out)
}

///|
fn read_incoming_body(body : @types.IncomingBody) -> Bytes {
  guard body.stream() is Ok(stream) else {
    let _ = @types.IncomingBody::finish(body)
    return b""
  }
  let chunks : Array[FixedArray[Byte]] = []
  let mut total = 0
  while true {
    match stream.blocking_read(8192UL) {
      Ok(chunk) => {
        if chunk.length() == 0 {
          break
        }
        if total + chunk.length() > MAX_BODY {
          break
        }
        chunks.push(chunk)
        total += chunk.length()
      }
      Err(_) => break
    }
  }
  stream.drop()
  let trailers = @types.IncomingBody::finish(body)
  trailers.drop()
  from_fixed_chunks(chunks)
}

///|
fn write_all_chunked(stream : @streams.OutputStream, data : Bytes) -> Unit {
  let len = data.length()
  let mut off = 0
  while off < len {
    let rem = len - off
    let take = if rem > 4096 { 4096 } else { rem }
    let chunk = FixedArray::makei(take, fn(i) { data[off + i] })
    match stream.blocking_write_and_flush(chunk) {
      Ok(_) => off += take
      Err(_) => break
    }
  }
}

///|
pub fn send_response(
  response_out : @types.ResponseOutparam,
  status : UInt,
  content_type : String,
  body : Bytes,
) -> Unit {
  let headers = match
    @types.Fields::from_list([
      ("content-type", to_fixed(utf8_bytes(content_type))),
      ("cache-control", to_fixed(b"no-store")),
    ]) {
    Ok(h) => h
    Err(_) => @types.Fields::fields()
  }
  let resp = @types.OutgoingResponse::outgoing_response(headers)
  ignore(resp.set_status_code(status))
  match resp.body() {
    Ok(out_body) => {
      @types.ResponseOutparam::set(response_out, Ok(resp))
      if body.length() > 0 {
        if out_body.write() is Ok(stream) {
          write_all_chunked(stream, body)
          stream.drop()
        }
      }
      ignore(@types.OutgoingBody::finish(out_body, None))
    }
    Err(_) =>
      @types.ResponseOutparam::set(response_out, Ok(resp))
  }
}

///|
pub fn datalake_request(
  meth : @types.Method,
  path : String,
  caller : String,
  body_bytes : Bytes,
) -> (UInt, Bytes) {
  let headers = match
    @types.Fields::from_list([
      ("content-type", to_fixed(b"application/json")),
      ("tailscale-user-login", to_fixed(utf8_bytes(caller))),
    ]) {
    Ok(h) => h
    Err(_) => @types.Fields::fields()
  }
  let req = @types.OutgoingRequest::outgoing_request(headers)
  ignore(req.set_method(meth))
  ignore(req.set_scheme(Some(@types.Scheme::Http)))
  ignore(req.set_authority(Some("127.0.0.1:8096")))
  ignore(req.set_path_with_query(Some(path)))
  if body_bytes.length() > 0 {
    if req.body() is Ok(b) {
      if b.write() is Ok(s) {
        write_all_chunked(s, body_bytes)
        s.drop()
      }
      ignore(@types.OutgoingBody::finish(b, None))
    }
  }
  guard @outgoing.handle(req, None) is Ok(fut) else { return (502U, b"") }
  let pollable = fut.subscribe()
  pollable.block()
  pollable.drop()
  guard fut.get() is Some(Ok(Ok(resp))) else {
    fut.drop()
    return (502U, b"")
  }
  let status = resp.status()
  let bytes = match resp.consume() {
    Ok(b) => read_incoming_body(b)
    Err(_) => b""
  }
  resp.drop()
  fut.drop()
  (status, bytes)
}

///|
pub fn header_caller(request : @types.IncomingRequest) -> String {
  let hdrs = request.headers()
  let entries = hdrs.entries()
  hdrs.drop()
  for entry in entries {
    let (k, v) = entry
    if k.to_lower() == "tailscale-user-login" {
      let b = Bytes::from_array(v)
      let s = @utf8.decode(b) catch { _ => "" }
      let trimmed = s.trim().to_owned()
      if !trimmed.is_empty() {
        return trimmed
      }
    }
  }
  "mark@holon.ts.net"
}

///|
pub fn strip_query(path : String) -> String {
  match path.find("?") {
    Some(idx) => path.clamped_view(start=0, end=idx).to_owned()
    None => path
  }
}
