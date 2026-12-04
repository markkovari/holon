# Golden App Starter Template

This is the golden starter template for Holon internal self-service apps.

## Available WIT Interfaces
- `wasi:http/incoming-handler@0.2.0` — HTTP entrypoint (`/healthz`, `/`, `/api/*`)
- `wasi:config/store@0.2.0-rc.1` — App configuration
- `ui:assets/files@0.1.0` — Embedded SPA static assets (optional)
- `records:store` — Scoped per-app KV store (never use a guest-supplied string as a namespace selector; ADR-0023)
- `auth:identity/authorizer` — Tailscale + Google OAuth/OIDC caller identity
- `analytics:query/reader` — Read-only named views (Postgres / ClickHouse / DuckDB)
- `org:workforce/pulse`, `org:delivery/metrics` — Typed domain facades

## Capability Policy (`readonly-app` default)
- **Allowed:** `wasi:http/incoming-handler`, `wasi:config/store`, `ui:assets/files`, `records:store`, `auth:identity/authorizer`, `analytics:query/reader`, `org:workforce/pulse`, `org:delivery/metrics`.
- **Blocked:** `wasi:http/outgoing-handler` (ambient outbound HTTP), `git:forge/*`, `comp:secrets/*`, native process spawning.

## Verification
```bash
cargo build --target wasm32-wasip2 --release
./gate.sh
```
