/**
 * Shared Synth-Agnostic Editor Engine
 *
 * Owns the common editor shell lifecycle across all WebMidiEditors synths:
 * Web MIDI host, preferences & scratch persistence, parameter controls,
 * envelope SVG previews, Compare A/B & Revert, Copy/Paste, Init/Randomize,
 * single & multi-patch .syx I/O, Patch Group sidebar, Document <-> Disk file I/O,
 * Archive/Borrow browser, Unsaved guards, Store/Fetch modals, bulk group
 * Store/Fetch loops, Deep Dive tabs, and Qwerty Play keyboard controller.
 *
 * Each synth supplies a compact driver object (meta, bankStore, addressing,
 * patch, params, envelopes, initTemplates, randomize, midi, dialogs, ui).
 */

import { createKeyboardController, midiNoteName } from './kbd-play.js';
import { renderEnvelopeSvg, createMidiLogger, renderStatusPills } from './ui-helpers.js';
import { createUnsavedDialog, createUnsavedGuards } from './dialogs.js';
import { createWebMidiHost } from './webmidi-host.js';
import { createParamControls } from './param-controls.js';
import { createArchiveBrowser } from './archive-browser.js';
import { createGroupFileIO } from './group-file-io.js';
import {
  createGroupSidebar,
  suggestGroupFilename,
  buildGroupFilename,
  hasUnsavedGroupWork,
} from './group-sidebar.js';
import { isDisposablePatchName } from './bank-store-factory.js';
import { mountEditorChrome, mountMultiModeChrome } from './editor-chrome.js';
import { createSelfTestRunner } from './hardware-selftest.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function optById(id) {
  try {
    return document.getElementById(id);
  } catch {
    return null;
  }
}

let loadedBuildStamp = '';
let buildProbeStarted = false;

function formatLocalStamp(ms) {
  const d = new Date(ms);
  const p2 = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
}

function probeLoadedBuildStamp() {
  if (buildProbeStarted) return;
  buildProbeStarted = true;
  if (typeof fetch !== 'function' || typeof location === 'undefined') return;
  if (!/^https?:$/i.test(location.protocol || '')) return;

  const urls = [];
  try {
    urls.push(new URL('./editor-engine.js', import.meta.url).href);
    urls.push(new URL('./editor-chrome.js', import.meta.url).href);
    urls.push(new URL('./hardware-selftest.js', import.meta.url).href);
  } catch {
    // Ignore URL resolution failure
  }
  try {
    urls.push(new URL('./app.js', location.href).href);
  } catch {
    // Ignore
  }
  if (!urls.length) return;

  let anyCached = false;
  try {
    const entries = performance?.getEntriesByType?.('resource') || [];
    for (const e of entries) {
      if (e.name && /\.js(?:$|\?)/i.test(e.name) && e.decodedBodySize > 0 && e.transferSize === 0) {
        anyCached = true;
        break;
      }
    }
  } catch {
    // Resource Timing unavailable
  }

  Promise.all(
    urls.map((u) =>
      fetch(u, { method: 'HEAD', cache: 'no-store' })
        .then((res) => {
          const lm = res?.headers?.get?.('last-modified');
          const t = lm ? Date.parse(lm) : NaN;
          return Number.isFinite(t) ? t : 0;
        })
        .catch(() => 0)
    )
  ).then((times) => {
    let newest = Math.max(0, ...times);
    if (!newest && typeof document?.lastModified === 'string') {
      const dm = Date.parse(document.lastModified);
      if (Number.isFinite(dm)) newest = dm;
    }
    if (!newest) return;
    loadedBuildStamp = `${formatLocalStamp(newest)}${anyCached ? ' (cached)' : ''}`;
    const elMeta = optById('badge-menu-version');
    if (elMeta) {
      elMeta.textContent = loadedBuildStamp;
      elMeta.classList.remove('hidden');
    }
  });
}

