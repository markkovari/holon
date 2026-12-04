#!/usr/bin/env bash
set -euo pipefail

APP_URL="${1:-http://127.0.0.1:3099}"
curl -sf "${APP_URL}/healthz" | grep -q '"status":"ok"'
echo "gate.sh passed for ${APP_URL}"
