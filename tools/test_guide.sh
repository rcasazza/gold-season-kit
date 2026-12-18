#!/bin/sh
# Runs every example in docs/godot-guide.md against a running stack in dev mode.
# Copies each ```gdscript block whose first line is "# res://<file>" into a temporary
# Godot project, points backend.gd at NAKAMA_PORT, and runs tools/guide_test/run_guide.gd.
# Waits for a one-minute season reset, so it takes 1 to 2 minutes. Exits 0 on success.
# Refuses to run unless the server at NAKAMA_PORT is in dev mode (it creates players).
#   GODOT=/path/to/godot NAKAMA_PORT=7350 sh tools/test_guide.sh
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
GODOT=${GODOT:-godot}
PORT=${NAKAMA_PORT:?set NAKAMA_PORT to the API port of the dev stack}
HTTP_KEY=${NAKAMA_HTTP_KEY:-defaulthttpkey}
LIMIT=${GUIDE_TIMEOUT:-300}
NAKAMA_ADDON="$ROOT/demo/gold_rush_lite/addons/com.heroiclabs.nakama"
if [ ! -d "$NAKAMA_ADDON" ]; then
  echo "error: run tools/fetch_godot_deps.sh demo/gold_rush_lite first" >&2
  exit 1
fi
HELLO=$(curl -s -m 5 -X POST "http://127.0.0.1:$PORT/v2/rpc/hello?http_key=$HTTP_KEY&unwrap" -d '{}' || true)
case "$HELLO" in
  *'"dev_mode":true'*) ;;
  *) echo "error: no dev-mode server at 127.0.0.1:$PORT (hello said: ${HELLO:-nothing})" >&2; exit 1;;
esac
WORK=$(mktemp -d "${TMPDIR:-/tmp}/guide_test.XXXXXX")
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/addons"
cp -R "$NAKAMA_ADDON" "$WORK/addons/"
cp -R "$ROOT/godot/addons/season_kit" "$WORK/addons/"
cp "$ROOT/tools/guide_test/run_guide.gd" "$ROOT/tools/guide_test/run_guide.tscn" "$WORK/"

# Extract the examples. A block counts only if its first line names a res:// file.
awk -v out="$WORK" '
  /^```gdscript[ \t]*$/ { inblock = 1; first = 1; file = ""; next }
  inblock && /^```[ \t]*$/ { if (file != "") close(file); inblock = 0; next }
  inblock {
    if (first) {
      first = 0
      if ($0 ~ /^# res:\/\/[A-Za-z0-9_\/.-]+\.gd$/) { file = out "/" substr($0, 9); n++ }
    }
    if (file != "") print > file
  }
  END { print n+0 " examples extracted" > "/dev/stderr" }
' "$ROOT/docs/godot-guide.md"

# run_guide.gd tests exactly these; an example added to or dropped from the guide must be
# added to or dropped from both lists.
EXPECTED="backend.gd daily_button.gd error_toast.gd my_season_view.gd name_entry.gd round_end.gd season_news.gd season_screen.gd title.gd wallet.gd"
for f in $EXPECTED; do
  [ -f "$WORK/$f" ] || { echo "error: docs/godot-guide.md has no example for res://$f" >&2; exit 1; }
done
for path in "$WORK"/*.gd; do
  f=$(basename "$path")
  [ "$f" = run_guide.gd ] && continue
  case " $EXPECTED " in *" $f "*) ;; *) echo "error: res://$f in docs/godot-guide.md isn't tested by run_guide.gd" >&2; exit 1;; esac
done
sed -i.bak "s/^const PORT := 7350 /const PORT := $PORT /" "$WORK/backend.gd" && rm "$WORK/backend.gd.bak"
grep -q "^const PORT := $PORT " "$WORK/backend.gd" || { echo "error: backend.gd has no 'const PORT := 7350 # ...' line" >&2; exit 1; }

cat > "$WORK/project.godot" <<'PROJ'
config_version=5

[application]
config/name="guide_test"
run/main_scene="res://run_guide.tscn"

[autoload]
Nakama="*res://addons/com.heroiclabs.nakama/Nakama.gd"
Backend="*res://backend.gd"
PROJ

"$GODOT" --headless --path "$WORK" --import >/dev/null 2>&1 || true
# Warnings from the examples (push_warning) are expected; any error is a failure.
LOG="$WORK/run.log"
"$GODOT" --headless --path "$WORK" >"$LOG" 2>&1 &
PID=$!
( sleep "$LIMIT"; kill "$PID" 2>/dev/null ) &
WATCH=$!
set +e
wait "$PID"
CODE=$?
set -e
kill "$WATCH" 2>/dev/null || true
wait "$WATCH" 2>/dev/null || true
grep -E "^(GUIDE|  ok|  FAIL|  \.\.\.)|ERROR|Parse Error" "$LOG" | grep -v "Nakama : DEBUG" || true
if grep -qE "ERROR|Parse Error" "$LOG"; then
  echo "GUIDE FAIL: Godot reported errors (above)"
  exit 1
fi
if [ "$CODE" -ne 0 ] || ! grep -q "^GUIDE PASS$" "$LOG"; then
  echo "GUIDE FAIL: exit code $CODE, no GUIDE PASS (killed after $LIMIT s if it hung)"
  exit 1
fi