export function createEditorEngine(driver, hostCtx = null) {
  if (driver.chrome && !hostCtx?.skipChromeMount) {
    mountEditorChrome(driver);
  }
  const idPrefix = hostCtx?.idPrefix || '';
  const pid = (name) => (idPrefix ? `${idPrefix}-${name}` : name);
  const byId = (name) => document.getElementById(pid(name));
  const optPaneById = (name) => optById(pid(name));
  const isActive = hostCtx?.isActive || (() => true);
  const isSharedHost = Boolean(hostCtx?.sharedMidiHost);

  const {
    meta,
    bankStore: rawBankStore,
    memory = null,
    addressing: rawAddressing,
    patch: rawPatch,
    params: rawParams,
    envelopes = [],
    initTemplates = [],
    randomize = null,
    oneOscMode = null,
    midi: midiApi,
    dialogs: rawDialogs,
    selfTest: selfTestConfig = null,
    ui: uiApi = {},
  } = driver;

  const addressing = memory
    ? { ...memory.addressing, ...(rawAddressing || {}) }
    : rawAddressing;
  const dialogsApi = memory
    ? { ...memory.dialogs, ...(rawDialogs || {}) }
    : rawDialogs;

  const supportsRanges = meta.supportsRanges !== false;
  const supportsStoreToRange =
    meta.supportsStoreToRange !== undefined ? Boolean(meta.supportsStoreToRange) : supportsRanges;
  const supportsFollowKnobs = Boolean(meta.supportsFollowKnobs);
  const supportsParamResend = Boolean(midiApi.encodeParamMessages);
  const hasEditBufFetch = Boolean(midiApi.requestEditBufferFetch || midiApi.requestEditBuffer);
  const defaultChannel = meta.defaultChannel ?? 1;
  const persistDebounceMs = meta.persistScratchDebounceMs ?? 0;
  const editThrottleMs = midiApi.editThrottleMs ?? 25;
  const paramPushDelayMs = midiApi.paramPushDelayMs ?? 2;

  const storeMod = rawBankStore.module;
  const bankStore = {
    getSlotKeys: (bank) => {
      const count =
        typeof storeMod.getGroupSlotCount === 'function'
          ? storeMod.getGroupSlotCount(bank?.groupId ?? 0)
          : (bank?.slots?.length ?? 0);
      return Array.from({ length: count }, (_, i) => i);
    },
    getSlot: (bank, idx) => bank?.slots?.[idx],
    setSlot: (bank, idx, slot) => {
      bank.slots[idx] = slot;
    },
    makeBlankSlot: () => storeMod.createEmptySlot(null),
    getSlotPatch: (slot) => slot?.patch,
    setSlotPatch: (slot, p) => {
      slot.patch = p;
    },
    getSyxExportInfo: (bank, bytes) => {
      const base = storeMod.sanitizeFilename(
        (bank?.name || meta.defaultGroupLabel || meta.filePrefix || 'group').replace(/\.json$/i, '')
      );
      const rangeInfo = addressing.getRangeInfo(bank);
      const suffix = supportsRanges && rangeInfo?.shortLabel ? `-${rangeInfo.shortLabel}` : '';
      const filename = `${base}${suffix}.syx`;
      return {
        filename,
        statusMessage: `Exported ${meta.synthName} SysEx group (${bytes.length} bytes) -> ${filename}`,
      };
    },
    ...rawBankStore,
  };

  const paramGetId = rawParams.getId || ((p) => p.key);
  const paramById = new Map(rawParams.list.map((p) => [paramGetId(p), p]));
  const paramsApi = {
    getId: paramGetId,
    getDomId: (_p, id) => `param-${id}`,
    getContainer: (p) =>
      p.container
        ? document.getElementById(p.container)
        : document.querySelector(`[data-section="${p.section}"][data-group="${p.group}"]`),
    getDefaultValue: (p, defPatch) => paramsApi.getValue(defPatch, paramGetId(p)),
    ...rawParams,
  };

  const patchApi = {
    getName: (p) => p?.name || '',
    isModified: (patch, cleanPatch) => {
      if ((patchApi.getName(patch) || '') !== (patchApi.getName(cleanPatch) || '')) return true;
      if (patch?.bytes && cleanPatch?.bytes && patch.bytes.length === cleanPatch.bytes.length) {
        const len = patchApi.compareBytesLength ?? patch.bytes.length;
        for (let i = 0; i < len; i++) {
          if (patch.bytes[i] !== cleanPatch.bytes[i]) return true;
        }
        return false;
      }
      return diffPatches(patch, cleanPatch, { skipDumpOnly: false }).units.length > 0;
    },
    onSingleSyxImported: (decoded, fileName) => {
      const p = patchApi.clone(decoded.patch);
      const name = patchApi.getName(p);
      return {
        patch: p,
        origin: addressing.makeNonRamOrigin(
          'file',
          `${fileName.slice(0, 22)}${name ? ' · ' + name : ''}`
        ),
        statusMsg: `Imported "${name || fileName}" into Scratch`,
      };
    },
    ...rawPatch,
  };

  // ==================== APPLICATION STATE ====================
  const GLOBAL_KBD_PORT_STORAGE_KEY = 'webmidi-editors-kbd-in-v1';
  const KBD_PERF_CCS = new Set([1, 2, 4, 7, 10, 11, 64, 66, 67, 120, 121, 123]);

  const state = {
    midiAccess: null,
    kbdIn: null,
    midiIn: null,
    midiOut: null,
    channel: defaultChannel,
    kbdPlay: true,
    kbdBaseNote: 48, // C3 ('/' = C3, 'm' = Middle C4, '1' = D#6)
    followKnobs: true,
    sidebarOpen: true,
    alsoStoreToSynth: true,
    setupGuideDismissed: false,

    pendingFetchTimer: null,
    bankFetchResolver: null,
    selftestFetchResolver: null,
    bankTransferActive: false,
    bankTransferCancel: false,
    selftestActive: false,
    paramPushActive: false,

    // Disconnected Scratch Buffer (never overwrites stored slots until Save/Store)
    patch: patchApi.createDefault(),
    cleanPatch: patchApi.createDefault(),
    origin: addressing.makeNonRamOrigin('init', 'Init'),
    scratchDirty: false,
    comparingOriginal: false,

    // Working Patch Group & Disk Document state
    workingBank: null,
    activeFileHandle: null,
    lastDirHandle: null,
    activeFileName: '',
    fileDirty: false,
    pendingStoreResolve: null,
  };

  const editThrottle = new Map();
  const kbdHeldNotes = new Map();
  let kbdSustainChannel = null;
  let windowFocused =
    !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
  const midiLedTimers = { kbd: null, in: null, out: null };
  let persistTimer = null;
  let followLedTimer = null;
  let paramPushToken = 0;
  let resendAltHeld = false;
  let pendingSingleGroupFetch = null;

  // ==================== DOM REFERENCES ====================
  const nameInputId = meta.nameInputId || pid('patch-name-input');
  const el = {
    midiKbdIn: document.getElementById('midi-kbd-in'),
    midiIn: document.getElementById('midi-in'),
    midiOut: document.getElementById('midi-out'),
    ledMidiKbd: optById('led-midi-kbd'),
    ledMidiIn: optById('led-midi-in'),
    ledMidiOut: optById('led-midi-out'),
    midiChannel: document.getElementById('midi-channel'),
    btnRefreshMidi: document.getElementById('btn-refresh-midi'),
    midiStatus: document.getElementById('midi-status'),
    midiBanner: document.getElementById('midi-banner'),

    btnToggleSidebar: byId('btn-toggle-sidebar'),
    workspaceLayout: byId('workspace-layout'),
    ledPresetNum: byId('led-preset-num'),
    ledPresetType: byId('led-preset-type'),
    originLabel: byId('origin-label'),
    originDirty: byId('origin-dirty'),
    patchNameInput: document.getElementById(nameInputId),
    btnFetchFrom: byId('btn-fetch-from'),
    btnResend: byId('btn-resend'),
    btnResendParams: optById('btn-resend-params'),
    btnStoreOrigin: byId('btn-store-origin'),
    storeOriginLabel: byId('store-origin-label'),
    btnStoreTo: byId('btn-store-to'),

    btnCompareScratch: byId('btn-compare-scratch'),
    btnRevertScratch: byId('btn-revert-scratch'),
    synthGrid: optPaneById('synth-grid') || document.querySelector('.synth-grid'),
    deepDrawer: optPaneById('deep-drawer'),
    btnTestNote: byId('btn-test-note'),
    chkKbdPlay: byId('chk-kbd-play'),
    kbdToggleLabel:
      document.querySelector(`label[for="${pid('chk-kbd-play')}"]`) ||
      document.querySelector(`.kbd-toggle[for="${pid('chk-kbd-play')}"]`) ||
      document.querySelector('.kbd-toggle'),
    kbdOctLabel: byId('kbd-oct-label'),
    btnOctDown: byId('btn-oct-down'),
    btnOctUp: byId('btn-oct-up'),
    chkFollowKnobs: supportsFollowKnobs ? byId('chk-follow-knobs') : null,
    followKnobsLabel: supportsFollowKnobs ? byId('follow-knobs-label') : null,
    initMenu: optPaneById('init-menu'),
    btnInitMenu: optPaneById('btn-init-menu'),
    btnRandomize: byId('btn-randomize'),
    btnImportSyx: byId('btn-import-syx'),
    btnExportSyx: byId('btn-export-syx'),
    fileImportSyx: byId('file-import-syx'),
    actionStatus: byId('action-status'),

    // Sidebar
    bankEyebrow: optPaneById('bank-eyebrow'),
    bankSlotCount: byId('bank-slot-count'),
    bankDocDot: byId('bank-doc-dot'),
    bankNameInput: byId('bank-name-input'),
    ramGroupSelect: supportsRanges ? byId('ram-group-select') : null,
    btnSendBank: byId('btn-send-bank'),
    btnFetchBank: byId('btn-fetch-bank'),
    btnStoreGroupTo: optPaneById('btn-store-group-to'),
    bankSynthStrip: byId('bank-synth-strip'),
    bankSynthStripText: byId('bank-synth-strip-text'),
    bankProgressBar: byId('bank-progress-bar'),
    bankProgressText: byId('bank-progress-text'),
    bankSlotList: byId('bank-slot-list'),
    btnClearSlot: byId('btn-clear-slot'),
    btnBankNew: byId('btn-bank-new'),
    btnBankOpen: byId('btn-bank-open'),
    btnBankOpenInRange: supportsRanges ? optPaneById('btn-bank-open-in-range') : null,
    btnBankSave: byId('btn-bank-save'),
    btnBankSaveAs: byId('btn-bank-save-as'),
    btnBankRevert: optPaneById('btn-bank-revert'),
    btnBankExportSyx: byId('btn-bank-export-syx'),
    btnOpenBrowser: byId('btn-open-browser'),
    fileOpenBank: byId('file-open-bank'),

    // SysEx Inspector & MIDI Monitor
    sysexByteCount: optPaneById('sysex-byte-count'),
    sysexChecksum: optPaneById('sysex-checksum'),
    sysexSlotLabel: optPaneById('sysex-slot-label'),
    sysexHexPreview: byId('sysex-hex-preview'),
    btnCopySysex: byId('btn-copy-sysex'),
    btnClearLog: byId('btn-clear-log'),
    midiLog: byId('midi-log'),

    // Store / Store Group / Fetch / Unsaved dialogs
    storeDialog: byId('store-dialog'),
    storeForm: byId('store-form'),
    storeNameInput: byId('store-name-input'),
    storeAlsoSynth: byId('store-also-synth'),
    btnStoreCancel: byId('btn-store-cancel'),
    btnStoreSubmit: byId('btn-store-submit'),

    storeGroupDialog: byId('store-group-dialog'),
    storeGroupForm: byId('store-group-form'),
    storeGroupRangeSelect: supportsStoreToRange ? byId('store-group-range-select') : null,
    storeGroupSummary: optPaneById('store-group-summary'),
    storeGroupScratchNote: optPaneById('store-group-scratch-note'),
    btnStoreGroupCancel: byId('btn-store-group-cancel'),
    btnStoreGroupSubmit: optPaneById('btn-store-group-submit'),

    fetchDialog: byId('fetch-dialog'),
    btnFetchClose: byId('btn-fetch-close'),
    btnFetchSelectOnly: byId('btn-fetch-select-only'),
    btnFetchEditBuf: hasEditBufFetch ? byId('btn-fetch-editbuf') : null,
    btnFetchConfirm: byId('btn-fetch-confirm'),

    unsavedDialog: byId('unsaved-dialog'),

    // Synth Setup checklist dialog (optional)
    setupGuideDialog: optById('setup-guide-dialog'),
    chkSetupDontShow: optById('chk-setup-dont-show'),
    btnSetupClose: optById('btn-setup-close'),
    btnOpenSetupGuide: optById('btn-open-setup-guide'),

    // Live Hardware Self-Test dialog (shared top-level)
    btnOpenSelftest: optById('btn-open-selftest'),
    selftestDialog: optById('selftest-dialog'),

    // Pull from File dialog
    bankBrowserDialog: byId('bank-browser-dialog'),
    btnCloseBrowser: byId('btn-close-browser'),
    browserDestSlot: byId('browser-dest-slot'),
    btnBrowserOpenFile: byId('btn-browser-open-file'),
    fileBrowserRef: byId('file-browser-ref'),
    browserBankList: byId('browser-bank-list'),
    browserSelectedTitle: byId('browser-selected-title'),
    browserSelectedMeta: byId('browser-selected-meta'),
    btnBrowserLoadWhole: byId('btn-browser-load-whole'),
    browserPatchList: byId('browser-patch-list'),
  };
  const paneRoot = el.workspaceLayout?.parentElement || document;

  // Resolve envelope SVG elements once
  const envSpecs = envelopes.map((spec) => ({
    ...spec,
    svgEl: document.getElementById(spec.elementId),
  }));

  // ==================== PERSISTENCE & LOGGING ====================
  function loadGlobalKbdPortName() {
    try {
      return localStorage.getItem(GLOBAL_KBD_PORT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  function saveGlobalKbdPortName(name) {
    try {
      localStorage.setItem(GLOBAL_KBD_PORT_STORAGE_KEY, name || '');
    } catch {
      // Ignore storage errors
    }
  }

  const sessionMetaKey = `${meta.prefsStorageKey}:session`;
  let sessionReady = false;

  function loadSessionMeta() {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      const raw = sessionStorage.getItem(sessionMetaKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  function saveSessionMeta(linked, dirty) {
    if (!sessionReady) return;
    try {
      if (typeof sessionStorage === 'undefined') return;
      sessionStorage.setItem(
        sessionMetaKey,
        JSON.stringify({ fileLinked: Boolean(linked), fileDirty: Boolean(dirty) })
      );
    } catch {
      // Ignore storage errors
    }
  }

  function loadPrefs() {
    try {
      return JSON.parse(localStorage.getItem(meta.prefsStorageKey) || '{}') || {};
    } catch {
      return {};
    }
  }

  function savePrefs() {
    try {
      const data = {
        midiInName: state.midiIn?.name ?? '',
        midiOutName: state.midiOut?.name ?? '',
        channel: state.channel,
        kbdPlay: state.kbdPlay,
        kbdBaseNote: state.kbdBaseNote,
        sidebarOpen: state.sidebarOpen,
        alsoStoreToSynth: state.alsoStoreToSynth,
        setupGuideDismissed: state.setupGuideDismissed,
      };
      if (supportsFollowKnobs) data.followKnobs = state.followKnobs;
      localStorage.setItem(meta.prefsStorageKey, JSON.stringify(data));
    } catch {
      // Ignore storage errors
    }
  }

  function persistScratchNow() {
    storeMod.saveScratchState({
      patch: state.patch,
      cleanPatch: state.cleanPatch,
      origin: state.origin,
      dirty: state.scratchDirty,
    });
  }

  function persistScratch() {
    if (persistDebounceMs <= 0) {
      persistScratchNow();
      return;
    }
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistScratchNow();
    }, persistDebounceMs);
  }

  let showingHeldNotes = false;
  const heldNoteStack = [];

  function setActionStatus(text, tone = '') {
    showingHeldNotes = false;
    el.actionStatus.innerHTML = '';
    el.actionStatus.textContent = text;
    el.actionStatus.className = `toast-slot ${tone}`.trim();
  }

  function renderHeldNotesStatus() {
    if (!el.actionStatus) return;
    if (heldNoteStack.length === 0) {
      if (!showingHeldNotes) return;
      showingHeldNotes = false;
      el.actionStatus.innerHTML = '';
      el.actionStatus.textContent = '';
      el.actionStatus.className = 'toast-slot';
      return;
    }
    showingHeldNotes = true;
    el.actionStatus.className = 'toast-slot';
    el.actionStatus.innerHTML = '';

    let hasQwerty = false;
    let hasMidi = false;
    for (const entry of heldNoteStack) {
      if (entry.source === 'midi') hasMidi = true;
      else hasQwerty = true;
    }
    const glyphSpan = document.createElement('span');
    glyphSpan.className =
      hasQwerty && hasMidi
        ? 'status-note-mixed'
        : hasMidi
          ? 'status-note-midi'
          : 'status-note-qwerty';
    glyphSpan.textContent = '♪';
    el.actionStatus.appendChild(glyphSpan);

    for (const entry of heldNoteStack) {
      const sp = document.createElement('span');
      sp.className = entry.source === 'midi' ? 'status-note-midi' : 'status-note-qwerty';
      sp.textContent = ` ${midiNoteName(entry.note)}`;
      el.actionStatus.appendChild(sp);
    }
  }

  function syncQwertyHeldNotes(entries) {
    const keepIds = new Set(entries.map((e) => e.id));
    for (let i = heldNoteStack.length - 1; i >= 0; i--) {
      if (heldNoteStack[i].source === 'qwerty' && !keepIds.has(heldNoteStack[i].id)) {
        heldNoteStack.splice(i, 1);
      }
    }
    const existingIds = new Set(heldNoteStack.map((e) => e.id));
    for (const e of entries) {
      if (!existingIds.has(e.id)) {
        heldNoteStack.push({ id: e.id, note: e.note, source: 'qwerty' });
      }
    }
    renderHeldNotesStatus();
  }

  function updateMidiHeldNoteDisplay(note, isOn) {
    const id = `m:${note}`;
    for (let i = heldNoteStack.length - 1; i >= 0; i--) {
      if (heldNoteStack[i].id === id) heldNoteStack.splice(i, 1);
    }
    if (isOn) {
      heldNoteStack.push({ id, note, source: 'midi' });
    }
    renderHeldNotesStatus();
  }

  function clearMidiHeldNoteDisplay() {
    let removed = false;
    for (let i = heldNoteStack.length - 1; i >= 0; i--) {
      if (heldNoteStack[i].source === 'midi') {
        heldNoteStack.splice(i, 1);
        removed = true;
      }
    }
    if (removed) renderHeldNotesStatus();
  }

  function syncHeldMidiLeds() {
    if (hostCtx?.syncHeldMidiLeds) {
      hostCtx.syncHeldMidiLeds();
      return;
    }
    const extHeld = kbdHeldNotes.size > 0 || kbdSustainChannel !== null;
    const anyOutHeld =
      extHeld || Boolean(kbdController?.hasActiveNotes?.()) || Boolean(uiApi.hasActiveNotes?.());
    el.ledMidiKbd?.classList.toggle('held', extHeld);
    el.ledMidiOut?.classList.toggle('held', anyOutHeld);
  }

  function blinkMidiLed(which, style = 'active') {
    if (hostCtx?.blinkMidiLed) {
      hostCtx.blinkMidiLed(which, style);
      return;
    }
    const led =
      which === 'kbd' ? el.ledMidiKbd :
      which === 'in' ? el.ledMidiIn :
      which === 'out' ? el.ledMidiOut : null;
    if (!led) return;
    if (style === 'ignored') {
      if (!led.classList.contains('active')) led.classList.add('ignored');
    } else {
      led.classList.remove('ignored');
      led.classList.add('active');
    }
    if (midiLedTimers[which]) clearTimeout(midiLedTimers[which]);
    midiLedTimers[which] = setTimeout(() => {
      midiLedTimers[which] = null;
      led.classList.remove('active', 'ignored');
    }, 110);
  }

  const rawLogMidi = createMidiLogger(el.midiLog, {
    maxEntries: 150,
    compactLongThreshold: meta.logCompactThreshold ?? 18,
  });

  function logMidi(type, message, bytes) {
    if (type === 'tx') blinkMidiLed('out');
    rawLogMidi(type, message, bytes);
  }

  function ensureMidiOut() {
    if (!state.midiOut) {
      setActionStatus(`Select a To Synth port first`, 'error');
      return false;
    }
    return true;
  }

  function sendRawMidi(bytes, description) {
    if (!ensureMidiOut()) return false;
    if (!bytes) return true;
    try {
      const isMulti = Array.isArray(bytes) && (bytes.length === 0 || bytes[0] instanceof Uint8Array);
      if (isMulti) {
        if (bytes.length === 0) return true;
        let totalLen = 0;
        for (const msg of bytes) {
          state.midiOut.send(msg);
          totalLen += msg.length;
        }
        blinkMidiLed('out');
        if (description) {
          const flat = new Uint8Array(totalLen);
          let off = 0;
          for (const msg of bytes) {
            flat.set(msg, off);
            off += msg.length;
          }
          rawLogMidi('tx', description, flat);
        }
        return true;
      }
      state.midiOut.send(bytes);
      blinkMidiLed('out');
      if (bytes.length >= 2 && (bytes[0] & 0xF0) === 0xB0 && (bytes[1] === 120 || bytes[1] === 121 || bytes[1] === 123)) {
        kbdHeldNotes.clear();
        kbdSustainChannel = null;
        clearMidiHeldNoteDisplay();
        syncHeldMidiLeds();
      }
      if (description) rawLogMidi('tx', description, bytes);
      return true;
    } catch (err) {
      logMidi('err', `Send failed: ${err.message}`);
      setActionStatus(`MIDI send error: ${err.message}`, 'error');
      return false;
    }
  }

  function isWindowFocused() {
    if (!windowFocused || document.hidden) return false;
    if (typeof document.hasFocus === 'function') return document.hasFocus();
    return true;
  }

  function releaseKbdNotes(sendPanicCC = false) {
    let sentAny = false;
    if (state.midiOut && kbdHeldNotes.size > 0) {
      for (const [note, ch] of kbdHeldNotes) {
        try {
          state.midiOut.send([0x80 | ((ch - 1) & 0x0F), note & 0x7F, 0]);
          sentAny = true;
        } catch {
          // Ignore send failure during port switch
        }
      }
    }
    kbdHeldNotes.clear();
    clearMidiHeldNoteDisplay();
    if (state.midiOut && kbdSustainChannel !== null) {
      try {
        state.midiOut.send([0xB0 | ((kbdSustainChannel - 1) & 0x0F), 64, 0]);
        sentAny = true;
      } catch {
        // Ignore
      }
    }
    kbdSustainChannel = null;
    syncHeldMidiLeds();
    if (sendPanicCC && state.midiOut) {
      try {
        state.midiOut.send([0xB0 | ((state.channel - 1) & 0x0F), 123, 0]);
        sentAny = true;
      } catch {
        // Ignore
      }
    }
    if (sentAny) blinkMidiLed('out');
  }

  function handleKbdMidiMessage(event) {
    const data = event?.data;
    if (!data || data.length === 0) return;
    const status = data[0];
    if (status >= 0xF0) return; // Drop SysEx, System Common, and Realtime (clock/active sensing)
    if (!isWindowFocused()) return;

    blinkMidiLed('kbd');

    const busy = state.bankTransferActive || state.selftestActive;
    const type = status & 0xF0;
    const outStatus = type | ((state.channel - 1) & 0x0F);
    let outBytes = null;

    if (type === 0x80 && data.length >= 3) {
      const note = data[1] & 0x7F;
      const ch = kbdHeldNotes.get(note) ?? state.channel;
      kbdHeldNotes.delete(note);
      updateMidiHeldNoteDisplay(note, false);
      outBytes = [0x80 | ((ch - 1) & 0x0F), note, data[2] & 0x7F];
    } else if (type === 0x90 && data.length >= 3) {
      const note = data[1] & 0x7F;
      const vel = data[2] & 0x7F;
      if (vel === 0) {
        const ch = kbdHeldNotes.get(note) ?? state.channel;
        kbdHeldNotes.delete(note);
        updateMidiHeldNoteDisplay(note, false);
        outBytes = [0x90 | ((ch - 1) & 0x0F), note, 0];
      } else if (!busy) {
        kbdHeldNotes.set(note, state.channel);
        updateMidiHeldNoteDisplay(note, true);
        outBytes = [outStatus, note, vel];
      }
    } else if (type === 0xA0 && data.length >= 3) {
      if (!busy) {
        outBytes = [outStatus, data[1] & 0x7F, data[2] & 0x7F];
      }
    } else if (type === 0xB0 && data.length >= 3) {
      const cc = data[1] & 0x7F;
      const val = data[2] & 0x7F;
      if (KBD_PERF_CCS.has(cc)) {
        if (cc === 120 || cc === 123) {
          kbdHeldNotes.clear();
          kbdSustainChannel = null;
          clearMidiHeldNoteDisplay();
          outBytes = [outStatus, cc, val];
        } else if (!busy) {
          if (cc === 64) {
            kbdSustainChannel = val >= 64 ? state.channel : null;
          } else if (cc === 121) {
            kbdSustainChannel = null;
          }
          outBytes = [outStatus, cc, val];
        }
      }
    } else if (type === 0xD0 && data.length >= 2) {
      if (!busy) {
        outBytes = [outStatus, data[1] & 0x7F];
      }
    } else if (type === 0xE0 && data.length >= 3) {
      if (!busy) {
        outBytes = [outStatus, data[1] & 0x7F, data[2] & 0x7F];
      }
    }

    syncHeldMidiLeds();
    if (!outBytes || !state.midiOut) return;
    try {
      state.midiOut.send(outBytes);
      blinkMidiLed('out');
    } catch {
      // Ignore transient MIDI send failure during hot-unplug
    }
  }

  function clearEditThrottle() {
    for (const entry of editThrottle.values()) {
      if (entry.timer) clearTimeout(entry.timer);
    }
    editThrottle.clear();
    midiApi.clearThrottle?.(ctx);
  }

  function updateResendButtonLabel() {
    if (!el.btnResend) return;
    if (state.paramPushActive) {
      el.btnResend.textContent = 'Cancel';
    } else if (supportsParamResend && resendAltHeld) {
      el.btnResend.textContent = 'Resend Params';
    } else {
      el.btnResend.textContent = 'Resend';
    }
  }

  function cancelParamPush() {
    if (!state.paramPushActive) return false;
    paramPushToken++;
    state.paramPushActive = false;
    updateResendButtonLabel();
    return true;
  }

  function resolveActiveWireUnits(patchObj = state.patch, { skipDumpOnly = true } = {}) {
    const units = [];
    const seenWireKeys = new Set();
    let skippedDumpOnly = 0;

    for (const p of paramsApi.list) {
      const transport = p.transport || 'param';
      if (transport === 'none') continue;
      if (typeof p.isActive === 'function' && !p.isActive(patchObj)) continue;
      const id = paramsApi.getId(p);
      const wireKey = p.wireKey ?? String(id);
      if (skipDumpOnly && transport === 'dump-only') {
        skippedDumpOnly++;
        continue;
      }
      if (seenWireKeys.has(wireKey)) continue;
      seenWireKeys.add(wireKey);
      units.push({ param: p, id, wireKey, transport });
    }
    return { units, skippedDumpOnly };
  }

  function diffPatches(patchA, patchB, { skipDumpOnly = true } = {}) {
    const changedWireKeys = new Set();
    for (const p of paramsApi.list) {
      const id = paramsApi.getId(p);
      if (paramsApi.getValue(patchA, id) !== paramsApi.getValue(patchB, id)) {
        changedWireKeys.add(p.wireKey ?? String(id));
      }
    }
    const resolved = resolveActiveWireUnits(patchB, { skipDumpOnly });
    return {
      units: resolved.units.filter((u) => changedWireKeys.has(u.wireKey)),
      skippedDumpOnly: resolved.skippedDumpOnly,
    };
  }

  function patchesMatchParams(patchA, patchB) {
    if (!patchA || !patchB) return false;
    return diffPatches(patchA, patchB, { skipDumpOnly: false }).units.length === 0;
  }

  function resolveFetchedSlotName(prevSlot, fetchedPatch, fetchedName) {
    const prevName = (prevSlot?.name || '').trim();
    if (!prevSlot || prevSlot.empty || !prevName) return fetchedName;
    const prevPatch = bankStore.getSlotPatch(prevSlot);
    if (!patchesMatchParams(prevPatch, fetchedPatch)) return fetchedName;

    // Synths that do not persist patch names on hardware always keep the in-memory name
    // when the fetched parameters match the existing slot.
    if (patchApi.hasHardwareName === false) return prevName;

    // Synths with hardware names keep a longer/mixed-case computer name if hardware returned
    // an empty name or a name matching the hardware-normalized version of prevName.
    const hwName = (patchApi.getName(fetchedPatch) || '').trim();
    if (!hwName) return prevName;
    const norm = patchApi.normalizeHardwareName;
    if (norm && norm(prevName).trim() === norm(hwName).trim()) {
      return prevName;
    }
    return fetchedName;
  }

  async function sendPatchAsParams(
    patchObj = state.patch,
    { label = '', diffAgainst = null, paceMs = paramPushDelayMs, skipDumpOnly = true, quiet = false } = {}
  ) {
    if (!supportsParamResend) return false;
    if (state.paramPushActive) {
      cancelParamPush();
      return false;
    }
    if (!ensureMidiOut()) return false;

    clearEditThrottle();
    const { units, skippedDumpOnly } = diffAgainst
      ? diffPatches(diffAgainst, patchObj, { skipDumpOnly })
      : resolveActiveWireUnits(patchObj, { skipDumpOnly });

    if (units.length === 0) {
      if (!quiet) {
        const skipNote = skippedDumpOnly ? ` (${skippedDumpOnly} dump-only skipped)` : '';
        setActionStatus(`No parameter changes to send to ${meta.synthName}${skipNote}`, 'ok');
      }
      return true;
    }

    const token = ++paramPushToken;
    state.paramPushActive = true;
    updateResendButtonLabel();
    if (!quiet) {
      setActionStatus(`Sending ${units.length} parameter changes to ${meta.synthName}…`);
    }

    let sent = 0;
    let failed = false;
    try {
      for (let idx = 0; idx < units.length; idx++) {
        if (token !== paramPushToken || !state.midiOut) break;
        const encoded = midiApi.encodeParamMessages(ctx, patchObj, units[idx].param);
        if (encoded) {
          const messages =
            encoded instanceof Uint8Array || Array.isArray(encoded) ? encoded : encoded.messages;
          const desc =
            encoded instanceof Uint8Array || Array.isArray(encoded) ? '' : encoded.description || '';
          if (messages) {
            if (!sendRawMidi(messages, desc)) {
              failed = true;
              break;
            }
            sent++;
          }
        }
        if (paceMs > 0 && idx < units.length - 1 && token === paramPushToken) {
          await sleep(paceMs);
        }
      }
    } finally {
      if (token === paramPushToken) {
        state.paramPushActive = false;
        updateResendButtonLabel();
      }
    }

    const canceled = token !== paramPushToken;
    if (!quiet && !failed) {
      if (canceled) {
        setActionStatus(`Canceled parameter resend (${sent}/${units.length} sent)`);
      } else {
        const skipNote = skippedDumpOnly ? ` (${skippedDumpOnly} dump-only skipped)` : '';
        const tag = label ? ` for ${label}` : '';
        setActionStatus(
          `Sent ${sent} parameter changes${tag} to ${meta.synthName}${skipNote}`,
          'ok'
        );
      }
    }
    return !failed && !canceled;
  }

  function scheduleLiveEdit(throttleKey, buildBytes, description, valueSig, isFinal) {
    if (!state.midiOut) return;
    const entry = editThrottle.get(throttleKey) || { lastSentAt: 0, lastVal: null, timer: null };
    const now = performance.now();

    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }

    if (isFinal) {
      if (entry.lastVal !== valueSig) {
        sendRawMidi(buildBytes(), description);
        entry.lastSentAt = now;
        entry.lastVal = valueSig;
      }
      editThrottle.set(throttleKey, entry);
      return;
    }

    const elapsed = now - entry.lastSentAt;
    if (elapsed >= editThrottleMs && entry.lastVal !== valueSig) {
      sendRawMidi(buildBytes(), description);
      entry.lastSentAt = now;
      entry.lastVal = valueSig;
    } else {
      entry.timer = setTimeout(() => {
        entry.timer = null;
        sendRawMidi(buildBytes(), description);
        entry.lastSentAt = performance.now();
        entry.lastVal = valueSig;
      }, Math.max(4, editThrottleMs - elapsed));
    }
    editThrottle.set(throttleKey, entry);
  }

  function displayedPatch() {
    return state.comparingOriginal ? state.cleanPatch : state.patch;
  }

  function currentPatchName() {
    return patchApi.getName(state.patch);
  }

  function displayedPatchName() {
    return patchApi.getName(displayedPatch());
  }

  function isScratchModified() {
    return patchApi.isModified(state.patch, state.cleanPatch);
  }

  function toHexBytes(bytes) {
    return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  }

  function flashFollowKnobsLed() {
    if (!el.followKnobsLabel) return;
    el.followKnobsLabel.classList.add('playing');
    if (followLedTimer) clearTimeout(followLedTimer);
    followLedTimer = setTimeout(() => {
      followLedTimer = null;
      el.followKnobsLabel.classList.remove('playing');
    }, 180);
  }

  function openSetupGuide() {
    if (!el.setupGuideDialog || el.setupGuideDialog.open) return;
    if (el.chkSetupDontShow) el.chkSetupDontShow.checked = Boolean(state.setupGuideDismissed);
    el.setupGuideDialog.showModal();
  }

  function closeSetupGuide() {
    if (!el.setupGuideDialog) return;
    if (el.chkSetupDontShow) {
      const next = Boolean(el.chkSetupDontShow.checked);
      if (next !== state.setupGuideDismissed) {
        state.setupGuideDismissed = next;
        savePrefs();
      }
    }
    if (el.setupGuideDialog.open) el.setupGuideDialog.close();
  }

  // ==================== LIVE HARDWARE SELF-TEST ====================
  function waitForSelfTestReply(triggerFn, timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (state.selftestFetchResolver === onReply) state.selftestFetchResolver = null;
        resolve(null);
      }, timeoutMs);
      const onReply = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (state.selftestFetchResolver === onReply) state.selftestFetchResolver = null;
        resolve(res?.patch || null);
      };
      state.selftestFetchResolver = onReply;
      Promise.resolve()
        .then(() => triggerFn())
        .catch(() => onReply(null));
    });
  }

  function buildSelfTestEnv({ show } = {}) {
    // Only synths with a true Edit Buffer read opcode reflect live param edits on read-back;
    // borrowed RAM/flash scratch slots hold the last dumped patch, not live CC/param changes.
    const canReadScratch = Boolean(hasEditBufFetch);
    const canStoreSlots = Boolean(
      midiApi.storeSlotToHardware && midiApi.requestPatch && memory?.userSlots?.length
    );
    const fetchTimeoutMs = Math.max(
      1500,
      midiApi.singleFetchTimeoutMs ?? midiApi.groupFetchTimeoutMs ?? 2000
    );
    const fetchGapMs = Math.max(40, midiApi.groupFetchDelayMs ?? 40);
    const storeSettleMs = Math.max(220, (midiApi.groupStoreDelayMs ?? 150) + 100);

    return {
      synthName: meta.synthName,
      params: paramsApi,
      patch: patchApi,
      midi: midiApi,
      encodeCtx: ctx,
      memory,
      knownQuirks: selfTestConfig?.knownQuirks || [],
      canReadScratch,
      canStoreSlots,
      send: (messages, description) => sendRawMidi(messages, description),
      writeScratch: async (patchObj) => {
        const ok = Boolean(sendScratchLive(patchObj, { label: 'Self-Test', quiet: true }));
        if (ok) await sleep(Math.max(80, midiApi.scratchSettleMs ?? 80));
        return ok;
      },
      readScratch: () => {
        if (!state.midiOut || !state.midiIn || !hasEditBufFetch) return Promise.resolve(null);
        return waitForSelfTestReply(
          () =>
            midiApi.requestEditBufferFetch
              ? midiApi.requestEditBufferFetch(ctx)
              : midiApi.requestEditBuffer(ctx),
          fetchTimeoutMs
        );
      },
      readSlot: (addr) => {
        if (!state.midiOut || !state.midiIn || !midiApi.requestPatch) return Promise.resolve(null);
        return waitForSelfTestReply(
          () => midiApi.requestPatch(ctx, addr, { isGroupFetch: false }),
          fetchTimeoutMs
        );
      },
      storeSlot: async (addr, patchObj) => {
        if (!state.midiOut || !midiApi.storeSlotToHardware) return false;
        const raw = patchApi.clone(patchObj);
        const name = patchApi.getName(raw) || 'SELFTEST';
        const hwPatch = patchApi.prepareHardwarePatch
          ? patchApi.prepareHardwarePatch(raw, { isEmpty: false, name })
          : raw;
        const res = await midiApi.storeSlotToHardware(ctx, addr, hwPatch, {
          name,
          isEmpty: false,
          isScratchStore: false,
          isGroupStore: false,
        });
        return Boolean(res);
      },
      sleep,
      channel: () => state.channel,
      show,
      timing: {
        paramDelayMs: Math.max(12, midiApi.paramPushDelayMs ?? 0, midiApi.editThrottleMs ?? 20),
        settleMs: 70,
        storeSettleMs,
        fetchGapMs,
        estFetchMs: Math.max(220, fetchGapMs),
        estStoreMs: Math.max(250, storeSettleMs),
        ...(midiApi.selfTestTiming || {}),
      },
      info: {
        portOut: state.midiOut?.name || '-',
        portIn: state.midiIn?.name || '-',
        channel: state.channel,
        build: loadedBuildStamp || '',
      },
    };
  }

  async function openSelfTestDialog() {
    const dlg = el.selftestDialog;
    if (!dlg || dlg.open) return;
    if (state.bankTransferActive || state.selftestActive) {
      setActionStatus('Wait for the active transfer to finish first', 'error');
      return;
    }
    if (!(await guardUnsavedChanges('run the hardware self-test'))) return;
    if (!(await guardUnsavedGroup('run the hardware self-test'))) return;

    const titleEl = optById('selftest-title');
    const slotsNoteEl = optById('selftest-slots-note');
    const scopeEl = optById('selftest-scope');
    const blockedEl = optById('selftest-blocked');
    const optionsPanel = optById('selftest-options-panel');
    const progressWrap = optById('selftest-progress-wrap');
    const statusTextEl = optById('selftest-status-text');
    const progressPctEl = optById('selftest-progress-pct');
    const progressBarEl = optById('selftest-progress-bar');
    const reportEl = optById('selftest-report');
    const chkRoundTrip = optById('chk-selftest-roundtrip');
    const chkWhole = optById('chk-selftest-whole');
    const chkAudible = optById('chk-selftest-audible');
    const btnCopy = optById('btn-selftest-copy');
    const btnClose = optById('btn-selftest-close');
    const btnAbort = optById('btn-selftest-abort');
    const btnRun = optById('btn-selftest-run');

    if (titleEl) titleEl.textContent = `${meta.synthName} — Hardware Self-Test`;
    if (chkRoundTrip) chkRoundTrip.checked = true;
    if (chkWhole) chkWhole.checked = hasEditBufFetch;
    if (chkAudible) chkAudible.checked = true;

    const readOpts = () => ({
      roundTrip: Boolean(chkRoundTrip?.checked),
      wholePatch: Boolean(hasEditBufFetch && chkWhole?.checked),
      audible: Boolean(chkAudible?.checked),
    });

    const previewRunner = createSelfTestRunner(buildSelfTestEnv());

    const baseTitle = typeof document?.title === 'string' ? document.title : null;
    const setTabTitle = (nextTitle) => {
      if (baseTitle !== null) document.title = nextTitle;
    };

    let running = false;
    let aborted = false;
    let lastReport = '';

    const setCheckboxesDisabled = (disabled) => {
      if (chkRoundTrip) chkRoundTrip.disabled = disabled;
      if (chkWhole) chkWhole.disabled = disabled || !hasEditBufFetch;
      if (chkAudible) chkAudible.disabled = disabled;
    };

    const refreshScope = () => {
      const opts = readOpts();
      const info = previewRunner.plan(opts);
      const anySelected = opts.roundTrip || opts.wholePatch || opts.audible;
      const needsIn = opts.roundTrip || opts.wholePatch;

      if (slotsNoteEl) {
        slotsNoteEl.textContent = info.slots.length
          ? `User slots touched: ${info.slots.map((s) => s.code).join(', ')} (last ${info.slots.length} user slot${info.slots.length === 1 ? '' : 's'}, excluding any scratch slot).`
          : 'No user slots will be written with these options (only the live scratch patch).';
      }

      if (scopeEl) {
        if (!anySelected) {
          scopeEl.textContent = 'Select at least one test above.';
        } else {
          const parts = [];
          if (info.scratchWrites > 0) parts.push(`${info.scratchWrites} scratch writes`);
          if (info.slotStores > 0 && info.slots.length) {
            parts.push(`${info.slotStores} stores across ${info.slots.map((s) => s.code).join(', ')}`);
          }
          if (opts.audible) parts.push('25 audible notes');
          parts.push(info.durationText);
          const notes = [];
          if (info.dumpOnlyCount > 0) notes.push(`${info.dumpOnlyCount} dump-only, whole-patch path only`);
          if (!hasEditBufFetch) notes.push('no Edit Buffer read-back on this synth — user slots + audible only');
          const suffix = notes.length ? ` (${notes.join('; ')})` : '';
          scopeEl.textContent = `Will test ${info.liveCount} live parameters — ${parts.join(', ')}.${suffix}`;
        }
      }

      let blockReason = '';
      if (!state.midiOut) {
        blockReason = `Connect a To Synth port (${meta.synthName} MIDI IN) before running the self-test.`;
      } else if (needsIn && !state.midiIn) {
        blockReason = `Connect a From Synth port (${meta.synthName} MIDI OUT) to verify hardware read-back.`;
      } else if (!anySelected) {
        blockReason = 'Select at least one test to run.';
      }

      if (blockedEl) {
        blockedEl.textContent = blockReason;
        blockedEl.classList.toggle('hidden', !blockReason);
      }
      if (btnRun) btnRun.disabled = running || Boolean(blockReason);
    };

    // Reset UI to pre-run state
    dlg.classList.remove('selftest-running');
    optionsPanel?.classList.remove('hidden');
    progressWrap?.classList.add('hidden');
    progressWrap?.classList.remove('is-done', 'is-error');
    if (progressBarEl) progressBarEl.style.width = '0%';
    if (progressPctEl) progressPctEl.textContent = '0%';
    if (statusTextEl) statusTextEl.textContent = 'Preparing…';
    reportEl?.classList.add('hidden');
    if (reportEl) reportEl.textContent = '';
    btnCopy?.classList.add('hidden');
    btnAbort?.classList.add('hidden');
    if (btnClose) {
      btnClose.textContent = 'Cancel';
      btnClose.disabled = false;
    }
    if (btnRun) {
      btnRun.textContent = 'Run Self-Test';
      btnRun.classList.remove('hidden');
    }
    setCheckboxesDisabled(false);
    refreshScope();

    const onOptChange = () => refreshScope();

    const onRun = async () => {
      if (running) return;
      const opts = readOpts();

      running = true;
      aborted = false;
      lastReport = '';
      state.selftestActive = true;
      cancelParamPush();
      clearEditThrottle();
      kbdController.releaseAll(false);

      dlg.classList.add('selftest-running');
      setTabTitle(`🧪 0% ${meta.synthName}`);
      setCheckboxesDisabled(true);
      progressWrap?.classList.remove('hidden', 'is-done', 'is-error');
      if (progressBarEl) progressBarEl.style.width = '2%';
      if (progressPctEl) progressPctEl.textContent = '0%';
      if (statusTextEl) statusTextEl.textContent = 'Starting hardware self-test…';
      reportEl?.classList.remove('hidden');
      if (reportEl) reportEl.textContent = '';
      btnRun?.classList.add('hidden');
      btnAbort?.classList.remove('hidden');
      if (btnAbort) btnAbort.disabled = false;
      btnCopy?.classList.remove('hidden');
      if (btnClose) btnClose.disabled = true;

      // Snapshot user's current scratch patch & UI state so live sliders can animate
      // without clobbering localStorage, then restore cleanly in finally.
      const savedScratch = {
        patch: patchApi.clone(state.patch),
        cleanPatch: patchApi.clone(state.cleanPatch),
        origin: { ...state.origin },
        scratchDirty: state.scratchDirty,
        comparingOriginal: state.comparingOriginal,
      };

      const showLivePatch = (workPatch) => {
        if (!workPatch) return;
        state.patch = patchApi.clone(workPatch);
        state.cleanPatch = state.patch;
        state.comparingOriginal = false;
        paramControls.syncAll();
        updateAllEnvelopePreviews();
        uiApi.syncCustomControls?.(ctx, state.patch);
      };

      const runner = createSelfTestRunner(buildSelfTestEnv({ show: showLivePatch }));
      let result = null;
      try {
        result = await runner.run(opts, {
          isAborted: () => aborted,
          onProgress: ({ fraction, text, hasFailure }) => {
            const pct = Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)));
            if (progressBarEl) progressBarEl.style.width = `${pct}%`;
            if (progressPctEl) progressPctEl.textContent = `${pct}%`;
            if (statusTextEl && text) statusTextEl.textContent = text;
            if (running) {
              setTabTitle(`${hasFailure ? '⚠️' : '🧪'} ${pct}% ${meta.synthName}`);
            }
          },
          onReport: (text) => {
            lastReport = text;
            if (reportEl) {
              const nearBottom =
                reportEl.scrollHeight - reportEl.scrollTop - reportEl.clientHeight < 36;
              reportEl.textContent = text;
              if (nearBottom) reportEl.scrollTop = reportEl.scrollHeight;
            }
          },
        });
      } finally {
        running = false;
        state.selftestActive = false;
        state.selftestFetchResolver = null;

        state.patch = savedScratch.patch;
        state.cleanPatch = savedScratch.cleanPatch;
        state.origin = savedScratch.origin;
        state.scratchDirty = savedScratch.scratchDirty;
        state.comparingOriginal = savedScratch.comparingOriginal;
        refreshAllControls();
        renderBankSidebar();
        if (state.midiOut) {
          sendScratchLive(
            state.comparingOriginal ? state.cleanPatch : state.patch,
            { label: state.origin.label, quiet: true }
          );
        }

        dlg.classList.remove('selftest-running');
        setCheckboxesDisabled(false);
        btnAbort?.classList.add('hidden');
        if (btnClose) {
          btnClose.textContent = 'Close';
          btnClose.disabled = false;
        }
        if (btnRun) {
          btnRun.textContent = 'Run Again';
          btnRun.classList.remove('hidden');
        }
        if (lastReport) btnCopy?.classList.remove('hidden');
        if (reportEl) reportEl.scrollTop = 0;

        const ok = Boolean(result && !result.aborted && !result.fatal && result.failures === 0);
        setTabTitle(`${ok ? '✅' : '⚠️'} ${meta.synthName}`);
        progressWrap?.classList.toggle('is-done', ok);
        progressWrap?.classList.toggle('is-error', !ok);
        if (progressBarEl) progressBarEl.style.width = '100%';
        if (progressPctEl) progressPctEl.textContent = '100%';
        if (statusTextEl) {
          const knownSuffix = result?.knownCount
            ? ` (${result.knownCount} known quirk${result.knownCount === 1 ? '' : 's'})`
            : '';
          statusTextEl.textContent = result?.aborted
            ? 'Self-test stopped — slots restored where possible'
            : result?.fatal
              ? `❌ Stopped: ${result.fatal}`
              : ok
                ? `✅ Self-test complete — 0 failures${knownSuffix}`
                : `❌ Self-test complete — ${result?.failures ?? 0} failure${result?.failures === 1 ? '' : 's'}${knownSuffix}`;
        }
        refreshScope();
      }
    };

    const onAbort = () => {
      if (!running) return;
      aborted = true;
      if (btnAbort) btnAbort.disabled = true;
      if (statusTextEl) statusTextEl.textContent = 'Stopping and restoring slots…';
      if (state.selftestFetchResolver) {
        const fn = state.selftestFetchResolver;
        state.selftestFetchResolver = null;
        fn(null);
      }
    };

    const onCopy = async () => {
      if (!lastReport) return;
      try {
        await navigator.clipboard.writeText(lastReport);
        if (btnCopy) {
          const orig = btnCopy.textContent;
          btnCopy.textContent = 'Copied!';
          setTimeout(() => {
            if (btnCopy) btnCopy.textContent = orig;
          }, 1400);
        }
      } catch {
        setActionStatus('Clipboard copy unavailable', 'error');
      }
    };

    const cleanup = () => {
      chkRoundTrip?.removeEventListener('change', onOptChange);
      chkWhole?.removeEventListener('change', onOptChange);
      chkAudible?.removeEventListener('change', onOptChange);
      btnRun?.removeEventListener('click', onRun);
      btnAbort?.removeEventListener('click', onAbort);
      btnCopy?.removeEventListener('click', onCopy);
      btnClose?.removeEventListener('click', onClose);
      dlg.removeEventListener('cancel', onNativeCancel);
    };

    const onClose = () => {
      if (running) return;
      if (baseTitle !== null) document.title = baseTitle;
      cleanup();
      if (dlg.open) dlg.close();
    };

    const onNativeCancel = (e) => {
      e.preventDefault();
      if (!running) onClose();
    };

    chkRoundTrip?.addEventListener('change', onOptChange);
    chkWhole?.addEventListener('change', onOptChange);
    chkAudible?.addEventListener('change', onOptChange);
    btnRun?.addEventListener('click', onRun);
    btnAbort?.addEventListener('click', onAbort);
    btnCopy?.addEventListener('click', onCopy);
    btnClose?.addEventListener('click', onClose);
    dlg.addEventListener('cancel', onNativeCancel);

    dlg.showModal();
  }

  function openDeepDiveTab(tabId, { scroll = true } = {}) {
    if (el.deepDrawer) el.deepDrawer.open = true;
    (paneRoot.querySelectorAll ? paneRoot : document).querySelectorAll('.deep-tab').forEach((btn) => {
      const ds = btn.dataset?.tab;
      const on = ds === tabId || `tab-${ds}` === tabId;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    (paneRoot.querySelectorAll ? paneRoot : document).querySelectorAll('.deep-panel').forEach((panel) => {
      const on = panel.id === tabId || panel.id === `tab-${tabId}`;
      panel.classList.toggle('active', on);
    });
    if (scroll) el.deepDrawer?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  }

  // ==================== WEB MIDI HOST ====================
  const midiHost = isSharedHost
    ? hostCtx.sharedMidiHost
    : createWebMidiHost({
    synthName: meta.hostSynthName || meta.synthName,
    readyLogMessage: meta.readyLogMessage || undefined,
    portNameMatch: meta.portNameMatch || undefined,
    elements: {
      midiKbdIn: el.midiKbdIn,
      midiIn: el.midiIn,
      midiOut: el.midiOut,
      btnRefreshMidi: el.btnRefreshMidi,
      midiStatus: el.midiStatus,
      midiBanner: el.midiBanner,
    },
    getSavedPortNames: () => {
      const p = loadPrefs();
      return {
        kbdInName: loadGlobalKbdPortName(),
        inName: p.midiInName,
        outName: p.midiOutName,
      };
    },
    onMidiMessage: (event) => {
      const data = event?.data;
      const handled = midiApi.onMidiMessage(ctx, event);
      if (data?.length && data[0] < 0xF8) {
        blinkMidiLed('in', handled === false ? 'ignored' : 'active');
      }
    },
    onKbdMessage: handleKbdMidiMessage,
    onConnectionChange: (info) => {
      if (info.kbdChanged) releaseKbdNotes(false);
      state.midiAccess = info.midiAccess;
      state.kbdIn = info.kbdIn;
      state.midiIn = info.midiIn;
      state.midiOut = info.midiOut;
      if (info.outChanged) {
        kbdHeldNotes.clear();
        kbdSustainChannel = null;
        clearMidiHeldNoteDisplay();
        syncHeldMidiLeds();
        cancelParamPush();
        clearEditThrottle();
      }
      if (info.userInitiated) {
        if (info.kbdChanged) saveGlobalKbdPortName(info.kbdIn?.name ?? '');
        if (info.inChanged || info.outChanged) savePrefs();
        if (info.kbdIn && info.midiIn && info.kbdIn.id === info.midiIn.id) {
          setActionStatus(
            `Keyboard matches From Synth — disable Local Control on ${meta.synthName} to avoid double notes`
          );
        }
      }
      if (info.outChanged && info.midiOut) {
        if (driver.chrome?.setupGuide?.logHint) {
          logMidi('info', driver.chrome.setupGuide.logHint);
        }
        if (el.setupGuideDialog && !state.setupGuideDismissed && !el.setupGuideDialog.open) {
          openSetupGuide();
        }
      }
      midiApi.onConnectionChange?.(ctx, info);
    },
    logMidi,
    setActionStatus,
  });

  // ==================== PARAMETER CONTROLS ====================
  const envStageRoles = new Map();
  const ENV_STAGE_NAMES = ['env-a', 'env-d', 'env-s', 'env-r'];
  for (const spec of envSpecs) {
    if (Array.isArray(spec.keys) && spec.keys.length === 4) {
      spec.keys.forEach((k, idx) => {
        if (k != null && !envStageRoles.has(k)) envStageRoles.set(k, ENV_STAGE_NAMES[idx]);
      });
    }
  }
  const defaultResetPatch = patchApi.createDefault();
  const paramControls = createParamControls({
    parameters: paramsApi.list,
    getId: paramsApi.getId,
    getDomId: paramsApi.getDomId,
    getContainer: paramsApi.getContainer,
    getBadgeText: paramsApi.getBadgeText,
    getCompactBadgeText: paramsApi.getCompactBadgeText,
    getTooltip: paramsApi.getTooltip,
    getSliderRole: (p, id) => p.sliderRole || envStageRoles.get(id) || '',
    formatValue: (p, val) => paramsApi.formatValue(p, val, displayedPatch()),
    getDefaultValue: (p) => paramsApi.getDefaultValue(p, defaultResetPatch),
    getValue: (id) => paramsApi.getValue(state.patch, id),
    getCleanValue: (id) => paramsApi.getValue(state.cleanPatch, id),
    isComparing: () => state.comparingOriginal,
    onChange: (id, val, metaInfo) =>
      onUserParamChange(id, val, Boolean(metaInfo.immediate), {
        keepStash: Boolean(metaInfo.keepStash),
        fromBadge: Boolean(metaInfo.fromBadge),
      }),
    setActionStatus,
  });

  // ==================== QWERTY KEYBOARD CONTROLLER ====================
  const kbdController = createKeyboardController({
    getEnabled: () => state.kbdPlay,
    setEnabled: (v) => {
      state.kbdPlay = v;
      savePrefs();
      hostCtx?.onKbdPrefChange?.({ kbdPlay: state.kbdPlay, kbdBaseNote: state.kbdBaseNote });
    },
    getBaseNote: () => state.kbdBaseNote,
    setBaseNote: (n) => {
      state.kbdBaseNote = n;
      savePrefs();
      hostCtx?.onKbdPrefChange?.({ kbdPlay: state.kbdPlay, kbdBaseNote: state.kbdBaseNote });
    },
    getChannel: () => state.channel,
    hasMidiOut: () => Boolean(state.midiOut),
    ensureMidiOut,
    sendRawMidi,
    setStatus: setActionStatus,
    onActiveChange: syncHeldMidiLeds,
    onHeldNotesChange: syncQwertyHeldNotes,
    onNotePlayed: (note, vel) => uiApi.onNotePlayed?.(ctx, note, vel),
    isActive,
    isBlockingModalOpen: () => {
      const extras = uiApi.extraBlockingModals?.(el) || [];
      return Boolean(
        el.storeDialog.open ||
          el.storeGroupDialog?.open ||
          el.unsavedDialog.open ||
          el.setupGuideDialog?.open ||
          el.selftestDialog?.open ||
          extras.some((d) => d?.open)
      );
    },
    isEscapeBlocked: () => Boolean(el.bankBrowserDialog.open || el.fetchDialog.open),
    elements: {
      chkKbdPlay: el.chkKbdPlay,
      kbdToggleLabel: el.kbdToggleLabel,
      kbdOctLabel: el.kbdOctLabel,
      btnOctDown: el.btnOctDown,
      btnOctUp: el.btnOctUp,
      btnTestNote: el.btnTestNote,
    },
  });

  // ==================== VISUAL SYNC & COMPARE ====================
  function messageBytesSignature(msgs) {
    if (!msgs) return '';
    if (msgs instanceof Uint8Array) return Array.from(msgs).join(',');
    if (Array.isArray(msgs)) {
      return msgs.map((m) => (m instanceof Uint8Array ? Array.from(m).join(',') : String(m))).join('|');
    }
    return String(msgs);
  }

  function unwrapEncodedParam(encoded) {
    if (!encoded) return { messages: null, description: '' };
    if (encoded instanceof Uint8Array || Array.isArray(encoded)) {
      return { messages: encoded, description: '' };
    }
    return { messages: encoded.messages || null, description: encoded.description || '' };
  }

  function defaultOnLiveParamEdit(id, val, { isFinal, fromBadge }) {
    if (!midiApi.encodeParamMessages) return;
    const def = paramById.get(id);
    if (!def) return;
    if (def.transport === 'dump-only') {
      if (!midiApi.dumpOnlyLiveFallback) return;
      const { messages, description } = unwrapEncodedParam(
        midiApi.encodeParamMessages(ctx, state.patch, def, { allowDumpFallback: true })
      );
      if (messages) {
        sendRawMidi(
          messages,
          description || `${def.shortName || def.name} = ${paramsApi.formatValue(def, val, state.patch)}`
        );
      }
      return;
    }
    const { messages, description } = unwrapEncodedParam(midiApi.encodeParamMessages(ctx, state.patch, def));
    if (!messages) return;
    const throttleKey = def.wireKey ?? String(id);
    const sig = messageBytesSignature(messages);
    const desc = description || `${def.shortName || def.name} = ${paramsApi.formatValue(def, val, state.patch)}`;
    scheduleLiveEdit(
      throttleKey,
      () => unwrapEncodedParam(midiApi.encodeParamMessages(ctx, state.patch, def)).messages,
      desc,
      sig,
      isFinal || fromBadge
    );
  }

  function updateAllEnvelopePreviews() {
    const active = displayedPatch();
    for (const spec of envSpecs) {
      if (!spec.svgEl) continue;
      let a = 0;
      let d = 0;
      let s = 0;
      let r = 0;
      let inverted = false;
      if (spec.getADSR) {
        [a, d, s, r, inverted = false] = spec.getADSR(active);
      } else if (spec.keys) {
        [a, d, s, r] = spec.keys.map((k) => paramsApi.getValue(active, k));
        if (spec.invertKey !== undefined) {
          inverted = Boolean(paramsApi.getValue(active, spec.invertKey));
        } else if (spec.invertWhen) {
          inverted = Boolean(spec.invertWhen(active, (k) => paramsApi.getValue(active, k)));
        }
      }
      renderEnvelopeSvg(spec.svgEl, a, d, s, r, spec.max, spec.color, Boolean(inverted));
    }
  }

  function refreshSysExPreview() {
    const active = displayedPatch();
    const preview = patchApi.encodePreviewSyx(active, state.origin);
    if (preview.byteCountText && el.sysexByteCount) {
      el.sysexByteCount.textContent = preview.byteCountText;
    }
    if (preview.checksumText !== undefined && el.sysexChecksum) {
      el.sysexChecksum.textContent = preview.checksumText;
    }
    if (preview.slotLabel !== undefined && el.sysexSlotLabel) {
      el.sysexSlotLabel.textContent = String(preview.slotLabel);
    }
    el.sysexHexPreview.textContent = toHexBytes(preview.bytes);
  }

  function refreshCompareUi() {
    const active = state.comparingOriginal;
    el.btnCompareScratch.disabled = !state.scratchDirty && !active;
    el.btnCompareScratch.classList.toggle('active', active);
    el.btnCompareScratch.setAttribute('aria-pressed', String(active));
    el.btnCompareScratch.textContent = active ? 'Comparing Orig' : 'Compare';
    el.synthGrid?.classList.toggle('editor-comparing', active);
    el.deepDrawer?.classList.toggle('editor-comparing', active);
  }

  let replaceAltHeld = false;

  function isSilentTemplate(tmpl) {
    return Boolean(
      tmpl &&
        (tmpl.id === 'silent' || /^\/?silent$/i.test(String(tmpl.label || tmpl.buttonLabel || '').trim()))
    );
  }

  function formatInitSlashName(tmpl) {
    const raw = String(tmpl?.buttonLabel || tmpl?.label || 'init')
      .trim()
      .replace(/^\/+/, '')
      .replace(/^init\s+/i, '')
      .trim();
    return `/${(raw || 'init').toLowerCase()}`;
  }

  function createSilentPatch() {
    const silentTmpl = initTemplates.find(isSilentTemplate);
    const p = silentTmpl ? silentTmpl.create() : patchApi.createDefault();
    const targetName = silentTmpl ? '/silent' : '/init';
    patchApi.setName(p, targetName);
    return p;
  }

  function makeSilentSlot(slotKey, { virgin = true } = {}) {
    const blank = bankStore.makeBlankSlot(slotKey);
    const p = createSilentPatch();
    const nm = patchApi.getName(p) || '/silent';
    bankStore.setSlotPatch(blank, p);
    blank.name = nm;
    blank.empty = false;
    blank.virgin = Boolean(virgin);
    blank.synced = false;
    blank.diskSynced = false;
    return blank;
  }

  function refreshInitPrompts() {
    const disposable = isDisposablePatchName(displayedPatchName());
    const forceArmed = replaceAltHeld && !disposable;
    el.btnInitMenu?.classList.toggle('init-suggested', disposable);
    el.btnRandomize?.classList.toggle('init-suggested', disposable);
    el.btnInitMenu?.classList.toggle('force-replace', forceArmed);
    el.btnRandomize?.classList.toggle('force-replace', forceArmed);
    if (el.initMenu) {
      el.initMenu.querySelectorAll?.('.init-menu-item')?.forEach((item) => {
        item.classList.toggle('force-replace', forceArmed);
      });
    }
  }

  function refreshOriginDisplay() {
    const o = state.origin;
    const led = addressing.formatOriginLed(o);
    el.ledPresetNum.textContent = led.digits;
    el.ledPresetType.textContent = led.badge;
    el.ledPresetType.className = `led-badge ${led.badgeClass}`;

    el.originLabel.textContent = o?.label || 'Scratch';
    el.originDirty.classList.toggle('hidden', !state.scratchDirty);
    el.btnRevertScratch.disabled = !state.scratchDirty;
    refreshCompareUi();

    if (addressing.isWritableOrigin(o)) {
      const code = addressing.formatOriginCode(o);
      const inGroup = addressing.originToGroupSlotKey(state.workingBank, o) !== null;
      el.btnStoreOrigin.classList.remove('hidden');
      el.btnStoreOrigin.classList.toggle('needs-store', Boolean(state.scratchDirty));
      el.storeOriginLabel.textContent = `Store → ${code}`;
      el.btnStoreOrigin.title = inGroup
        ? `Save scratch patch to Group slot ${code} and store to ${meta.synthName} slot ${code}`
        : `Store scratch patch to ${meta.synthName} slot ${code}`;
    } else {
      el.btnStoreOrigin.classList.add('hidden');
      el.btnStoreOrigin.classList.remove('needs-store');
    }

    if (document.activeElement !== el.patchNameInput) {
      el.patchNameInput.value = displayedPatchName() || '';
    }
    refreshInitPrompts();
    refreshSysExPreview();
  }

  function refreshAllControls() {
    paramControls.syncAll();
    updateAllEnvelopePreviews();
    uiApi.syncCustomControls?.(ctx, displayedPatch());
    refreshOriginDisplay();
  }

  function markScratchChanged() {
    state.scratchDirty = isScratchModified();
    refreshOriginDisplay();
    renderBankSidebar();
    persistScratch();
  }

  function syncDirtyAndPersist() {
    const wasDirty = state.scratchDirty;
    state.scratchDirty = isScratchModified();
    if (wasDirty !== state.scratchDirty) {
      refreshOriginDisplay();
      renderBankSidebar();
    }
    persistScratch();
  }

  function sendScratchLive(patchObj = state.patch, opts = {}) {
    cancelParamPush();
    return midiApi.sendLiveScratch(ctx, patchObj, opts);
  }

  function loadIntoScratch(patchObj, origin, { sendToSynth = true, patchName = null, statusMsg = '' } = {}) {
    cancelParamPush();
    state.comparingOriginal = false;
    paramControls.clearStash();
    state.patch = patchApi.clone(patchObj);
    state.cleanPatch = patchApi.clone(patchObj);
    if (patchName !== null) {
      const nm = String(patchName).slice(0, 40);
      patchApi.setName(state.patch, nm);
      patchApi.setName(state.cleanPatch, nm);
    }
    state.origin = { ...origin };
    state.scratchDirty = false;
    clearEditThrottle();
    persistScratchNow();
    midiApi.onPatchLoadedIntoScratch?.(ctx, state.patch);
    refreshAllControls();
    renderBankSidebar();

    if (sendToSynth && state.midiOut) {
      sendScratchLive(state.patch, { label: origin.label, quiet: true });
    }
    if (statusMsg) setActionStatus(statusMsg, 'ok');
  }

  function toggleCompareOriginal() {
    if (!state.comparingOriginal && !state.scratchDirty) return;
    state.comparingOriginal = !state.comparingOriginal;
    refreshAllControls();
    if (state.comparingOriginal) {
      if (state.midiOut) {
        sendScratchLive(state.cleanPatch, {
          label: `${state.origin.label} (Compare Original)`,
          quiet: true,
          isCompare: true,
        });
      }
      setActionStatus(`Comparing original (${state.origin.label}) — click Comparing Orig to return to edits`);
    } else {
      if (state.midiOut) {
        sendScratchLive(state.patch, {
          label: state.origin.label,
          quiet: true,
          isCompare: true,
        });
      }
      setActionStatus('Returned to your live edits', 'ok');
    }
  }

  function onUserParamChange(
    id,
    rawVal,
    isFinal,
    { keepStash = false, fromBadge = false, sendMidi = true } = {}
  ) {
    if (state.comparingOriginal) return;
    if (!keepStash) paramControls.deleteStash(id);
    const prevVal = paramsApi.getValue(state.patch, id);
    const rawRes = paramsApi.setValue(state.patch, id, rawVal);
    if (rawRes === null || rawRes === undefined) return;
    const value = typeof rawRes === 'object' ? rawRes.value : rawRes;
    const changed = typeof rawRes === 'object' ? Boolean(rawRes.changed) : prevVal !== value;

    paramControls.syncOne(id, value);
    paramsApi.onAfterEdit?.(ctx, id, value, { isFinal, fromBadge, changed });
    updateAllEnvelopePreviews();
    refreshSysExPreview();

    if (changed) {
      const curName = currentPatchName();
      if (isDisposablePatchName(curName)) {
        const promoted = curName.replace(/^\/+/, '').trim() || 'Untitled';
        patchApi.setName(state.patch, promoted);
        if (el.patchNameInput) el.patchNameInput.value = promoted;
      }
      const wasDirty = state.scratchDirty;
      state.scratchDirty = isScratchModified();
      refreshOriginDisplay();
      if (wasDirty !== state.scratchDirty) renderBankSidebar();
      persistScratch();
    }

    if (sendMidi && state.midiOut && (changed || isFinal || fromBadge)) {
      if (midiApi.onLiveParamEdit) {
        midiApi.onLiveParamEdit(ctx, id, value, { isFinal, fromBadge, changed });
      } else {
        defaultOnLiveParamEdit(id, value, { isFinal, fromBadge, changed });
      }
    }
  }

  const countUnsyncedSlots = () => {
    let n = 0;
    for (const key of bankStore.getSlotKeys(state.workingBank)) {
      const s = bankStore.getSlot(state.workingBank, key);
      if (s && !s.virgin && !s.synced) n++;
    }
    return n;
  };

  // ==================== UNSAVED GUARDS ====================
  const promptUnsaved = createUnsavedDialog(el.unsavedDialog);
  const {
    guardUnsavedChanges,
    guardUnsavedGroup,
    beforeSave,
    confirmClearSlot,
    confirmReplaceScratch,
    confirmReplaceSlotFromFetch,
    confirmRevertFile,
  } = createUnsavedGuards(promptUnsaved, {
    synthName: meta.synthName,
    isScratchDirty: () => state.scratchDirty,
    isFileDirty: () => state.fileDirty,
    isFileLinked: () => Boolean(state.activeFileName),
    getOriginLabel: () => state.origin?.label || 'Scratch',
    getWritableOrigin: () => {
      if (!addressing.isWritableOrigin(state.origin)) return null;
      return {
        code: addressing.formatOriginCode(state.origin),
        inGroup: addressing.originToGroupSlotKey(state.workingBank, state.origin) !== null,
      };
    },
    getGroupDocLabel: () =>
      state.activeFileName ||
      state.workingBank?.name ||
      addressing.getRangeInfo(state.workingBank).label,
    countUnsyncedSlots,
    getAlsoStoreToSynth: () => state.alsoStoreToSynth,
    setAlsoStoreToSynth: (v) => {
      state.alsoStoreToSynth = v;
      savePrefs();
    },
    onSaveScratchToOrigin: ({ writeToSynth }) =>
      storeScratchToAddress(addressing.originToAddress(state.origin), currentPatchName(), {
        writeToSynth,
      }),
    onOpenStoreTo: openStoreToDialogAsync,
    onSaveGroupToDisk: () => groupFileIO.save(false),
  });

  // ==================== PATCH GROUP OPERATIONS ====================
  function markBankModified(dirtyOnDisk = true) {
    storeMod.saveWorkingBank(state.workingBank);
    if (dirtyOnDisk) state.fileDirty = true;
    groupFileIO.updateStatus();
  }

  function populateBrowserDestOptions(entries) {
    if (dialogsApi.populateBrowserDest) {
      dialogsApi.populateBrowserDest(ctx, el, entries);
      return;
    }
    const prev = el.browserDestSlot.value;
    el.browserDestSlot.innerHTML = '';
    for (const entry of entries) {
      const opt = document.createElement('option');
      opt.value = String(entry.key);
      const lbl = entry.slot?.name || bankStore.getSlotPatch(entry.slot)?.name || '';
      opt.textContent = lbl ? `${entry.code} (${lbl})` : entry.code;
      el.browserDestSlot.appendChild(opt);
    }
    if (entries.some((e) => String(e.key) === String(prev))) {
      el.browserDestSlot.value = prev;
    }
  }

  async function selectGroupSlot(slotKey, { skipConfirm = false, sendToSynth = true } = {}) {
    const slot = bankStore.getSlot(state.workingBank, slotKey);
    if (!slot) return;
    const slotMeta = addressing.getSlotMeta(state.workingBank, slotKey);
    if (!skipConfirm && !(await guardUnsavedChanges(`load ${slotMeta.code}`))) return;

    const rawPatch = patchApi.clone(bankStore.getSlotPatch(slot));
    const displayName = slot.name || rawPatch.name || '/silent';
    patchApi.setName(rawPatch, displayName);
    const origin = addressing.addressToOrigin(slotMeta.addr, displayName, { isEmpty: false });
    loadIntoScratch(rawPatch, origin, {
      sendToSynth,
      statusMsg: `Loaded ${origin.label} into Scratch`,
    });
  }

  function swapGroupSlots(fromKey, toKey) {
    if (fromKey === toKey) return;
    const slotA = bankStore.getSlot(state.workingBank, fromKey);
    const slotB = bankStore.getSlot(state.workingBank, toKey);
    if (!slotA || !slotB) return;
    const now = new Date().toISOString();
    bankStore.setSlot(state.workingBank, fromKey, slotB);
    bankStore.setSlot(state.workingBank, toKey, slotA);
    const nextA = bankStore.getSlot(state.workingBank, fromKey);
    const nextB = bankStore.getSlot(state.workingBank, toKey);
    nextA.virgin = false;
    nextB.virgin = false;
    nextA.synced = false;
    nextB.synced = false;
    nextA.diskSynced = false;
    nextB.diskSynced = false;
    nextA.updated = now;
    nextB.updated = now;
    markBankModified(true);
    renderBankSidebar();
    const metaA = addressing.getSlotMeta(state.workingBank, fromKey);
    const metaB = addressing.getSlotMeta(state.workingBank, toKey);
    setActionStatus(`Swapped ${metaA.code} ↔ ${metaB.code}`, 'ok');
  }

  function storeScratchToAddress(addr, customName = null, { writeToSynth = true } = {}) {
    const cleanName = (customName !== null ? String(customName) : currentPatchName()).trim().slice(0, 40);

    patchApi.setName(state.patch, cleanName);

    const slotKey = addressing.addressToGroupSlotKey(state.workingBank, addr);
    const inGroup = slotKey !== null;
    const shouldWriteHw = writeToSynth || !inGroup;

    const hwPatch = patchApi.prepareHardwarePatch
      ? patchApi.prepareHardwarePatch(patchApi.clone(state.patch), {
          isEmpty: false,
          name: cleanName,
        })
      : patchApi.clone(state.patch);

    const finalize = (sentHw) => {
      const origin = addressing.addressToOrigin(addr, cleanName, { isEmpty: false });
      const code = addressing.formatOriginCode(origin);

      if (inGroup) {
        const slot = bankStore.getSlot(state.workingBank, slotKey);
        const now = new Date().toISOString();
        bankStore.setSlotPatch(slot, patchApi.clone(state.patch));
        slot.name = cleanName || slot.name || `Patch ${code}`;
        if (!slot.created) slot.created = now;
        slot.updated = now;
        slot.empty = false;
        slot.virgin = false;
        slot.synced = sentHw;
        slot.diskSynced = false;
        markBankModified(true);
      }

      state.comparingOriginal = false;
      paramControls.clearStash();
      state.origin = origin;
      state.cleanPatch = patchApi.clone(state.patch);
      state.scratchDirty = false;
      clearEditThrottle();

      persistScratchNow();
      refreshAllControls();
      renderBankSidebar();

      const displayLabel = cleanName || code;
      setActionStatus(
        sentHw
          ? `Stored "${displayLabel}" to ${meta.synthName} slot ${code}${inGroup ? ' & Group slot' : ''}`
          : !inGroup
            ? `Cannot store to ${meta.synthName} slot ${code} while offline (slot is outside active Group)`
            : shouldWriteHw
              ? `Saved "${displayLabel}" in Group slot ${code} (offline — ${meta.synthName} slot unchanged)`
              : `Saved "${displayLabel}" in Group slot ${code} (${meta.synthName} slot unchanged)`,
        !sentHw && !inGroup ? 'error' : 'ok'
      );
      return true;
    };

    if (shouldWriteHw && state.midiOut) {
      const res = midiApi.storeSlotToHardware(ctx, addr, hwPatch, {
        name: cleanName,
        isEmpty: false,
        isScratchStore: true,
        isGroupStore: false,
      });
      if (res && typeof res.then === 'function') {
        return res.then((v) => finalize(Boolean(v)));
      }
      return finalize(Boolean(res));
    }
    return finalize(false);
  }

  function storeSingleSlotToSynth(slotKey) {
    const activeKey = addressing.isWritableOrigin(state.origin)
      ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
      : null;
    const slotMeta = addressing.getSlotMeta(state.workingBank, slotKey);
    if (slotKey === activeKey && state.scratchDirty) {
      if (!ensureMidiOut()) return;
      return storeScratchToAddress(slotMeta.addr, currentPatchName(), { writeToSynth: true });
    }

    const slot = bankStore.getSlot(state.workingBank, slotKey);
    if (!slot) return;
    if (!ensureMidiOut()) return;

    const rawPatch = patchApi.clone(bankStore.getSlotPatch(slot));
    const hwPatch = patchApi.prepareHardwarePatch
      ? patchApi.prepareHardwarePatch(rawPatch, {
          isEmpty: false,
          name: slot.name || '',
        })
      : rawPatch;

    const finalizeSingleStore = (sent) => {
      if (!sent) return;
      slot.virgin = false;
      slot.synced = true;
      storeMod.saveWorkingBank(state.workingBank);
      renderBankSidebar();
      setActionStatus(`Stored "${slot.name || slotMeta.code}" to ${meta.synthName} slot ${slotMeta.code}`, 'ok');
    };

    const res = midiApi.storeSlotToHardware(ctx, slotMeta.addr, hwPatch, {
      name: slot.name || '',
      isEmpty: false,
      isScratchStore: false,
      isGroupStore: false,
    });
    if (res && typeof res.then === 'function') {
      return res.then((v) => finalizeSingleStore(Boolean(v)));
    }
    finalizeSingleStore(Boolean(res));
  }

  // ==================== SIDEBAR CONTROLLER ====================
  const groupSidebar = createGroupSidebar({
    synthName: meta.synthName,
    supportsStoreToRange,
    elements: el,
    state,
    getWorkingBank: () => state.workingBank,
    getRangeInfo: (bank) => addressing.getRangeInfo(bank),
    getSlotEntries: (bank) =>
      bankStore.getSlotKeys(bank).map((key) => {
        const slot = bankStore.getSlot(bank, key);
        const sm = addressing.getSlotMeta(bank, key);
        const fallbackPatchName = bankStore.getSlotPatch(slot)?.name || '';
        const nameText = slot.name || fallbackPatchName || `Patch ${sm.code}`;
        return {
          key,
          numText: sm.numText,
          code: sm.code,
          slot,
          disposable: isDisposablePatchName(nameText),
          virgin: Boolean(slot.virgin),
          synced: Boolean(slot.synced),
          diskSynced: Boolean(slot.diskSynced),
          nameText,
        };
      }),
    getActiveSlotKey: () =>
      addressing.isWritableOrigin(state.origin)
        ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
        : null,
    onUpdateFileStatus: () => groupFileIO.updateStatus(),
    onPopulateBrowserDest: populateBrowserDestOptions,
    onSelectSlot: (key) => selectGroupSlot(key),
    onSaveScratchToSlot: (key) => {
      const sm = addressing.getSlotMeta(state.workingBank, key);
      storeScratchToAddress(sm.addr, currentPatchName(), { writeToSynth: false });
    },
    onStoreSlotToSynth: (key) => storeSingleSlotToSynth(key),
    onCommitRename: (slotKey, trimmed) => {
      const slot = bankStore.getSlot(state.workingBank, slotKey);
      const sm = addressing.getSlotMeta(state.workingBank, slotKey);
      const now = new Date().toISOString();
      const nextName = trimmed || '/silent';
      if (nextName === slot.name) return;
      slot.name = nextName;
      patchApi.setName(bankStore.getSlotPatch(slot), nextName);
      if (!slot.created) slot.created = now;
      slot.empty = false;
      slot.virgin = false;
      slot.updated = now;
      if (patchApi.hasHardwareName !== false) slot.synced = false;
      slot.diskSynced = false;
      markBankModified(true);

      const activeKey = addressing.isWritableOrigin(state.origin)
        ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
        : null;
      if (activeKey === slotKey) {
        state.origin = addressing.addressToOrigin(sm.addr, nextName, { isEmpty: false });
        if (!state.scratchDirty) {
          patchApi.setName(state.patch, nextName);
          patchApi.setName(state.cleanPatch, nextName);
          persistScratchNow();
        }
        refreshOriginDisplay();
      }
    },
    onSwapSlots: swapGroupSlots,
    confirmClearSlot,
    onClearSlot: (slotKey, entry) => {
      const silentSlot = makeSilentSlot(slotKey, { virgin: false });
      bankStore.setSlot(state.workingBank, slotKey, silentSlot);
      markBankModified(true);
      const activeKey = addressing.isWritableOrigin(state.origin)
        ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
        : null;
      if (activeKey === slotKey) {
        const sm = addressing.getSlotMeta(state.workingBank, slotKey);
        const rawPatch = patchApi.clone(bankStore.getSlotPatch(silentSlot));
        const origin = addressing.addressToOrigin(sm.addr, silentSlot.name, { isEmpty: false });
        loadIntoScratch(rawPatch, origin, {
          sendToSynth: false,
          statusMsg: `Cleared Group slot ${entry.code} to ${silentSlot.name} (${meta.synthName} slot unchanged until Store)`,
        });
      } else {
        renderBankSidebar();
        setActionStatus(
          `Cleared Group slot ${entry.code} to ${silentSlot.name} (${meta.synthName} slot unchanged until Store)`
        );
      }
    },
    onFilenameInput: (nextVal) => {
      state.workingBank.name = nextVal;
      if (state.activeFileName && nextVal.trim() !== state.activeFileName) {
        state.lastDirHandle = state.activeFileHandle || state.lastDirHandle;
        state.activeFileHandle = null;
        state.activeFileName = '';
        storeMod.saveRememberedFileHandle(null);
      }
      markBankModified(true);
    },
    onFilenameEnter: () => groupFileIO.save(false),
  });

  function renderBankSidebar() {
    if (!state.workingBank) return;
    if (bankStore.getEyebrowText && el.bankEyebrow) {
      el.bankEyebrow.textContent = bankStore.getEyebrowText(
        state.workingBank,
        addressing.getRangeInfo(state.workingBank)
      );
    }
    groupSidebar.render();
  }

  function setBankProgress(active, pct = 0, text = '', mode = 'store', slotKey = null) {
    groupSidebar.setTransferProgress(active, pct, text, { mode, slotKey });
  }

  const getActiveGroupSlotKey = () =>
    addressing.isWritableOrigin(state.origin)
      ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
      : null;

  function commitActiveScratchToGroupIfDirty() {
    if (!state.scratchDirty) return false;
    const activeKey = getActiveGroupSlotKey();
    if (activeKey === null) return false;
    storeScratchToAddress(addressing.originToAddress(state.origin), currentPatchName(), {
      writeToSynth: false,
    });
    return true;
  }

  // ==================== BULK GROUP STORE & FETCH ====================
  async function storeWholeGroupToHardware(destGroupId = state.workingBank?.groupId, { onlyUnsynced = false } = {}) {
    if (state.bankTransferActive) {
      state.bankTransferCancel = true;
      return;
    }
    if (!ensureMidiOut()) return;

    commitActiveScratchToGroupIfDirty();

    const targetBankRef =
      supportsRanges && destGroupId !== undefined
        ? { ...state.workingBank, groupId: destGroupId }
        : state.workingBank;
    const rangeInfo = addressing.getRangeInfo(targetBankRef);
    const sameRange = !supportsRanges || destGroupId === state.workingBank.groupId;
    const keys = bankStore.getSlotKeys(targetBankRef);

    const targetKeys = [];
    for (const key of keys) {
      const slot = bankStore.getSlot(state.workingBank, key);
      if (!slot || slot.virgin) continue;
      if (!onlyUnsynced || !sameRange || !slot.synced) {
        targetKeys.push(key);
      }
    }

    if (targetKeys.length === 0) {
      setActionStatus(
        onlyUnsynced
          ? `All live slots in ${rangeInfo.label} are already synced`
          : `No live slots in ${rangeInfo.label} to store`,
        'ok'
      );
      return;
    }

    state.bankTransferCancel = false;
    setBankProgress(true, 0, `Storing ${rangeInfo.label}…`, 'store');

    let sent = 0;
    try {
      if (midiApi.prepareGroupStore) {
        await midiApi.prepareGroupStore(ctx, rangeInfo);
      }
      const delayMs = midiApi.groupStoreDelayMs ?? 60;
      for (const key of targetKeys) {
        if (state.bankTransferCancel) break;
        const slot = bankStore.getSlot(state.workingBank, key);
        const sm = addressing.getSlotMeta(targetBankRef, key);
        sent++;
        setBankProgress(
          true,
          Math.round((sent / targetKeys.length) * 100),
          `Storing ${sm.code} (${sent}/${targetKeys.length})…`,
          'store',
          sameRange ? key : null
        );
        if (sameRange) renderBankSidebar();

        const rawPatch = patchApi.clone(bankStore.getSlotPatch(slot));
        const hwPatch = patchApi.prepareHardwarePatch
          ? patchApi.prepareHardwarePatch(rawPatch, {
              isEmpty: false,
              name: slot.name || '',
            })
          : rawPatch;

        const ok = await midiApi.storeSlotToHardware(ctx, sm.addr, hwPatch, {
          name: slot.name || '',
          isEmpty: false,
          isScratchStore: false,
          isGroupStore: true,
        });
        if (!ok) break;
        blinkMidiLed('out');
        if (sameRange) {
          slot.virgin = false;
          slot.synced = true;
          renderBankSidebar();
        }
        if (delayMs > 0) await sleep(delayMs);
      }

      if (midiApi.afterGroupStore) {
        await midiApi.afterGroupStore(ctx);
      }
      if (sameRange) {
        storeMod.saveWorkingBank(state.workingBank);
      }
      logMidi('tx', `Stored ${sent} slot(s) of ${rangeInfo.label} to ${meta.synthName}`);
      const note = meta.groupStoreSuccessNote || '';
      setActionStatus(
        state.bankTransferCancel
          ? `Store canceled after ${sent} patches`
          : `Stored ${sent} patch${sent === 1 ? '' : 'es'} to ${meta.synthName} ${rangeInfo.label}${note}`,
        state.bankTransferCancel ? '' : 'ok'
      );
    } catch (err) {
      logMidi('err', `Group store error: ${err.message}`);
      setActionStatus(`Store Group failed: ${err.message}`, 'error');
    } finally {
      state.bankTransferCancel = false;
      setBankProgress(false, 0, '', 'store', null);
      renderBankSidebar();
    }
  }

  function waitForGroupSlotReply(addr, timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        state.bankFetchResolver = null;
        resolve(null);
      }, timeoutMs);

      state.bankFetchResolver = (decoded) => {
        if (settled) return;
        if (midiApi.matchGroupFetchReply && !midiApi.matchGroupFetchReply(decoded, addr)) return;
        settled = true;
        clearTimeout(timer);
        state.bankFetchResolver = null;
        resolve(decoded);
      };
    });
  }

  async function fetchSingleSlotFromHardware(slotKey) {
    if (state.bankTransferActive || pendingSingleGroupFetch) return;
    if (!ensureMidiOut()) return;
    if (!state.midiIn) {
      setActionStatus(`Select a From Synth port (${meta.synthName} MIDI OUT) to Fetch slot`, 'error');
      return;
    }
    const sm = addressing.getSlotMeta(state.workingBank, slotKey);
    if (!(await guardUnsavedChanges(`fetch ${sm.code} from ${meta.synthName}`))) return;

    const currentSlot = bankStore.getSlot(state.workingBank, slotKey);
    if (!currentSlot) return;
    const currentName = currentSlot.name || bankStore.getSlotPatch(currentSlot)?.name || '';
    if (!currentSlot.virgin && !currentSlot.synced && !isDisposablePatchName(currentName)) {
      if (!(await confirmReplaceSlotFromFetch(sm.code, currentName))) return;
    }

    const timeoutMs = Math.max(2500, midiApi.groupFetchTimeoutMs ?? 0);
    setActionStatus(`Fetching ${sm.code} from ${meta.synthName}…`);
    const replyPromise = new Promise((resolve) => {
      const finish = (res) => {
        clearTimeout(timer);
        resolve(res);
      };
      const timer = setTimeout(() => {
        if (pendingSingleGroupFetch?.resolve === finish) {
          pendingSingleGroupFetch = null;
        }
        resolve(null);
      }, timeoutMs);
      pendingSingleGroupFetch = { slotKey, code: sm.code, resolve: finish };
    });

    blinkMidiLed('out');
    if (midiApi.requestPatch) {
      await midiApi.requestPatch(ctx, sm.addr, { isGroupFetch: false });
    } else if (midiApi.requestGroupSlot) {
      await midiApi.requestGroupSlot(ctx, sm.addr);
    }

    const res = await replyPromise;
    if (!res) {
      setActionStatus(
        `No SysEx response fetching ${sm.code} — check ${meta.synthName} MIDI OUT → From Synth`,
        'error'
      );
      return;
    }

    const now = new Date().toISOString();
    const prevSlot = bankStore.getSlot(state.workingBank, slotKey);
    const rawName =
      res.patchName !== null && res.patchName !== undefined
        ? res.patchName
        : patchApi.getName(res.patch);
    const finalName = resolveFetchedSlotName(prevSlot, res.patch, rawName) || `Patch ${sm.code}`;
    const nextPatch = patchApi.clone(res.patch);
    patchApi.setName(nextPatch, finalName);

    bankStore.setSlotPatch(prevSlot, nextPatch);
    prevSlot.name = finalName;
    if (!prevSlot.created) prevSlot.created = now;
    prevSlot.updated = now;
    prevSlot.empty = false;
    prevSlot.virgin = false;
    prevSlot.synced = true;
    prevSlot.diskSynced = false;
    markBankModified(true);

    const slotOrigin = addressing.addressToOrigin(sm.addr, finalName, { isEmpty: false });
    loadIntoScratch(nextPatch, slotOrigin, {
      sendToSynth: !res.isLiveSlot,
      patchName: finalName,
      statusMsg: `Fetched ${sm.code} ("${finalName}") into Group & Scratch`,
    });
  }

  async function fetchWholeGroupFromHardware({ skipGuard = false } = {}) {
    if (state.bankTransferActive) {
      state.bankTransferCancel = true;
      return;
    }
    if (!ensureMidiOut()) return;
    if (!state.midiIn) {
      setActionStatus(`Select a From Synth port (${meta.synthName} MIDI OUT) to Fetch Group`, 'error');
      return;
    }

    const rangeInfo = addressing.getRangeInfo(state.workingBank);
    if (!skipGuard) {
      if (!(await guardUnsavedChanges(`fetch ${rangeInfo.label} from ${meta.synthName}`))) return;
      if (!(await guardUnsavedGroup(`fetch ${rangeInfo.label} from ${meta.synthName}`))) return;
      groupFileIO.unlink(false);
    }

    state.bankTransferCancel = false;
    setBankProgress(true, 0, `Fetching ${rangeInfo.label}…`, 'fetch');

    let fetched = 0;
    let emptyCount = 0;
    const keys = bankStore.getSlotKeys(state.workingBank);
    const timeoutMs = midiApi.groupFetchTimeoutMs ?? 1500;
    const delayMs = midiApi.groupFetchDelayMs ?? 30;
    const maxAttempts = midiApi.groupFetchRetries ?? 1;
    const retryDelayMs = midiApi.groupFetchRetryDelayMs ?? 250;
    const now = new Date().toISOString();

    try {
      if (midiApi.prepareGroupFetch) {
        await midiApi.prepareGroupFetch(ctx, rangeInfo);
      }

      for (let idx = 0; idx < keys.length; idx++) {
        if (state.bankTransferCancel) break;
        const key = keys[idx];
        const sm = addressing.getSlotMeta(state.workingBank, key);
        setBankProgress(
          true,
          Math.round(((idx + 1) / keys.length) * 100),
          `Fetching ${sm.code} (${idx + 1}/${keys.length})…`,
          'fetch',
          key
        );
        renderBankSidebar();

        let decoded = null;
        for (let attempt = 0; attempt < maxAttempts && !decoded && !state.bankTransferCancel; attempt++) {
          if (attempt > 0) await sleep(retryDelayMs);
          const waitPromise = waitForGroupSlotReply(sm.addr, timeoutMs);
          blinkMidiLed('out');
          if (midiApi.requestGroupSlot) {
            await midiApi.requestGroupSlot(ctx, sm.addr);
          } else if (midiApi.requestPatch) {
            await midiApi.requestPatch(ctx, sm.addr, { isGroupFetch: true });
          }
          decoded = await waitPromise;
        }

        if (decoded) {
          const prevSlot = bankStore.getSlot(state.workingBank, key);
          const extracted = midiApi.extractFetchedSlot(decoded, sm.addr, prevSlot);
          if (extracted.empty) {
            const silentSlot = makeSilentSlot(key, { virgin: false });
            silentSlot.synced = true;
            silentSlot.diskSynced = false;
            bankStore.setSlot(state.workingBank, key, silentSlot);
            emptyCount++;
          } else {
            const slot = bankStore.getSlot(state.workingBank, key);
            const finalName = resolveFetchedSlotName(prevSlot, extracted.patch, extracted.name);
            const nextPatch = patchApi.clone(extracted.patch);
            patchApi.setName(nextPatch, finalName);
            bankStore.setSlotPatch(slot, nextPatch);
            slot.name = finalName;
            if (!slot.created) slot.created = now;
            slot.updated = now;
            slot.empty = false;
            slot.virgin = false;
            slot.synced = true;
            slot.diskSynced = false;
            fetched++;
          }
          renderBankSidebar();
        }
        if (delayMs > 0) await sleep(delayMs);
      }

      if (fetched > 0 || emptyCount > 0) {
        if (!state.activeFileName) {
          state.workingBank.name = buildGroupFilename(
            meta.filePrefix,
            rangeInfo,
            storeMod.sanitizeFilename,
            { isNew: false }
          );
        }
        storeMod.saveWorkingBank(state.workingBank);
        groupFileIO.markClean();
        const activeKey = addressing.isWritableOrigin(state.origin)
          ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
          : null;
        const firstPopulatedKey =
          keys.find((k) => {
            const s = bankStore.getSlot(state.workingBank, k);
            return s && !isDisposablePatchName(s.name || bankStore.getSlotPatch(s)?.name);
          }) ?? null;
        const reloadKey =
          activeKey !== null && !bankStore.getSlot(state.workingBank, activeKey)?.empty
            ? activeKey
            : firstPopulatedKey !== null
              ? firstPopulatedKey
              : keys[0];

        if (reloadKey !== undefined) {
          await selectGroupSlot(reloadKey, { skipConfirm: true, sendToSynth: true });
        }

        if (state.bankTransferCancel) {
          setActionStatus(`Fetch canceled (${fetched}/${keys.length} slots loaded)`, 'ok');
        } else if (fetched === 0 && emptyCount > 0) {
          setActionStatus(`All ${emptyCount} slots in ${rangeInfo.label} are empty on ${meta.synthName}`, 'ok');
        } else if (emptyCount > 0) {
          setActionStatus(
            `Fetched ${fetched} patches (${emptyCount} empty) from ${meta.synthName} ${rangeInfo.label}`,
            'ok'
          );
        } else {
          setActionStatus(
            `Fetched ${fetched}/${keys.length} slots from ${meta.synthName} ${rangeInfo.label}`,
            'ok'
          );
        }
      } else {
        setActionStatus(
          `No SysEx responses received — check ${meta.synthName} MIDI OUT → From Synth`,
          'error'
        );
      }
    } finally {
      state.bankFetchResolver = null;
      state.bankTransferCancel = false;
      setBankProgress(false, 0, '', 'fetch', null);
      renderBankSidebar();
    }
  }

  // ==================== STORE TO… MODAL ====================
  function openStoreToDialogAsync() {
    return new Promise((resolve) => {
      state.pendingStoreResolve = resolve;
      el.storeNameInput.value = currentPatchName() || '';
      dialogsApi.prepareStoreDialog(ctx, el);
      if (el.storeAlsoSynth) el.storeAlsoSynth.checked = state.alsoStoreToSynth;
      if (el.btnStoreSubmit) {
        el.btnStoreSubmit.textContent = state.alsoStoreToSynth ? 'Store Patch' : 'Save in Group';
      }
      el.storeDialog.showModal();
      el.storeNameInput.focus();
      el.storeNameInput.select();
    });
  }

  function finishStoreDialog(stored) {
    if (el.storeDialog.open) el.storeDialog.close();
    const r = state.pendingStoreResolve;
    state.pendingStoreResolve = null;
    if (r) r(Boolean(stored));
  }

  // ==================== DISK FILE I/O & ARCHIVE BROWSER ====================
  function loadBankIntoWorkspace(bank, fileHandle = null, fileName = '') {
    state.workingBank = bank;
    state.activeFileHandle = fileHandle;
    state.activeFileName = fileName;
    state.fileDirty = false;
    storeMod.saveWorkingBank(bank);
    storeMod.saveRememberedFileHandle(fileHandle);

    const keys = bankStore.getSlotKeys(bank);
    const firstPopulated = keys.find((k) => {
      const s = bankStore.getSlot(bank, k);
      return s && !isDisposablePatchName(s.name || bankStore.getSlotPatch(s)?.name);
    });
    selectGroupSlot(firstPopulated !== undefined ? firstPopulated : keys[0], {
      skipConfirm: true,
      sendToSynth: true,
    });
  }

  const groupFileIO = createGroupFileIO({
    elements: { ...el, docDot: el.bankDocDot, docNameInput: el.bankNameInput },
    state,
    fileSuffix: '.json',
    getSuggestedFilename: (bank) =>
      suggestGroupFilename(
        meta.filePrefix,
        bank,
        addressing.getRangeInfo(bank),
        storeMod.sanitizeFilename
      ),
    syxInvalidMessage: meta.syxInvalidMessage,
    getWorkingBank: () => state.workingBank,
    serializeBankJson: storeMod.serializeBankJson,
    parseBankJson: storeMod.parseBankJson,
    decodeMultiSysEx: storeMod.decodeMultiSysEx,
    bankFromSysExPatches: (patches, name) =>
      supportsRanges
        ? storeMod.bankFromSysExPatches(patches, name, state.workingBank.groupId)
        : storeMod.bankFromSysExPatches(patches, name),
    encodeBankSysEx: storeMod.encodeBankSysEx,
    getSyxExportInfo: (bank, bytes) => bankStore.getSyxExportInfo(bank, bytes),
    saveRememberedFileHandle: storeMod.saveRememberedFileHandle,
    loadRememberedFileHandle: storeMod.loadRememberedFileHandle,
    guardUnsavedChanges,
    guardUnsavedGroup,
    confirmRevertFile,
    isScratchDirty: () => state.scratchDirty,
    countUnsyncedSlots,
    beforeSave,
    onAfterSave: ({ fileName }) => {
      if (fileName) state.workingBank.name = fileName;
      for (const key of bankStore.getSlotKeys(state.workingBank)) {
        const slot = bankStore.getSlot(state.workingBank, key);
        if (slot && !slot.empty) {
          slot.virgin = false;
          slot.diskSynced = true;
        }
      }
      storeMod.saveWorkingBank(state.workingBank);
      renderBankSidebar();
    },
    onStatusChange: ({ linked, dirty }) => {
      saveSessionMeta(linked, dirty);
    },
    onBankLoaded: (bank, { isSyx, fileName, handle, isRevert = false, keepCurrentRange = false }) => {
      if (!isSyx && fileName) bank.name = fileName;
      if (handle) state.lastDirHandle = handle;
      for (const key of bankStore.getSlotKeys(bank)) {
        const slot = bankStore.getSlot(bank, key);
        if (slot) slot.diskSynced = !isSyx && Boolean(handle);
      }
      loadBankIntoWorkspace(bank, handle, handle ? fileName : '');
      const rangeLbl = addressing.getRangeInfo(bank).label;
      setActionStatus(
        isRevert
          ? `Reverted group to "${fileName}" (synth slots unchanged)`
          : isSyx
            ? `Loaded ${storeMod.countPopulatedSlots(bank)} patches from ${fileName} (synth slots unchanged)`
            : keepCurrentRange
              ? `Opened "${bank.name}" into ${rangeLbl} (synth slots unchanged)`
              : `Opened group "${bank.name}" from ${fileName} (synth slots unchanged)`,
        'ok'
      );
    },
    isActive,
    setActionStatus,
  });

  let auditionNoteTimer = null;
  let auditionActiveBtn = null;

  function stopBrowserAudition() {
    if (auditionNoteTimer) {
      clearTimeout(auditionNoteTimer);
      auditionNoteTimer = null;
    }
    if (auditionActiveBtn) {
      auditionActiveBtn.classList.remove('active');
      auditionActiveBtn = null;
    }
    kbdController.noteOffC4();
  }

  const archiveBrowser = createArchiveBrowser({
    elements: el,
    syxInvalidMessage: meta.syxInvalidMessage,
    auditionTooltip: meta.auditionTooltip,
    getWorkingBank: () => state.workingBank,
    countPopulatedSlots: storeMod.countPopulatedSlots,
    getSlotCount: (bank) => bankStore.getSlotKeys(bank).length,
    getSlotEntries: (bank) =>
      bankStore.getSlotKeys(bank).map((key, idx) => {
        const slot = bankStore.getSlot(bank, key);
        const sm = addressing.getSlotMeta(bank, key);
        const fallbackName = bankStore.getSlotPatch(slot)?.name || '';
        const nameText = slot.name || fallbackName || `Slot ${sm.code}`;
        return {
          key,
          numText: sm.archiveNumText ?? sm.numText ?? String(idx + 1).padStart(2, '0'),
          nameText,
          disposable: isDisposablePatchName(nameText),
          slot,
        };
      }),
    getDefaultDestValue: () => {
      const activeKey = addressing.isWritableOrigin(state.origin)
        ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
        : null;
      const keys = bankStore.getSlotKeys(state.workingBank);
      return activeKey !== null ? activeKey : keys[0];
    },
    getDestLabel: (val) => {
      const key = Number(val);
      const sm = addressing.getSlotMeta(state.workingBank, key);
      return sm.code;
    },
    supportsFileSystemAccess: storeMod.supportsFileSystemAccess,
    pickOpenBankFile: async () => {
      const res = await storeMod.pickOpenBankFile(state.activeFileHandle || state.lastDirHandle || null);
      if (res?.handle) state.lastDirHandle = res.handle;
      return res;
    },
    serializeBankJson: storeMod.serializeBankJson,
    parseBankJson: storeMod.parseBankJson,
    decodeMultiSysEx: storeMod.decodeMultiSysEx,
    bankFromSysExPatches: (patches, name) =>
      supportsRanges
        ? storeMod.bankFromSysExPatches(patches, name, state.workingBank.groupId)
        : storeMod.bankFromSysExPatches(patches, name),
    guardUnsavedScratch: guardUnsavedChanges,
    confirmReplaceGroup: (name) => guardUnsavedGroup(`load "${name}"`),
    onLoadWholeGroup: (cloned, name) => {
      loadBankIntoWorkspace(cloned, null, '');
      setActionStatus(`Loaded group "${name}" into workspace`, 'ok');
    },
    onAuditionStart: ({ numText, slot }, btnEl) => {
      stopBrowserAudition();
      if (!ensureMidiOut()) return;
      const p = bankStore.getSlotPatch(slot);
      const label = `${slot.name || p.name || numText} (Audition)`;
      const ok = sendScratchLive(p, { label, quiet: false, isAudition: true });
      if (ok === false) return;
      setActionStatus(`Auditioning "${slot.name || numText}" on ${meta.synthName}`, 'ok');
      if (btnEl) {
        auditionActiveBtn = btnEl;
        btnEl.classList.add('active');
      }
      const settleMs = midiApi.auditionNoteDelayMs ?? 85;
      auditionNoteTimer = setTimeout(() => {
        auditionNoteTimer = null;
        kbdController.noteOnC4(auditionActiveBtn || undefined);
      }, settleMs);
    },
    onAuditionStop: stopBrowserAudition,
    onPullSlot: ({ key: srcKey, numText, slot }, destVal) => {
      const keys = bankStore.getSlotKeys(state.workingBank);
      const destKey = keys.includes(Number(destVal)) ? Number(destVal) : keys[0];
      const target = bankStore.getSlot(state.workingBank, destKey);
      const sm = addressing.getSlotMeta(state.workingBank, destKey);
      const pulled = patchApi.clone(bankStore.getSlotPatch(slot));
      const now = new Date().toISOString();
      const label = slot.name || pulled.name || `Pulled ${numText || srcKey}`;
      patchApi.setName(pulled, label);
      bankStore.setSlotPatch(target, pulled);
      target.name = label;
      target.notes = slot.notes || '';
      target.created = slot.created || now;
      target.updated = now;
      target.empty = false;
      target.virgin = false;
      target.synced = false;
      target.diskSynced = false;
      markBankModified(true);
      renderBankSidebar();
      setActionStatus(`Pulled "${label}" into Group slot ${sm.code}`, 'ok');

      const curPos = keys.indexOf(destKey);
      for (let i = curPos + 1; i < keys.length; i++) {
        const cand = bankStore.getSlot(state.workingBank, keys[i]);
        if (cand && isDisposablePatchName(cand.name || bankStore.getSlotPatch(cand)?.name)) {
          return String(keys[i]);
        }
      }
      return curPos + 1 < keys.length ? String(keys[curPos + 1]) : null;
    },
    setActionStatus,
  });

  // ==================== SINGLE SYX IMPORT / EXPORT ====================
  function exportSingleSyx() {
    const { bytes, filename, statusMsg } = patchApi.encodeSingleSyx(
      state.patch,
      state.origin,
      currentPatchName()
    );
    storeMod.triggerDownload(filename, bytes, 'application/octet-stream');
    setActionStatus(statusMsg || `Exported ${filename} (${bytes.length} bytes)`, 'ok');
  }

  async function importSingleOrBankSyx(file) {
    if (!file) return;
    if (!(await guardUnsavedChanges(`import ${file.name}`))) return;
    const patches = storeMod.decodeMultiSysEx(new Uint8Array(await file.arrayBuffer()));
    if (patches.length === 0) {
      setActionStatus(meta.syxInvalidMessage, 'error');
      return;
    }
    if (patches.length > 1) {
      const baseName = file.name.replace(/\.(syx|bin)$/i, '');
      const imported = supportsRanges
        ? storeMod.bankFromSysExPatches(patches, baseName, state.workingBank.groupId)
        : storeMod.bankFromSysExPatches(patches, baseName);
      loadBankIntoWorkspace(imported, null, '');
      setActionStatus(
        `Imported ${storeMod.countPopulatedSlots(imported)} patches from ${file.name} into group`,
        'ok'
      );
      return;
    }
    const res = patchApi.onSingleSyxImported(patches[0], file.name);
    loadIntoScratch(res.patch, res.origin, {
      sendToSynth: true,
      patchName: res.patchName !== undefined ? res.patchName : null,
      statusMsg: res.statusMsg || `Imported "${file.name}" into Scratch`,
    });
  }

  // ==================== ENGINE CONTEXT ====================
  const ctx = {
    state,
    el,
    paramControls,
    kbdController,
    midiHost,
    idPrefix,
    byId,
    isActive,
    switchMode: (modeId, payload) => hostCtx?.switchMode?.(modeId, payload),
    getModeEngine: (modeId) => hostCtx?.getModeEngine?.(modeId),

    displayedPatch,
    markScratchChanged,
    syncDirtyAndPersist,
    loadIntoScratch,
    selectGroupSlot,
    storeScratchToAddress,
    guardUnsavedChanges,
    guardUnsavedGroup,
    refreshAllControls,
    refreshEnvelopes: updateAllEnvelopePreviews,
    refreshSysExPreview,
    refreshOriginDisplay,
    renderBankSidebar,
    renderStatusPills: (container, pills) => renderStatusPills(container, pills, openDeepDiveTab),
    openDeepDiveTab,
    flashFollowKnobsLed,
    getParam: (id, patchObj = state.patch) => paramsApi.getValue(patchObj, id),
    onParamEdit: (id, rawVal, opts = {}) =>
      onUserParamChange(id, rawVal, opts.isFinal ?? true, {
        keepStash: Boolean(opts.keepStash),
        fromBadge: Boolean(opts.fromBadge),
        sendMidi: opts.sendMidi !== false,
      }),

    ensureMidiOut,
    sendRawMidi,
    syncHeldMidiLeds,
    scheduleLiveEdit,
    clearEditThrottle,
    sendScratchLive,
    resolveActiveWireUnits,
    diffPatches,
    sendPatchAsParams,
    cancelParamPush,
    logMidi,
    setActionStatus,

    hasActiveGroupFetch: () => Boolean(state.bankFetchResolver),
    resolveGroupFetch: (decoded) => {
      if (state.bankFetchResolver) {
        state.bankFetchResolver(decoded);
        return true;
      }
      return false;
    },
    clearPendingFetchTimer: () => {
      if (state.pendingFetchTimer) {
        clearTimeout(state.pendingFetchTimer);
        state.pendingFetchTimer = null;
      }
      if (state.selftestFetchResolver) {
        const fn = state.selftestFetchResolver;
        state.selftestFetchResolver = null;
        fn(null);
      }
    },
    startPendingFetchTimer: (label, timeoutMs = 2500) => {
      if (state.pendingFetchTimer) clearTimeout(state.pendingFetchTimer);
      state.pendingFetchTimer = setTimeout(() => {
        state.pendingFetchTimer = null;
        setActionStatus(
          `No SysEx reply for ${label} — check ${meta.synthName} MIDI OUT → From Synth`,
          'error'
        );
        logMidi('err', `Timed out waiting for ${label}`);
      }, timeoutMs);
    },
    handleFetchedPatch: ({
      patch: fetchedPatch,
      origin,
      patchName = null,
      isLiveSlot = false,
      checksumOk = true,
      statusMsg = '',
    }) => {
      if (state.pendingFetchTimer) {
        clearTimeout(state.pendingFetchTimer);
        state.pendingFetchTimer = null;
      }
      if (state.selftestFetchResolver) {
        const fn = state.selftestFetchResolver;
        state.selftestFetchResolver = null;
        fn({ patch: fetchedPatch, checksumOk });
        return;
      }
      if (pendingSingleGroupFetch) {
        const req = pendingSingleGroupFetch;
        pendingSingleGroupFetch = null;
        req.resolve({
          patch: fetchedPatch,
          origin,
          patchName,
          isLiveSlot,
          checksumOk,
        });
        return;
      }
      let effectiveOrigin = origin;
      let effectiveName = patchName;
      if (addressing.isWritableOrigin(origin)) {
        const slotKey = addressing.originToGroupSlotKey(state.workingBank, origin);
        if (slotKey !== null) {
          const prevSlot = bankStore.getSlot(state.workingBank, slotKey);
          const fallbackName = patchName !== null ? patchName : patchApi.getName(fetchedPatch);
          const resolvedName = resolveFetchedSlotName(prevSlot, fetchedPatch, fallbackName);
          if (resolvedName !== fallbackName) {
            effectiveName = resolvedName;
            effectiveOrigin = addressing.addressToOrigin(addressing.originToAddress(origin), resolvedName);
          }
        }
      }
      loadIntoScratch(fetchedPatch, effectiveOrigin, {
        sendToSynth: !isLiveSlot,
        patchName: effectiveName,
      });
      setActionStatus(
        statusMsg || `Fetched ${effectiveOrigin.label} into Scratch`,
        checksumOk ? 'ok' : 'error'
      );
    },
  };

  // ==================== STATIC SELECTS & EVENT WIRING ====================
  function populateStaticSelects() {
    if (!isSharedHost) {
      for (let ch = 1; ch <= 16; ch++) {
        const opt = document.createElement('option');
        opt.value = String(ch);
        opt.textContent = ch === defaultChannel ? `${ch} (def)` : String(ch);
        el.midiChannel.appendChild(opt);
      }
    }

    if (supportsRanges && addressing.ranges) {
      for (const g of addressing.ranges) {
        if (el.ramGroupSelect) {
          const opt = document.createElement('option');
          opt.value = String(g.id);
          opt.textContent = g.label;
          el.ramGroupSelect.appendChild(opt);
        }
        if (el.storeGroupRangeSelect) {
          const opt2 = document.createElement('option');
          opt2.value = String(g.id);
          opt2.textContent = g.label;
          el.storeGroupRangeSelect.appendChild(opt2);
        }
      }
    }

    dialogsApi.populateStaticSelects?.(ctx, el);
  }

  function bindEvents() {
    if (!isSharedHost) {
      midiHost.bind();
    }
    kbdController.bind();

    if (!isSharedHost) {
      window.addEventListener('focus', () => {
        windowFocused = true;
      });
      window.addEventListener('blur', () => {
        windowFocused = false;
        releaseKbdNotes(false);
      });
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          windowFocused = false;
          releaseKbdNotes(false);
        } else if (typeof document.hasFocus !== 'function' || document.hasFocus()) {
          windowFocused = true;
        }
      });

      el.midiChannel.addEventListener('change', () => {
        kbdController.releaseAll(false);
        releaseKbdNotes(false);
        state.channel = Number(el.midiChannel.value) || defaultChannel;
        clearEditThrottle();
        el.midiChannel.blur();
        savePrefs();
        setActionStatus(`MIDI Channel set to ${state.channel}`);
      });
    }

    if (supportsFollowKnobs && el.chkFollowKnobs) {
      el.chkFollowKnobs.addEventListener('change', () => {
        state.followKnobs = el.chkFollowKnobs.checked;
        savePrefs();
        setActionStatus(
          state.followKnobs
            ? meta.followKnobsOnMsg || `Follow Knobs ON`
            : meta.followKnobsOffMsg || 'Follow Knobs OFF'
        );
      });
    }

    el.btnToggleSidebar.addEventListener('click', () => {
      state.sidebarOpen = !state.sidebarOpen;
      el.workspaceLayout.classList.toggle('sidebar-collapsed', !state.sidebarOpen);
      el.btnToggleSidebar.setAttribute('aria-pressed', String(state.sidebarOpen));
      savePrefs();
    });

    el.patchNameInput.addEventListener('input', () => {
      const val = el.patchNameInput.value.slice(0, 40);
      if (patchApi.getName(state.patch) !== val) {
        patchApi.setName(state.patch, val);
        markScratchChanged();
      }
    });

    el.btnResend.addEventListener('click', (e) => {
      if (state.paramPushActive) {
        cancelParamPush();
        return;
      }
      if (!ensureMidiOut()) return;
      if (supportsParamResend && e?.altKey) {
        sendPatchAsParams(state.patch, { label: state.origin.label });
        return;
      }
      if (sendScratchLive(state.patch, { label: `Resend ${state.origin.label}`, quiet: false })) {
        setActionStatus(`Resent "${state.origin.label}" to ${meta.synthName}`, 'ok');
      }
    });

    el.btnResendParams?.addEventListener('click', () => {
      if (state.paramPushActive) {
        cancelParamPush();
        return;
      }
      if (!ensureMidiOut()) return;
      if (supportsParamResend) {
        sendPatchAsParams(state.patch, { label: state.origin.label });
      }
    });

    if (supportsParamResend && el.btnResend) {
      const setAlt = (down) => {
        resendAltHeld = down;
        updateResendButtonLabel();
      };
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Alt') setAlt(true);
      });
      window.addEventListener('keyup', (e) => {
        if (e.key === 'Alt') setAlt(false);
      });
      window.addEventListener('blur', () => setAlt(false));
    }

    el.btnStoreOrigin.addEventListener('click', () => {
      if (!addressing.isWritableOrigin(state.origin)) return;
      storeScratchToAddress(addressing.originToAddress(state.origin), currentPatchName(), {
        writeToSynth: true,
      });
    });

    el.btnStoreTo.addEventListener('click', () => openStoreToDialogAsync());

    el.storeForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { addr } = dialogsApi.readStoreDialogTarget(ctx, el);
      const name = el.storeNameInput.value;
      const writeToSynth = el.storeAlsoSynth ? el.storeAlsoSynth.checked : true;
      state.alsoStoreToSynth = writeToSynth;
      savePrefs();
      const ok = await storeScratchToAddress(addr, name, { writeToSynth });
      finishStoreDialog(ok);
    });
    el.storeAlsoSynth?.addEventListener('change', () => {
      if (el.btnStoreSubmit) {
        el.btnStoreSubmit.textContent = el.storeAlsoSynth.checked ? 'Store Patch' : 'Save in Group';
      }
    });
    el.btnStoreCancel.addEventListener('click', () => finishStoreDialog(false));
    el.storeDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finishStoreDialog(false);
    });

    // Fetch From… dialog
    el.btnFetchFrom.addEventListener('click', () => {
      dialogsApi.prepareFetchDialog(ctx, el);
      el.fetchDialog.showModal();
    });
    el.btnFetchClose.addEventListener('click', () => el.fetchDialog.close());
    el.btnFetchSelectOnly.addEventListener('click', async () => {
      if (!ensureMidiOut()) return;
      const target = dialogsApi.readFetchDialogTarget(ctx, el);
      await midiApi.selectOnSynth(ctx, target);
    });
    if (el.btnFetchEditBuf && hasEditBufFetch) {
      el.btnFetchEditBuf.addEventListener('click', async () => {
        el.fetchDialog.close();
        if (!(await guardUnsavedChanges('fetch Edit Buffer'))) return;
        if (midiApi.requestEditBufferFetch) {
          await midiApi.requestEditBufferFetch(ctx);
        } else if (midiApi.requestEditBuffer) {
          if (!ensureMidiOut()) return;
          if (!state.midiIn) {
            setActionStatus(
              `Select a From Synth port (${meta.synthName} MIDI OUT) to Fetch Edit Buffer`,
              'error'
            );
            return;
          }
          const label = (await midiApi.requestEditBuffer(ctx)) || 'Edit Buffer';
          setActionStatus(`Waiting for ${label} from ${meta.synthName}…`);
          ctx.startPendingFetchTimer(label, midiApi.singleFetchTimeoutMs ?? 2500);
        }
      });
    }
    el.btnFetchConfirm.addEventListener('click', async () => {
      const target = dialogsApi.readFetchDialogTarget(ctx, el);
      el.fetchDialog.close();
      if (!(await guardUnsavedChanges(`fetch ${target.label || 'preset'}`))) return;
      if (midiApi.requestSingleFetch) {
        await midiApi.requestSingleFetch(ctx, target);
      } else if (midiApi.requestPatch) {
        if (!ensureMidiOut()) return;
        if (!state.midiIn) {
          setActionStatus(
            `Select a From Synth port (${meta.synthName} MIDI OUT) to Fetch`,
            'error'
          );
          return;
        }
        const label = target.label || 'preset';
        await midiApi.requestPatch(ctx, target, { isGroupFetch: false });
        setActionStatus(`Waiting for ${label} from ${meta.synthName}…`);
        ctx.startPendingFetchTimer(label, midiApi.singleFetchTimeoutMs ?? 2500);
      }
    });

    dialogsApi.bindDialogEvents?.(ctx, el);

    if (!isSharedHost) {
      if (el.btnOpenSetupGuide && el.setupGuideDialog) {
        el.btnOpenSetupGuide.addEventListener('click', () => openSetupGuide());
      }
      if (el.btnSetupClose && el.setupGuideDialog) {
        el.btnSetupClose.addEventListener('click', () => closeSetupGuide());
      }
      if (el.setupGuideDialog) {
        el.setupGuideDialog.addEventListener('cancel', (e) => {
          e.preventDefault();
          closeSetupGuide();
        });
      }
      if (el.btnOpenSelftest && el.selftestDialog) {
        el.btnOpenSelftest.addEventListener('click', () => openSelfTestDialog());
      }
    }

    // Compare & Revert
    el.btnCompareScratch.addEventListener('click', toggleCompareOriginal);

    el.btnRevertScratch.addEventListener('click', () => {
      if (!state.scratchDirty) return;
      const wasComparing = state.comparingOriginal;
      loadIntoScratch(state.cleanPatch, state.origin, {
        sendToSynth: !wasComparing,
      });
      setActionStatus(`Reverted Scratch to ${state.origin.label}`, 'ok');
    });

    // Optional 1-Osc Mode shortcut
    if (oneOscMode) {
      const btn = document.getElementById(oneOscMode.buttonId);
      btn?.addEventListener('click', () => {
        if (state.comparingOriginal) return;
        oneOscMode.apply(ctx);
      });
    }

    // Deep Dive Tabs & height reservation (prevent vertical lurch on collapse)
    (paneRoot.querySelectorAll ? paneRoot : document).querySelectorAll('.deep-tab').forEach((tabBtn) => {
      tabBtn.addEventListener('click', () => openDeepDiveTab(tabBtn.dataset.tab, { scroll: false }));
    });
    if (el.deepDrawer) {
      let reservedDeepHeight = 0;
      const deepContent = el.deepDrawer.querySelector?.('.deep-content');
      const deepSummary = el.deepDrawer.querySelector?.('summary');

      // Reserve height synchronously BEFORE <details> removes [open], so the
      // browser never clamps window.scrollY before the async 'toggle' event fires.
      deepSummary?.addEventListener('click', () => {
        if (!document.body?.style) return;
        if (el.deepDrawer.open) {
          const h = deepContent?.offsetHeight || 0;
          if (h > reservedDeepHeight) reservedDeepHeight = h;
          if (reservedDeepHeight > 0) {
            document.body.style.paddingBottom = `${reservedDeepHeight}px`;
          }
        }
      });

      el.deepDrawer.addEventListener('toggle', () => {
        if (!document.body?.style) return;
        if (el.deepDrawer.open) {
          document.body.style.paddingBottom = '';
          const h = deepContent?.offsetHeight || 0;
          if (h > reservedDeepHeight) reservedDeepHeight = h;
        } else if (reservedDeepHeight > 0) {
          document.body.style.paddingBottom = `${reservedDeepHeight}px`;
        }
      });
    }

    // Init templates (unified Init ▾ dropdown) & Randomize
    const applyStarterPatch = async (nextPatch, slashName, statusMsg, { force = false, kind = 'init' } = {}) => {
      const slotKey = addressing.isWritableOrigin(state.origin)
        ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
        : null;
      const groupSlot = slotKey !== null ? bankStore.getSlot(state.workingBank, slotKey) : null;
      const slotMeta = slotKey !== null ? addressing.getSlotMeta(state.workingBank, slotKey) : null;
      const curName = currentPatchName();
      const slotName = groupSlot ? groupSlot.name || bankStore.getSlotPatch(groupSlot)?.name || '' : curName;
      const protectedPatch =
        !isDisposablePatchName(curName) || (groupSlot && !isDisposablePatchName(slotName));

      if (!force && protectedPatch) {
        if (state.scratchDirty) {
          if (!(await guardUnsavedChanges(`load ${slashName}`))) return;
        } else {
          if (
            !(await confirmReplaceScratch(
              curName || slotName || state.origin?.label || 'current patch',
              slashName,
              slotMeta?.code || null
            ))
          ) {
            return;
          }
        }
      }
      patchApi.setName(nextPatch, slashName);

      if (groupSlot && slotMeta) {
        const now = new Date().toISOString();
        bankStore.setSlotPatch(groupSlot, patchApi.clone(nextPatch));
        groupSlot.name = slashName;
        if (!groupSlot.created) groupSlot.created = now;
        groupSlot.updated = now;
        groupSlot.empty = false;
        groupSlot.virgin = false;
        groupSlot.synced = false;
        groupSlot.diskSynced = false;
        markBankModified(true);

        const origin = addressing.addressToOrigin(slotMeta.addr, slashName, { isEmpty: false });
        loadIntoScratch(nextPatch, origin, {
          sendToSynth: true,
          statusMsg,
        });
      } else {
        loadIntoScratch(nextPatch, addressing.makeNonRamOrigin(kind, slashName), {
          sendToSynth: true,
          statusMsg,
        });
      }
    };

    for (const tmpl of initTemplates) {
      const btn = document.getElementById(tmpl.buttonId);
      btn?.addEventListener('click', async (e) => {
        const slashName = formatInitSlashName(tmpl);
        const p = tmpl.create();
        await applyStarterPatch(
          p,
          slashName,
          tmpl.statusMsg || `Loaded ${slashName} into Scratch`,
          { force: Boolean(e?.altKey), kind: 'init' }
        );
      });
    }

    if (randomize) {
      el.btnRandomize.addEventListener('click', async (e) => {
        const res = randomize(ctx);
        await applyStarterPatch(
          res.patch,
          '/random',
          res.statusMsg || 'Generated /random patch into Scratch',
          { force: Boolean(e?.altKey), kind: 'random' }
        );
      });
    }

    const setReplaceAlt = (down) => {
      if (replaceAltHeld === down) return;
      replaceAltHeld = down;
      refreshInitPrompts();
    };
    window.addEventListener('keydown', (e) => {
      if (e.key === 'Alt') setReplaceAlt(true);
    });
    window.addEventListener('keyup', (e) => {
      if (e.key === 'Alt') setReplaceAlt(false);
    });
    window.addEventListener('blur', () => setReplaceAlt(false));

    // Single .syx Import/Export
    el.btnExportSyx.addEventListener('click', exportSingleSyx);
    el.btnImportSyx.addEventListener('click', () => el.fileImportSyx.click());
    el.fileImportSyx.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (f) importSingleOrBankSyx(f);
    });

    // Sidebar controls
    groupSidebar.bind();

    if (supportsRanges && el.ramGroupSelect) {
      el.ramGroupSelect.addEventListener('change', async () => {
        const prevId = state.workingBank.groupId;
        const nextGroup = addressing.getRangeInfo({ groupId: Number(el.ramGroupSelect.value) });
        el.ramGroupSelect.blur();
        if (nextGroup.id === prevId) return;
        if (state.bankTransferActive) {
          el.ramGroupSelect.value = String(prevId);
          return;
        }
        if (!(await guardUnsavedChanges(`switch to ${nextGroup.label}`))) {
          el.ramGroupSelect.value = String(prevId);
          return;
        }
        if (!(await guardUnsavedGroup(`switch to ${nextGroup.label}`))) {
          el.ramGroupSelect.value = String(prevId);
          return;
        }

        const fresh = storeMod.createEmptyBank('', nextGroup.id);
        fresh.name = buildGroupFilename(meta.filePrefix, nextGroup, storeMod.sanitizeFilename, {
          isNew: false,
        });
        for (const key of bankStore.getSlotKeys(fresh)) {
          bankStore.setSlot(fresh, key, makeSilentSlot(key));
        }
        state.workingBank = fresh;
        storeMod.saveWorkingBank(state.workingBank);
        groupFileIO.unlink(false);
        renderBankSidebar();

        if (state.midiIn && state.midiOut) {
          await fetchWholeGroupFromHardware({ skipGuard: true });
        } else {
          setActionStatus(`Switched to ${nextGroup.label} (connect From & To Synth to fetch)`);
        }
      });
    }

    const updateStoreGroupSummary = () => {
      if (!el.storeGroupSummary) return;
      const destGroupId =
        supportsStoreToRange && el.storeGroupRangeSelect
          ? Number(el.storeGroupRangeSelect.value)
          : state.workingBank?.groupId;
      const targetBankRef =
        supportsRanges && destGroupId !== undefined
          ? { ...state.workingBank, groupId: destGroupId }
          : state.workingBank;
      const rangeInfo = addressing.getRangeInfo(targetBankRef);
      const keys = bankStore.getSlotKeys(targetBankRef);
      const activeKey = getActiveGroupSlotKey();
      const scratchInGroup = Boolean(state.scratchDirty) && activeKey !== null;
      let realCount = 0;
      let disposableCount = 0;
      let virginCount = 0;
      const disposableNames = new Set();
      for (const key of keys) {
        const slot = bankStore.getSlot(state.workingBank, key);
        if (!slot) continue;
        const isScratchSlot = scratchInGroup && key === activeKey;
        if (slot.virgin && !isScratchSlot) {
          virginCount++;
          continue;
        }
        const nm = isScratchSlot
          ? currentPatchName() || slot.name || ''
          : slot.name || bankStore.getSlotPatch(slot)?.name || '';
        if (isDisposablePatchName(nm)) {
          disposableCount++;
          disposableNames.add(nm.trim().toLowerCase());
        } else {
          realCount++;
        }
      }
      const total = realCount + disposableCount;
      const patchWord = realCount === 1 ? 'patch' : 'patches';
      const dispLabel = disposableNames.size === 1 ? Array.from(disposableNames)[0] : '/init';
      if (total === 0) {
        el.storeGroupSummary.textContent = 'No live slots in this group to store yet.';
      } else if (virginCount > 0) {
        const skipNote = ` (${virginCount} untouched ${virginCount === 1 ? 'slot' : 'slots'} skipped)`;
        if (disposableCount === 0) {
          el.storeGroupSummary.textContent = `Will store ${total} live ${total === 1 ? 'patch' : 'patches'} from this group to ${meta.synthName} ${rangeInfo.label}${skipNote}.`;
        } else if (realCount === 0) {
          el.storeGroupSummary.textContent = `Will store ${total} live ${total === 1 ? 'slot' : 'slots'} (${total} ${dispLabel}) from this group to ${meta.synthName} ${rangeInfo.label}${skipNote}.`;
        } else {
          el.storeGroupSummary.textContent = `Will store ${total} live ${total === 1 ? 'slot' : 'slots'} (${realCount} ${patchWord}, ${disposableCount} ${dispLabel}) from this group to ${meta.synthName} ${rangeInfo.label}${skipNote}.`;
        }
      } else if (disposableCount === 0) {
        el.storeGroupSummary.textContent = `Will store all ${total} patches from this group to ${meta.synthName} ${rangeInfo.label}, overwriting that slot range on the synth.`;
      } else if (realCount === 0) {
        el.storeGroupSummary.textContent = `Will store all ${total} slots (${total} ${dispLabel}) from this group to ${meta.synthName} ${rangeInfo.label}, overwriting that slot range on the synth.`;
      } else {
        el.storeGroupSummary.textContent = `Will store all ${total} slots from this group (${realCount} ${patchWord}, ${disposableCount} ${dispLabel}) to ${meta.synthName} ${rangeInfo.label}, overwriting that slot range on the synth.`;
      }
      if (el.btnStoreGroupSubmit) el.btnStoreGroupSubmit.disabled = total === 0;
      if (el.storeGroupScratchNote) {
        if (scratchInGroup) {
          const sm = addressing.getSlotMeta(state.workingBank, activeKey);
          el.storeGroupScratchNote.textContent = `Will first save your Scratch edits to Group slot ${sm.code} (Cancel to revert them first).`;
        } else {
          const originLbl = state.origin?.label;
          el.storeGroupScratchNote.textContent = originLbl
            ? `Note: unsaved Scratch edits (${originLbl}) are outside this group and will not be included.`
            : 'Note: unsaved Scratch edits are outside this group and will not be included.';
        }
        el.storeGroupScratchNote.classList.toggle('hidden', !state.scratchDirty);
      }
    };

    const openStoreGroupDialog = ({ focusTarget = 'submit' } = {}) => {
      if (state.bankTransferActive || !el.storeGroupDialog) return;
      if (!ensureMidiOut()) return;
      if (supportsStoreToRange && el.storeGroupRangeSelect) {
        el.storeGroupRangeSelect.value = String(state.workingBank.groupId);
      }
      updateStoreGroupSummary();
      el.storeGroupDialog.showModal();
      if (focusTarget === 'range' && supportsStoreToRange && el.storeGroupRangeSelect) {
        el.storeGroupRangeSelect.focus();
      } else {
        (el.btnStoreGroupSubmit && !el.btnStoreGroupSubmit.disabled
          ? el.btnStoreGroupSubmit
          : el.btnStoreGroupCancel
        )?.focus();
      }
    };

    el.btnSendBank.addEventListener('click', (e) => {
      if (state.bankTransferActive || e.altKey) {
        storeWholeGroupToHardware();
        return;
      }
      openStoreGroupDialog({ focusTarget: 'submit' });
    });
    el.btnStoreGroupTo?.addEventListener('click', () =>
      openStoreGroupDialog({ focusTarget: 'range' })
    );
    el.btnFetchBank.addEventListener('click', (e) => {
      if (state.bankTransferActive) {
        fetchWholeGroupFromHardware();
        return;
      }
      if (e?.altKey) {
        const activeKey = getActiveGroupSlotKey();
        if (activeKey !== null) {
          fetchSingleSlotFromHardware(activeKey);
          return;
        }
      }
      fetchWholeGroupFromHardware();
    });

    if (el.storeGroupDialog) {
      el.storeGroupRangeSelect?.addEventListener('change', updateStoreGroupSummary);
      el.btnStoreGroupCancel.addEventListener('click', () => el.storeGroupDialog.close());
      el.storeGroupForm.addEventListener('submit', (e) => {
        e.preventDefault();
        el.storeGroupDialog.close();
        commitActiveScratchToGroupIfDirty();
        if (supportsStoreToRange && el.storeGroupRangeSelect) {
          const targetGroup = addressing.getRangeInfo({
            groupId: Number(el.storeGroupRangeSelect.value),
          });
          state.workingBank.groupId = targetGroup.id;
          storeMod.saveWorkingBank(state.workingBank);
          renderBankSidebar();
          storeWholeGroupToHardware(targetGroup.id);
        } else {
          storeWholeGroupToHardware();
        }
      });
    }

    el.btnBankNew?.addEventListener('click', async () => {
      if (!(await guardUnsavedChanges('start a new patch group'))) return;
      if (!(await guardUnsavedGroup('start a new patch group'))) return;
      const fresh = supportsRanges
        ? storeMod.createEmptyBank('', state.workingBank.groupId)
        : storeMod.createEmptyBank('');
      fresh.name = buildGroupFilename(
        meta.filePrefix,
        addressing.getRangeInfo(fresh),
        storeMod.sanitizeFilename,
        { isNew: true }
      );
      loadBankIntoWorkspace(fresh, null, '');
      setActionStatus('Started fresh patch group', 'ok');
    });

    groupFileIO.bind();
    archiveBrowser.bind();

    el.btnCopySysex.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(el.sysexHexPreview.textContent);
        setActionStatus(`Copied ${meta.sysexCopyLabel || 'SysEx hex'} to clipboard`, 'ok');
      } catch {
        setActionStatus('Clipboard copy unavailable', 'error');
      }
    });
    el.btnClearLog.addEventListener('click', () => {
      el.midiLog.innerHTML = '';
    });

    uiApi.bindCustomEvents?.(ctx);

    window.addEventListener?.('beforeunload', (e) => {
      const hasUnsaved =
        state.scratchDirty ||
        hasUnsavedGroupWork({
          fileLinked: Boolean(state.activeFileName),
          fileDirty: state.fileDirty,
          unsyncedSlots: countUnsyncedSlots(),
        });
      if (!hasUnsaved) return;
      e.preventDefault();
      e.returnValue = '';
    });
  }

  // ==================== BOOTSTRAP ====================
  async function boot() {
    if (!window.name) window.name = meta.windowName;
    populateStaticSelects();
    paramControls.build();
    uiApi.buildCustomControls?.(ctx);

    const sessionMeta = loadSessionMeta();
    if (sessionMeta) {
      state.fileDirty = Boolean(sessionMeta.fileDirty);
    }
    state.workingBank = storeMod.loadWorkingBank();

    const prefs = loadPrefs();
    if (prefs.channel >= 1 && prefs.channel <= 16) state.channel = prefs.channel;
    if (typeof prefs.kbdPlay === 'boolean') state.kbdPlay = prefs.kbdPlay;
    if (typeof prefs.kbdBaseNote === 'number' && prefs.kbdBaseNote >= 24 && prefs.kbdBaseNote <= 72) {
      state.kbdBaseNote = prefs.kbdBaseNote;
    }
    if (supportsFollowKnobs && typeof prefs.followKnobs === 'boolean') {
      state.followKnobs = prefs.followKnobs;
    }
    if (typeof prefs.sidebarOpen === 'boolean') state.sidebarOpen = prefs.sidebarOpen;
    if (typeof prefs.alsoStoreToSynth === 'boolean') state.alsoStoreToSynth = prefs.alsoStoreToSynth;
    if (typeof prefs.setupGuideDismissed === 'boolean') state.setupGuideDismissed = prefs.setupGuideDismissed;

    if (!isSharedHost) {
      el.midiChannel.value = String(state.channel);
    }
    el.chkKbdPlay.checked = state.kbdPlay;
    if (supportsFollowKnobs && el.chkFollowKnobs) {
      el.chkFollowKnobs.checked = state.followKnobs;
    }
    el.workspaceLayout.classList.toggle('sidebar-collapsed', !state.sidebarOpen);
    el.btnToggleSidebar.setAttribute('aria-pressed', String(state.sidebarOpen));

    const savedScratch = storeMod.loadScratchState();
    if (savedScratch) {
      state.patch = savedScratch.patch;
      state.cleanPatch = savedScratch.cleanPatch;
      state.origin = savedScratch.origin;
      state.scratchDirty = savedScratch.dirty;
      if (state.origin?.kind === 'ram' && !addressing.isWritableOrigin(state.origin)) {
        state.origin = addressing.makeNonRamOrigin('scratch', state.origin.label || 'Scratch');
      }
    } else {
      const seed = addressing.getDefaultInitialOrigin(state.workingBank);
      state.patch = patchApi.clone(seed.patch);
      state.cleanPatch = patchApi.clone(seed.patch);
      state.origin = seed.origin;
      state.scratchDirty = false;
    }

    midiApi.onPatchLoadedIntoScratch?.(ctx, state.patch);
    refreshAllControls();
    renderBankSidebar();
    const storageResetNotice = storeMod.consumeStorageResetNotice?.();
    if (storageResetNotice) {
      setActionStatus(storageResetNotice);
    }
    bindEvents();
    kbdController.updateDisplay();
    if (!isSharedHost) {
      midiHost.init();
      probeLoadedBuildStamp();
    }
    await groupFileIO.restoreHandle({ restoreActiveLink: Boolean(sessionMeta?.fileLinked) });
    sessionReady = true;
    saveSessionMeta(Boolean(state.activeFileName), state.fileDirty);
    renderBankSidebar();
  }

  return {
    boot,
    ctx,
    state,
    driver,
    openSelfTestDialog,
    onSharedConnectionChange: (info) => {
      state.midiAccess = info.midiAccess;
      state.kbdIn = info.kbdIn;
      state.midiIn = info.midiIn;
      state.midiOut = info.midiOut;
      if (info.outChanged) {
        clearEditThrottle();
      }
      midiApi.onConnectionChange?.(ctx, info);
    },
    onSharedChannelChange: (ch) => {
      kbdController.releaseAll(false);
      state.channel = ch;
      clearEditThrottle();
    },
    onSharedMidiMessage: (event) => midiApi.onMidiMessage(ctx, event),
    onExternalNotePlayed: (note, vel) => {
      updateMidiHeldNoteDisplay(note, vel > 0);
      uiApi.onNotePlayed?.(ctx, note, vel);
    },
    clearExternalNotes: clearMidiHeldNoteDisplay,
    syncKbdPrefs: ({ kbdPlay, kbdBaseNote }) => {
      if (typeof kbdPlay === 'boolean') {
        state.kbdPlay = kbdPlay;
        if (el.chkKbdPlay) el.chkKbdPlay.checked = kbdPlay;
      }
      if (typeof kbdBaseNote === 'number') {
        state.kbdBaseNote = kbdBaseNote;
      }
      kbdController.updateDisplay();
    },
    releaseActiveNotes: () => kbdController.releaseAll(false),
    hasActiveKbdNotes: () =>
      Boolean(kbdController.hasActiveNotes?.()) || Boolean(uiApi.hasActiveNotes?.()),
  };
}

