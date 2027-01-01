import {
  OPCODE_SINGLE_PATCH,
  OPCODE_EDIT_BUFFER,
  MOD_SOURCES,
  MOD_DESTINATIONS,
  PARAMETERS,
  PARAM_BY_BYTE,
  getParamValue,
  setParamValue,
  formatParamValue,
  createInitPatch,
  clonePatch,
  packPatchBytes,
  encodePatchSysEx,
  decodePatchSysEx,
  encodeParamMessages,
  encodeSetBank,
  encodeRequestPatch,
  encodeRequestEditBuffer,
  encodeProgramChange,
} from './matrix1000-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';
import { fillSelectOptions } from '../common/ui-helpers.js';

const { GROUP_SIZE, RAM_GROUPS } = bankStoreMod;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const formatPatch3 = (bank, num) => String(bank * 100 + num).padStart(3, '0');
const SILENT_MATRIX_BYTES = packPatchBytes(createInitPatch('silent'));

function isMatrixSilentPatch(patch) {
  if (!patch) return false;
  const bytes = packPatchBytes(patch);
  if (bytes.length !== SILENT_MATRIX_BYTES.length) return false;
  // Bytes 0..7 are the 8-char name (unused on Matrix-1000 hardware); compare sound bytes 8..133
  for (let i = 8; i < SILENT_MATRIX_BYTES.length; i++) {
    if (bytes[i] !== SILENT_MATRIX_BYTES[i]) return false;
  }
  return true;
}

const memory = createMemoryMap({
  banks: 10,
  patchesPerBank: 100,
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  slotKind: ({ bank }) => (bank <= 1 ? 'user' : 'rom'),
  formatCode: ({ bank, patchNum }) => `#${formatPatch3(bank, patchNum)}`,
  formatNumText: ({ bank, patchNum }) => formatPatch3(bank, patchNum),
  formatArchiveNum: (_slot, i) => String(i + 1).padStart(2, '0'),
  formatPatchOption: ({ patchNum }) => String(patchNum).padStart(2, '0'),
  formatBankOption: (bm, { mode }) =>
    mode === 'store'
      ? `Bank ${bm.bank} (${bm.bank}00–${bm.bank}99)`
      : bm.isAllRom
        ? `Bank ${bm.bank} (ROM ${bm.bank}00–${bm.bank}99)`
        : `Bank ${bm.bank} (User ${bm.bank}00–${bm.bank}99)`,
  formatFetchLabel: (s) => `Patch ${s.code}`,
  nonSlotLed: { digits: '---', scratchBadge: 'SCR', badgeClass: 'scr' },
});

let pendingFetchBank = 0;
let pendingFetchEditBufAt = 0;
const modUpdaters = [];
const dom = {};

function updateModCountBadge(patch) {
  const count = patch.mods.filter((m) => m.src > 0 && m.dst > 0 && m.amt !== 0).length;
  dom.modActiveCount.textContent = `${count} active mod ${count === 1 ? 'bus' : 'buses'}`;
}

