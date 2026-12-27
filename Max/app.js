import {
  PARAMETERS,
  createInitPatch,
  clonePatch,
  getParamValue,
  setParamValue,
  formatParamValue,
  encodeParamMessages,
  encodeSoundDumpSysEx,
  decodeSoundDumpSysEx,
  encodeSoundDumpRequest,
  encodeEnableAllMIDI,
  encodeProgramChange,
} from './max-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';

const {
  RAM_SLOT_MIN,
  RAM_SLOT_MAX,
  SCRATCH_RAM_SLOT,
  sanitizeFilename,
} = bankStoreMod;

const memory = createMemoryMap({
  totalSlots: 100,
  slotKind: ({ id }) => (id < RAM_SLOT_MIN ? 'rom' : id === SCRATCH_RAM_SLOT ? 'scratch' : 'user'),
  formatCode: ({ id }) => `#${String(id).padStart(2, '0')}`,
  formatNumText: ({ id }) => String(id).padStart(2, '0'),
  formatArchiveNum: ({ numText }) => numText,
  formatPatchOption: (s, { mode }) =>
    mode === 'store'
      ? s.code
      : s.kind === 'rom'
        ? `${s.numText} — ROM`
        : s.kind === 'scratch'
          ? `${s.numText} — User (Live Scratch)`
          : `${s.numText} — User`,
  formatFetchLabel: (s) => `Preset ${s.code}`,
  rangeInfo: { shortLabel: '80–98', label: '80–98' },
  nonSlotLed: { digits: '--', scratchBadge: 'SCR', badgeClass: 'scr' },
});

const enabledMidiOutIds = new Set();
const dom = {};

function ensureMaxMidiEnabled(ctx) {
  if (!ctx.state.midiOut) return;
  if (enabledMidiOutIds.has(ctx.state.midiOut.id)) return;
  if (ctx.sendRawMidi(encodeEnableAllMIDI(), 'Enable All MIDI Send/Receives (auto)')) {
    enabledMidiOutIds.add(ctx.state.midiOut.id);
  }
}

