#!/bin/sh
# Runs the demo's GUT tests headless. Needs GODOT set and the demo's deps fetched
# (tools/fetch_godot_deps.sh demo/gold_rush_lite).
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GODOT=${GODOT:-godot}
DEMO="$ROOT/demo/gold_rush_lite"
"$GODOT" --headless --path "$DEMO" --import >/dev/null 2>&1 || true
exec "$GODOT" --headless --path "$DEMO" -s addons/gut/gut_cmdln.gd -gdir=res://test -ginclude_subdirs -gexit
