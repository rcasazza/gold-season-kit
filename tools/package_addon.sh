#!/bin/sh
# Builds the drop-in addon zip attached to GitHub releases:
#   dist/season_kit-v<version>.zip  ->  addons/season_kit/..., LICENSE, NOTICE
# The Nakama Godot client is not included; install it from its own release.
# Usage: sh tools/package_addon.sh        (needs zip)
set -eu
ROOT=${SEASON_KIT_ROOT:-$(cd "$(dirname "$0")/.." && pwd)}
SRC="$ROOT/godot/addons/season_kit"
if [ ! -f "$SRC/plugin.cfg" ]; then
  echo "error: $SRC/plugin.cfg not found" >&2
  exit 1
fi
VERSION=$(sed -n 's/^version="\([^"]*\)"$/\1/p' "$SRC/plugin.cfg")
if [ -z "$VERSION" ]; then
  echo "error: no version in $SRC/plugin.cfg" >&2
  exit 1
fi
command -v zip >/dev/null 2>&1 || { echo "error: zip is not installed" >&2; exit 1; }
OUT="$ROOT/dist/season_kit-v$VERSION.zip"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/addons" "$ROOT/dist"
cp -R "$SRC" "$TMP/addons/season_kit"
cp "$ROOT/LICENSE" "$ROOT/NOTICE" "$TMP/"
rm -f "$OUT"
(cd "$TMP" && zip -qrX "$OUT" addons LICENSE NOTICE -x '*.DS_Store')
echo "$OUT"