function buildModMatrixControls(ctx) {
  dom.modActiveCount = document.getElementById('mod-active-count');
  dom.modMatrixRows = document.getElementById('mod-matrix-rows');
  dom.modMatrixRows.innerHTML = '';

  for (let path = 0; path < 10; path++) {
    const row = document.createElement('div');
    row.className = 'mod-bus-row';

    const num = document.createElement('span');
    num.className = 'mod-bus-num';
    num.textContent = `M${path}`;

    const srcSel = document.createElement('select');
    srcSel.setAttribute('aria-label', `Mod Bus ${path} Source`);
    fillSelectOptions(srcSel, MOD_SOURCES.map((name, idx) => `${String(idx).padStart(2, '0')} ${name}`));

    const amtCell = document.createElement('div');
    amtCell.className = 'mod-amt-cell';
    const amtSlider = document.createElement('input');
    amtSlider.type = 'range';
    amtSlider.className = 'max-slider bipolar';
    amtSlider.min = '-63';
    amtSlider.max = '63';
    amtSlider.step = '1';
    const amtVal = document.createElement('span');
    amtVal.className = 'param-value';
    amtCell.append(amtSlider, amtVal);

    const dstSel = document.createElement('select');
    dstSel.setAttribute('aria-label', `Mod Bus ${path} Destination`);
    fillSelectOptions(dstSel, MOD_DESTINATIONS.map((name, idx) => `${String(idx).padStart(2, '0')} ${name}`));

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-mini';
    clearBtn.textContent = '×';
    clearBtn.title = `Clear Mod Bus ${path}`;

    const srcByte = 104 + path * 3;
    const amtByte = srcByte + 1;
    const dstByte = srcByte + 2;

    const syncBus = (patch) => {
      const src = ctx.getParam(srcByte, patch) ?? 0;
      const amt = ctx.getParam(amtByte, patch) ?? 0;
      const dst = ctx.getParam(dstByte, patch) ?? 0;
      srcSel.value = String(src);
      dstSel.value = String(dst);
      amtSlider.value = String(amt);
      amtSlider.style.setProperty('--pct', `${((amt + 63) / 126) * 100}%`);
      amtVal.textContent = amt > 0 ? `+${amt}` : String(amt);
      row.classList.toggle('active', src > 0 && dst > 0 && amt !== 0);
    };

    const editField = (byteIdx, val, isFinal) => {
      if (ctx.state.comparingOriginal) {
        syncBus(ctx.displayedPatch());
        return;
      }
      ctx.onParamEdit(byteIdx, val, { isFinal });
    };

    srcSel.addEventListener('change', () => { editField(srcByte, Number(srcSel.value), true); srcSel.blur(); });
    dstSel.addEventListener('change', () => { editField(dstByte, Number(dstSel.value), true); dstSel.blur(); });
    amtSlider.addEventListener('input', () => editField(amtByte, Number(amtSlider.value), false));
    amtSlider.addEventListener('change', () => editField(amtByte, Number(amtSlider.value), true));
    amtSlider.addEventListener('dblclick', () => { amtSlider.value = '0'; editField(amtByte, 0, true); });
    clearBtn.addEventListener('click', () => {
      if (ctx.state.comparingOriginal) return;
      ctx.onParamEdit(srcByte, 0, { isFinal: false, sendMidi: false });
      ctx.onParamEdit(amtByte, 0, { isFinal: false, sendMidi: false });
      ctx.onParamEdit(dstByte, 0, { isFinal: true, sendMidi: true });
    });

    row.append(num, srcSel, amtCell, dstSel, clearBtn);
    dom.modMatrixRows.appendChild(row);
    modUpdaters[path] = syncBus;
  }
}

