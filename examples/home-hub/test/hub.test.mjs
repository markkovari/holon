import test from "node:test";
import assert from "node:assert/strict";
import { HomeHub } from "../src/hub.mjs";
import { createServer } from "../src/server.mjs";

function makeMockLightPlugin() {
  let on = false;
  let brightness = 200;
  return {
    manifest() {
      return {
        id: "mock-lights",
        name: "Mock Lights",
        version: "0.1.0",
        domains: ["light"],
        configSchemaJson: "{}",
      };
    },
    discover() {
      return [
        {
          entityId: "light.hallway_ceiling",
          domain: "light",
          name: "Hallway Ceiling",
          area: "hallway",
          supportedFeatures: ["brightness"],
        },
      ];
    },
    poll() {
      return [
        {
          entityId: "light.hallway_ceiling",
          state: { tag: "on-off", val: on },
          attributes: [{ key: "brightness", val: { tag: "int-val", val: brightness } }],
          updatedAtMs: Date.now(),
        },
      ];
    },
    callService(call) {
      if (call.service === "turn_on") on = true;
      else if (call.service === "turn_off") on = false;
      const b = call.params.find((p) => p.key === "brightness");
      if (b?.val.tag === "int-val") brightness = b.val.val;
      return this.poll()[0];
    },
  };
}

test("hybrid WIT + NATS hub routes discovery, state, automations, and service calls", async () => {
  const published = [];
  const hub = new HomeHub({
    publishNats: (subject, payload) => published.push({ subject, payload }),
  });

  // 1. Register an in-process Wasm plugin
  hub.registerWasmPlugin(makeMockLightPlugin());
  assert.equal(hub.states.get("light.hallway_ceiling").state.val, false);

  // 2. Register a NATS-bridged Zigbee motion sensor via home.discovery.<plugin_id>
  hub.handleNatsMessage("home.discovery.zigbee2mqtt", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    entities: [
      {
        entityId: "binary_sensor.hallway_motion",
        domain: "binary-sensor",
        name: "Hallway Motion",
        area: "hallway",
        supportedFeatures: [],
      },
    ],
  });

  // 3. Automation: motion -> turn on hallway light
  hub.addAutomation({
    trigger: { entityId: "binary_sensor.hallway_motion", to: { tag: "on-off", val: true } },
    actions: [
      {
        entityId: "light.hallway_ceiling",
        service: "turn_on",
        params: [{ key: "brightness", val: { tag: "int-val", val: 255 } }],
      },
    ],
  });

  // 4. NATS state event triggers automation -> calls Wasm plugin -> publishes new state to NATS
  hub.handleNatsMessage("home.state.binary_sensor.hallway_motion", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    state: {
      entityId: "binary_sensor.hallway_motion",
      state: { tag: "on-off", val: true },
      attributes: [],
      updatedAtMs: Date.now(),
    },
  });

  const lightState = hub.states.get("light.hallway_ceiling");
  assert.equal(lightState.state.val, true);
  assert.equal(lightState.attributes[0].val.val, 255);
  assert.ok(published.some((m) => m.subject === "home.state.light.hallway_ceiling"));

  // 5. Service call to a NATS-bridged entity publishes to home.cmd.<plugin_id>.<service>
  hub.handleNatsMessage("home.discovery.zigbee2mqtt", {
    meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
    entities: [
      {
        entityId: "switch.coffee_grinder",
        domain: "switch",
        name: "Coffee Grinder",
        area: "kitchen",
        supportedFeatures: [],
      },
    ],
  });
  await hub.callService({ entityId: "switch.coffee_grinder", service: "turn_on", params: [] });
  assert.ok(published.some((m) => m.subject === "home.cmd.zigbee2mqtt.turn_on"));
});

test("HTTP server serves dashboard UI, /api/states, and NATS simulation", async () => {
  const srv = createServer();
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const html = await fetch(`${base}/`);
    assert.equal(html.status, 200);
    assert.match(await html.text(), /Home Hub/);

    const states = await (await fetch(`${base}/api/states`)).json();
    assert.ok(states.entities.length >= 6);

    const sim = await fetch(`${base}/api/nats/simulate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        subject: "home.state.binary_sensor.hallway_motion",
        payload: {
          meta: { pluginId: "zigbee2mqtt", sentAtMs: Date.now() },
          state: { entityId: "binary_sensor.hallway_motion", state: { tag: "on-off", val: true }, attributes: [], updatedAtMs: Date.now() },
        },
      }),
    });
    assert.equal(sim.status, 200);

    const after = await (await fetch(`${base}/api/states`)).json();
    const hallway = after.entities.find((e) => e.entityId === "light.hallway_ceiling");
    assert.equal(hallway.current.state.val, true);
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
});
