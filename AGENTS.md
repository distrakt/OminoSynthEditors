# Omino Synth Editors — Design Guidelines & Architecture

> **Rule tags:** **[MUST]** = breaks behavior, contracts, or data and should be enforced by a test; **[SHOULD]** = design preference or consistency, documented with its reason. Untagged text is descriptive.

## 1. Core Architectural Principle: Two-Way Contract Isolation

The **driver contract** (`tests/driver-contract.mjs`) is the stable boundary between the shared engine (`common/`) and every synth (`<Synth>/`):

- **[MUST] `common/` improvements must not require changes to existing `<Synth>/` drivers:** Keep shared layout, chrome, file I/O, self-test, and visual enhancements backwards-compatible via convention defaults or opt-in driver properties.
- **[MUST] `<Synth>/` development must not require changes to `common/` or other synths:** Treat edits to `common/` or any other `<Synth>/` directory as an **absolute last resort**, especially while adding a new synth. Use the built-in escape hatches (`driver.addressing` / `driver.dialogs` overrides, `midi.onLiveParamEdit`, `{ kind: 'html' }` / `extraHtml`, `ui.buildCustomControls`) to handle synth-specific quirks locally. Only propose a synth-agnostic `common/` change if a true structural impossibility blocks you; promote shared patterns to `common/` only in a *separate* refactoring pass *after* hardware verification.
- **[MUST] Strictly synth-agnostic `common/` layer:** Zero synth names, IDs, or synth-specific conditionals anywhere in `common/`.

## 2. Repo, Stack & Module Map

- **Zero-build static web app:** Vanilla HTML, CSS, and ES modules; directly hostable via `python3 -m http.server` or GitHub Pages.
- **Shared `common/` layer** (single source of truth for outer UI, lifecycle, and persistence — read `common/editor-chrome.js` / `common/editor-engine.js` directly for current toolbar/sidebar layout rather than duplicating UI inventories here):
  - `editor-engine.js` — editor lifecycle engine (`createEditorEngine` + `createMultiModeEditor`), Web MIDI host wiring, scratch & prefs persistence, live param throttling (`encodeParamMessages` + `dumpOnlyLiveFallback`), Fetch/Store loops, Compare/Revert, Init/Randomize, Archive Browser, Unsaved guards, Self-Test modal & tab title progress glyph (`🧪`/`⚠️`/`✅`), Deep Dive tabs, and boot-time `Last-Modified` version probe.
  - `editor-chrome.js` — data-driven outer shell & panel renderer (`mountEditorChrome` + `mountMultiModeChrome`) from `driver.chrome`, plus popover menu binding (`bindPopoverMenus`).
  - `memory-map.js` — hardware Slot Map primitive (`createMemoryMap`): models 1D/2D `'user' | 'rom' | 'scratch'` slot tables and derives all 11 `addressing` callbacks and Store/Fetch `dialogs` pickers.
  - `bank-store-factory.js` — `sessionStorage` working group & scratch persistence (Rig prefs stay in `localStorage` + IndexedDB folder handle; active Workbench lives in `sessionStorage` with `beforeunload` dirty guard), strict config validation, canonical `.json` serialization, packed-hex SysEx helpers, multi-SysEx decoder, and IndexedDB file handle store.
  - `param-controls.js` — slider (`.bipolar`, `sliderRole`), toggle, inline toggle+slider, bitmask, segmented, and select builders, `setVisible`, and 3-state A/B badges.
  - `group-sidebar.js` & `group-file-io.js` & `archive-browser.js` — two-column `💻`/`🎹` dot matrix, inline rename, drag-to-swap, Clear Slot, in-place 24px Synth sync/progress strip, `.json`/`.syx` Open/Save/Save As/Export, and disk-only Pull Patches modal.
  - `hardware-selftest.js` — pure zero-DOM live hardware self-test runner (`createSelfTestRunner`): batched Edit Buffer (`[1]`) and last-two-user-slot (`[2]`/`[2b]`) round-trips, whole-patch vs. per-param (`[3]`), audible sweep + chromatic progress notes (`[4]`), `COUPLED`/`KNOWN`/`QUANT`/`LOST`/`NOLIVE`/`FAIL` classification, timing benchmarks, live UI animation via `show()`, and backup/restore in `finally`.
  - `webmidi-host.js`, `file-io.js`, `kbd-play.js`, `dialogs.js`, `ui-helpers.js`, `styles.css`, `spec.css`.
