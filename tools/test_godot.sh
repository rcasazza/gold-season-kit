#!/bin/sh
# Runs the addon's GUT tests headless. Needs Godot 4.7+ and tools/fetch_godot_deps.sh run once.
#   GODOT=/path/to/godot tools/test_godot.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GODOT=${GODOT:-godot}
if [ ! -d "$ROOT/godot/addons/gut" ] || [ ! -d "$ROOT/godot/addons/com.heroiclabs.nakama" ]; then
  echo "error: run tools/fetch_godot_deps.sh first" >&2
  exit 1
fi
# Import first so class_name globals resolve on a fresh checkout.
"$GODOT" --headless --path "$ROOT/godot" --import >/dev/null 2>&1 || true
exec "$GODOT" --headless --path "$ROOT/godot" -s addons/gut/gut_cmdln.gd -gdir=res://test -gexit
