/**
 * Shared MIDI Activity, External Keyboard-Thru, LEDs & Held-Note Status
 *
 * Used by both single-mode createEditorEngine() and multi-mode createMultiModeEditorImpl()
 * so external MIDI keyboard forwarding, focus-blur note release, MIDI activity LEDs,
 * global Keyboard port persistence, and the held-note / toast status slot have a single
 * source of truth.
 */

import { midiNoteName } from './kbd-play.js';

const GLOBAL_KBD_PORT_STORAGE_KEY = 'omino-synth-editors-kbd-in-v1';
const KBD_PERF_CCS = new Set([1, 2, 4, 7, 10, 11, 64, 66, 67, 120, 121, 123]);

export function loadGlobalKbdPortName() {
  try {
    return localStorage.getItem(GLOBAL_KBD_PORT_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function saveGlobalKbdPortName(name) {
  try {
    localStorage.setItem(GLOBAL_KBD_PORT_STORAGE_KEY, name || '');
  } catch {
    // Ignore storage errors
  }
}

/**
 * Per-pane toast / held-note status bar controller (1 -> 4).
 * Tracks press-order Qwerty Play (amber) and external MIDI Keyboard (cyan) held notes,
 * clearing cleanly on final release without clobbering unrelated status messages.
 */
export function createHeldNoteStatus(actionStatusEl) {
  let showingHeldNotes = false;
  const heldNoteStack = [];

  function setActionStatus(text, tone = '') {
    showingHeldNotes = false;
    actionStatusEl.innerHTML = '';
    actionStatusEl.textContent = text;
    actionStatusEl.className = `toast-slot ${tone}`.trim();
  }

  function renderHeldNotesStatus() {
    if (!actionStatusEl) return;
    if (heldNoteStack.length === 0) {
      if (!showingHeldNotes) return;
      showingHeldNotes = false;
      actionStatusEl.innerHTML = '';
      actionStatusEl.textContent = '';
      actionStatusEl.className = 'toast-slot';
      return;
    }
    showingHeldNotes = true;
    actionStatusEl.className = 'toast-slot';
    actionStatusEl.innerHTML = '';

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
    actionStatusEl.appendChild(glyphSpan);

    for (const entry of heldNoteStack) {
      const sp = document.createElement('span');
      sp.className = entry.source === 'midi' ? 'status-note-midi' : 'status-note-qwerty';
      sp.textContent = ` ${midiNoteName(entry.note)}`;
      actionStatusEl.appendChild(sp);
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

  return {
    setActionStatus,
    syncQwertyHeldNotes,
    updateMidiHeldNoteDisplay,
    clearMidiHeldNoteDisplay,
  };
}

/**
 * Shared MIDI LEDs, external keyboard-thru forwarding & window-focus guard (7 -> 7).
 */
export function createMidiKbdBridge({
  leds,
  getMidiOut,
  getChannel,
  isBusy,
  hasQwertyNotes,
  onExternalNote,
  onClearExternalNotes,
}) {
  const kbdHeldNotes = new Map();
  let kbdSustainChannel = null;
  let windowFocused =
    !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
  const midiLedTimers = { kbd: null, in: null, out: null };

  function isWindowFocused() {
    if (!windowFocused || document.hidden) return false;
    if (typeof document.hasFocus === 'function') return document.hasFocus();
    return true;
  }

  function syncHeldMidiLeds() {
    const extHeld = kbdHeldNotes.size > 0 || kbdSustainChannel !== null;
    const anyOutHeld = extHeld || Boolean(hasQwertyNotes?.());
    leds.kbd?.classList.toggle('held', extHeld);
    leds.out?.classList.toggle('held', anyOutHeld);
  }

  function blinkMidiLed(which, style = 'active') {
    const led =
      which === 'kbd' ? leds.kbd :
      which === 'in' ? leds.in :
      which === 'out' ? leds.out : null;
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

  function clearHeldState() {
    kbdHeldNotes.clear();
    kbdSustainChannel = null;
    onClearExternalNotes?.();
    syncHeldMidiLeds();
  }

  function releaseKbdNotes(sendPanicCC = false) {
    const midiOut = getMidiOut();
    const channel = getChannel();
    let sentAny = false;
    if (midiOut && kbdHeldNotes.size > 0) {
      for (const [note, ch] of kbdHeldNotes) {
        try {
          midiOut.send([0x80 | ((ch - 1) & 0x0F), note & 0x7F, 0]);
          onExternalNote?.(note, 0);
          sentAny = true;
        } catch {
          // Ignore send failure during port switch
        }
      }
    }
    kbdHeldNotes.clear();
    onClearExternalNotes?.();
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
    if (status >= 0xF0) return; // Drop SysEx, System Common, and Realtime (clock/active sensing)
    if (!isWindowFocused()) return;

    blinkMidiLed('kbd');

    const busy = Boolean(isBusy?.());
    const channel = getChannel();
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
          onClearExternalNotes?.();
          outBytes = [outStatus, cc, val];
        } else if (!busy) {
          if (cc === 64) {
            kbdSustainChannel = val >= 64 ? channel : null;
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
    if (noteEvent) {
      onExternalNote?.(noteEvent[0], noteEvent[1]);
    }
    const midiOut = getMidiOut();
    if (!outBytes || !midiOut) return;
    try {
      midiOut.send(outBytes);
      blinkMidiLed('out');
    } catch {
      // Ignore transient MIDI send failure during hot-unplug
    }
  }

  function bindFocusListeners() {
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
  }

  return {
    bindFocusListeners,
    isWindowFocused,
    syncHeldMidiLeds,
    blinkMidiLed,
    releaseKbdNotes,
    handleKbdMidiMessage,
    clearHeldState,
  };
}