- **Per-synth folder layout:** `<Synth>/index.html` (~14-line `<div id="editor-root"></div>` shell), `<Synth>/<synth>-midi.js`, `<Synth>/bank-store.js`, `<Synth>/app.js`, and `<Synth>/<synth>MidiImplementation.html` (8 sections `#sec-1`..`#sec-8` using `../common/spec.css`, including `#sec-cc` `5b. Sequencing & Expression CCs`).
- **[MUST] Widget-agnostic `<synth>-midi.js` boundary:** Keep the complete canonical `PARAMETERS` schema (including custom-table params with `customUi: true`, `wireKey`, `byte`, `isActive`, `transport`), generic `getParamValue` / `setParamValue` accessors, and pure patch-explicit encoders (`encodeParamMessages`, `encodePatchSysEx`, `decodePatchSysEx`) strictly inside `<synth>-midi.js` with zero DOM/browser dependencies. Litmus test: `<synth>-midi.js` alone can power a headless CLI editor.
- **Root launcher (`index.html`):** Pure HTML (no inline CSS/JS) with single-click `.launcher-card-link` rows (`target="omino-synth-editor-<synth>"`, matching `window.name` in each editor; no `<details>` dropdowns on the zero-JS launcher) plus a collapsible Introduction rack.
- **[MUST] Verification & staging workflow:** Run `bash tests/run_all.sh` after edits (its script is the authoritative list of suites). Explicitly list any newly created files in your reply so they aren't missed when staging (`git add` / `svn add`).
- **[SHOULD] File size budget:** Aim for ≤ 1500 lines per `.js`/`.mjs` file. Group related shared utilites in reasonable places. Manage complexity, not a hard policy.  `styles.css` is exempt but should be split by area when practical.

## 3. Voice Control Philosophy & Visual Grammar

- **[SHOULD] ~30–40 "hero" controls above the fold:** Surface the most musically immediate controls first so complex synths feel as immediate as the MAX.
- **[MUST] 100% single-patch hardware parameter coverage:** Place remaining parameters in a collapsible **Deep Dive** drawer below the Synth Grid.
- **[SHOULD] Hero truthfulness:** Never let hidden Deep Dive settings silently alter a hero slider on a fetched patch:
  - Use context-aware readouts (e.g., `CLK 1/8`, `48 · Tube`), non-default clickable `.status-pill` chips (invisible on Init, jump straight to the relevant Deep Dive tab), and dynamic `setVisible` for algorithm-switched params.
