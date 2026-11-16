#!/usr/bin/env bash
# Render a design spec's RENDER blocks to review PNGs.
#
#   render-design-shots.sh <spec.md> [slug]
#
# Reads the FIRST TWO ```html fenced blocks out of the spec (TODAY, then
# PROPOSAL) as the design lane is required to emit them, screenshots each at
# desktop 1280 and phone 390 with chromium, and writes PNGs to
# /home/agent/qa-reports/design-preview/<slug>/.
#
# Idempotent: re-running overwrites the same files and prints what it changed.
# Writes nothing inside the repo except its own temp files under $TMPDIR.
set -euo pipefail

SPEC="${1:?usage: render-design-shots.sh <spec.md> [slug]}"
test -f "$SPEC" || { echo "FAIL: no such spec: $SPEC"; exit 2; }

SLUG="${2:-$(basename "$SPEC" .md)}"
OUT="/home/agent/qa-reports/design-preview/$SLUG"
mkdir -p "$OUT"

CHROME=""
for c in /snap/bin/chromium /usr/bin/chromium-browser /usr/bin/chromium /usr/bin/google-chrome; do
  [ -x "$c" ] && CHROME="$c" && break
done
test -n "$CHROME" || { echo "FAIL: no chromium found"; exit 3; }

WORK="$OUT/.work"
mkdir -p "$WORK"

python3 - "$SPEC" "$WORK" <<'PY'
import re, sys, pathlib
spec, work = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
text = spec.read_text(encoding="utf-8")
blocks = re.findall(r"```html\n(.*?)\n```", text, re.S)
if len(blocks) < 2:
    print(f"FAIL: expected 2 ```html blocks (TODAY, PROPOSAL), found {len(blocks)}")
    sys.exit(4)
for name, body in zip(("today", "proposal"), blocks[:2]):
    (work / f"{name}.html").write_text(body, encoding="utf-8")
    print(f"extracted {name}.html  {len(body)} B")
PY

shoot() { # shoot <name> <width> <height>
  local name="$1" w="$2" h="$3"
  local png="$OUT/$name-$w.png"
  "$CHROME" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
    --force-device-scale-factor=1 --window-size="$w,$h" \
    --screenshot="$png" "file://$WORK/$name.html" >/dev/null 2>&1 || true
  if [ -s "$png" ]; then
    echo "wrote $png  $(stat -c%s "$png") B"
  else
    echo "FAIL: chromium produced no file for $name at ${w}x${h}"
    return 1
  fi
}

rc=0
for name in today proposal; do
  shoot "$name" 1280 900 || rc=1
  shoot "$name" 390 844 || rc=1
done

echo "---"
echo "OUT=$OUT"
ls -1 "$OUT"/*.png 2>/dev/null || true
exit "$rc"