/**
 * Multi-Mode Rack Editor Shell (N >= 2 sibling megadivs under one shared Top Bar & MIDI Host).
 * Single-mode synths use createEditorEngine(driver) directly (the N = 1 case).
 */
export function createMultiModeEditor({ shared, modes, initialModeId = null }) {
  const initialIndex = Math.max(
    0,
    initialModeId ? modes.findIndex((m) => m.id === initialModeId) : 0
  );
  const normalizedModes = modes.map((m, i) => ({
    ...m,
    idPrefix: m.idPrefix !== undefined ? m.idPrefix : i === 0 ? '' : m.id,
  }));

  mountMultiModeChrome({ shared, modes: normalizedModes, activeModeIndex: initialIndex });

  const GLOBAL_KBD_PORT_STORAGE_KEY = 'webmidi-editors-kbd-in-v1';
  const KBD_PERF_CCS = new Set([1, 2, 4, 7, 10, 11, 64, 66, 67, 120, 121, 123]);
  const sharedMeta = shared.meta;
  const defaultChannel = sharedMeta.defaultChannel ?? 1;

  const topEl = {
    midiKbdIn: document.getElementById('midi-kbd-in'),
    midiIn: document.getElementById('midi-in'),
    midiOut: document.getElementById('midi-out'),
    ledMidiKbd: optById('led-midi-kbd'),
    ledMidiIn: optById('led-midi-in'),
    ledMidiOut: optById('led-midi-out'),
    midiChannel: document.getElementById('midi-channel'),
    btnRefreshMidi: document.getElementById('btn-refresh-midi'),
    midiStatus: document.getElementById('midi-status'),
    midiBanner: document.getElementById('midi-banner'),
    modeSwitch: optById('mode-switch'),
    modeStage: optById('mode-stage'),
    modeFlipper: optById('mode-flipper'),
    setupGuideDialog: optById('setup-guide-dialog'),
    chkSetupDontShow: optById('chk-setup-dont-show'),
    btnSetupClose: optById('btn-setup-close'),
    btnOpenSetupGuide: optById('btn-open-setup-guide'),
    btnOpenSelftest: optById('btn-open-selftest'),
  };

  let activeModeId = normalizedModes[initialIndex].id;
  let flipTimer = null;
  let flipping = false;
  let channel = defaultChannel;
  let midiIn = null;
  let midiOut = null;
  let setupGuideDismissed = false;
  const kbdHeldNotes = new Map();
  let kbdSustainChannel = null;
  let windowFocused =
    !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
  const midiLedTimers = { kbd: null, in: null, out: null };
  const enginesById = new Map();
  const faceById = new Map();

  function getActiveEngine() {
    return enginesById.get(activeModeId);
  }

  function loadSharedPrefs() {
    try {
      return JSON.parse(localStorage.getItem(sharedMeta.prefsStorageKey) || '{}') || {};
    } catch {
      return {};
    }
  }

  function saveSharedPrefs(patch = {}) {
    try {
      const prev = loadSharedPrefs();
      const next = {
        ...prev,
        midiInName: midiIn?.name ?? prev.midiInName ?? '',
        midiOutName: midiOut?.name ?? prev.midiOutName ?? '',
        channel,
        setupGuideDismissed,
        ...patch,
      };
      localStorage.setItem(sharedMeta.prefsStorageKey, JSON.stringify(next));
    } catch {
      // Ignore storage errors
    }
  }

  function loadGlobalKbdPortName() {
    try {
      return localStorage.getItem(GLOBAL_KBD_PORT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  }

  function saveGlobalKbdPortName(name) {
    try {
      localStorage.setItem(GLOBAL_KBD_PORT_STORAGE_KEY, name || '');
    } catch {
      // Ignore
    }
  }

  function syncHeldMidiLeds() {
    const extHeld = kbdHeldNotes.size > 0 || kbdSustainChannel !== null;
    let qwertyHeld = false;
    for (const eng of enginesById.values()) {
      if (eng.hasActiveKbdNotes()) {
        qwertyHeld = true;
        break;
      }
    }
    topEl.ledMidiKbd?.classList.toggle('held', extHeld);
    topEl.ledMidiOut?.classList.toggle('held', extHeld || qwertyHeld);
  }

  function blinkMidiLed(which, style = 'active') {
    const led =
      which === 'kbd' ? topEl.ledMidiKbd :
      which === 'in' ? topEl.ledMidiIn :
      which === 'out' ? topEl.ledMidiOut : null;
    if (!led) return;
    if (style === 'ignored') {
      if (!led.classList.contains('active')) led.classList.add('ignored');
    } else {
      led.classList.remove('ignored');
      led.classList.add('active');
    }
    if (midiLedTimers[which]) clearTimeout(midiLedTimers[which]);
    midiLedTimers[which] = setTimeout(() => {
      midiLedTimers[which] = null;
      led.classList.remove('active', 'ignored');
    }, 110);
  }

  function isWindowFocused() {
    if (!windowFocused || document.hidden) return false;
    if (typeof document.hasFocus === 'function') return document.hasFocus();
    return true;
  }

  function anyTransferActive() {
    for (const eng of enginesById.values()) {
      if (eng.state.bankTransferActive || eng.state.selftestActive) return true;
    }
    return false;
  }

  function releaseKbdNotes(sendPanicCC = false) {
    let sentAny = false;
    if (midiOut && kbdHeldNotes.size > 0) {
      for (const [note, ch] of kbdHeldNotes) {
        try {
          midiOut.send([0x80 | ((ch - 1) & 0x0F), note & 0x7F, 0]);
          getActiveEngine()?.onExternalNotePlayed(note, 0);
          sentAny = true;
        } catch {
          // Ignore
        }
      }
    }
    kbdHeldNotes.clear();
    for (const eng of enginesById.values()) eng.clearExternalNotes?.();
    if (midiOut && kbdSustainChannel !== null) {
      try {
        midiOut.send([0xB0 | ((kbdSustainChannel - 1) & 0x0F), 64, 0]);
        sentAny = true;
      } catch {
        // Ignore
      }
    }
    kbdSustainChannel = null;
    syncHeldMidiLeds();
    if (sendPanicCC && midiOut) {
      try {
        midiOut.send([0xB0 | ((channel - 1) & 0x0F), 123, 0]);
        sentAny = true;
      } catch {
        // Ignore
      }
    }
    if (sentAny) blinkMidiLed('out');
  }

  function handleKbdMidiMessage(event) {
    const data = event?.data;
    if (!data || data.length === 0) return;
    const status = data[0];
    if (status >= 0xF0) return;
    if (!isWindowFocused()) return;

    blinkMidiLed('kbd');
    const busy = anyTransferActive();
    const type = status & 0xF0;
    const outStatus = type | ((channel - 1) & 0x0F);
    let outBytes = null;
    let noteEvent = null;

    if (type === 0x80 && data.length >= 3) {
      const note = data[1] & 0x7F;
      const ch = kbdHeldNotes.get(note) ?? channel;
      kbdHeldNotes.delete(note);
      outBytes = [0x80 | ((ch - 1) & 0x0F), note, data[2] & 0x7F];
      noteEvent = [note, 0];
    } else if (type === 0x90 && data.length >= 3) {
      const note = data[1] & 0x7F;
      const vel = data[2] & 0x7F;
      if (vel === 0) {
        const ch = kbdHeldNotes.get(note) ?? channel;
        kbdHeldNotes.delete(note);
        outBytes = [0x90 | ((ch - 1) & 0x0F), note, 0];
        noteEvent = [note, 0];
      } else if (!busy) {
        kbdHeldNotes.set(note, channel);
        outBytes = [outStatus, note, vel];
        noteEvent = [note, vel];
      }
    } else if (type === 0xA0 && data.length >= 3) {
      if (!busy) outBytes = [outStatus, data[1] & 0x7F, data[2] & 0x7F];
    } else if (type === 0xB0 && data.length >= 3) {
      const cc = data[1] & 0x7F;
      const val = data[2] & 0x7F;
      if (KBD_PERF_CCS.has(cc)) {
        if (cc === 120 || cc === 123) {
          kbdHeldNotes.clear();
          kbdSustainChannel = null;
          for (const eng of enginesById.values()) eng.clearExternalNotes?.();
          outBytes = [outStatus, cc, val];
        } else if (!busy) {
          if (cc === 64) kbdSustainChannel = val >= 64 ? channel : null;
          else if (cc === 121) kbdSustainChannel = null;
          outBytes = [outStatus, cc, val];
        }
      }
    } else if (type === 0xD0 && data.length >= 2) {
      if (!busy) outBytes = [outStatus, data[1] & 0x7F];
    } else if (type === 0xE0 && data.length >= 3) {
      if (!busy) outBytes = [outStatus, data[1] & 0x7F, data[2] & 0x7F];
    }

    syncHeldMidiLeds();
    if (noteEvent) {
      getActiveEngine()?.onExternalNotePlayed(noteEvent[0], noteEvent[1]);
    }
    if (!outBytes || !midiOut) return;
    try {
      midiOut.send(outBytes);
      blinkMidiLed('out');
    } catch {
      // Ignore
    }
  }

  function openSetupGuide() {
    if (!topEl.setupGuideDialog || topEl.setupGuideDialog.open) return;
    if (topEl.chkSetupDontShow) topEl.chkSetupDontShow.checked = Boolean(setupGuideDismissed);
    topEl.setupGuideDialog.showModal();
  }

  function closeSetupGuide() {
    if (!topEl.setupGuideDialog) return;
    if (topEl.chkSetupDontShow) {
      const next = Boolean(topEl.chkSetupDontShow.checked);
      if (next !== setupGuideDismissed) {
        setupGuideDismissed = next;
        saveSharedPrefs({ setupGuideDismissed });
      }
    }
    if (topEl.setupGuideDialog.open) topEl.setupGuideDialog.close();
  }

  const sharedMidiHost = createWebMidiHost({
    synthName: sharedMeta.hostSynthName || sharedMeta.synthName,
    readyLogMessage: sharedMeta.readyLogMessage || undefined,
    portNameMatch: sharedMeta.portNameMatch || undefined,
    elements: {
      midiKbdIn: topEl.midiKbdIn,
      midiIn: topEl.midiIn,
      midiOut: topEl.midiOut,
      btnRefreshMidi: topEl.btnRefreshMidi,
      midiStatus: topEl.midiStatus,
      midiBanner: topEl.midiBanner,
    },
    getSavedPortNames: () => {
      const p = loadSharedPrefs();
      return {
        kbdInName: loadGlobalKbdPortName(),
        inName: p.midiInName,
        outName: p.midiOutName,
      };
    },
    onMidiMessage: (event) => {
      const data = event?.data;
      const handled = getActiveEngine()?.onSharedMidiMessage(event);
      if (data?.length && data[0] < 0xF8) {
        blinkMidiLed('in', handled === false ? 'ignored' : 'active');
      }
    },
    onKbdMessage: handleKbdMidiMessage,
    onConnectionChange: (info) => {
      if (info.kbdChanged) releaseKbdNotes(false);
      midiIn = info.midiIn;
      midiOut = info.midiOut;
      if (info.outChanged) {
        kbdHeldNotes.clear();
        kbdSustainChannel = null;
        for (const eng of enginesById.values()) eng.clearExternalNotes?.();
        syncHeldMidiLeds();
      }
      if (info.userInitiated) {
        if (info.kbdChanged) saveGlobalKbdPortName(info.kbdIn?.name ?? '');
        if (info.inChanged || info.outChanged) saveSharedPrefs();
        if (info.kbdIn && info.midiIn && info.kbdIn.id === info.midiIn.id) {
          getActiveEngine()?.ctx.setActionStatus(
            `Keyboard matches From Synth — disable Local Control on ${sharedMeta.synthName} to avoid double notes`
          );
        }
      }
      for (const eng of enginesById.values()) {
        eng.onSharedConnectionChange(info);
      }
      if (info.outChanged && info.midiOut) {
        if (shared.chrome?.setupGuide?.logHint) {
          getActiveEngine()?.ctx.logMidi('info', shared.chrome.setupGuide.logHint);
        }
        if (topEl.setupGuideDialog && !setupGuideDismissed && !topEl.setupGuideDialog.open) {
          openSetupGuide();
        }
      }
    },
    logMidi: (type, msg, bytes) => getActiveEngine()?.ctx.logMidi(type, msg, bytes),
    setActionStatus: (text, tone) => getActiveEngine()?.ctx.setActionStatus(text, tone),
  });

  function updateModeButtons() {
    topEl.modeSwitch?.querySelectorAll?.('.mode-switch-btn').forEach((btn) => {
      const on = btn.dataset?.modeId === activeModeId;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function finishFlip(prevId, nextId) {
    if (flipTimer) {
      clearTimeout(flipTimer);
      flipTimer = null;
    }
    flipping = false;
    topEl.modeStage?.classList.remove('is-flipping');
    topEl.modeFlipper?.classList.remove('flip-forward', 'flip-reverse', 'flip-animating');
    for (const [id, face] of faceById) {
      face.classList.remove('flip-front', 'flip-back');
      face.classList.toggle('active', id === nextId);
      face.classList.toggle('inactive', id !== nextId);
    }
    if (prevId && prevId !== nextId) {
      if (document.body?.style) document.body.style.paddingBottom = '';
    }
  }

  function switchMode(targetId, payload = null) {
    if (!enginesById.has(targetId) || targetId === activeModeId) {
      if (payload && enginesById.has(targetId)) {
        const eng = enginesById.get(targetId);
        eng.driver.ui?.onModeEnter?.(eng.ctx, payload);
      }
      return false;
    }
    if (anyTransferActive()) {
      getActiveEngine()?.ctx.setActionStatus('Wait for active transfer to finish before switching mode', 'error');
      return false;
    }

    const prevId = activeModeId;
    const prevIdx = normalizedModes.findIndex((m) => m.id === prevId);
    const nextIdx = normalizedModes.findIndex((m) => m.id === targetId);
    const prevEng = enginesById.get(prevId);
    const nextEng = enginesById.get(targetId);

    prevEng?.releaseActiveNotes();
    releaseKbdNotes(false);

    if (flipping) finishFlip(prevId, activeModeId);

    activeModeId = targetId;
    updateModeButtons();

    prevEng?.driver.ui?.onModeLeave?.(prevEng.ctx);
    nextEng?.driver.ui?.onModeEnter?.(nextEng.ctx, payload);

    const prevFace = faceById.get(prevId);
    const nextFace = faceById.get(targetId);
    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const canAnimate =
      !prefersReduced &&
      Boolean(topEl.modeStage && topEl.modeFlipper && prevFace && nextFace) &&
      typeof window.requestAnimationFrame === 'function' &&
      typeof getComputedStyle === 'function';

    if (!canAnimate) {
      finishFlip(prevId, targetId);
      return true;
    }

    flipping = true;
    const forward = nextIdx > prevIdx;
    topEl.modeStage.classList.add('is-flipping');
    prevFace.classList.remove('active', 'inactive');
    nextFace.classList.remove('active', 'inactive');
    prevFace.classList.add('flip-front');
    nextFace.classList.add('flip-back');
    topEl.modeFlipper.classList.remove('flip-forward', 'flip-reverse', 'flip-animating');
    void topEl.modeFlipper.offsetWidth;

    const onEnd = (e) => {
      if (e && e.target !== topEl.modeFlipper) return;
      topEl.modeFlipper.removeEventListener('transitionend', onEnd);
      finishFlip(prevId, targetId);
    };
    topEl.modeFlipper.addEventListener('transitionend', onEnd);
    topEl.modeFlipper.classList.add('flip-animating', forward ? 'flip-forward' : 'flip-reverse');
    flipTimer = setTimeout(() => {
      topEl.modeFlipper.removeEventListener('transitionend', onEnd);
      finishFlip(prevId, targetId);
    }, 620);

    return true;
  }

  for (const m of normalizedModes) {
    const faceEl = document.getElementById(`mode-face-${m.id}`);
    if (faceEl) faceById.set(m.id, faceEl);
    const eng = createEditorEngine(m.driver, {
      idPrefix: m.idPrefix,
      skipChromeMount: true,
      sharedMidiHost,
      isActive: () => activeModeId === m.id,
      syncHeldMidiLeds,
      blinkMidiLed,
      switchMode,
      getModeEngine: (id) => enginesById.get(id) || null,
      onKbdPrefChange: (prefs) => {
        for (const [id, other] of enginesById) {
          if (id !== m.id) other.syncKbdPrefs(prefs);
        }
      },
    });
    enginesById.set(m.id, eng);
  }

  async function boot() {
    if (!window.name && sharedMeta.windowName) window.name = sharedMeta.windowName;

    for (let ch = 1; ch <= 16; ch++) {
      const opt = document.createElement('option');
      opt.value = String(ch);
      opt.textContent = ch === defaultChannel ? `${ch} (def)` : String(ch);
      topEl.midiChannel.appendChild(opt);
    }

    const prefs = loadSharedPrefs();
    if (prefs.channel >= 1 && prefs.channel <= 16) channel = prefs.channel;
    if (typeof prefs.setupGuideDismissed === 'boolean') {
      setupGuideDismissed = prefs.setupGuideDismissed;
    }
    topEl.midiChannel.value = String(channel);

    sharedMidiHost.bind();
    window.addEventListener('focus', () => {
      windowFocused = true;
    });
    window.addEventListener('blur', () => {
      windowFocused = false;
      releaseKbdNotes(false);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        windowFocused = false;
        releaseKbdNotes(false);
      } else if (typeof document.hasFocus !== 'function' || document.hasFocus()) {
        windowFocused = true;
      }
    });

    topEl.midiChannel.addEventListener('change', () => {
      releaseKbdNotes(false);
      channel = Number(topEl.midiChannel.value) || defaultChannel;
      topEl.midiChannel.blur();
      saveSharedPrefs({ channel });
      for (const eng of enginesById.values()) {
        eng.onSharedChannelChange(channel);
      }
      getActiveEngine()?.ctx.setActionStatus(`MIDI Channel set to ${channel}`);
    });

    if (topEl.btnOpenSetupGuide && topEl.setupGuideDialog) {
      topEl.btnOpenSetupGuide.addEventListener('click', () => openSetupGuide());
    }
    if (topEl.btnSetupClose && topEl.setupGuideDialog) {
      topEl.btnSetupClose.addEventListener('click', () => closeSetupGuide());
    }
    if (topEl.setupGuideDialog) {
      topEl.setupGuideDialog.addEventListener('cancel', (e) => {
        e.preventDefault();
        closeSetupGuide();
      });
    }
    if (topEl.btnOpenSelftest) {
      topEl.btnOpenSelftest.addEventListener('click', () => {
        getActiveEngine()?.openSelfTestDialog?.();
      });
    }

    topEl.modeSwitch?.querySelectorAll?.('.mode-switch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        btn.blur?.();
        switchMode(btn.dataset.modeId);
      });
    });

    for (const eng of enginesById.values()) {
      await eng.boot();
      eng.onSharedChannelChange(channel);
    }

    sharedMidiHost.init();
    probeLoadedBuildStamp();
  }

  return {
    boot,
    switchMode,
    getActiveModeId: () => activeModeId,
    getModeEngine: (id) => enginesById.get(id) || null,
  };
}