- **[MUST] Lossless raw patch preservation:** Store the full raw hardware payload verbatim and patch edited offsets in place so Fetch → Edit → Store never destroys hidden bytes.
- **[MUST] Complete, factory-null Init templates:** Every Init template must initialize **every byte** cleanly so nothing leaks from previous patches and enabling FX/filters sounds musical immediately.
- **Hardware honesty & polarity:** Map controls 1-to-1 to real hardware parameters (no fake hidden macros); invert sliders where hardware polarity feels backwards (`invertSlider: true`); avoid silent-patch traps.
- **Module color muscle memory (`.synth-grid` `1.65fr 1fr`):** Red `.module-osc` (Oscillators & Mix), Amber `.module-lfo` (LFO & Mod), Cyan `.module-filter` (Filter & Filter Env), Green `.module-amp` (Amp Env & Voice/Output), Violet `.module-fx` (full-width `.module-span` FX).
- **[SHOULD] No focus-stealing `<select>` inside parameter Modules** (breaks `Qwerty Play`): use `segmented` for ≤ 6 discrete options, `slider` + `formatValue` for larger lists, and `inlineWithSlider` / `inlineToggleId` for Enable + Rate/Depth pairs. Compact `<select>` is allowed inside dense Deep Dive tables only if every `<select>` calls `.blur()` on `change`.
- **[SHOULD] Semantic slider landmarks (`sliderRole`):**
  - Envelope `A / D / S / R` thumb letters (and Sustain's continuous 1px white/grey level track) are auto-wired by `editor-engine.js` from `driver.envelopes` (set `'env-a' | 'env-d' | 'env-s' | 'env-r'` explicitly only on synths without `envelopes`, e.g. 4-op FM).
  - Tag primary Filter Cutoff/Resonance with `sliderRole: 'cutoff' | 'resonance'` (subtle gray/blue thumb dots) and unipolar audio signal levels (`0` = silent → louder; never bipolar crossfades) with `sliderRole: 'level'` (3px gray thumb bar + continuous 1px white/grey level track).
- **[SHOULD] Parameter badges (`.param-num`):** Steady-width hardware ID/CC/offset badge doubling as a 3-state per-param A/B toggle (neutral → amber `.modified` → grey-green `.reverted`).

## 4. Behavioral Invariants & Nomenclature

- **[MUST] Explicit Save / Store only:** Edits mutate the browser-persisted scratch patch and always send live when MIDI Out is connected, but never auto-overwrite Group slots, disk files, or hardware slots until explicitly Saved or Stored.
- **[MUST] Zero native browser `confirm()` popups:** Use `common/dialogs.js` (`createUnsavedGuards()`) for all confirmations.
- **Strict 3-Verb & Slot Nomenclature** (follow consistently in tooltips, modals, and status copy):
  - **`Send` / `Resend`:** Live temporary scratch patch / Edit Buffer on the synth.
  - **`Save`:** Computer side — **`Group slot`** and **Disk `.json` file**.
  - **`Store`:** Synth hardware side — **`<Synth> slot`**.
  - **`Bank`:** Hardware MIDI banks only. **`Slot Range` (`Range`):** A contiguous slice of hardware slots on the synth (e.g., `000–019 (Bank 0)`, `A001–A016`) that a Group maps onto for Fetch/Store. **`Patch Group` / `Group`:** The portable sidebar working set (~16–20 patches) and `.json` disk file. Refer to **"scratch patch"** in tooltips (not "scratch buffer"/"scratchpad"), avoid SysEx/hex jargon, reserve `"RAM"` for MAX's volatile power-off caveat, and avoid `"EEPROM"`.
- **Two-column dot color grammar (`💻` Group/Disk vs. `🎹` Synth) & per-slot provenance (`slot.virgin`):** Grey/Grey (`virgin`) = untouched fresh-session / `New` placeholder (skipped by `Store → Synth`, calm/disabled until at least one slot is live or active in-group Scratch is dirty); Inner black dot = differs from disk file; Red = uncommitted / clickable to sync; Green = last-known in sync; Amber = pre-flight check in progress. Every right-column dot (including green) runs a pre-flight hardware read + byte compare before opening a modal (`Already Matches` OK dialog if identical; diff summary naming ≤3 changed params + `Fetch ← Instead` if different; atomic Cancel on dirty Scratch; Option-click highlights all right dots red and stores immediately). Option-click `Fetch ← <slot>` mirrors this pre-flight compare before replacing an unsynced Group slot. State derivation and slot-sync flows live in `common/group-sidebar.js` (`deriveSlotView()`, `summarizeWorkbench()`, `createStoreSlotFlow()`, `createFetchSlotFlow()`).
- **Complete-cartridge Groups & `/<name>` disposable patches:** Every slot always holds a complete hardware patch (no intrinsic `empty` state on disk; `Fetch`, `Open`, `Save`, and `Revert` mark all slots live, while `Store → Synth` auto-commits active in-group Scratch edits and skips untouched `virgin` slots). Patch names starting with `/` (e.g. `/silent`, `/saw`, `/random`) render muted grey/italic as disposable placeholders (safe to replace via `Init ▾` / `Randomize` without stomp warnings, auto-strip `/` on the first slider edit, and stay excluded from the sidebar `N / M` count). `New` seeds the same starter templates as a fresh session (`createEmptyBank()`); `Clear Slot…` writes live `/silent` from `initTemplates` (falling back to `patch.createDefault()` as `/init`).
- **[MUST] Executable User Stories (`tests/story-harness.mjs`):** Code says *what*, stories say *why*. Any new or changed **user-facing** behavior test must wrap its assertions in `story(title, why, fn)` (import `createStorySuite` in the `tests/verify_*.mjs` suite); pure codec/schema tests don't need one. Run `bash tests/run_all.sh --stories` to print the live-verified index. Before changing user-facing workflows, read the relevant stories. The `why` must be the real rationale from the user — if you don't know it, ask; never invent speculative backstories.
- **[MUST] Canonical JSON file format:** Plain repo-diffable `.json` storing group metadata + per-slot `name` (up to 40 mixed-case chars), `notes`, `created`/`updated` ISO timestamps (only bumped when that slot changes), and single-line packed lowercase hex `"sysex"` (legacy `"empty": true` / `""` slots hydrate as `/silent` on load).
- **Hardware quirks:** Document every real hardware quirk, pacing delay, ACK, empty-slot behavior, and manual erratum in `<Synth>/<synth>MidiImplementation.html`, Setup Guide, and tooltips.
- **`Qwerty Play`:** Right-to-left 40-semitone 4-row major-thirds isomorphic layout tracked by physical `e.code`, `[`/`]` octave shift, `Esc` All Notes Off.

## 5. Driver API Contract & Adding a New Synth

Every synth driver composes **4 orthogonal primitives** (`meta` + `chrome` + `bankStore` + `memory` + the required methods enumerated in `tests/driver-contract.mjs`, which is authoritative over the lists below):

1. **Memory Map (`memory = createMemoryMap(spec)`):** Models 1D or 2D slot tables (`'user' | 'rom' | 'scratch'`), deriving all 11 `addressing.*` callbacks, Store/Fetch `dialogs.*` pickers, and `{ id, bank, patchNum, code }` helpers. Individual methods remain overridable via `driver.addressing` / `driver.dialogs`.
2. **Patch & Schema (`patch` [5 req] + `params` [4 req] + `envelopes`):**
   - `patch` required: `createDefault()`, `clone(patch)`, `setName(patch, name)`, `encodeSingleSyx(patch, origin, patchName)`, `encodePreviewSyx(patch, origin)`. Set `normalizeHardwareName` (or `hasHardwareName: false`) for Fetch name preservation.
   - `params` required: `list: PARAMETERS`, `getValue(patch, id)`, `setValue(patch, id, rawVal)`, `formatValue(param, val, patch)`, `getBadgeText(param)`. Keep `wireKey`, `byte`, and `isActive(patch)` accurate on shared/conditional params so `Resend Params` and Hardware Self-Test batch and compare cleanly with zero per-synth config.
   - `envelopes`: declarative `{ elementId, max, color, keys: [a, d, s, r], invertKey?, invertWhen? }[]`.
3. **Wire Protocol (`midi` [8 req]):**
   - Required: `encodeParamMessages(ctx, patch, param, opts?)`, `sendLiveScratch(ctx, patch, opts)`, `storeSlotToHardware(ctx, addr, hwPatch, opts)`, `requestPatch(ctx, targetOrAddr, { isGroupFetch })`, `selectOnSynth(ctx, target)`, `matchGroupFetchReply(decoded, addr)`, `extractFetchedSlot(decoded, addr, prevSlot)`, `onMidiMessage(ctx, event)`.
   - Always implement `requestEditBuffer(ctx)` whenever hardware has a real Edit Buffer read opcode (unlocks `[1]`/`[3]` in Hardware Self-Test; borrowed scratch slots do not reflect live param edits on read-back). Set `dumpOnlyLiveFallback: true` if any params are `dump-only`.
   - Optional escape hatches: `onLiveParamEdit` (slew/stateful CC queues), `onConnectionChange`, `prepareGroupStore`/`afterGroupStore`/`prepareGroupFetch`, `onPatchLoadedIntoScratch`, `clearThrottle`.
4. **Panel Spec & Custom Widgets (`chrome` + `initTemplates` + `randomize` + optional `oneOscMode` / `ui`):**
   - `ui` escape hatches: `buildCustomControls`, `syncCustomControls`, `bindCustomEvents`, `onNotePlayed`, `hasActiveNotes`.

### Quick Recipe for Adding `<Synth>/`

1. **[SHOULD] Pick the closest protocol template:**
   - `Max/` (CC + nibblized SysEx + 1D ROM/Scratch) · `Matrix1000/` (nibblized + Bank Select + Mod Matrix) · `Pro800/` (7-to-8 packed + 11-bit CC slew + Follow Knobs) · `Blofeld/` (unpacked 7-bit + dynamic FX + Hero pills + Arp) · `K4r/` (channel-in-header + ROM waves + ACKs) · `XD5/` (`createMultiModeEditor` Single + Kit + borrowed scratch) · `DeepMind12/` (connect handshake + 14-bit NRPN + 4-slot FX) · `JP8000/` (Roland `RQ1`/`DT1` 2-packet split + dynamic labels) · `FB01/` *(untested)* (4-op FM + 48-voice RMW bank store).
2. **Create 5 files inside `<Synth>/`:** `index.html`, `<synth>-midi.js`, `bank-store.js`, `app.js`, and `<synth>MidiImplementation.html` (8 sections `#sec-1`..`#sec-8` + `#sec-cc` `5b. Sequencing & Expression CCs`).
3. **Wire the launcher:** Add a single-click `.launcher-card-link` row in root `index.html` and a row in `README.md`.
4. **[MUST] Marking spec-only / untested synths:** Confine all **Untested** markings strictly to root `index.html` (amber `.status-pill.status-warn` `Untested` pill + experimental subtitle) and `<Synth>/` files (top `<div class="banner" role="alert">` in `<Synth>/index.html`, `Untested on Hardware` in `chrome.subtitle` + backup-first Setup Guide lead, and an **Experimental · Untested** callout in `<synth>MidiImplementation.html` pointing owners to **Run Hardware Self-Test…**). Zero synth-specific warning flags in `common/`.
5. **Verify:** Add codec/bank, canonical-param, DOM audit, and headless `boot()` tests under `tests/`, run `bash tests/run_all.sh` (zero changes to `common/` or other synths), and once physical hardware is connected run **Run Hardware Self-Test…** from the brand-badge menu.


### Misc Workflow
1. after making a change and showing the list of changed files, offer a 80-char or less suggested check-in comment; when close-iterating on feature, aggregate recent relevant comments to the suggested check-in comment.
2. Behavior changes update the relevant `story(...)` and this file in the same change. Never edit a synth's hardware-verification status (planned `<Synth>/hardware-status.json`) — only the owner does after a physical run.


