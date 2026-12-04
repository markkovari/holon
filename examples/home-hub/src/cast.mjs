import tls from "node:tls";

// Minimal zero-dependency CastV2 client (TLS port 8009, 4-byte BE length + protobuf CastMessage).
function encodeVarint(n) {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Buffer.from(out);
}

function encodeField(fieldNum, wireType, buf) {
  const tag = encodeVarint((fieldNum << 3) | wireType);
  if (wireType === 0) return Buffer.concat([tag, buf]);
  return Buffer.concat([tag, encodeVarint(buf.length), buf]);
}

function encodeCastMessage({ sourceId = "sender-0", destinationId = "receiver-0", namespace, payload }) {
  const parts = [
    encodeField(1, 0, encodeVarint(0)), // protocol_version = CASTV2_1_0 (0)
    encodeField(2, 2, Buffer.from(sourceId, "utf8")),
    encodeField(3, 2, Buffer.from(destinationId, "utf8")),
    encodeField(4, 2, Buffer.from(namespace, "utf8")),
    encodeField(5, 0, encodeVarint(0)), // payload_type = STRING (0)
    encodeField(6, 2, Buffer.from(JSON.stringify(payload), "utf8")),
  ];
  const body = Buffer.concat(parts);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length, 0);
  return Buffer.concat([len, body]);
}

function decodeCastMessage(buf) {
  let i = 0;
  const readVarint = () => {
    let res = 0;
    let shift = 0;
    while (i < buf.length) {
      const b = buf[i++];
      res |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res;
      shift += 7;
    }
    return res;
  };
  const out = {};
  while (i < buf.length) {
    const tag = readVarint();
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 0) {
      const val = readVarint();
      if (field === 1) out.protocolVersion = val;
      if (field === 5) out.payloadType = val;
    } else if (wire === 2) {
      const len = readVarint();
      const slice = buf.subarray(i, i + len);
      i += len;
      if (field === 2) out.sourceId = slice.toString("utf8");
      if (field === 3) out.destinationId = slice.toString("utf8");
      if (field === 4) out.namespace = slice.toString("utf8");
      if (field === 6) out.payloadUtf8 = slice.toString("utf8");
    } else {
      break;
    }
  }
  return out;
}

export async function castCommand(host, port = 8009, action = "status", level = null) {
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host, port, rejectUnauthorized: false }, () => {
      sock.write(
        encodeCastMessage({
          namespace: "urn:x-cast:com.google.cast.tp.connection",
          payload: { type: "CONNECT" },
        }),
      );
      if (action === "set_volume" && typeof level === "number") {
        const clamped = Math.max(0, Math.min(1, level));
        sock.write(
          encodeCastMessage({
            namespace: "urn:x-cast:com.google.cast.receiver",
            payload: { type: "SET_VOLUME", volume: { level: clamped }, requestId: 1 },
          }),
        );
      } else if (action === "set_mute" && typeof level === "boolean") {
        sock.write(
          encodeCastMessage({
            namespace: "urn:x-cast:com.google.cast.receiver",
            payload: { type: "SET_VOLUME", volume: { muted: level }, requestId: 1 },
          }),
        );
      } else {
        sock.write(
          encodeCastMessage({
            namespace: "urn:x-cast:com.google.cast.receiver",
            payload: { type: "GET_STATUS", requestId: 1 },
          }),
        );
      }
    });

    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error("cast_timeout"));
    }, 3500);

    let acc = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 4) {
        const msgLen = acc.readUInt32BE(0);
        if (acc.length < 4 + msgLen) break;
        const body = acc.subarray(4, 4 + msgLen);
        acc = acc.subarray(4 + msgLen);
        const msg = decodeCastMessage(body);
        if (msg.namespace === "urn:x-cast:com.google.cast.receiver" && msg.payloadUtf8) {
          const json = JSON.parse(msg.payloadUtf8);
          if (json.type === "RECEIVER_STATUS") {
            clearTimeout(timer);
            sock.end();
            resolve(json.status?.volume ?? null);
            return;
          }
        }
      }
    });

    sock.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , host, action = "status", levelArg] = process.argv;
  const level = levelArg !== undefined ? Number(levelArg) : null;
  castCommand(host, 8009, action, level)
    .then((vol) => console.log(JSON.stringify({ ok: true, volume: vol })))
    .catch((err) => {
      console.error(JSON.stringify({ ok: false, error: err.message }));
      process.exit(1);
    });
}
