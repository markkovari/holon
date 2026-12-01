import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { HomeHub } from "./hub.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

export function createDemoHub() {
  const eventLog = [];
  const hub = new HomeHub({
    publishNats: (subject, payload) => {
      eventLog.unshift({ ts: Date.now(), subject, payload });
      if (eventLog.length > 50) eventLog.length = 50;
    },
  });

  // In-process Wasm-style plugin: lights & climate
  const lightStates = {
    "light.living_room_lamp": { on: true, brightness: 190 },
    "light.hallway_ceiling": { on: false, brightness: 255 },
    "climate.living_room": { temp: 21.5, target: 22.0 },
  };
  hub.registerWasmPlugin({
    manifest: () => ({
      id: "home-wasm-core",
      name: "Core Lights & Climate (Wasm)",
      version: "0.1.0",
      domains: ["light", "climate"],
      configSchemaJson: "{}",
    }),
    discover: () => [
      {
        entityId: "light.living_room_lamp",
        domain: "light",
        name: "Living Room Lamp",
        area: "Living Room",
        supportedFeatures: ["brightness"],
      },
      {
        entityId: "light.hallway_ceiling",
        domain: "light",
        name: "Hallway Ceiling",
        area: "Hallway",
        supportedFeatures: ["brightness"],
      },
      {
        entityId: "climate.living_room",
        domain: "climate",
        name: "Living Room Thermostat",
        area: "Living Room",
        unitOfMeasurement: "°C",
        supportedFeatures: ["target_temperature"],
      },
    ],
    poll: () => [
      {
        entityId: "light.living_room_lamp",
        state: { tag: "on-off", val: lightStates["light.living_room_lamp"].on },
        attributes: [{ key: "brightness", val: { tag: "int-val", val: lightStates["light.living_room_lamp"].brightness } }],
        updatedAtMs: Date.now(),
      },
      {
        entityId: "light.hallway_ceiling",
        state: { tag: "on-off", val: lightStates["light.hallway_ceiling"].on },
        attributes: [{ key: "brightness", val: { tag: "int-val", val: lightStates["light.hallway_ceiling"].brightness } }],
        updatedAtMs: Date.now(),
      },
      {
        entityId: "climate.living_room",
        state: { tag: "numeric", val: lightStates["climate.living_room"].temp },
        attributes: [{ key: "target", val: { tag: "float-val", val: lightStates["climate.living_room"].target } }],
        updatedAtMs: Date.now(),
      },
    ],
    callService: (call) => {
      if (call.entityId.startsWith("light.")) {
        const st = lightStates[call.entityId];
        if (call.service === "turn_on") st.on = true;
        if (call.service === "turn_off") st.on = false;
        if (call.service === "toggle") st.on = !st.on;
        const b = call.params.find((p) => p.key === "brightness");
        if (b?.val.tag === "int-val") st.brightness = b.val.val;
        return {
          entityId: call.entityId,
          state: { tag: "on-off", val: st.on },
          attributes: [{ key: "brightness", val: { tag: "int-val", val: st.brightness } }],
          updatedAtMs: Date.now(),
        };
      }
      if (call.entityId === "climate.living_room") {
        const t = call.params.find((p) => p.key === "temperature");
        if (t?.val.tag === "float-val") lightStates["climate.living_room"].target = t.val.val;
        return {
          entityId: call.entityId,
          state: { tag: "numeric", val: lightStates["climate.living_room"].temp },
          attributes: [{ key: "target", val: { tag: "float-val", val: lightStates["climate.living_room"].target } }],
          updatedAtMs: Date.now(),
        };
      }
      throw new Error(`unsupported:${call.entityId}`);
    },
  });

  // NATS-bridged Zigbee2MQTT devices
  hub.handleNatsMessage("home.discovery.zigbee2mqtt", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    entities: [
      {
        entityId: "binary_sensor.hallway_motion",
        domain: "binary-sensor",
        name: "Hallway Motion",
        area: "Hallway",
        supportedFeatures: [],
      },
      {
        entityId: "switch.coffee_grinder",
        domain: "switch",
        name: "Espresso Grinder",
        area: "Kitchen",
        supportedFeatures: [],
      },
      {
        entityId: "sensor.kitchen_power",
        domain: "sensor",
        name: "Kitchen Power",
        area: "Kitchen",
        unitOfMeasurement: "W",
        supportedFeatures: [],
      },
    ],
  });

  hub.handleNatsMessage("home.state.binary_sensor.hallway_motion", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    state: { entityId: "binary_sensor.hallway_motion", state: { tag: "on-off", val: false }, attributes: [], updatedAtMs: Date.now() },
  });
  hub.handleNatsMessage("home.state.switch.coffee_grinder", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    state: { entityId: "switch.coffee_grinder", state: { tag: "on-off", val: false }, attributes: [], updatedAtMs: Date.now() },
  });
  hub.handleNatsMessage("home.state.sensor.kitchen_power", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    state: { entityId: "sensor.kitchen_power", state: { tag: "numeric", val: 42 }, attributes: [], updatedAtMs: Date.now() },
  });

  hub.addAutomation({
    id: "auto_hallway_motion",
    name: "Hallway motion → Turn on ceiling light",
    trigger: { entityId: "binary_sensor.hallway_motion", to: { tag: "on-off", val: true } },
    actions: [{ entityId: "light.hallway_ceiling", service: "turn_on", params: [{ key: "brightness", val: { tag: "int-val", val: 255 } }] }],
  });

  return { hub, eventLog };
}

