# WebMidiEditors — Design Guidelines & Architecture

## 1. Repo, Stack & Shared `common/` Architecture

> **Rule tags:** **[MUST]** = breaks behavior or data and should be enforced by a test; **[SHOULD]** = design preference or consistency, documented with its reason. Untagged text is descriptive.

- **Zero-build static web app:** Vanilla HTML, CSS, and ES modules; directly hostable via `python3 -m http.server` or GitHub Pages.
- **[MUST] Strictly synth-agnostic `common/` layer** (zero synth names, IDs, or synth-specific conditionals in `common/`):
  - `styles.css` — dark rack-mount `.chassis` with wood side cheeks, red top accent stripe, LEDs, monospace readouts, grid/module/subpanel layout, controls, Hero status pills, two-column sidebar dots, in-place synth status/progress strip, modals, and monitor.
  - `spec.css` — shared zero-JS, print-friendly stylesheet for per-synth MIDI Implementation & Field Guides (dark header, 6-card summary, TOC, sticky tables, `<pre class="wire">`, `.enum-grid`, `.callout.errata`/`.quirk`/`.tip`).
  - `webmidi-host.js` — Web MIDI SysEx init, optional global `Keyboard` input + `From Synth` / `To Synth` port auto-matching, shared-port input routing, reconnect, status pill, and fallback banner.
  - `bank-store-factory.js` — `localStorage` working group & scratch persistence, strict config validation, canonical `.json` serialization, storage-reset toast notice, packed-hex SysEx helpers (`bytesToPackedHex`, `packedHexToBytes`), multi-SysEx stream decoder, and IndexedDB file handle store.
  - `param-controls.js` — slider (including center-zero `.bipolar` sliders with 2px center mark), toggle, inline toggle+slider, bitmask, segmented, and select builders, `setVisible(id, visible)` for dynamic controls, and 3-state A/B parameter badges.
  - `archive-browser.js` — disk-only **Pull Patches from File** modal (open `.json`/`.syx` reference files from disk, audition single patches, cherry-pick `Pull → slot`, or load whole group; zero hidden `localStorage` archive shelf).
  - `group-file-io.js` — `.json` / `.syx` Open, Save, Save As (preserving folder via `startIn`), Export `.syx`, remembered handle restore, unified editable filename bar (`docDot` + `docNameInput`), `getSuggestedFilename`, `beforeSave` / `onAfterSave` / `guardUnsavedGroup` hooks, and `Cmd/Ctrl+S`.
  - `memory-map.js` — hardware Slot Map primitive (`createMemoryMap(spec)`): models flat 1D or banked 2D slot tables tagged `'user' | 'rom' | 'scratch'` and derives all 11 `addressing` callbacks, all Store/Fetch `dialogs` pickers (filtering Store to `'user'` slots, auto-grouping 1D User/ROM `<optgroup>`s, dynamically clamping scratch exclusions, honoring multi-mode `idPrefix`), and canonical `{ id, bank, patchNum, code }` addr/origin helpers.
  - `hardware-selftest.js` — pure zero-DOM live hardware self-test runner (`createSelfTestRunner(env)`): batched Edit Buffer (`[1]`, when `requestEditBuffer` exists) and last-two-user-slot (`[2]`/`[2b]`, excluding `'scratch'`) round-trips, whole-patch SysEx vs. per-param comparison (`[3]`), staggered audible sweep (`>= 30%` cutoff) + periodic rising chromatic progress notes (`[4]`), `COUPLED` / `QUANT` / `IGNORED` / `NOLIVE` / `FAIL` classification, live timing benchmarks (`min/avg/p95/max`, retries, post-store reads), live slider/envelope animation via `show()`, and best-effort slot backup/restore in `finally`.
  - `editor-engine.js` — shared synth-agnostic editor lifecycle engine (`createEditorEngine(driver)` + `createMultiModeEditor`): Web MIDI host, prefs & scratch persistence, convention defaults (`bankStore`, `patch`, `params`, declarative `envelopes`), default `onLiveParamEdit` backed by `encodeParamMessages` (encoded-byte throttle signature + `dumpOnlyLiveFallback`), unified `requestPatch`/`requestEditBuffer` fetch ceremony, Option-click `Resend Params`, param controls, envelope SVG previews, Compare A/B & Revert, Init/Randomize, single & multi-patch `.syx` I/O, Patch Group sidebar with live per-slot transfer highlights, parameter-match Fetch name preservation, Document ↔ Disk file I/O, Archive Browser, Unsaved guards, Store/Fetch/Alt-Store-Group modals, bulk Store/Fetch loops, Live Hardware Self-Test modal & `🧪`/`⚠️`/`✅` tab title progress glyph, Deep Dive tabs, and Qwerty Play.
  - `editor-chrome.js` — shared synth-agnostic data-driven shell & layout renderer (`mountEditorChrome(driver)` + `mountMultiModeChrome`): builds the entire outer chrome (header, brand-badge menu with `Run Hardware Self-Test…`, MIDI bar, toolbar, utility strip, sidebar, SysEx monitor, Setup Guide, Self-Test modal, and dialogs) plus `<main class="synth-grid">` and optional Deep Dive drawer from `driver.chrome`, with `{ kind: 'html' }` / `extraHtml` escape hatches for custom synth-specific HTML.
  - `group-sidebar.js` — Option C two-column dot matrix (`💻` Group/Disk vs. `🎹` Synth slot), dynamic tooltips, drag-to-swap, inline rename, centralized **Clear** button (disabled unless a populated Group slot is selected, always confirms), in-place 24px Synth sync/progress strip, live `.transfer-active` amber highlight, unified filename input wiring (`suggestGroupFilename`), and `Alt`-key `Store Group To…` preview.
  - `file-io.js` — File System Access API wrappers (single leading dot extensions: `['.json']`, `['.syx']`; optional `startIn` handle) + download fallback.
  - `kbd-play.js` — `Qwerty Play` keyboard controller, octave shift, `Audition C4`, and `Esc` All Notes Off.
  - `dialogs.js` — shared styled `<dialog>` modal (`createUnsavedDialog`) with optional right-aligned footer checkbox (`.modal-footer-stack`), plus `createUnsavedGuards()` standardizing `guardUnsavedChanges`, `guardUnsavedGroup`, `beforeSave`, and `confirmClearSlot` across editors (zero native browser `confirm()` popups anywhere).
  - `ui-helpers.js` — ADSR SVG preview renderer, bounded MIDI traffic monitor logger, `renderStatusPills`, and `fillSelectOptions`.
