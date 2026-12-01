// Canonical TypeScript types generated/mirrored from wit/home-plugin.wit (home:plugin@0.1.0).

export type Domain =
  | "light"
  | "switch"
  | "sensor"
  | "binary-sensor"
  | "climate"
  | "cover"
  | "lock"
  | "media-player"
  | "notify";

export type StateValue =
  | { tag: "on-off"; val: boolean }
  | { tag: "numeric"; val: number }
  | { tag: "text"; val: string }
  | { tag: "unavailable" };

export type AttributeValue =
  | { tag: "bool-val"; val: boolean }
  | { tag: "int-val"; val: number }
  | { tag: "float-val"; val: number }
  | { tag: "str-val"; val: string };

export interface Attribute {
  key: string;
  val: AttributeValue;
}

export interface EntityDescriptor {
  entityId: string;
  domain: Domain;
  name: string;
  area?: string;
  deviceId?: string;
  unitOfMeasurement?: string;
  supportedFeatures: string[];
}

export interface EntityState {
  entityId: string;
  state: StateValue;
  attributes: Attribute[];
  updatedAtMs: number;
}

export interface ServiceCall {
  entityId: string;
  service: string;
  params: Attribute[];
}

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  domains: Domain[];
  configSchemaJson: string;
}

export interface BridgeEnvelope {
  pluginId: string;
  sentAtMs: number;
}

export interface DiscoveryMsg {
  meta: BridgeEnvelope;
  entities: EntityDescriptor[];
}

export interface StateMsg {
  meta: BridgeEnvelope;
  state: EntityState;
}

export interface CommandMsg {
  meta: BridgeEnvelope;
  call: ServiceCall;
}
