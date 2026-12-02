import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import dgram from "node:dgram";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { castCommand } from "./cast.mjs";
import { HomeHub } from "./hub.mjs";
import { createWeatherPlugin } from "./weather.mjs";

const execFileAsync = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = fs.readFileSync(path.join(__dirname, "../public/index.html"), "utf8");

export function createServer({ scanOnBoot = true } = {}) {
  const eventLog = [];
  const hub = new HomeHub({
    publishNats: (subject, payload) => {
      eventLog.unshift({ ts: Date.now(), subject, payload });
      if (eventLog.length > 50) eventLog.length = 50;
    },
  });

  const castTargets = new Map();
  const weatherPlugin = createWeatherPlugin();
  hub.registerEntities(weatherPlugin.manifest().id, weatherPlugin.discover());

  // Route automation-triggered service calls to Cast devices when applicable
  const origCallService = hub.callService.bind(hub);
  hub.callService = async (call) => {
    const target = castTargets.get(call.entityId);
    if (target) {
      if (call.service === "volume_set" || call.service === "volume_mute") {
        const vol =
          call.service === "volume_mute"
            ? await castCommand(target.host, target.port, "set_mute", Boolean(call.params?.find((p) => p.key === "muted")?.val?.val))
            : await castCommand(target.host, target.port, "set_volume", Number(call.params?.find((p) => p.key === "level")?.val?.val ?? 0.5));
        const pct = Math.round((vol?.level ?? 0) * 100);
        const isMuted = Boolean(vol?.muted);
        const next = {
          entityId: call.entityId,
          state: { tag: "text", val: isMuted ? `muted (${pct}%)` : `vol ${pct}%` },
          attributes: [
            { key: "volume", val: { tag: "int-val", val: pct } },
            { key: "muted", val: { tag: "bool-val", val: isMuted } },
          ],
          updatedAtMs: Date.now(),
        };
        hub.handleNatsMessage(`home.state.${call.entityId}`, {
          meta: { pluginId: "mdns-scanner", sentAtMs: Date.now() },
          state: next,
        });
        eventLog.unshift({ ts: Date.now(), subject: `home.cmd.cast.${call.service}`, payload: { entityId: call.entityId, level: pct, muted: isMuted } });
        return next;
      }
      if (call.service === "alarm_chime") {
        const vol = await castCommand(target.host, target.port, "set_volume", 0.65);
        const pct = Math.round((vol?.level ?? 0.65) * 100);
        const next = {
          entityId: call.entityId,
          state: { tag: "text", val: `alarm (${pct}%)` },
          attributes: [
            { key: "volume", val: { tag: "int-val", val: pct } },
            { key: "muted", val: { tag: "bool-val", val: false } },
          ],
          updatedAtMs: Date.now(),
        };
        hub.handleNatsMessage(`home.state.${call.entityId}`, {
          meta: { pluginId: "mdns-scanner", sentAtMs: Date.now() },
          state: next,
        });
        eventLog.unshift({ ts: Date.now(), subject: "home.cmd.cast.alarm_chime", payload: { entityId: call.entityId, level: pct } });
        return next;
      }
    }
    return origCallService(call);
  };

  const refreshWeather = async () => {
    const states = await weatherPlugin.poll();
    hub.reportStates(weatherPlugin.manifest().id, states);
  };

  const runScan = async () => {
    const [found] = await Promise.all([scanLocalNetwork(), refreshWeather()]);
    for (const [eid, target] of found.castTargets.entries()) {
      castTargets.set(eid, target);
    }
    const byPlugin = new Map();
    for (const e of found.entities) {
      const pid = e.pluginId ?? "lan-scanner";
      if (!byPlugin.has(pid)) byPlugin.set(pid, []);
      const { pluginId: _pid, ...desc } = e;
      byPlugin.get(pid).push(desc);
    }
    for (const [pluginId, entities] of byPlugin.entries()) {
      hub.handleNatsMessage(`home.discovery.${pluginId}`, {
        meta: { pluginId, sentAtMs: Date.now() },
        entities,
      });
      eventLog.unshift({
        ts: Date.now(),
        subject: `home.discovery.${pluginId}`,
        payload: { count: entities.length },
      });
    }
    for (const st of found.states) {
      const pluginId = st.pluginId ?? "lan-scanner";
      const { pluginId: _pid, ...state } = st;
      hub.handleNatsMessage(`home.state.${state.entityId}`, {
        meta: { pluginId, sentAtMs: Date.now() },
        state,
      });
    }
    return found;
  };

  const checkConditions = (conditions = []) => {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    for (const c of conditions) {
      if (c.kind === "time_window" && c.after && c.before) {
        if (c.after <= c.before) {
          if (hhmm < c.after || hhmm > c.before) return false;
        } else if (hhmm < c.after && hhmm > c.before) {
          return false;
        }
      }
      if (c.kind === "entity_state" && c.entityId) {
        const st = hub.states.get(c.entityId)?.state;
        const expected = c.is === "on";
        if (!st || st.tag !== "on-off" || st.val !== expected) return false;
      }
    }
    return true;
  };

  const executeRule = async (rule, reason = "auto") => {
    if (!rule.enabled) return false;
    if (reason !== "manual" && !checkConditions(rule.conditions)) return false;
    rule.lastRunAt = Date.now();
    for (const action of rule.actions) {
      await hub.callService(action);
    }
    eventLog.unshift({
      ts: Date.now(),
      subject: "home.automation.triggered",
      payload: { id: rule.id, name: rule.name, reason },
    });
    return true;
  };

  // Real 15-second scheduler for daily time-of-day and interval triggers
  let lastMinuteKey = "";
  const scheduler = setInterval(() => {
    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const minKey = `${now.toDateString()}:${hhmm}`;
    const isNewMinute = minKey !== lastMinuteKey;
    if (isNewMinute) lastMinuteKey = minKey;

    for (const rule of hub.automations) {
      if (!rule.enabled) continue;
      if (rule.trigger?.kind === "time" && isNewMinute && rule.trigger.at === hhmm) {
        void executeRule(rule, "schedule");
      } else if (rule.trigger?.kind === "interval") {
        const everyMs = Math.max(1, Number(rule.trigger.minutes || 30)) * 60_000;
        if (!rule.lastRunAt || Date.now() - rule.lastRunAt >= everyMs) {
          void executeRule(rule, "interval");
        }
      }
    }
  }, 15_000);
  scheduler.unref();

  if (scanOnBoot) {
    void runScan();
  }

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
    if (req.method === "GET" && url.pathname === "/api/automations") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ automations: hub.automations }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/automations") {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const rule = {
        id: `auto_${Date.now().toString(36)}`,
        name: String(body.name || "Untitled automation"),
        enabled: true,
        trigger: body.trigger,
        conditions: Array.isArray(body.conditions) ? body.conditions : [],
        actions: Array.isArray(body.actions) ? body.actions : [],
        lastRunAt: null,
      };
      hub.addAutomation(rule);
      eventLog.unshift({ ts: Date.now(), subject: "home.automation.created", payload: { id: rule.id, name: rule.name } });
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, automation: rule }));
      return;
    }
    const toggleMatch = url.pathname.match(/^\/api\/automations\/([^/]+)\/toggle$/);
    if (req.method === "POST" && toggleMatch) {
      const rule = hub.automations.find((a) => a.id === toggleMatch[1]);
      if (!rule) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      rule.enabled = !rule.enabled;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, automation: rule }));
      return;
    }
    const runMatch = url.pathname.match(/^\/api\/automations\/([^/]+)\/run$/);
    if (req.method === "POST" && runMatch) {
      const rule = hub.automations.find((a) => a.id === runMatch[1]);
      if (!rule) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not_found" }));
        return;
      }
      await executeRule(rule, "manual");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    const delMatch = url.pathname.match(/^\/api\/automations\/([^/]+)$/);
    if (req.method === "DELETE" && delMatch) {
      const idx = hub.automations.findIndex((a) => a.id === delMatch[1]);
      if (idx >= 0) hub.automations.splice(idx, 1);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/scan") {
      const found = await runScan();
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

async function lookupMdns(name, serviceType, timeoutMs = 1200) {
  try {
    const { stdout } = await execFileAsync("dns-sd", ["-L", name, serviceType, "local."], {
      timeout: timeoutMs,
      killSignal: "SIGTERM",
    }).catch((err) => ({ stdout: err.stdout ?? "" }));
    const text = String(stdout);
    const hostMatch = text.match(/can be reached at\s+([^\s:]+):(\d+)/);
    const fnMatch = text.match(/\bfn=([^\n]+)/);
    const friendly = fnMatch ? fnMatch[1].replace(/\\ /g, " ").trim().split(/\s+(?:ca|st|bs|nf|rs)=/)[0] : null;
    if (!hostMatch) return null;
    return { host: hostMatch[1].replace(/\.$/, ""), port: Number(hostMatch[2]), friendly };
  } catch {
    return null;
  }
}

async function scanHidBatteries() {
  const map = new Map();
  try {
    const { stdout } = await execFileAsync("ioreg", ["-r", "-c", "AppleDeviceManagementHIDEventService", "-l"], {
      timeout: 2000,
    });
    let currentProduct = null;
    for (const line of String(stdout).split("\n")) {
      const prod = line.match(/"Product"\s*=\s*"([^"]+)"/);
      if (prod) currentProduct = prod[1].trim();
      const bat = line.match(/"BatteryPercent"\s*=\s*(\d+)/);
      if (bat && currentProduct) {
        map.set(currentProduct.toLowerCase(), `${bat[1]}%`);
      }
    }
  } catch {
    // ignore
  }
  return map;
}

