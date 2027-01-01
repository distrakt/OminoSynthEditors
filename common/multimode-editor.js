/**
 * Multi-Mode Rack Editor Shell (N >= 2 sibling editor panes under one shared Top Bar & MIDI Host).
 * Single-mode editors use createEditorEngine(driver) directly (the N = 1 case).
 *
 * Receives createEditorEngine as a parameter from editor-engine.js so the module
 * dependency graph stays strictly acyclic.
 */

import { createWebMidiHost } from './webmidi-host.js';
import { mountMultiModeChrome } from './editor-chrome.js';
import {
  loadGlobalKbdPortName,
  saveGlobalKbdPortName,
  createMidiKbdBridge,
} from './midi-activity.js';

function optById(id) {
  try {
    return document.getElementById(id);
  } catch {
    return null;
  }
}

export function createMultiModeEditorImpl({
  shared,
  modes,
  initialModeId = null,
  createEditorEngine,
  probeLoadedBuildStamp,
}) {
  const initialIndex = Math.max(
    0,
    initialModeId ? modes.findIndex((m) => m.id === initialModeId) : 0
  );
  const normalizedModes = modes.map((m, i) => ({
    ...m,
    idPrefix: m.idPrefix !== undefined ? m.idPrefix : i === 0 ? '' : m.id,
  }));

  mountMultiModeChrome({ shared, modes: normalizedModes, activeModeIndex: initialIndex });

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

  function anyTransferActive() {
    for (const eng of enginesById.values()) {
      if (eng.state.bankTransferActive || eng.state.selftestActive) return true;
    }
    return false;
  }

  const kbdBridge = createMidiKbdBridge({
    leds: { kbd: topEl.ledMidiKbd, in: topEl.ledMidiIn, out: topEl.ledMidiOut },
    getMidiOut: () => midiOut,
    getChannel: () => channel,
    isBusy: anyTransferActive,
    hasQwertyNotes: () => {
      for (const eng of enginesById.values()) {
        if (eng.hasActiveKbdNotes()) return true;
      }
      return false;
    },
    onExternalNote: (note, vel) => getActiveEngine()?.onExternalNotePlayed(note, vel),
    onClearExternalNotes: () => {
      for (const eng of enginesById.values()) eng.clearExternalNotes?.();
    },
  });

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
        kbdBridge.blinkMidiLed('in', handled === false ? 'ignored' : 'active');
      }
    },
    onKbdMessage: kbdBridge.handleKbdMidiMessage,
    onConnectionChange: (info) => {
      if (info.kbdChanged) kbdBridge.releaseKbdNotes(false);
      midiIn = info.midiIn;
      midiOut = info.midiOut;
      if (info.outChanged) {
        kbdBridge.clearHeldState();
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
    kbdBridge.releaseKbdNotes(false);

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
      syncHeldMidiLeds: kbdBridge.syncHeldMidiLeds,
      blinkMidiLed: kbdBridge.blinkMidiLed,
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
    kbdBridge.bindFocusListeners();

    topEl.midiChannel.addEventListener('change', () => {
      kbdBridge.releaseKbdNotes(false);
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