- **Per-synth folder layout:** `<Synth>/index.html` (minimal ~14-line `<div id="editor-root"></div>` entry shell), `<Synth>/<synth>-midi.js` (protocol, parameter table, codec, Init templates), `<Synth>/bank-store.js` (thin config around `createBankStore`), `<Synth>/app.js` (declarative driver with `memory = createMemoryMap(...)`, `chrome.layout`, and 17 core callbacks calling `createEditorEngine`), and `<Synth>/<synth>MidiImplementation.html` (standardized 8-section static HTML reference using `../common/spec.css`: `#sec-1` Memory & Addressing, `#sec-2` Connection & Timing, `#sec-3` Wire Protocol, `#sec-4` Patch Memory Map, `#sec-5` Parameter Table + `#sec-cc` `5b. Sequencing & Expression CCs`, `#sec-6` Lookup Tables, `#sec-7` Quirks & Errata, `#sec-8` Test Vectors & Init).
- **[MUST] Widget-agnostic `<synth>-midi.js` boundary (implemented across all 10 modes):** Keep the complete canonical parameter schema (`PARAMETERS`, including custom-table params with `customUi: true`, `wireKey`, `byte`, `isActive`, and `transport`), generic `getParamValue(patch, paramOrKey)` / `setParamValue(patch, paramOrKey, val)` accessors (no bespoke per-feature getters/setters), and pure patch-explicit encoders (`encodeParamMessages(patch, param, opts)`, `encodePatchSysEx`, `decodePatchSysEx`) strictly inside `<Synth>/<synth>-midi.js` with zero DOM/browser dependencies — never buried in `app.js`. Litmus test: `<synth>-midi.js` alone is sufficient to power a headless Node/JSC CLI editor for the synth.
- **Root launcher (`index.html`):** Pure HTML (no inline CSS/JS) reusing `.chassis` / `.btn` / `.launcher-card-link` from `common/styles.css` with **single-click editor rows** (badge + title + subtitle + `Open →` inside one `<a target="webmidi-editor-<synth>">` — no `<details>` dropdown menus on the zero-JS launcher; MIDI Specs are reached from each editor's JS-backed badge menu), plus a second same-width wood-sided collapsible **Introduction** rack (amber `?` badge + native `<details>`). Each editor sets `window.name = 'webmidi-editor-<synth>'` so clicking a launcher focuses an already-open tab.
- **Offline verification (`tests/`):** Run `bash tests/run_all.sh` after edits. Covers hygiene checks (no native `confirm()`, synth-agnostic `common/*.js`), module syntax, JSC codec/bank round-trip tests, 10-store contract suite, `memory-map.js` unit tests, `hardware-selftest.js` unit + simulated-synth suite, canonical-params + Option-click `Resend Params` + Fetch verification, driver contract validator (`driver-contract.mjs`, `verify_driver_contract.mjs`, `verify_all_drivers_contract.mjs`), Python DOM ID/container audits, and headless JSC `boot()` smoke tests for all nine editors (10 modes).

## 2. Voice Control Philosophy ("Hero" Panel + Full Parameter Coverage)

- **[SHOULD] ~30–40 "hero" controls above the fold:** Surface the most musically immediate parameters first (oscillators, mix, filter + drive, filter/amp ADSRs, core LFO/mod, built-in FX) so complex synths feel as immediate and fun as the Sequential Circuits MAX.
- **[MUST] Every editor must implement all hardware parameters:** Place the remaining parameters (full mod matrices, extra envelopes/LFOs/filters, ramps, tracking gens, arp, hidden menus) in a collapsible **Deep Dive** drawer below the Synth Grid. *(All eight editors — `Max/`, `Matrix1000/`, `Pro800/`, `Blofeld/`, `K4r/`, `XD5/`, `DeepMind12/`, and `JP8000/` — implement 100% of their single-patch hardware parameters.)*
- **[SHOULD] Hero truthfulness for rich/cross-connected synths:** Never let hidden Deep Dive settings silently make a hero slider behave mysteriously on a fetched patch:
  - **Context-aware readouts:** Format hero values using active companion bytes (e.g., `CLK 1/8` when LFO Clocked is on, `48 · Tube` for Filter Drive, `Smp B:14` when a Sample Bank is active).
  - **Non-default Hero status pills (`.status-pill`):** Tiny clickable chips in subpanel headers that stay **invisible on Init patches** and appear only when a hidden parameter is non-default (`F2 ON`, `SERIAL`, `OSC→F2`, `MONO`, `SYNC→O3`, etc.). Clicking any pill opens Deep Dive straight to the relevant tab.
  - **Dynamic visibility (`setVisible`):** Show algorithm-switched or conditional parameters only when active (e.g., Blofeld's FX 1 & FX 2 sub-parameters, `Unisono Detune` only when `Unisono > Off`).
- **[MUST] Lossless raw patch preservation:** Store the full raw hardware payload verbatim (e.g., Blofeld's 383 bytes, Pro-800's tuning/chord tables) and patch edited offsets in place so Fetch → Edit → Store never destroys hidden bytes.
- **[MUST] Complete, factory-null Init templates:** `Init` buttons (`Init Saw`, `Init Brass` / `Init WT`, `Init Pad`) must initialize **every byte** cleanly from authentic neutral/factory defaults (including hidden FX sub-params, open Filter 2 cutoff, neutral bipolar `64`s, keytrack, and pan centers) so nothing leaks from previous patches and enabling FX/filters immediately sounds musical.
- **Hardware honesty over magic abstractions:** Map controls 1-to-1 to real hardware parameters rather than silently inventing fake macro behavior (e.g., expose both `Source` and `Amount` on dedicated mod lanes; keep `Glide` enable and `Glide Time` as two honest parameters so fetched patches retain stored times).
- **[SHOULD] Intuitive polarity & labels:** Invert sliders in UI where hardware polarity feels backwards (e.g., Matrix-1000 `#20` Mix, Pro-800 LFO speed), and prefer plain musical labels (`Glide Time` where higher = slower).
- **[SHOULD] Zero silent-patch traps:** Provide musical Init templates, an optional `1-Osc Mode` shortcut, a musical `Randomize`, and live inline SVG ADSR previews.

## 3. Layout Grammar & Control Conventions

- **Terminology:**
  - **Synth Grid** (`.synth-grid`): 2-column CSS grid (`1.65fr 1fr`; supports `.module-span` for full-width rows such as `[x][x]` over `[xxxx]`).
  - **Module** (`.module`): Colored-top outer panels with consistent color/role muscle memory across editors:
    - **Red** (`.module-osc`): Oscillators & Mix
    - **Amber** (`.module-lfo`): LFO & Mod Lanes
    - **Cyan** (`.module-filter`): Filter & Filter Env
    - **Green** (`.module-amp`): Amplifier Env & Voice/Output
    - **Violet** (`.module-fx`): Full-width Effects module (`.module-span`)
  - **Subpanel** (`.subpanel`, `.subpanel-span`): Inner dark bordered boxes inside a Module holding `.param-list` (1-col) or `.param-grid-2` (2-col) parameter containers.
- **[SHOULD] No focus-stealing `<select>` dropdowns inside parameter Modules:** Dropdowns grab keyboard focus and break `Qwerty Play`. Instead use:
  - **Segmented rectangle buttons** (`control: 'segmented'`) for discrete choices of **≤ 6 options** (e.g., LFO shapes, FX 1 types, Unisono).
  - **Sliders with live named value readouts** (`control: 'slider'` + `formatValue`) for larger discrete lists (e.g., wavetables, filter types, mod sources, FX 2 types).
  - **Inline toggle + slider** (`inlineWithSlider` + `inlineToggleId`) for Enable + Rate/Depth pairs (e.g., `Glide` + `Glide Time`, `LFO Clocked` + `LFO Speed`) so two honest hardware parameters occupy one GUI row with independent badges.
  - **Exception for dense Deep Dive tables:** Compact `<select>` controls are allowed inside structured Deep Dive tables (Mod Matrix, Modifiers, 16-step Arp Pattern) provided every `<select>` calls `.blur()` immediately on `change` so `Qwerty Play` stays unblocked.
- **[SHOULD] Parameter badges (`.param-num`):** Every parameter shows its hardware ID / CC / byte offset badge, which doubles as a **3-state per-parameter A/B control**:
  - Neutral (unchanged from loaded `cleanPatch`).
  - **Amber (`.modified`):** edited; clicking reverts just that parameter to `cleanPatch` and stashes the edit.
  - **Grey-green (`.reverted`):** reverted to original with a stashed edit; clicking reclaims the live edit.
  - Badges stay visible at a steady width (no layout shift when clicked).

## 4. Disconnected Scratch Buffer, Compare & Live Sync

- **Scratch Buffer model:** All edits modify a browser-persisted Scratch Buffer (`localStorage`) and **always send live** when MIDI Out is connected (no live-send checkbox; silently skipped offline; gently throttled for vintage DIN MIDI).
- **[MUST] Explicit Save / Store only:** Edits never auto-overwrite Group slots, disk files, or synth hardware slots until you explicitly Save or Store.
- **Edit Buffer vs. reserved Scratch slot:**
  - Synths with a true Edit Buffer SysEx (Matrix-1000 `0DH`, Blofeld `7F 00`) use it directly for `Resend`, `Compare`, and Archive `Audition`.
  - Synths without one reserve the last user slot as live Scratchpad (MAX `#99`, Pro-800 `D99`) and note that clearly in the UI.
- **Top-bar anatomy:**
  - **Header:** Brand badge · `● Keyboard` (global external MIDI controller soft-thru remapped to `Ch`: Note On/Off, Poly & Channel Aftertouch, Pitch Bend, standard performance CCs) · `● From Synth` · `● To Synth` (each with a blinking green activity LED) · `Ch` · `Refresh` · Status pill.
  - **Toolbar:** `☰ Group` toggle · LED slot readout (`USR`/`ROM`/`BUF`/`SCR`) · `From:` origin pill (bare slot code like `#000` or `A001` for user slots; tag only read-only `ROM`, `Edit Buffer`, `Init`, etc.) + `● Edited` indicator · `Patch Name` input · `Fetch…` · *(right)* `Resend` · `Store → XXX` (plain primary button without decorative LED dot, shown when origin is writable) · `Store To…` (modal with slot picker, editable name, `Also store to <Synth> slot` checkbox, and dynamic `Store Patch` / `Save in Group` submit button).
  - **Utility Strip:** `Compare` · `Revert` · `♪ Audition C4` · `Qwerty Play` + octave `−/+` · `Follow Knobs` (where hardware transmits knob changes, persisted in prefs) · Init templates · `Randomize` · `Import .syx` · `Export .syx` · status toast.
  - **[SHOULD] Tooltips & copy:** Refer consistently to the **"scratch patch"** (not "scratch buffer" or "scratchpad"), describe what each button does in plain terms without SysEx/hex/byte-count jargon (mention the borrowed scratch slot on MAX `#99` and Pro-800 `D99`).
- **Compare & Revert:**
  - **`Compare`:** Toggles A/B between live edits and `cleanPatch`, sends the compared patch to the synth, dims/locks the panel and Deep Dive drawer (`.editor-comparing`) while viewing original, and shows grey-green badges on modified params.
  - **`Revert`:** Reverts immediately to `cleanPatch` with no confirmation dialog.
- **[MUST] No native browser `confirm()` popups:** Use our shared `540px` styled modal (`.modal-compact`) for all confirmations (`guardUnsavedChanges`, `guardUnsavedGroup`, `beforeSave`, `confirmClearSlot`, `confirmDeleteArchive`) with a single-row split footer and right-aligned checkbox in `.modal-footer-stack` directly above the primary action:
    - **Unsaved Scratch Changes:** `[x] Also store to <Synth> slot XXX` (remembered in prefs) switching the primary button between `Save in Group XXX` and `Save & Store to XXX`, beside `Save To…`, `Cancel`, and `Discard Changes`.
    - **Unsaved Group Changes:** `[x] Also store N unsynced slots to <Synth>` (shown only when unsynced slots exist and MIDI Out is connected; replaces separate hardware button and flashes only unsynced slots), switching between `Save Group` and `Save & Store Group`.
    - **`Save` (`Cmd/Ctrl+S`) while Scratch is dirty:** prompts to include Scratch edits in the Group slot before writing to disk (without surprise-flashing hardware).
- **Fetch asserts immediately:** Fetching a single preset loads it straight into Scratch and Edit Buffer; `Fetch ← Synth` on a group guards unsaved Scratch & Group changes, unlinks any open file, and reloads Scratch (and Edit Buffer) from the freshly fetched active/first slot so discarded edits never linger.

## 5. Patch Group Sidebar, Nomenclature & Document ↔ Synth Filing

- **Strict 3-Verb & Slot Nomenclature:**
  - **`Send` / `Resend`:** Live temporary Scratch / Edit Buffer on the synth.
  - **`Save`:** Computer side — **`Group slot`** & **Disk `.json` file** (`Save in Group`, `Save To…`, `Save Group`).
  - **`Store`:** Synth hardware side — **`<Synth> slot`** (`Store → Synth`, `Also store to <Synth> slot XXX`, `Save & Store to XXX`).
  - **Bank:** Strictly the synth's hardware MIDI banks (Bank 0–9, Bank A–D, Bank A–H).
  - **Patch Group / Group:** Our sidebar working collection, disk files, and archives (`☰ Group`, `PATCH GROUP`, `Range`). Reserve the term `"RAM"` strictly for MAX's volatile power-off caveat; avoid hardware-technology jargon like `"EEPROM"`.
- **Unified Document Bar:**
  - Top of sidebar shows `[13px Document circle] [editable filename.json]` directly above `Range`.
  - Filename text renders **faint** (`.unlinked`) when not yet saved to a disk file (defaulting cleanly to `<synth>-<range>.json`, e.g. `blofeld-c065-c080.json`, `matrix1000-000-019.json`), and **bright** when linked to a file on disk.
  - Editing the filename auto-appends `.json` on Save (pressing `Enter` saves immediately) and preserves the last folder via `startIn` when saving under a new name.
- **Two-Column Dot Matrix (Computer / Group vs. Synth slot):**
  - Header above the slot list shows `Slot`, `Patch`, and two miniature monochrome SVG icons: **Computer** (left) and **Synth Keyboard** (right).
  - **Inner black dot always means "differs from disk file"**; **Red always means "uncommitted / click to sync"**; **Green means "in sync"**; **Grey means "empty"**:
    - **Big `13px` Document circle:** **Green** = saved in sync with disk; **Red + `5px` black dot** = unsaved to disk *(clickable → Save)*.
    - **Left column (`9px`, Group slot & Disk):** **Green** = in Group slot & saved to disk; **Green + `3px` black dot** = in Group slot, not yet saved to disk *(non-clickable, tooltip explains)*; **Red** *(active dirty Scratch)* = clickable to save Scratch → Group slot only (synth slot untouched); **Grey** = empty slot (big top red file dot catches cleared-slot disk saves).
    - **Right column (`9px`, `<Synth> slot`, never has a black dot):** **Green** = matches `<Synth> slot`; **Red** = clickable to store just that single slot to the synth (committing Scratch first if active & dirty, or storing the empty/Init patch when `synthNeedsClear` is set after Clear or drag-swapping a patch into an empty slot); **Grey** = untouched empty slot.
  - **Clear button (centralized in `group-sidebar.js`):** Only applies to the selected Group slot (disabled if nothing in the Group is selected or the selected slot is already empty), always asks confirmation via `confirmClearSlot`, and marks `synthNeedsClear: true` so the right `🎹` dot turns red until stored to hardware (persisted in localStorage via `normalizeBank`, omitted from `.json` disk files).
  - Hover tooltips on both dots and rows dynamically explain current sync state.
- **[SHOULD] In-Place Fixed-Height Synth Status & Progress Strip (`24px`):**
  - Permanent 1-line strip directly below `Store → Synth` / `Fetch ← Synth` showing `✓ Synth <range> synced` (green) or `N not in synth` / `N of M not in synth` (amber), which swaps in-place to the transfer progress bar during Fetch/Store with **zero vertical shift**.
- **[SHOULD] Group sizing & Option/Alt-click `Store Group To…`:**
  - Pick a compact slot count that divides hardware banks cleanly (~16–20 slots: 19 for MAX `80–98`, 20 for Matrix-1000 & Pro-800, 16 for Blofeld `A001–H128`).
  - Hide cross-range storing behind `Option/Alt`-clicking `Store → Synth`, with live label preview (`Store → Synth` ↔ `Store Group To…`) while `Alt` is held.
- **[MUST] JSON File Format (Primary, Repo-Diffable):**
  - Plain `.json` files storing group metadata + per-slot `name` (up to 40 mixed-case chars), `notes`, `created`, `updated` ISO timestamps (only bumped when that slot changes), `empty`, and single-line packed lowercase hex `"sysex"` of the complete hardware SysEx frame (`""` when empty).
- **Hardware quirks:** Respect each synth's real empty-slot, flash-write, bank-select, ACK, slew, and LCD quirks (e.g., MAX volatile RAM, `Z1`=Pulse/`Z2`=Tri bit positions, verified `Z6` LFO Shape = `0` Tri / `1` Square matching CC `#19` despite manual Table 1 claiming inverted, CC1 Mod Wheel `0..0x1F` range; Matrix-1000 Memory Protect + `0AH` Bank Select before `01H` Store + `0DH` Edit Buffer re-assert + fabricated `BNKX: YY` names + `04H 04 00` Edit Buffer request replying with opcode `01H`; Pro-800 FW 1.4.4+, `F0 F7` empty replies, `/empty` sentinel, 11-bit CC + MSB slew delay; Blofeld 180 ms fetch cooldown + retry, 260 ms flash write pacing, no PC immediately after `SNDD` Store; K4/K4r MIDI channel embedded in SysEx header, `s14` source mutes sent via `23H` Edit Buffer since no `10H` param#, `40H`–`43H` Write Complete/Protect ACK; XD-5 Single + 88-key Kit + Output Patch multi-mode, `D-16`/`K16` borrowed scratch slots, Double mode `F1→F1` routing, `10H` filter `ss` addressing `0/2` for F1/F2, front-panel `GATE MODE`; DeepMind 12 `00H` App Notify on connect to enable NRPN/SysEx + auto-capture Device ID from `10H`, 7-to-8 packed 245B→280B (`35×8`) SysEx `02H` (291B) / `04H` (289B), 14-bit NRPN `0..241` live edit & Follow Knobs; JP-8000 Roland `RQ1`/`DT1` (`41H`, Dev `10H..1FH` default 17, Model `00H 06H`), mandatory 2-packet `DT1` split (`128B + 111B = 239B`, ≥20 ms gap), 7-bit address math, Upper/Lower Temp Patch Edit Buffers, and Follow Knobs via both `DT1` & factory `MODE 2` CCs; FB-01 *(experimental/untested)* 48-voice Read-Modify-Write bank store `6,363B` & 8 Instrument Edit Buffers). Document quirks clearly in tooltips/modals and `<synth>MidiImplementation.html`.

## 6. Qwerty Play & Workflow Habits

- **Current `Qwerty Play`:** Right-to-left 40-semitone 4-row major-thirds isomorphic layout (`/;p0.lo9,ki8mju7nhy6bgt5vfr4cde3xsw2zaq1`), tracked by physical `e.code`, `[` / `]` octave shift, `Esc` All Notes Off.
- **Workflow habits:**
  - **[MUST] Verify after edits:** Run `bash tests/run_all.sh` after code changes.
  - **New files reminder:** Whenever creating any new file, explicitly list it in your reply so it isn't missed when staging/committing (`git add` / `svn add`).
  - **All nine editors (10 modes: `Max/`, `Matrix1000/`, `Pro800/`, `Blofeld/`, `K4r/`, `XD5/` Single + Kit, `DeepMind12/`, `JP8000/`, plus experimental/untested `FB01/`) are unified** on `common/editor-engine.js`, `common/editor-chrome.js`, `common/memory-map.js`, `common/bank-store-factory.js`, `common/group-sidebar.js`, `common/hardware-selftest.js`, `createUnsavedGuards()`, widget-agnostic `<synth>-midi.js` schemas, and packed-hex `.json` format.

## 7. Driver API Contract & Adding a New Synth

> **[MUST] Strict Isolation Rule — Do NOT modify `common/` or existing synths when adding a new synth.**
> Treat edits to `common/` or any other `<Synth>/` directory as an **absolute last resort**, *especially* while building a new synth editor. A new editor that stays strictly inside `<NewSynth>/`, `index.html`, `README.md`, and `tests/` can be forked, developed, and merged back into the main repo with zero risk to the 8 hardware-verified editors. Use the built-in escape hatches (`driver.addressing` / `driver.dialogs` overrides, `midi.onLiveParamEdit`, `{ kind: 'html' }` / `extraHtml`, `ui.buildCustomControls`) to handle synth-specific quirks locally inside `<Synth>/`. Only if a true structural impossibility blocks implementation should you pause and propose a synth-agnostic `common/` change separately. Promote shared patterns to `common/` only in a *separate* refactoring pass *after* the new synth works on hardware.

### Driver Primitives (`createEditorEngine(driver)`)

Every synth driver composes **4 orthogonal primitives** (`meta` + `chrome` + `bankStore` + `memory` + **17 core required methods**):

1. **Memory Map (`memory = createMemoryMap(spec)`):**
   - Pass `{ banks, patchesPerBank, bankNames?, ranges?, groupSize? }` (2D) or `{ totalSlots, ranges?, groupSize?, rangeInfo? }` (1D), plus `slotKind` (`'user' | 'rom' | 'scratch'`), `formatCode`, and optional label/LED formatters (`formatPatchOption`, `formatBankOption`, `userBadge`, `nonSlotLed` / `formatNonSlotLed`).
   - Derives all 11 `addressing.*` callbacks, all Store/Fetch `dialogs.*` pickers, canonical `{ id, bank, patchNum, code }` addresses, and `makeSlotOrigin` / `makeNonSlotOrigin` / `isWritableOrigin` helpers. Individual methods remain overridable via optional `driver.addressing` / `driver.dialogs` if a synth has truly exotic behavior.
2. **Patch & Schema (`patch` [5 req] + `params` [4 req] + declarative `envelopes`):**
   - `patch` required: `createDefault()`, `clone(patch)`, `setName(patch, name)`, `encodeSingleSyx(patch, origin, patchName)`, `encodePreviewSyx(patch, origin)`. Defaults cover `getName`, `isModified` (name + `.bytes` or `diffPatches`; optional `compareBytesLength`), and `onSingleSyxImported`. Set `normalizeHardwareName` (or `hasHardwareName: false`) for Fetch name preservation.
   - `params` required: `list: PARAMETERS`, `getValue(patch, id)`, `setValue(patch, id, rawVal)` (plain number return auto-computes `changed`), `formatValue(param, val, patch)`, `getBadgeText(param)`. Defaults cover `getId` (`p.key`), `getDomId` (`param-${id}`), `getContainer` (`p.container` or `[data-section][data-group]`), `getDefaultValue`, and `getTooltip`. Optional: `onAfterEdit(ctx, id, val, meta)`. Keep `wireKey`, `byte`, and `isActive(patch)` accurate on shared/conditional parameters so `Resend Params` and the Hardware Self-Test batch and compare them cleanly with zero per-synth config.
   - `envelopes`: declarative `{ elementId, max, color, keys: [a, d, s, r], invertKey?, invertWhen? }[]`.
3. **Wire Protocol (`midi` [8 req]):**
   - Required: `encodeParamMessages(ctx, patch, param, opts?)`, `sendLiveScratch(ctx, patch, opts)`, `storeSlotToHardware(ctx, addr, hwPatch, opts)`, `requestPatch(ctx, targetOrAddr, { isGroupFetch })`, `selectOnSynth(ctx, target)`, `matchGroupFetchReply(decoded, addr)`, `extractFetchedSlot(decoded, addr, prevSlot)`, `onMidiMessage(ctx, event)`.
   - Engine automatically provides throttled live editing (`defaultOnLiveParamEdit` using encoded-byte signatures; set `dumpOnlyLiveFallback: true` for `dump-only` params) and Single/Edit-Buffer fetch ceremony. Always implement `requestEditBuffer(ctx)` whenever hardware has a real Edit Buffer read opcode — this also unlocks live scratch round-trip (`[1]`) and whole-patch vs. per-param (`[3]`) verification in the Hardware Self-Test (borrowed scratch slots do not reflect live param edits on read-back).
   - Optional escape hatches: `onLiveParamEdit` (only for hardware slew/stateful CC queues), `onConnectionChange`, `prepareGroupStore` / `afterGroupStore` / `prepareGroupFetch`, `onPatchLoadedIntoScratch`, `clearThrottle`.
4. **Panel Spec & Custom Widgets (`chrome` + `initTemplates` + `randomize` + optional `oneOscMode` / `ui`):**
   - `ui`: optional `buildCustomControls(ctx)`, `syncCustomControls(ctx, displayedPatch)`, `bindCustomEvents(ctx)`, `onNotePlayed`, `hasActiveNotes`. Use `ctx.renderStatusPills(container, pills)` and `fillSelectOptions(sel, labels)` from `common/ui-helpers.js`.

### Quick Recipe for Adding `<Synth>/`

1. **[SHOULD] Pick the closest protocol template** from the 8 existing editors:
   - Classic CC + nibblized SysEx + 1D ROM/Scratch → `Max/`
   - Nibblized SysEx + Bank Select SysEx + 2D ROM + Mod Matrix → `Matrix1000/`
   - 7-to-8 bit-packed SysEx + custom 11-bit CC slew + Follow Knobs → `Pro800/`
   - Unpacked 7-bit SysEx + dynamic FX + Hero pills + Arp → `Blofeld/`
   - Channel-in-header SysEx + large ROM wave list + Write ACKs → `K4r/`
   - Multi-mode (`createMultiModeEditor`) Single + Kit + borrowed scratch slots → `XD5/`
   - Connect handshake + 14-bit NRPN + multi-slot dynamic FX → `DeepMind12/`
   - Roland `RQ1`/`DT1` + 2-packet split + dynamic parameter labels → `JP8000/`
   - 4-op FM + 48-voice Read-Modify-Write bank store + 8 Instrument buffers *(experimental/untested)* → `FB01/`
2. **Create 5 files inside `<Synth>/`:**
   - `<Synth>/index.html` — ~14-line `<div id="editor-root"></div>` shell loading `../common/styles.css` and `app.js`.
   - `<Synth>/<synth>-midi.js` — pure zero-DOM protocol framing, 100% canonical `PARAMETERS` (`customUi`, `wireKey`, `byte`, `isActive`, `transport`), generic `getParamValue`/`setParamValue`/`encodeParamMessages`, lossless raw byte codec, lookup tables, and 2–3 musical `createInitPatch()` templates.
   - `<Synth>/bank-store.js` — thin config around `createBankStore(...)` (group size ~16–20 slots dividing hardware banks cleanly).
   - `<Synth>/app.js` — declarative driver (`meta`, `chrome`, `bankStore`, `memory`, `patch`, `params`, `envelopes`, `initTemplates`, `randomize`, `midi`, optional `oneOscMode`/`ui`) calling `createEditorEngine(driver).boot()`.
   - `<Synth>/<synth>MidiImplementation.html` — standardized 8-section static HTML guide (`#sec-1`..`#sec-8`) using `../common/spec.css`, including **`#sec-cc` (`5b. Sequencing & Expression CCs`)** at the end of `#sec-5` (linked from `.spec-toc`) with a verified CC-number-ordered voice CC/NRPN table (or expression / Mod Matrix controller table for SysEx-only synths).
3. **Wire the launcher:** Add a single-click `.launcher-row` / `.launcher-card-link` card (badge + title + subtitle + `Open →`, no `<details>` dropdown) in root `index.html`, and add a row to `README.md`.
4. **[MUST] Marking spec-only / untested synths:** If a new synth is built from a manual without physical hardware verification, confine all **Untested** markings to root `index.html` (amber `<span class="status-pill status-warn"><span class="led" aria-hidden="true"></span>Untested</span>` on the card + experimental subtitle) and `<Synth>/` files (persistent top-of-page `<div class="banner" role="alert">` in `<Synth>/index.html`, `Untested on Hardware` in `chrome.subtitle` + backup-first lead in `chrome.setupGuide`, and an **Experimental · Untested** callout in `<synth>MidiImplementation.html` — pointing owners to **Run Hardware Self-Test…**). Do not add synth-specific warning flags to `common/`.
5. **Verify:** Add codec/bank, canonical-param, DOM audit, and headless `boot()` tests under `tests/`, and run `bash tests/run_all.sh` (all suites green, zero changes to `common/` or existing synths). Once physical hardware is connected, run **Run Hardware Self-Test…** from the brand-badge menu to verify live parameters, slots, and timing against real hardware.