async function scanBluetooth() {
  try {
    const [{ stdout }, hidBats] = await Promise.all([
      execFileAsync("system_profiler", ["SPBluetoothDataType", "-json"], { timeout: 3000 }),
      scanHidBatteries(),
    ]);
    const json = JSON.parse(String(stdout));
    const bt = json?.SPBluetoothDataType?.[0];
    if (!bt) return [];
    const results = [];
    const addGroup = (arr, connected) => {
      if (!Array.isArray(arr)) return;
      for (const item of arr) {
        for (const [name, info] of Object.entries(item)) {
          let battery =
            info?.device_batteryLevelMain ??
            info?.device_batteryLevel ??
            info?.device_batteryLevelLeft ??
            info?.device_batteryLevelRight ??
            null;
          if (!battery) {
            const lower = name.toLowerCase();
            for (const [prod, pct] of hidBats.entries()) {
              if (lower.includes(prod) || prod.includes(lower)) {
                battery = pct;
                break;
              }
            }
          }
          results.push({
            name,
            connected,
            address: info?.device_address ?? "",
            minorType: info?.device_minorType ?? "Bluetooth",
            battery,
          });
        }
      }
    };
    addGroup(bt.device_connected, true);
    addGroup(bt.device_not_connected, false);
    return results;
  } catch {
    return [];
  }
}

