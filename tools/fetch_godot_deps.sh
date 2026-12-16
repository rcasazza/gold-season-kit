#!/bin/sh
# Fetches the Godot addons the kit's Godot project needs, at pinned commits:
#   - Nakama Godot client v3.4.0 (Apache-2.0) -> <project>/addons/com.heroiclabs.nakama
#   - GUT v9.7.1 (MIT), tests only            -> <project>/addons/gut
# Usage: tools/fetch_godot_deps.sh [project_dir]   (default: godot)
#   e.g. tools/fetch_godot_deps.sh demo/gold_rush_lite
# Both are gitignored. Re-run to restore them; existing copies are replaced.
set -eu

ROOT=$(cd "$(dirname "$0")/.." && pwd)
PROJECT=${1:-godot}
case "$PROJECT" in /*) ;; *) PROJECT="$ROOT/$PROJECT" ;; esac
if [ ! -f "$PROJECT/project.godot" ]; then
  echo "error: $PROJECT is not a Godot project (no project.godot)" >&2
  exit 1
fi
ADDONS="$PROJECT/addons"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

fetch() {
  repo=$1; tag=$2; sha=$3; src=$4; dest=$5
  if ! git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$tag" "$repo" "$TMP/$dest"; then
    echo "error: could not clone $repo at $tag" >&2
    exit 1
  fi
  got=$(git -C "$TMP/$dest" rev-parse HEAD)
  if [ "$got" != "$sha" ]; then
    echo "error: $repo $tag is $got, expected $sha" >&2
    exit 1
  fi
  rm -rf "$ADDONS/$dest"
  cp -R "$TMP/$dest/$src" "$ADDONS/$dest"
  echo "$dest: $tag ($sha)"
}

mkdir -p "$ADDONS"
fetch https://github.com/heroiclabs/nakama-godot.git v3.4.0 14b7f7078a9822c15b0424624e4c883c87730cee addons/com.heroiclabs.nakama com.heroiclabs.nakama
fetch https://github.com/bitwes/Gut.git v9.7.1 aeb5d4f3f7f0a6c9b5e178876d6c99b791fda605 addons/gut gut
