#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT_DIR"

echo "[1/4] Building portal-domain (wasm32-wasip2)..."
cargo build --manifest-path components/Cargo.toml --target wasm32-wasip2 --release -p portal-domain

WASM_PATH="components/target/wasm32-wasip2/release/portal_domain.wasm"
test -f "$WASM_PATH"
echo "[2/4] Verified compiled artifact: $WASM_PATH"

echo "[3/4] Checking apps/portal.toml and templates/app-starter..."
test -f "apps/portal.toml"
test -f "templates/app-starter/AGENTS.md"
test -f "templates/app-starter/Cargo.toml"
test -f "templates/app-starter/wit/world.wit"
test -f "templates/app-starter/src/lib.rs"
test -x "templates/app-starter/gate.sh"

echo "[4/4] Static WIT policy check on starter template..."
if grep -q "wasi:http/outgoing-handler" templates/app-starter/wit/world.wit; then
  echo "FAIL: starter template must not import ambient wasi:http/outgoing-handler" >&2
  exit 1
fi

echo "PASS: portal gate.sh succeeded"