async function scanSsdp(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const found = new Map();
    const sock = dgram.createSocket("udp4");
    const timer = setTimeout(() => {
      try {
        sock.close();
      } catch {}
      resolve([...found.values()]);
    }, timeoutMs);

    sock.on("error", () => {
      clearTimeout(timer);
      try {
        sock.close();
      } catch {}
      resolve([]);
    });

    sock.on("message", (msg, rinfo) => {
      const text = msg.toString("utf8");
      const server = text.match(/^SERVER:\s*(.+)$/im)?.[1]?.trim() ?? "";
      const st = text.match(/^ST:\s*(.+)$/im)?.[1]?.trim() ?? "";
      if (!found.has(rinfo.address)) {
        found.set(rinfo.address, { ip: rinfo.address, server, st });
      }
    });

    const probe = Buffer.from(
      [
        "M-SEARCH * HTTP/1.1",
        "HOST: 239.255.255.250:1900",
        'MAN: "ssdp:discover"',
        "MX: 1",
        "ST: ssdp:all",
        "",
        "",
      ].join("\r\n"),
    );
    sock.bind(0, () => {
      try {
        sock.send(probe, 0, probe.length, 1900, "239.255.255.250");
      } catch {
        clearTimeout(timer);
        try {
          sock.close();
        } catch {}
        resolve([]);
      }
    });
  });
}

