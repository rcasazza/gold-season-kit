#!/bin/sh
# Builds the drop-in addon zip attached to GitHub releases:
#   dist/season_kit-v<version>.zip  ->  addons/season_kit/... (LICENSE and NOTICE inside)
# `addons/` is the only top-level entry, so unzipping into a project (or installing through
# the Godot Asset Library, which never strips a lone `addons/` root) puts the addon at
# res://addons/season_kit and writes nothing else into the project.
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
for f in LICENSE NOTICE; do
  if [ ! -f "$SRC/$f" ]; then
    echo "error: $SRC/$f is missing (copy it from the repository root)" >&2
    exit 1
  fi
done
command -v zip >/dev/null 2>&1 || { echo "error: zip is not installed" >&2; exit 1; }
OUT="$ROOT/dist/season_kit-v$VERSION.zip"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/addons" "$ROOT/dist"
cp -R "$SRC" "$TMP/addons/season_kit"
rm -f "$OUT"
(cd "$TMP" && zip -qrX "$OUT" addons -x '*.DS_Store')
echo "$OUT"
