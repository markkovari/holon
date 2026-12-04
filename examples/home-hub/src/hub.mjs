// Core hub + NATS bridge router speaking the WIT home:plugin@0.1.0 contract.

export function stateEquals(a, b) {
  if (!a || !b || a.tag !== b.tag) return false;
  if (a.tag === "unavailable") return true;
  return a.val === b.val;
}

export class HomeHub {
  constructor({ publishNats } = {}) {
    this.entities = new Map();
    this.states = new Map();
    this.entityPlugin = new Map();
    this.wasmPlugins = new Map();
    this.automations = [];
    this.publishNats = publishNats ?? (() => {});
  }

  /** Register an in-process Wasm plugin (implements home:plugin/home-plugin). */
  registerWasmPlugin(plugin) {
    const manifest = plugin.manifest();
    this.wasmPlugins.set(manifest.id, plugin);
    const entities = plugin.discover();
    this.registerEntities(manifest.id, entities);
    const states = plugin.poll();
    this.reportStates(manifest.id, states);
    return manifest;
  }

  /** Host import: home:plugin/host.register-entities */
  registerEntities(pluginId, entities) {
    for (const e of entities) {
      this.entities.set(e.entityId, e);
      this.entityPlugin.set(e.entityId, pluginId);
    }
  }

  /** Host import: home:plugin/host.report-states */
  reportStates(pluginId, states) {
    for (const s of states) {
      const prev = this.states.get(s.entityId);
      this.states.set(s.entityId, s);
      this.publishNats(`home.state.${s.entityId}`, {
        meta: { pluginId, sentAtMs: Date.now() },
        state: s,
      });
      this.#evaluateAutomations(s, prev);
    }
  }

  /** Handle incoming NATS message on home.discovery.* or home.state.* */
  handleNatsMessage(subject, payload) {
    if (subject.startsWith("home.discovery.")) {
      this.registerEntities(payload.meta.pluginId, payload.entities);
      return;
    }
    if (subject.startsWith("home.state.")) {
      const s = payload.state;
      const prev = this.states.get(s.entityId);
      this.states.set(s.entityId, s);
      this.#evaluateAutomations(s, prev);
    }
  }

  /** Call a service on either an in-process Wasm plugin or a NATS-bridged plugin. */
  async callService(call) {
    const pluginId = this.entityPlugin.get(call.entityId);
    if (!pluginId) {
      throw new Error(`unknown_entity:${call.entityId}`);
    }
    const wasm = this.wasmPlugins.get(pluginId);
    if (wasm) {
      const nextState = wasm.callService(call);
      this.reportStates(pluginId, [nextState]);
      return nextState;
    }
    // Route over NATS: home.cmd.<plugin_id>.<service>
    this.publishNats(`home.cmd.${pluginId}.${call.service}`, {
      meta: { pluginId, sentAtMs: Date.now() },
      call,
    });
    return null;
  }

  addAutomation(rule) {
    this.automations.push(rule);
  }

  #evaluateAutomations(nextState, prevState) {
    for (const rule of this.automations) {
      if (rule.trigger.entityId !== nextState.entityId) continue;
      if (!stateEquals(nextState.state, rule.trigger.to)) continue;
      if (prevState && stateEquals(prevState.state, rule.trigger.to)) continue;
      for (const action of rule.actions) {
        void this.callService(action);
      }
    }
  }
}
