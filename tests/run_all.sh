#!/usr/bin/env bash
set -euo pipefail

TESTS_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$TESTS_DIR/.." && pwd)"
JSC="/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"
cd "$ROOT_DIR"

if [[ "${1:-}" == "--stories" ]]; then
  for f in "$TESTS_DIR"/verify_*.mjs; do
    if grep -q "story-harness.mjs" "$f"; then
      "$JSC" -m "$f" -- --stories
    fi
  done
  exit 0
fi

# 1. Hygiene checks: zero native browser confirm() calls, zero synth names in common/*.js
if grep -rn "confirm(" "$ROOT_DIR" --include="*.js" --exclude-dir="tests" >/dev/null; then
  echo "FAIL: Found native browser confirm() call in JS:" >&2
  grep -rn "confirm(" "$ROOT_DIR" --include="*.js" --exclude-dir="tests" >&2
  exit 1
fi

if grep -rniE "blofeld|matrix-?1000|pro-?800|oberheim|behringer|waldorf|sequential|sci-max|kawai|k4r|xd-?5|deepmind|jp-?8000|roland|fb-?01|yamaha" "$ROOT_DIR/common/" --include="*.js" >/dev/null; then
  echo "FAIL: Found synth-specific reference inside common/*.js:" >&2
  grep -rniE "blofeld|matrix-?1000|pro-?800|oberheim|behringer|waldorf|sequential|sci-max|kawai|k4r|xd-?5|deepmind|jp-?8000|roland|fb-?01|yamaha" "$ROOT_DIR/common/" --include="*.js" >&2
  exit 1
fi
echo "OK: Hygiene checks passed (no native confirm(), common/*.js synth-agnostic)."

# 2. Codec, syntax & bank-store verification
"$JSC" -m "$TESTS_DIR/verify_modules.mjs"
"$JSC" -m "$TESTS_DIR/verify_pro800.mjs"
"$JSC" -m "$TESTS_DIR/verify_blofeld.mjs"
"$JSC" -m "$TESTS_DIR/verify_k4r.mjs"
"$JSC" -m "$TESTS_DIR/verify_xd5.mjs"
"$JSC" -m "$TESTS_DIR/verify_deepmind12.mjs"
"$JSC" -m "$TESTS_DIR/verify_jp8000.mjs"
"$JSC" -m "$TESTS_DIR/verify_fb01.mjs"
"$JSC" -m "$TESTS_DIR/verify_bank_stores.mjs"
"$JSC" -m "$TESTS_DIR/verify_workbench_flows.mjs"
"$JSC" -m "$TESTS_DIR/verify_memory_map.mjs"
"$JSC" -m "$TESTS_DIR/verify_hardware_selftest.mjs"
"$JSC" -m "$TESTS_DIR/verify_canonical_params.mjs"
"$JSC" -m "$TESTS_DIR/verify_driver_contract.mjs"

# Real drivers vs. contract: patch a throwaway shadow copy of the engine to capture each driver.
SHADOW="$(mktemp -d)"
trap 'rm -rf "$SHADOW"' EXIT
cp -R "$ROOT_DIR/common" "$SHADOW/common"
for d in Max Matrix1000 Pro800 Blofeld K4r XD5 DeepMind12 JP8000; do cp -R "$ROOT_DIR/$d" "$SHADOW/$d"; done
perl -0pi -e 's/(export function createEditorEngine\(driver, hostCtx = null\) \{)/$1\n  if (globalThis.__captureDriver) { globalThis.__captureDriver(driver); return new Proxy({}, { get: () => () => {} }); }/; s/(export function createMultiModeEditor\(\{ shared, modes, initialModeId = null \}\) \{)/$1\n  if (globalThis.__captureDriver) { modes.forEach((m) => globalThis.__captureDriver(m.driver, m.id)); return new Proxy({}, { get: () => () => {} }); }/' "$SHADOW/common/editor-engine.js"
PATCH_HITS="$(grep -c "__captureDriver" "$SHADOW/common/editor-engine.js" || true)"
[[ "$PATCH_HITS" -eq 2 ]] || { echo "FAIL: shadow engine patch expected 2 hits (single + multi-mode), got $PATCH_HITS" >&2; exit 1; }
"$JSC" -m "$TESTS_DIR/verify_all_drivers_contract.mjs" -- "$SHADOW"

# 3. HTML/JS DOM ID & container audits
python3 "$TESTS_DIR/verify_dom.py"
python3 "$TESTS_DIR/verify_pro800_dom.py"
python3 "$TESTS_DIR/verify_blofeld_dom.py"
python3 "$TESTS_DIR/verify_k4r_dom.py"
python3 "$TESTS_DIR/verify_xd5_dom.py"
python3 "$TESTS_DIR/verify_deepmind12_dom.py"
python3 "$TESTS_DIR/verify_jp8000_dom.py"
python3 "$TESTS_DIR/verify_fb01_dom.py"

# 4. Headless boot() & interaction smoke tests
"$JSC" -m "$TESTS_DIR/test_boot.mjs" -- Max
"$JSC" -m "$TESTS_DIR/test_boot.mjs" -- Matrix1000
"$JSC" -m "$TESTS_DIR/test_boot_pro800.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_blofeld.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_k4r.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_xd5.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_deepmind12.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_jp8000.mjs"
"$JSC" -m "$TESTS_DIR/test_boot_fb01.mjs"

echo "ALL OMINO SYNTH EDITORS VERIFICATION SUITES PASSED."
