#!/bin/sh
# Copies the season_kit addon from godot/addons into the demo project (a copy, not a
# symlink, so it works on every OS). With --check, changes nothing and exits 1 if the
# demo's copy differs from the source.
set -eu
ROOT=${SEASON_KIT_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}
SRC="$ROOT/godot/addons/season_kit"
DEST="$ROOT/demo/gold_rush_lite/addons/season_kit"

if [ "${1:-}" = "--check" ]; then
  if diff -r "$SRC" "$DEST" >/dev/null 2>&1; then
    echo "demo addon copy is in sync"
    exit 0
  fi
  echo "error: demo/gold_rush_lite/addons/season_kit differs from godot/addons/season_kit; run tools/sync_addon.sh" >&2
  exit 1
fi

mkdir -p "$(dirname "$DEST")"
rm -rf "$DEST"
cp -R "$SRC" "$DEST"
echo "copied season_kit into demo/gold_rush_lite/addons"
