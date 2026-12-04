# Home Hub — Capability-Secured Home Assistant Alternative

A **WIT-first, NATS-capable** smart home hub built on two transports sharing one canonical schema ([`components/home-hub-core/wit/home-plugin.wit`](../../components/home-hub-core/wit/home-plugin.wit)):

1. **In-process Wasm plugins (`home:plugin/home-plugin@0.1.0`)**:
   - Sandboxed via capability-based WIT imports (`host::register-entities`, `host::report-states`, `host::get-config`).
   - Ideal for HTTP/cloud/logic integrations (Weather, Shelly HTTP, Hue, Webhooks, Automations).
2. **NATS-bridged hardware daemons (`home:plugin/nats-bridge@0.1.0`)**:
   - Out-of-process bridges (Zigbee2MQTT, Z-Wave, BLE, Matter, Raspberry Pi GPIO) connect outbound to self-hosted or managed NATS.
   - Subjects:
     - `home.discovery.<plugin_id>` → `discovery-msg`
     - `home.state.<entity_id>` → `state-msg`
     - `home.cmd.<plugin_id>.<service>` → `command-msg`

## Running the prototype tests

```bash
node --test examples/home-hub/test/hub.test.mjs
```