async function scanLocalNetwork() {
  const mdnsTypes = [
    ["_hap._tcp", "switch", "HomeKit"],
    ["_matter._tcp", "switch", "Matter"],
    ["_googlecast._tcp", "media-player", "Google Cast"],
    ["_airplay._tcp", "media-player", "AirPlay"],
    ["_hue._tcp", "light", "Philips Hue"],
    ["_sonos._tcp", "media-player", "Sonos"],
    ["_esphomelib._tcp", "sensor", "ESPHome"],
    ["_shelly._tcp", "switch", "Shelly"],
    ["_spotify-connect._tcp", "media-player", "Spotify"],
    ["_home-assistant._tcp", "sensor", "Home Assistant"],
    ["_ipp._tcp", "switch", "Printer"],
  ];
  const [mdnsBatches, btDevices, ssdpDevices] = await Promise.all([
    Promise.all(
      mdnsTypes.map(([t, d, lbl]) => browseMdns(t, d).then((r) => r.map((x) => ({ ...x, label: lbl })))),
    ),
    scanBluetooth(),
    scanSsdp(),
  ]);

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

  const entities = [];
  const states = [];
  const castTargets = new Map();
  const now = Date.now();
  const toSlug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 36) || "device";

  for (const d of devices) {
    const entityId = `${d.domain}.${toSlug(d.name)}`;
    let displayName = `${d.name} (${d.label})`;
    let stateVal = "online";
    const attrs = [];

    if (d.serviceType === "_googlecast._tcp") {
      const info = await lookupMdns(d.name, d.serviceType);
      if (info) {
        if (info.friendly) displayName = `${info.friendly} (Google Cast)`;
        castTargets.set(entityId, { host: info.host, port: info.port });
        const vol = await castCommand(info.host, info.port, "status").catch(() => null);
        if (vol && typeof vol.level === "number") {
          const pct = Math.round(vol.level * 100);
          stateVal = `vol ${pct}%`;
          attrs.push({ key: "volume", val: { tag: "int-val", val: pct } });
        }
      }
    }

    entities.push({
      pluginId: "mdns-scanner",
      entityId,
      domain: d.domain,
      name: displayName,
      area: "LAN / mDNS",
      supportedFeatures: attrs.length ? ["volume_set"] : [],
    });
    states.push({
      pluginId: "mdns-scanner",
      entityId,
      state: { tag: "text", val: stateVal },
      attributes: attrs,
      updatedAtMs: now,
    });
  }

  for (const b of btDevices) {
    const entityId = `sensor.bt_${toSlug(b.name)}`;
    entities.push({
      pluginId: "bluetooth-scanner",
      entityId,
      domain: "sensor",
      name: `${b.name} (Bluetooth)`,
      area: "Bluetooth",
      supportedFeatures: [],
    });
    states.push({
      pluginId: "bluetooth-scanner",
      entityId,
      state: { tag: "text", val: b.connected ? (b.battery ? `connected · ${b.battery}` : "connected") : "paired" },
      attributes: [],
      updatedAtMs: now,
    });
  }

  for (const s of ssdpDevices) {
    const entityId = `switch.upnp_${toSlug(s.ip)}`;
    entities.push({
      pluginId: "upnp-scanner",
      entityId,
      domain: "switch",
      name: `${s.server || s.ip} (UPnP)`,
      area: "LAN / UPnP",
      supportedFeatures: [],
    });
    states.push({
      pluginId: "upnp-scanner",
      entityId,
      state: { tag: "text", val: "online" },
      attributes: [],
      updatedAtMs: now,
    });
  }

  return {
    devices,
    entities,
    states,
    castTargets,
    sources: {
      mdnsServicesChecked: mdnsTypes.length,
      mdnsFound: devices.length,
      bluetoothFound: btDevices.length,
      ssdpFound: ssdpDevices.length,
      arpNeighbors: arpCount,
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT ?? 8790);
  createServer().listen(port, "127.0.0.1", () => {
    console.log(`Home Hub listening on http://127.0.0.1:${port}`);
  });
}