const engine = createEditorEngine({
  meta: {
    windowName: 'omino-synth-editor-matrix1000',
    synthName: 'Matrix-1000',
    hostSynthName: 'Oberheim Matrix-1000',
    filePrefix: 'matrix1000',
    defaultGroupLabel: 'Matrix Group',
    prefsStorageKey: 'oberheim-m1000-editor-prefs-v1',
    defaultChannel: 1,
    logCompactThreshold: 16,
    nameInputId: 'hw-name-input',
    syxInvalidMessage: 'No valid 275-byte Matrix-1000 / Matrix-6 SysEx patches found',
    auditionTooltip:
      'Send directly to Matrix-1000 Edit Buffer (0DH) without modifying user slots or your working group',
    sysexCopyLabel: '275-byte SysEx hex',
    groupStoreSuccessNote: ' (ensure Memory Protect is OFF)',
  },

  chrome: {
    brandBadge: 'M1K',
    brandPrefix: 'OBERHEIM',
    brandAccent: 'MATRIX-1000',
    subtitle: '6-Voice Analog Synthesizer · Web MIDI Voice & Patch Group Editor',
    midiChannelTitle: 'MIDI Basic Channel (Matrix-1000 defaults to Channel 1 / OMNI)',
    initialLedDigits: '000',
    patchNameTitle: 'Patch name (saved in your group file; Matrix-1000 hardware does not store patch names)',
    fetchBtnTitle: "Fetch any patch (000–999) or Matrix-1000's live edit buffer into the scratch patch",
    resendBtnTitle: "Re-send the scratch patch to Matrix-1000's live edit buffer",
    storeToBtnTitle: 'Choose any writable user slot (000–199) to save or store the scratch patch',
    monitor: {
      byteCountText: '275 bytes',
      headerHtml: 'Scratch Patch SysEx Dump (Edit Buffer <code>0DH</code> &middot; Checksum <code id="sysex-checksum">--</code>)',
    },
    storeDialog: {
      title: 'Store Patch to Matrix-1000',
      subtitle: 'Writes to Matrix-1000 user slots (000–199) and updates the sidebar if inside your active 20-slot group.',
      bankLabel: 'User Bank (0–1)',
      bankOptions: [
        { value: '0', label: 'Bank 0 (000–099)' },
        { value: '1', label: 'Bank 1 (100–199)' },
      ],
      patchLabel: 'Patch (00–99)',
      hintHtml: 'Matrix-1000 hardware does not retain patch names — names are kept in your group file. Ensure <strong>Memory Protect (Ext. Funct. #6)</strong> is OFF to store to hardware.',
    },
    storeGroupDialog: {
      subtitle: 'Write all populated slots in this patch group to a Matrix-1000 slot range (000–199).',
      hintHtml: 'Overwrites the chosen 20-slot range on Matrix-1000. Ensure <strong>Memory Protect (Ext. Funct. #6)</strong> is OFF.',
    },
    fetchDialog: {
      title: 'Fetch from Matrix-1000',
      subtitle: 'Read any preset (000–999) or the live Edit Buffer into Scratch.',
      bankLabel: 'Bank (0–9)',
      patchLabel: 'Patch (00–99)',
      selectOnlyLabel: 'Select on M-1000',
      selectOnlyTitle: 'Select this Bank & Patch on Matrix-1000 without changing Scratch',
      editBufTitle: 'Request current active Edit Buffer (04H type=4)',
    },
    setupGuide: {
      title: 'Oberheim Matrix-1000 — Front-Panel Setup',
      intro: 'Check these settings on your Matrix-1000 before storing patches:',
      actions: [
        '<strong>Memory Protect = OFF</strong> — required to store patches into User Banks <code>0–1</code> (<code>#000–#199</code>).',
        '<strong>MIDI Channel</strong> — set <strong>Channel</strong> in the top bar to match your Matrix-1000 (or leave the synth in Omni mode).',
      ],
      notes: [
        '<strong>User vs. ROM Banks</strong> — Banks <code>0–1</code> (<code>#000–#199</code>) are user-writable; Banks <code>2–9</code> (<code>#200–#999</code>) are read-only ROM.',
      ],
      logHint: 'Matrix-1000 setup: Memory Protect = OFF for Bank 0–1 stores · match MIDI Channel',
    },
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'OSCILLATORS (DCO 1 & DCO 2)',
          bodyClass: 'osc-tri-layout',
          headerButton: {
            id: 'btn-one-osc-mode',
            label: '1-Osc Mode',
            title: 'Set Osc Mix full left / DCO 1 only (hw 63) for simple MAX-style single-oscillator editing',
          },
          subpanels: [
            { title: 'DCO 1', items: [{ section: 'osc', group: 'dco1' }] },
            { title: 'DCO 2 & Noise', items: [{ section: 'osc', group: 'dco2' }] },
            { title: 'Mix, Sync, Glide & Voicing', span: true, items: [{ section: 'osc', group: 'mix', layout: 'grid2' }] },
          ],
        },
        {
          role: 'lfo',
          title: 'LFOs & QUICK MOD',
          tag: 'VIBRATO & PWM',
          subpanels: [
            { title: 'LFO 1 → Pitch', items: [{ section: 'lfo', group: 'lfo1' }] },
            { title: 'LFO 2 → Pulse Width', items: [{ section: 'lfo', group: 'lfo2' }] },
          ],
        },
        {
          role: 'filter',
          title: 'FILTER & FILTER ENV (ENV 1)',
          tag: '24dB/OCT CURTIS VCF',
          bodyClass: 'filter-layout',
          subpanels: [
            { title: 'Low-Pass Filter & FM', items: [{ section: 'filter', group: 'core' }] },
            { title: 'Filter Envelope (Env 1)', envSvgId: 'env-svg-env1', items: [{ section: 'filter', group: 'env1' }] },
          ],
        },
        {
          role: 'amp',
          title: 'AMPLIFIER (VCA & ENV 2)',
          tag: 'DYNAMICS & LEVEL',
          subpanels: [
            {
              title: 'Amp Envelope (Env 2)',
              envSvgId: 'env-svg-env2',
              items: [
                { section: 'amp', group: 'env2' },
                { kind: 'divider' },
                { section: 'amp', group: 'output' },
              ],
            },
          ],
        },
      ],
      deepDive: {
        summary: 'Deep Dive — 10-Bus Mod Matrix, Env 3, Ramps, Tracking Gen & All Hardware Parameters',
        badgeId: 'mod-active-count',
        badgeInitial: '0 active mod buses',
        tabs: [
          {
            id: 'modmatrix',
            label: 'Mod Matrix (10 Buses)',
            blocks: [
              {
                kind: 'table',
                headerClass: 'mod-matrix-header',
                columns: ['Path', 'Source', 'Amount (−63 .. +63)', 'Destination', ''],
                rowsId: 'mod-matrix-rows',
                rowsClass: 'mod-matrix-rows',
              },
            ],
          },
          {
            id: 'deep-env',
            label: 'Env 3 & Env Modes',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Envelope 3 (Assignable / VCF FM)', envSvgId: 'env-svg-env3', items: [{ section: 'deep-env', group: 'env3' }] },
              { title: 'Env 1 & Env 2 Advanced (Delay, Amp, Velocity, Trigger)', items: [{ section: 'deep-env', group: 'env12' }] },
            ],
          },
          {
            id: 'deep-lfo',
            label: 'LFO Details & Ramps',
            gridClass: 'deep-grid-3',
            subpanels: [
              { title: 'LFO 1 Advanced', items: [{ section: 'deep-lfo', group: 'lfo1' }] },
              { title: 'LFO 2 Advanced', items: [{ section: 'deep-lfo', group: 'lfo2' }] },
              { title: 'Ramp 1 & Ramp 2', items: [{ section: 'deep-lfo', group: 'ramps' }] },
            ],
          },
          {
            id: 'deep-extra',
            label: 'Tracking Gen & Routing',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: '5-Point Tracking Generator', items: [{ section: 'deep-extra', group: 'track' }] },
              { title: 'Fixed Modulations, Click, Lag & Pressure', items: [{ section: 'deep-extra', group: 'routing' }] },
            ],
          },
        ],
      },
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
    setName: (patch, name) => { patch.name = name; },
    encodeSingleSyx: (patch, origin) => {
      const num = memory.isWritableOrigin(origin) ? origin.patchNum : 0;
      const bank = memory.isWritableOrigin(origin) ? origin.bank : 0;
      const bytes = encodePatchSysEx(patch, { opcode: OPCODE_SINGLE_PATCH, patchNum: num });
      const slug = bankStoreMod.sanitizeFilename(patch.name || 'patch');
      return { bytes, filename: `m1000-${formatPatch3(bank, num)}-${slug}.syx` };
    },
    encodePreviewSyx: (patch) => {
      const bytes = encodePatchSysEx(patch, { opcode: OPCODE_EDIT_BUFFER });
      return {
        bytes,
        checksumText: `${bytes[273].toString(16).toUpperCase().padStart(2, '0')}H`,
      };
    },
  },

  params: {
    list: PARAMETERS,
    getId: (p) => p.byte,
    getDomId: (p) => `param-b${p.byte}`,
    getBadgeText: (p) => (p.param !== null && p.param !== undefined ? `#${String(p.param).padStart(2, '0')}` : `M${p.modPath}`),
    formatValue: formatParamValue,
    getValue: (patch, byteIdx) => getParamValue(patch, PARAM_BY_BYTE.get(byteIdx)),
    setValue: (patch, byteIdx, rawVal) => {
      const def = PARAM_BY_BYTE.get(byteIdx);
      return def ? setParamValue(patch, def, rawVal) : null;
    },
    onAfterEdit: (ctx, byteIdx) => {
      const def = PARAM_BY_BYTE.get(byteIdx);
      if (def?.modField) {
        const active = ctx.displayedPatch();
        modUpdaters[def.modPath]?.(active);
        updateModCountBadge(active);
      }
    },
  },

  envelopes: [
    { elementId: 'env-svg-env1', max: 63, color: '#48b8f0', keys: [51, 52, 53, 54] },
    { elementId: 'env-svg-env2', max: 63, color: '#2fd67b', keys: [60, 61, 62, 63] },
    { elementId: 'env-svg-env3', max: 63, color: '#ff9f24', keys: [69, 70, 71, 72] },
  ],

  initTemplates: [
    {
      buttonId: 'btn-init-saw',
      label: 'Saw',
      title: 'MAX-style single-oscillator Sawtooth (Mix = DCO 1 only) (/saw)',
      create: () => createInitPatch('saw'),
    },
    {
      buttonId: 'btn-init-brass',
      label: 'Brass',
      title: 'Detuned 2-oscillator Oberheim Brass (/brass)',
      create: () => createInitPatch('brass'),
    },
    {
      buttonId: 'btn-init-pad',
      label: 'Pad',
      title: 'Lush dual-PWM Pad (/pad)',
      create: () => createInitPatch('pad'),
    },
    {
      id: 'silent',
      buttonId: 'btn-init-silent',
      label: 'Silent',
      title: 'Muted placeholder patch (/silent)',
      create: () => createInitPatch('silent'),
    },
  ],

  oneOscMode: {
    buttonId: 'btn-one-osc-mode',
    apply: (ctx) => {
      ctx.onParamEdit(20, 63, { isFinal: true });
      if (ctx.state.patch.params[13] === 0) ctx.onParamEdit(13, 2, { isFinal: true });
      ctx.setActionStatus('1-Osc Mode: Mix = DCO 1 only (hw 63)', 'ok');
    },
  },

  randomize: () => {
    const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const patch = createInitPatch('saw');
    patch.name = `RND ${String(randInt(100, 999))}`;
    const p = patch.params;
    p[9] = [12, 24, 24, 36][randInt(0, 3)];
    p[10] = randInt(0, 48);
    p[11] = randInt(12, 52);
    p[13] = [1, 2, 2, 3][randInt(0, 3)];
    p[14] = [12, 24, 24, 31, 36][randInt(0, 4)];
    p[15] = randInt(0, 48);
    p[16] = randInt(12, 52);
    p[18] = [1, 2, 2, 3, 6][randInt(0, 4)];
    p[19] = randInt(-10, 10);
    p[20] = Math.random() < 0.35 ? 63 : randInt(18, 46);
    p[25] = Math.random() < 0.8 ? 0 : randInt(1, 2);
    p[32] = Math.random() < 0.7 ? 0 : randInt(4, 28);
    p[26] = randInt(28, 108);
    p[27] = randInt(0, 44);
    p[30] = Math.random() < 0.55 ? 0 : randInt(4, 36);
    p[90] = randInt(-20, 56);
    p[51] = randInt(0, 24);
    p[52] = randInt(8, 44);
    p[53] = randInt(0, 48);
    p[54] = randInt(6, 36);
    p[60] = randInt(0, 18);
    p[61] = randInt(10, 44);
    p[62] = randInt(24, 63);
    p[63] = randInt(8, 36);
    p[35] = randInt(12, 46);
    p[86] = Math.random() < 0.6 ? 0 : randInt(-8, 8);
    p[88] = p[86];
    p[42] = randInt(8, 34);
    p[87] = Math.random() < 0.5 ? 0 : randInt(-30, 30);
    p[89] = -p[87];
    p[92] = randInt(0, 32);
    return {
      patch,
      originLabel: `Random · ${patch.name}`,
      statusMsg: `Generated musical random patch "${patch.name}"`,
    };
  },

  midi: {
    editThrottleMs: 35,
    paramPushDelayMs: 75,
    scratchSettleMs: 160,
    // selfTestTiming: { settleMs: 120, fetchGapMs: 80 },
    // 2026-12-29 noticed one unit passed with the above, a different
    // matrix 1000 needed these much slower timings.
    // both with 1.16 roms.
    selfTestTiming: { paramDelayMs: 120, settleMs: 180, fetchGapMs: 120, storeSettleMs: 300 },

  
    groupStoreDelayMs: 120,
    groupFetchTimeoutMs: 1500,
    groupFetchDelayMs: 30,

    encodeParamMessages: (_ctx, patchObj, param) => {
      const msg = encodeParamMessages(patchObj, param);
      if (!msg) return null;
      if (param.modField) {
        const m = patchObj.mods?.[param.modPath] || { src: 0, amt: 0, dst: 0 };
        return {
          messages: msg,
          description: `Mod M${param.modPath}: ${MOD_SOURCES[m.src]} (${m.amt}) -> ${MOD_DESTINATIONS[m.dst]}`,
        };
      }
      const val = getParamValue(patchObj, param);
      return {
        messages: msg,
        description: `Param #${param.param} ${param.shortName} = ${val}`,
      };
    },

    sendLiveScratch: (ctx, patchObj, { label = '', quiet = false } = {}) => {
      if (!ctx.state.midiOut) {
        if (!quiet) ctx.ensureMidiOut();
        return false;
      }
      const sysex = encodePatchSysEx(patchObj, { opcode: OPCODE_EDIT_BUFFER });
      const desc = label
        ? `SysEx Edit Buffer (0DH) — ${label}`
        : `SysEx Edit Buffer (0DH) "${patchObj.name || 'UNTITLED'}"`;
      if (!ctx.sendRawMidi(sysex, desc)) return false;
      ctx.clearEditThrottle();
      if (!quiet) ctx.setActionStatus(`Sent "${patchObj.name || 'patch'}" to Matrix-1000 Edit Buffer`, 'ok');
      return true;
    },

    prepareGroupStore: async (ctx, rangeInfo) => {
      ctx.state.midiOut.send(encodeSetBank(rangeInfo.bank));
      await sleep(45);
    },

    storeSlotToHardware: async (ctx, addr, hwPatch, { name, isEmpty, isScratchStore, isGroupStore }) => {
      if (addr.bank < 0 || addr.bank > 1 || addr.patchNum < 0 || addr.patchNum > 99) return false;
      const fullStr = formatPatch3(addr.bank, addr.patchNum);
      if (!isGroupStore) {
        ctx.sendRawMidi(encodeSetBank(addr.bank), `Set Bank ${addr.bank}`);
        await sleep(45);
      }
      const sysex = encodePatchSysEx(hwPatch, { opcode: OPCODE_SINGLE_PATCH, patchNum: addr.patchNum });
      if (isGroupStore) {
        ctx.state.midiOut.send(sysex);
        return true;
      }
      const ok = ctx.sendRawMidi(
        sysex,
        `Store Patch -> #${fullStr} ${isEmpty ? '(empty/Init)' : `"${name || 'UNTITLED'}"`}`
      );
      if (!ok) return false;
      await sleep(50);
      if (isScratchStore) {
        ctx.sendRawMidi(encodeProgramChange(ctx.state.channel, addr.patchNum), `Program Change -> #${fullStr}`);
      } else {
        ctx.sendScratchLive(ctx.state.patch, { label: ctx.state.origin.label, quiet: true });
      }
      return true;
    },

    afterGroupStore: (ctx) => {
      ctx.sendScratchLive(ctx.state.patch, { label: ctx.state.origin.label, quiet: true });
    },

    requestPatch: async (ctx, { bank, patchNum }, { isGroupFetch }) => {
      pendingFetchEditBufAt = 0;
      if (isGroupFetch) {
        ctx.state.midiOut.send(encodeRequestPatch(patchNum));
        return;
      }
      pendingFetchBank = bank;
      ctx.sendRawMidi(encodeSetBank(bank), `Set Bank ${bank}`);
      await sleep(40);
      ctx.sendRawMidi(encodeRequestPatch(patchNum), `Request Patch #${formatPatch3(bank, patchNum)}`);
    },

    requestEditBuffer: (ctx) => {
      pendingFetchEditBufAt = Date.now();
      ctx.sendRawMidi(encodeRequestEditBuffer(), 'Request Edit Buffer (04H type=4)');
      return 'Edit Buffer';
    },

    selectOnSynth: async (ctx, { bank, patchNum }) => {
      ctx.sendRawMidi(encodeSetBank(bank), `Set Bank ${bank}`);
      await sleep(35);
      ctx.sendRawMidi(encodeProgramChange(ctx.state.channel, patchNum), `Program Change -> #${formatPatch3(bank, patchNum)}`);
      ctx.setActionStatus(`Selected #${formatPatch3(bank, patchNum)} on Matrix-1000`, 'ok');
    },

    prepareGroupFetch: async (ctx, rangeInfo) => {
      pendingFetchEditBufAt = 0;
      pendingFetchBank = rangeInfo.bank;
      ctx.state.midiOut.send(encodeSetBank(rangeInfo.bank));
      await sleep(45);
    },

    matchGroupFetchReply: (decoded, addr) => !decoded.isEditBuffer && decoded.patchNum === addr.patchNum,

    extractFetchedSlot: (decoded, addr) => {
      const fullStr = formatPatch3(addr.bank, addr.patchNum);
      const name = isMatrixSilentPatch(decoded.patch)
        ? '/silent'
        : decoded.patch.name || `Patch ${fullStr}`;
      return { empty: false, patch: decoded.patch, name };
    },

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0 || data[0] >= 0xF8) return false;

      if (data[0] === 0xF0) {
        const decoded = decodePatchSysEx(data);
        if (decoded) {
          const cksumNote = decoded.checksumOk ? '' : ' [checksum mismatch]';
          const bank = pendingFetchBank;
          const fullStr = formatPatch3(bank, decoded.patchNum);

          // Real Matrix-1000 firmware replies to 04H type=4 (Request Edit Buffer) with
          // opcode 01H + the front-panel patch number rather than opcode 0DH.
          const isEditBuf =
            !ctx.state.bankTransferActive &&
            (decoded.isEditBuffer ||
              (pendingFetchEditBufAt > 0 && Date.now() - pendingFetchEditBufAt < 4000));
          if (!ctx.state.bankTransferActive) pendingFetchEditBufAt = 0;

          const label = isEditBuf
            ? `Edit Buffer "${decoded.patch.name}"${cksumNote}`
            : `Patch #${fullStr} "${decoded.patch.name}"${cksumNote}`;
          ctx.logMidi('rx', `Received ${label}`, data);

          if (ctx.resolveGroupFetch(decoded)) return true;

          const resolvedName = isMatrixSilentPatch(decoded.patch) ? '/silent' : decoded.patch.name;
          if (resolvedName === '/silent') decoded.patch.name = '/silent';
          const origin = isEditBuf
            ? memory.makeNonSlotOrigin('editbuf', `Edit Buffer${resolvedName ? ' · ' + resolvedName : ''}`)
            : memory.makeSlotOrigin({ bank, patchNum: decoded.patchNum }, resolvedName);

          ctx.handleFetchedPatch({
            patch: decoded.patch,
            origin,
            isLiveSlot: isEditBuf,
            checksumOk: decoded.checksumOk,
            statusMsg: `Fetched ${label} into Scratch`,
          });
          return true;
        }
        ctx.logMidi('rx', `SysEx (${data.length} bytes)`, data);
        return false;
      }

      if ((data[0] & 0xF0) === 0xC0 && data.length >= 2) {
        const p = data[1] & 0x7F;
        const ch = (data[0] & 0x0F) + 1;
        ctx.logMidi('rx', `Program Change Ch ${ch} -> ${String(p).padStart(2, '0')}`, data);
      }
      return false;
    },
  },

  selfTest: {
    knownQuirks: [
      {
        section: 'slot',
        key: 'env2Delay',
        matches: ({ wrote, read }) => wrote >= 32 && read === (wrote & 0x1f),
        expected: ({ wrote }) => wrote >= 32,
        reason: 'packed User RAM drops bit 5 (& 0x1F)',
      },
      {
        section: 'slot',
        key: /^mod\d+_dst$/,
        wrote: 32,
        read: 0,
        reason: 'packed User RAM stores 5-bit dest (0..31; 32 wraps to 0)',
      },
    ],
  },

  ui: {
    buildCustomControls: buildModMatrixControls,
    syncCustomControls: (_ctx, displayedPatch) => {
      for (let i = 0; i < modUpdaters.length; i++) {
        modUpdaters[i]?.(displayedPatch);
      }
      updateModCountBadge(displayedPatch);
    },
  },
});

engine.boot();
