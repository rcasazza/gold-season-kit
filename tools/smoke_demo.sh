#!/bin/sh
# Headless smoke test of the demo against a running stack in dev mode: logs in with a new
# device, plays a 10 s autoplay round, submits, opens the season panel, claims the daily
# reward. Exits 0 on success.
#   GODOT=/path/to/godot NAKAMA_PORT=7350 tools/smoke_demo.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GODOT=${GODOT:-godot}
DEMO="$ROOT/demo/gold_rush_lite"
if [ ! -d "$DEMO/addons/com.heroiclabs.nakama" ]; then
  echo "error: run tools/fetch_godot_deps.sh demo/gold_rush_lite first" >&2
  exit 1
fi
"$GODOT" --headless --path "$DEMO" --import >/dev/null 2>&1 || true
exec "$GODOT" --headless --path "$DEMO" -- --smoke --autoplay --round-seconds=10 --rng-seed=7 \
  --device-id="smoke-$(date +%s)-$$"