const engine = createEditorEngine({
  meta: {
    windowName: 'webmidi-editor-max',
    synthName: 'MAX',
    hostSynthName: 'Sequential Circuits MAX',
    filePrefix: 'max',
    defaultGroupLabel: 'MAX Group',
    prefsStorageKey: 'sci-max-midi-editor-v1',
    defaultChannel: 3,
    logCompactThreshold: 40,
    supportsRanges: false,
    supportsStoreToRange: false,
    syxInvalidMessage: 'No valid MAX/Six-Trak SysEx patches found in file',
    auditionTooltip: 'Send directly to MAX scratch slot (#99) without altering your working group',
    sysexCopyLabel: '37-byte SysEx hex',
  },

  chrome: {
    brandBadge: 'SCI',
    brandPrefix: 'SEQUENTIAL CIRCUITS',
    brandAccent: 'MAX',
    subtitle: '6-Voice Analog Synthesizer · MIDI SysEx & CC Editor',
    midiInTitle: 'Connect to MAX MIDI OUT (for Fetch / Dump Receive)',
    midiOutTitle: 'Connect to MAX MIDI IN',
    midiChannelTitle: 'MIDI Basic Channel (MAX defaults to Channel 3 on power-up)',
    initialLedDigits: '80',
    originTitle: 'Where the current scratch patch was loaded from (uses synth slot #99 for live editing; user slots only change when you Store)',
    patchNameTitle: 'Patch name (saved in your group file; MAX hardware does not store patch names)',
    fetchBtnTitle: 'Fetch any preset (00–99) from MAX into the scratch patch, or select a hardware ROM sound',
    resendBtnTitle: 'Re-send the scratch patch to MAX (uses scratch slot #99)',
    storeToBtnTitle: 'Choose a writable user slot (80–98; #99 is used for the scratch patch)',
    extraUtilityButtons: [
      { id: 'btn-enable-midi', label: 'Enable MIDI (7E)', title: 'Tell MAX to enable live MIDI send/receive' },
    ],
    importSyxTitle: 'Import a single or multi-patch MAX .syx file into the scratch patch',
    sidebarAriaLabel: 'Patch Group Manager (Slots 80–98)',
    eyebrow: 'PATCH GROUP (80–98)',
    filenamePlaceholder: 'max-80-98.json',
    storeBankTitle: 'Store populated user slots (80–98) to MAX',
    fetchBankTitle: 'Fetch user slots 80–98 from MAX',
    exportBankSyxTitle: 'Export all 19 slots (80–98) as a .syx file',
    reservedNote: {
      text: 'Slot #99 used for scratch patch · MAX RAM clears on power-off — Save your group to disk.',
      title: 'Slot #99 is used for the scratch patch. MAX RAM (80–99) clears on power-off.',
    },
    monitor: {
      byteCountText: '37 bytes',
      headerHtml: 'Scratch Patch SysEx Dump (MAX ID <code>08H</code> &middot; Slot <code id="sysex-slot-label">99</code>)',
    },
    storeDialog: {
      picker: '1d',
      title: 'Store Patch to MAX',
      subtitle: 'Saves to your sidebar group and optionally stores to MAX user slots (80–98).',
      slotLabel: 'Destination Slot (80–98)',
      hintHtml: 'Slot #99 is used for the scratch patch. Note: MAX RAM (80–99) is volatile and clears on power-off — Save your group file to reload later.',
    },
    fetchDialog: {
      picker: '1d',
      title: 'Fetch Preset from MAX',
      subtitle: 'Read any ROM (00–79) or User (80–99) sound from MAX MIDI OUT into Scratch.',
      slotLabel: 'Preset on MAX (00–99)',
      selectOnlyLabel: 'Select on MAX',
      selectOnlyTitle: 'Send MIDI Program Change to audition this preset on MAX without changing Scratch',
    },
    archiveBrowserSubtitle: 'Audition old patches in MAX scratch slot (#99) or pull favorites into your active patch group.',
    setupGuide: {
      title: 'Sequential Circuits MAX — MIDI Setup',
      intro: 'Quick checks for editing and storing patches on your MAX (or Six-Trak):',
      actions: [
        '<strong>MIDI Channel</strong> — set <strong>Channel</strong> in the top bar to match the voice channel on your MAX (default <code>3</code>).',
      ],
      notes: [
        '<strong>SysEx Auto-Enable</strong> — the editor automatically transmits <code>7EH</code> on connect to unlock SysEx.',
        '<strong>Volatile User RAM (#80–#98)</strong> — MAX user RAM clears on power-off, so save your Patch Group to disk (<code>.json</code>) before powering down.',
        '<strong>Borrowed Scratch Slot (#99)</strong> — live auditioning, Resend, and Compare write temporarily to slot <code>#99</code>.',
      ],
      logHint: 'MAX setup: match MIDI Channel · 7EH auto-sent · #80–#98 volatile RAM · #99 Scratch',
    },
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'OSCILLATOR',
          tag: 'PARAMS #02–#16',
          bodyClass: 'osc-layout',
          subpanels: [
            {
              title: 'Pitch & Waveforms',
              items: [
                { section: 'oscillator', group: 'pitch' },
                { section: 'oscillator', group: 'waves-toggles', layout: 'switches' },
                { section: 'oscillator', group: 'waves-sliders' },
                { section: 'oscillator', group: 'mod', layout: 'switches' },
              ],
            },
            {
              title: 'Oscillator Envelope',
              envSvgId: 'env-svg-osc',
              items: [{ section: 'oscillator', group: 'env' }],
            },
          ],
        },
        {
          role: 'lfo',
          title: 'LFO',
          tag: 'PARAMS #17–#19',
          subpanels: [
            {
              title: 'Low-Frequency Oscillator',
              items: [
                { section: 'lfo', group: 'main' },
                {
                  kind: 'note',
                  html: 'LFO routes via <strong>Osc Freq LFO</strong> (#05), <strong>PW LFO</strong> (#16), and <strong>Filter LFO</strong> (#29). External Mod Wheel adds to Prog Amount.',
                },
              ],
            },
          ],
        },
        {
          role: 'filter',
          title: 'FILTER & MIXER',
          tag: 'PARAMS #20–#31',
          bodyClass: 'filter-layout',
          subpanels: [
            {
              title: 'Mixer & 24dB/Oct Low-Pass',
              items: [
                { section: 'filter', group: 'core' },
                { section: 'filter', group: 'mod', className: 'param-list compact-gap' },
              ],
            },
            {
              title: 'Filter Envelope',
              envSvgId: 'env-svg-filter',
              items: [{ section: 'filter', group: 'env' }],
            },
          ],
        },
        {
          role: 'amp',
          title: 'AMPLIFIER',
          tag: 'PARAMS #32–#36',
          subpanels: [
            {
              title: 'VCA Envelope & Output',
              envSvgId: 'env-svg-amp',
              items: [
                { section: 'amplifier', group: 'env' },
                { kind: 'divider' },
                { section: 'amplifier', group: 'output' },
              ],
            },
          ],
        },
      ],
    },
  },

  bankStore: {
    module: bankStoreMod,
  },

  memory,

  patch: {
    hasHardwareName: false,
    createDefault: () => createInitPatch('saw'),
    clone: clonePatch,
    setName: (patch, name) => {
      if (patch) patch.name = String(name ?? '').slice(0, 40);
    },
    encodeSingleSyx: (patch, origin, patchName) => {
      const slotNum = memory.isWritableOrigin(origin) ? origin.id : RAM_SLOT_MIN;
      const bytes = encodeSoundDumpSysEx(slotNum, patch);
      const suffix = patchName ? `-${sanitizeFilename(patchName)}` : '';
      return {
        bytes,
        filename: `sci-max-patch-${String(slotNum).padStart(2, '0')}${suffix}.syx`,
      };
    },
    encodePreviewSyx: (patch, origin) => {
      const targetSlot = memory.isWritableOrigin(origin) ? origin.id : SCRATCH_RAM_SLOT;
      return {
        bytes: encodeSoundDumpSysEx(targetSlot, patch),
        slotLabel: String(targetSlot),
      };
    },
    onSingleSyxImported: (decoded, fileName) => {
      const baseName = fileName.replace(/\.syx$/i, '').slice(0, 40);
      const patch = clonePatch(decoded.patch);
      patch.name = baseName;
      return {
        patch,
        origin: memory.makeNonSlotOrigin('file', fileName.slice(0, 28)),
        statusMsg: `Imported ${fileName} into Scratch`,
      };
    },
  },

  params: {
    list: PARAMETERS,
    getId: (p) => p.id,
    getContainer: (p) => {
      if (p.section === 'oscillator' && p.group === 'waves') {
        const sub = p.type === 'toggle' ? 'waves-toggles' : 'waves-sliders';
        return document.querySelector(`[data-section="oscillator"][data-group="${sub}"]`);
      }
      return document.querySelector(`[data-section="${p.section}"][data-group="${p.group}"]`);
    },
    getBadgeText: (p) => `#${String(p.id).padStart(2, '0')}`,
    formatValue: formatParamValue,
    getValue: getParamValue,
    setValue: setParamValue,
  },

  envelopes: [
    { elementId: 'env-svg-osc', max: 15, color: '#f05a3e', keys: [8, 9, 10, 11], invertKey: 7 },
    { elementId: 'env-svg-filter', max: 15, color: '#48b8f0', keys: [25, 26, 27, 28], invertKey: 24 },
    { elementId: 'env-svg-amp', max: 15, color: '#2fd67b', keys: [32, 33, 34, 35] },
  ],

  initTemplates: [
    {
      buttonId: 'btn-init-saw',
      label: 'Init Saw',
      title: 'Load Basic Sound #1 (Unfiltered Sawtooth) into the scratch patch',
      create: () => createInitPatch('saw'),
      statusMsg: 'Loaded Basic Sound #1 (Sawtooth) into Scratch',
    },
    {
      buttonId: 'btn-init-pulse',
      label: 'Init Pulse',
      title: 'Load Basic Sound #2 (50% Pulse / Square) into the scratch patch',
      create: () => createInitPatch('pulse'),
      statusMsg: 'Loaded Basic Sound #2 (50% Pulse) into Scratch',
    },
  ],

  randomize: () => {
    const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const p = createInitPatch('saw');
    p.name = 'Random Patch';
    for (const param of PARAMETERS) {
      setParamValue(p, param, randInt(param.min, param.max));
    }
    setParamValue(p, 2, [12, 24, 24, 36][randInt(0, 3)]);
    setParamValue(p, 3, Math.random() < 0.7 ? 0 : randInt(0, 6));
    if (!getParamValue(p, 12) && !getParamValue(p, 13) && !getParamValue(p, 14)) {
      setParamValue(p, 12, 1);
    }
    setParamValue(p, 15, randInt(8, 55));
    setParamValue(p, 20, Math.random() < 0.8 ? randInt(0, 8) : randInt(0, 24));
    setParamValue(p, 21, randInt(32, 120));
    setParamValue(p, 22, randInt(0, 48));
    setParamValue(p, 32, randInt(0, 7));
    setParamValue(p, 34, randInt(4, 15));
    setParamValue(p, 35, randInt(0, 8));
    setParamValue(p, 36, randInt(11, 15));
    return {
      patch: p,
      originLabel: 'Random Patch',
      statusMsg: 'Generated random patch in Scratch',
    };
  },

  midi: {
    editThrottleMs: 15,
    groupStoreDelayMs: 45,
    groupFetchTimeoutMs: 1200,
    groupFetchDelayMs: 20,

    encodeParamMessages: (ctx, patchObj, param) => {
      ensureMaxMidiEnabled(ctx);
      const msg = encodeParamMessages(patchObj, param, { channel: ctx.state.channel });
      if (!msg) return null;
      const val = getParamValue(patchObj, param);
      return {
        messages: msg,
        description: `CC #${param.id} ${param.shortName} = ${formatParamValue(param, val)}`,
      };
    },

    sendLiveScratch: (ctx, patchObj, { label = 'Scratch' } = {}) => {
      if (!ctx.state.midiOut) return false;
      ensureMaxMidiEnabled(ctx);
      const sysex = encodeSoundDumpSysEx(SCRATCH_RAM_SLOT, patchObj);
      if (!ctx.sendRawMidi(sysex, `Live Scratch Dump -> #${SCRATCH_RAM_SLOT} (${label})`)) {
        return false;
      }
      setTimeout(() => {
        if (!ctx.state.midiOut) return;
        ctx.sendRawMidi(
          encodeProgramChange(ctx.state.channel, SCRATCH_RAM_SLOT),
          `Program Change -> #${SCRATCH_RAM_SLOT} (activate Scratch)`
        );
      }, 55);
      ctx.clearEditThrottle();
      return true;
    },

    storeSlotToHardware: (ctx, addr, hwPatch, { name, isEmpty, isScratchStore, isGroupStore }) => {
      if (addr.id < RAM_SLOT_MIN || addr.id > RAM_SLOT_MAX) return false;
      const sysex = encodeSoundDumpSysEx(addr.id, hwPatch);
      if (isGroupStore) {
        ctx.state.midiOut.send(sysex);
        return true;
      }
      const ok = ctx.sendRawMidi(
        sysex,
        `Store Patch -> #${addr.id} ${isEmpty ? '(empty/Init)' : `"${name || 'Untitled'}"`}`
      );
      if (!ok) return false;
      if (isScratchStore) {
        setTimeout(() => {
          if (!ctx.state.midiOut) return;
          ctx.sendRawMidi(
            encodeProgramChange(ctx.state.channel, addr.id),
            `Program Change -> #${addr.id}`
          );
        }, 55);
      }
      return true;
    },

    afterGroupStore: (ctx) => {
      ctx.sendScratchLive(ctx.state.patch, { label: ctx.state.origin.label, quiet: true });
    },

    requestPatch: (ctx, { id: slot }, { isGroupFetch }) => {
      const msg = encodeSoundDumpRequest(slot);
      if (isGroupFetch) {
        ctx.state.midiOut.send(msg);
        return;
      }
      ctx.sendRawMidi(msg, `SysEx Dump Request -> Preset #${String(slot).padStart(2, '0')}`);
    },

    selectOnSynth: (ctx, { id: preset }) => {
      ensureMaxMidiEnabled(ctx);
      const pStr = String(preset).padStart(2, '0');
      ctx.sendRawMidi(
        encodeProgramChange(ctx.state.channel, preset),
        `Program Change -> #${pStr}`
      );
      ctx.setActionStatus(`Selected Preset #${pStr} on MAX`, 'ok');
    },

    matchGroupFetchReply: (decoded, addr) => decoded.preset === addr.id,

    extractFetchedSlot: (decoded, addr) => ({
      empty: false,
      patch: decoded.patch,
      name: `MAX #${addr.id}`,
    }),

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0 || data[0] >= 0xF8) return false;

      if (data[0] === 0xF0) {
        const decoded = decodeSoundDumpSysEx(data);
        if (decoded) {
          const srcLabel = decoded.deviceId === 0x05 ? 'Six-Trak' : 'MAX';
          const pStr = String(decoded.preset).padStart(2, '0');
          ctx.logMidi('rx', `Received ${srcLabel} Sound Dump #${pStr} (${data.length} bytes)`, data);

          if (ctx.resolveGroupFetch(decoded)) return true;

          const fallbackName = `${srcLabel} #${pStr}`;
          const origin =
            decoded.preset === SCRATCH_RAM_SLOT
              ? memory.makeNonSlotOrigin('scratch', `${srcLabel} Scratch #99`)
              : memory.makeSlotOrigin(decoded.preset, fallbackName);

          ctx.handleFetchedPatch({
            patch: decoded.patch,
            patchName: fallbackName,
            origin,
            isLiveSlot: decoded.preset === SCRATCH_RAM_SLOT,
            statusMsg: `Fetched Preset #${pStr} from ${srcLabel} into Scratch`,
          });
          return true;
        }
        ctx.logMidi('rx', `SysEx (${data.length} bytes)`, data);
        return false;
      }

      if ((data[0] & 0xF0) === 0xC0 && data.length >= 2) {
        const p = data[1] & 0x7F;
        const ch = (data[0] & 0x0F) + 1;
        ctx.logMidi('rx', `Program Change Ch ${ch} -> #${String(p).padStart(2, '0')}`, data);
      }
      return false;
    },
  },

  ui: {
    bindCustomEvents: (ctx) => {
      dom.btnEnableMidi = document.getElementById('btn-enable-midi');
      dom.btnEnableMidi.addEventListener('click', () => {
        if (!ctx.ensureMidiOut()) return;
        if (ctx.sendRawMidi(encodeEnableAllMIDI(), 'Enable All MIDI Send/Receives (F0 01 7E F7)')) {
          enabledMidiOutIds.add(ctx.state.midiOut.id);
          ctx.setActionStatus('Sent Enable All MIDI (7E) to MAX', 'ok');
        }
      });
    },
  },
});

engine.boot();