export function createServer() {
  const { hub, eventLog } = createDemoHub();
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(INDEX_HTML);
      return;
    }
    if (req.method === "GET" && url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, entities: hub.entities.size }));
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/states") {
      const items = Array.from(hub.entities.values()).map((e) => ({
        ...e,
        pluginId: hub.entityPlugin.get(e.entityId),
        current: hub.states.get(e.entityId) ?? null,
      }));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ entities: items, automations: hub.automations, events: eventLog }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/services") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const next = await hub.callService(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, state: next }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/nats/simulate") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const { subject, payload } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      hub.handleNatsMessage(subject, payload);
      eventLog.unshift({ ts: Date.now(), subject, payload });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/scan") {
      const found = await scanLocalNetwork();
      if (found.entities.length > 0) {
        hub.handleNatsMessage("home.discovery.lan-scanner", {
          meta: { pluginId: "lan-scanner", sentAtMs: Date.now() },
          entities: found.entities,
        });
        for (const st of found.states) {
          hub.handleNatsMessage(`home.state.${st.entityId}`, {
            meta: { pluginId: "lan-scanner", sentAtMs: Date.now() },
            state: st,
          });
        }
        eventLog.unshift({
          ts: Date.now(),
          subject: "home.discovery.lan-scanner",
          payload: { count: found.entities.length, sources: found.sources },
        });
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, discovered: found.entities.length, devices: found.devices, sources: found.sources }));
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });
}

async function browseMdns(serviceType, domainHint, timeoutMs = 1200) {
  try {
    const { stdout } = await execFileAsync("dns-sd", ["-B", serviceType, "local."], {
      timeout: timeoutMs,
      killSignal: "SIGTERM",
    }).catch((err) => ({ stdout: err.stdout ?? "" }));
    const lines = String(stdout).split("\n");
    const results = [];
    for (const line of lines) {
      if (!line.includes("Add")) continue;
      const parts = line.trim().split(/\s{2,}|\t+/);
      const name = parts[parts.length - 1]?.trim();
      if (!name || name === "Instance Name") continue;
      results.push({ name, serviceType, domain: domainHint });
    }
    return results;
  } catch {
    return [];
  }
}

async function scanLocalNetwork() {
  const mdnsTypes = [
    ["_hap._tcp", "switch", "HomeKit"],
    ["_matter._tcp", "switch", "Matter"],
    ["_googlecast._tcp", "media-player", "Google Cast"],
    ["_airplay._tcp", "media-player", "AirPlay"],
    ["_hue._tcp", "light", "Philips Hue"],
    ["_sonos._tcp", "media-player", "Sonos"],
  ];
  const mdnsBatches = await Promise.all(mdnsTypes.map(([t, d, lbl]) => browseMdns(t, d).then((r) => r.map((x) => ({ ...x, label: lbl })))));
  const devices = [];
  const seen = new Set();
  for (const batch of mdnsBatches) {
    for (const item of batch) {
      const key = `${item.serviceType}:${item.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      devices.push(item);
    }
  }

  let arpCount = 0;
  try {
    const { stdout } = await execFileAsync("arp", ["-a"], { timeout: 1500 });
    arpCount = String(stdout).split("\n").filter((l) => l.includes(" at ") && !l.includes("(incomplete)")).length;
  } catch {
    // ignore
  }

  const entities = devices.map((d) => {
    const slug = d.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 36) || "device";
    const entityId = `${d.domain}.${slug}`;
    return {
      entityId,
      domain: d.domain,
      name: `${d.name} (${d.label})`,
      area: "LAN Discovered",
      supportedFeatures: [],
    };
  });

  const states = entities.map((e) => ({
    entityId: e.entityId,
    state: { tag: "text", val: "online" },
    attributes: [],
    updatedAtMs: Date.now(),
  }));

  return {
    devices,
    entities,
    states,
    sources: { mdnsServicesChecked: mdnsTypes.length, mdnsFound: devices.length, arpNeighbors: arpCount },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8790);
  createServer().listen(port, "127.0.0.1", () => {
    console.log(`Home Hub listening on http://127.0.0.1:${port}`);
  });
}
