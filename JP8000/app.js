import {
  DEFAULT_DEVICE_ID,
  NUM_USER_PATCHES,
  PATCH_DATA_LEN,
  PACKET1_LEN,
  PACKET2_LEN,
  OSC1_CTRL_LABELS,
  MOD_ASSIGN_TARGETS,
  PARAMETERS,
  PARAM_BY_KEY,
  PARAM_BY_BYTE,
  PARAM_BY_CC,
  formatSlotCode,
  formatParamValue,
  modAssignParamKey,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  writeNameToBytes,
  getParamValue,
  setParamValue,
  getRibbonTargetByteIndex,
  getVelocityTargetByteIndex,
  countActiveModAssigns,
  updateActiveIndicators,
  encodeRequestPatch,
  encodeRequestEditBuffer,
  encodeParamMessages,
  encodePatchSysExPackets,
  encodePatchSysEx,
  decodeDt1Frame,
  classifyPatchAddress,
  encodeBankAndProgramChange,
} from './jp8000-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';

const { GROUP_SIZE, RAM_GROUPS, sanitizeFilename } = bankStoreMod;

const COMPANION_DISPLAY = {
  osc2range: 'osc2fine',
  panmode: 'amplfo1',
};

const dom = {};
const velAssignUi = [];
const ribAssignUi = [];

let detectedDeviceId = DEFAULT_DEVICE_ID; // 0x10..0x1F (Dev ID 17..32)
let activePart = 'upper';                 // 'upper' (01 00 40 00) | 'lower' (01 00 42 00)
let pendingLivePkt2Timer = null;
const pendingRxPackets = new Map();       // 2-packet RQ1 reply reassembly

function getActiveDeviceId() {
  return detectedDeviceId;
}

function bindCustomDom() {
  dom.pillsVoice = document.getElementById('pills-voice');
  dom.deepSummaryBadge = document.getElementById('deep-summary-badge');
  dom.tabBtnVel = document.getElementById('tab-btn-vel');
  dom.tabBtnRib = document.getElementById('tab-btn-rib');
  dom.velGrid = document.getElementById('vel-assign-grid');
  dom.ribGrid = document.getElementById('rib-assign-grid');
  dom.btnPartToggle = document.getElementById('btn-part-toggle');
  dom.btnResetVel = document.getElementById('btn-reset-vel');
  dom.btnResetRib = document.getElementById('btn-reset-rib');
}

const memory = createMemoryMap({
  totalSlots: NUM_USER_PATCHES,
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  formatCode: ({ id }) => formatSlotCode(id),
  formatPatchOption: ({ id, code }) => `U:${code} (Bank ${id < 64 ? 'A' : 'B'})`,
  formatNonSlotLed: (o) => ({
    digits: activePart === 'lower' ? 'LOW' : 'UPR',
    badge: o?.kind === 'editbuf' ? 'BUF' : 'SCR',
    badgeClass: 'rom',
  }),
});

// ==================== DYNAMIC OSC 1 CONTROL 1 & 2 LABELS ====================
function syncOsc1DynamicLabels(ctx, active) {
  const wave = getParamValue(active, PARAM_BY_KEY.get('osc1wave'));
  const [lbl1, lbl2] = OSC1_CTRL_LABELS[wave] || ['Control 1', 'Control 2'];
  ctx.paramControls.setLabel('osc1ctrl1', lbl1);
  ctx.paramControls.setLabel('osc1ctrl2', lbl2);
}

function cancelPendingLivePkt2() {
  if (pendingLivePkt2Timer) {
    clearTimeout(pendingLivePkt2Timer);
    pendingLivePkt2Timer = null;
  }
}

// ==================== HERO STATUS PILLS & DEEP SUMMARY ====================
function refreshHeroPillsAndSummary(ctx, active = ctx.displayedPatch()) {
  const velOn = getParamValue(active, PARAM_BY_KEY.get('velsw')) === 1;
  const velCount = countActiveModAssigns(active, 'velocity');
  const ribBend = getParamValue(active, PARAM_BY_KEY.get('ribbendsw')) === 1;
  const ribCount = countActiveModAssigns(active, 'ribbon');

  const pills = [];
  if (velOn || velCount > 0) {
    pills.push({
      label: velOn ? `VEL (${velCount})` : `VEL OFF (${velCount})`,
      tab: 'tab-dd-vel',
      tone: velOn ? '' : 'cyan',
      title: 'Velocity Assign modulation depths in Deep Dive',
    });
  }
  if (ribCount > 0 || ribBend) {
    pills.push({
      label: ribCount > 0 ? `RIBBON (${ribCount})` : 'RIB→BEND',
      tab: 'tab-dd-rib',
      title: 'Ribbon Assign modulation depths in Deep Dive',
    });
  }
  ctx.renderStatusPills(dom.pillsVoice, pills);

  if (dom.tabBtnVel) {
    dom.tabBtnVel.textContent = velCount > 0 ? `Velocity Assign (${velCount})` : 'Velocity Assign (40 Targets)';
  }
  if (dom.tabBtnRib) {
    dom.tabBtnRib.textContent = ribCount > 0 ? `Ribbon Assign (${ribCount})` : 'Ribbon Assign (40 Targets)';
  }
  if (dom.deepSummaryBadge) {
    const bits = [];
    if (velOn || velCount > 0) bits.push(`Velocity${velOn ? ' On' : ''} (${velCount})`);
    if (ribCount > 0 || ribBend) bits.push(`Ribbon (${ribCount}${ribBend ? '+Bend' : ''})`);
    dom.deepSummaryBadge.textContent = bits.length > 0 ? bits.join(' · ') : 'All Velocity & Ribbon assigns neutral';
  }
}

// ==================== DEEP DIVE: 40-TARGET VELOCITY & RIBBON GRIDS ====================
function buildModAssignGrid(ctx, kind, container, storeArr) {
  if (!container) return;
  container.innerHTML = '';
  storeArr.length = 0;

  for (let i = 0; i < MOD_ASSIGN_TARGETS.length; i++) {
    const t = MOD_ASSIGN_TARGETS[i];
    const byteIdx = kind === 'ribbon' ? getRibbonTargetByteIndex(i) : getVelocityTargetByteIndex(i);
    const row = document.createElement('div');
    row.className = 'param-slider-row';

    const labelRow = document.createElement('div');
    labelRow.className = 'param-label-row';
    const nameEl = document.createElement('label');
    nameEl.className = 'param-name';
    const inputId = `param-${kind}-${t.key}`;
    nameEl.htmlFor = inputId;
    const badge = document.createElement('span');
    badge.className = 'param-num';
    badge.textContent = `${byteIdx.toString(16).toUpperCase().padStart(2, '0')}H`;
    const labelSpan = document.createElement('span');
    labelSpan.textContent = t.name;
    nameEl.append(badge, labelSpan);

    const valSpan = document.createElement('span');
    valSpan.className = 'param-value';
    labelRow.append(nameEl, valSpan);

    const input = document.createElement('input');
    input.type = 'range';
    input.className = 'max-slider bipolar';
    input.id = inputId;
    input.min = String(-t.maxAbs);
    input.max = String(t.maxAbs);
    input.step = '1';

    const paramKey = modAssignParamKey(kind, i);
    const onEdit = (isFinal) => {
      if (ctx.state.comparingOriginal) {
        syncModAssignRow(ctx.displayedPatch(), kind, i, storeArr[i]);
        return;
      }
      ctx.onParamEdit(paramKey, Number(input.value), { isFinal });
    };
    input.addEventListener('input', () => onEdit(false));
    input.addEventListener('change', () => onEdit(true));
    input.addEventListener('dblclick', () => {
      if (ctx.state.comparingOriginal) return;
      input.value = '0';
      onEdit(true);
    });

    row.append(labelRow, input);
    container.appendChild(row);
    storeArr.push({ input, valSpan, maxAbs: t.maxAbs, paramKey });
  }
}

function syncModAssignRow(active, kind, idx, ui) {
  if (!ui) return;
  const v = getParamValue(active, ui.paramKey);
  ui.input.value = String(v);
  ui.input.style.setProperty('--pct', `${((v + ui.maxAbs) / (ui.maxAbs * 2)) * 100}%`);
  ui.valSpan.textContent = v > 0 ? `+${v}` : String(v);
}

function syncModAssignGrid(active, kind, storeArr) {
  for (let i = 0; i < storeArr.length; i++) {
    syncModAssignRow(active, kind, i, storeArr[i]);
  }
}

function resetModAssignKind(ctx, kind) {
  if (ctx.state.comparingOriginal) return;
  for (let i = 0; i < MOD_ASSIGN_TARGETS.length; i++) {
    setParamValue(ctx.state.patch, modAssignParamKey(kind, i), 0);
  }
  syncModAssignGrid(ctx.state.patch, kind, kind === 'ribbon' ? ribAssignUi : velAssignUi);
  refreshHeroPillsAndSummary(ctx);
  ctx.markScratchChanged();
  ctx.sendLiveScratch(ctx.state.patch, { label: `Reset ${kind} assigns`, quiet: true });
  ctx.setActionStatus(`Reset all 40 ${kind === 'ribbon' ? 'Ribbon' : 'Velocity'} Assign targets to 0`, 'ok');
}

// ==================== FOLLOW KNOBS (INCOMING DT1 & FACTORY MODE 2 CCs) ====================
function applyIncomingParamByte(ctx, byteIdx, rawVal, sourceTag) {
  if (!ctx.state.followKnobs || ctx.state.bankTransferActive || ctx.state.comparingOriginal) return false;
  if (byteIdx < 16 || byteIdx >= PATCH_DATA_LEN) return false;

  const patch = ctx.state.patch;
  const p = PARAM_BY_BYTE.get(byteIdx);
  if (p && !p.customUi) {
    const clamped = Math.max(p.min, Math.min(p.max, rawVal & 0x7f));
    patch.bytes[byteIdx] = clamped;
    ctx.paramControls.deleteStash(p.key);
    ctx.paramControls.syncOne(p.key, clamped);
    if (COMPANION_DISPLAY[p.key]) {
      const ck = COMPANION_DISPLAY[p.key];
      ctx.paramControls.syncOne(ck, getParamValue(patch, PARAM_BY_KEY.get(ck)));
    }
    if (p.key === 'osc1wave') syncOsc1DynamicLabels(ctx, patch);
    updateActiveIndicators(patch);
    refreshHeroPillsAndSummary(ctx, patch);
    ctx.refreshEnvelopes();
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();
    ctx.logMidi('rx', `${sourceTag} ${p.name} = ${formatParamValue(p, clamped, patch)}`);
    return true;
  }
  return false;
}

function applyIncomingDt1Payload(ctx, startOffset, payload) {
  if (!ctx.state.followKnobs || ctx.state.bankTransferActive || ctx.state.comparingOriginal) return false;
  const patch = ctx.state.patch;
  let touchedVel = false;
  let touchedRib = false;
  let touchedCore = false;

  for (let i = 0; i < payload.length; i++) {
    const off = startOffset + i;
    if (off >= PATCH_DATA_LEN) break;
    const v = payload[i] & 0x7f;
    patch.bytes[off] = v;
    const p = PARAM_BY_BYTE.get(off);
    if (p && !p.customUi) {
      const clamped = Math.max(p.min, Math.min(p.max, v));
      patch.bytes[off] = clamped;
      ctx.paramControls.deleteStash(p.key);
      ctx.paramControls.syncOne(p.key, clamped);
      if (COMPANION_DISPLAY[p.key]) {
        const ck = COMPANION_DISPLAY[p.key];
        ctx.paramControls.syncOne(ck, getParamValue(patch, PARAM_BY_KEY.get(ck)));
      }
      if (p.key === 'osc1wave') syncOsc1DynamicLabels(ctx, patch);
      touchedCore = true;
    } else if (off >= 74 && off <= 154) {
      touchedRib = true;
    } else if (off >= 156 && off <= 235) {
      touchedVel = true;
    }
  }
  if (touchedRib) syncModAssignGrid(patch, 'ribbon', ribAssignUi);
  if (touchedVel) syncModAssignGrid(patch, 'velocity', velAssignUi);
  if (touchedCore || touchedRib || touchedVel) {
    updateActiveIndicators(patch);
    refreshHeroPillsAndSummary(ctx, patch);
    ctx.refreshEnvelopes();
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();
    ctx.logMidi('rx', `Knob DT1 @${startOffset.toString(16).toUpperCase().padStart(2, '0')}H (${payload.length}B)`);
    return true;
  }
  return false;
}

// ==================== ENGINE DRIVER ====================
const engine = createEditorEngine({
  meta: {
    windowName: 'webmidi-editor-jp8000',
    synthName: 'JP-8000',
    hostSynthName: 'Roland JP-8000',
    filePrefix: 'jp8000',
    defaultGroupLabel: 'JP-8000 Group',
    prefsStorageKey: 'roland-jp8000-editor-prefs-v1',
    defaultChannel: 1,
    portNameMatch: /jp-?8000|jp-?8080/i,
    readyLogMessage: 'Web MIDI SysEx access granted (Roland JP-8000 RQ1/DT1 2-packet SysEx ready)',
    logCompactThreshold: 18,
    nameInputId: 'hw-name-input',
    supportsFollowKnobs: true,
    followKnobsOnMsg: 'Follow Knobs ON (listening for JP-8000 DT1 & MODE 2 CCs)',
    persistScratchDebounceMs: 250,
    syxInvalidMessage: 'No valid Roland JP-8000 SysEx patches found (DT1 00 06)',
    auditionTooltip:
      'Send directly to JP-8000 Temporary Performance Patch (Upper/Lower Edit Buffer) without overwriting User A11–B88',
    sysexCopyLabel: '263-byte 2-packet DT1 Edit Buffer SysEx hex',
  },

  chrome: {
    brandBadge: 'JP8K',
    brandPrefix: 'ROLAND',
    brandAccent: 'JP-8000',
    subtitle: '8-Voice Super Saw Analog Modeling · Web MIDI RQ1/DT1 Editor',
    midiInTitle: 'Connect to JP-8000 MIDI OUT (for Fetch & Follow Knobs)',
    midiOutTitle: 'Connect to JP-8000 MIDI IN',
    midiChannelTitle: 'MIDI Channel (1–16) for Qwerty Play, Program Changes & MODE 2 Follow Knobs',
    initialLedDigits: 'A11',
    patchNameTitle: 'Patch name (first 16 ASCII chars stored on JP-8000; full name kept in your group file)',
    fetchBtnTitle: "Fetch any User Patch (A11–B88), select a Preset Patch, or fetch JP-8000's Temporary Edit Buffer",
    resendBtnTitle: "Re-send the scratch patch to JP-8000's Temporary Patch Edit Buffer (2 DT1 packets)",
    storeToBtnTitle: 'Choose any JP-8000 User Patch slot (A11–B88) to save or store the scratch patch',
    followKnobsTitle: 'Animate sliders live when moving JP-8000 front-panel controls (DT1 SysEx + factory MODE 2 CCs)',
    importSyxTitle: 'Import a single or multi-patch Roland JP-8000 .syx file into the scratch patch',
    initialStatusText: 'Ready · Temp Upper Edit Buffer (DT1)',
    extraUtilityButtons: [
      {
        id: 'btn-part-toggle',
        label: 'Part: Upper',
        title: 'Switch live Edit Buffer target between Performance Temporary Upper (01 00 40 00) and Lower (01 00 42 00)',
      },
    ],
    sidebarAriaLabel: '16-Slot Patch Group Manager',
    eyebrow: 'PATCH GROUP (16 SLOTS)',
    filenamePlaceholder: 'jp8000-a11-a28.json',
    rangeSelectTitle: 'Switch to any 16-slot JP-8000 User Patch range (A11–B88)',
    storeBankTitle: 'Store all populated slots in this 16-slot group to JP-8000 (Option-click to Store Group To… a different range)',
    fetchBankTitle: 'Fetch all 16 slots in the current User Patch range from JP-8000',
    exportBankSyxTitle: 'Export populated slots in this group as a standard 2-packet-per-patch .syx file',
    monitor: {
      byteCountText: '263 bytes (2 pkts)',
      headerHtml: 'Scratch Patch SysEx Dump (Temp Edit Buffer <code>DT1</code> &middot; 128B + 111B = 239B)',
    },
    storeDialog: {
      picker: '1d',
      title: 'Store Patch to JP-8000 User Memory',
      subtitle: 'Writes to JP-8000 User Patch memory (U:A11–U:B88) via 2 paced DT1 packets and updates your sidebar if in range.',
      slotLabel: 'Destination User Slot (A11–B88)',
      hintHtml: 'Preserves all 239 patch bytes losslessly (including all 40 Velocity Assigns, 40 Ribbon Assigns, and Active Indicators) and stores the first 16 ASCII characters of the name.',
    },
    storeGroupDialog: {
      subtitle: 'Write all non-empty slots in this 16-slot group to any JP-8000 User Patch range (A11–B88).',
      hintHtml: 'Splits each patch into 2 Roland DT1 packets (<=128B) with >=30 ms spacing per Roland spec.',
    },
    fetchDialog: {
      picker: '1d',
      title: 'Fetch from JP-8000',
      subtitle: 'Read any User Patch (U:A11–U:B88) directly via RQ1, or fetch the active Temporary Edit Buffer (Upper/Lower).',
      slotLabel: 'User Patch on JP-8000 (A11–B88)',
      selectOnlyLabel: 'Select on JP-8000',
      selectOnlyTitle: 'Send Bank Select (CC0=80, CC32=0) + Program Change to JP-8000 without changing Scratch',
      editBufTitle: 'Request current Temporary Patch Edit Buffer (Upper or Lower)',
    },
    archiveBrowserSubtitle: 'Audition patches straight into the JP-8000 Temporary Edit Buffer or pull favorites from .json / .syx files into your active 16-slot group.',
    setupGuide: {
      title: 'Roland JP-8000 — Front-Panel Setup',
      intro: 'Check these settings in the JP-8000 MIDI menu (press EDIT → MIDI):',
      actions: [
        '<strong>Tx/Rx Edit = ON</strong> — enables live <code>DT1</code> parameter edits and <strong>Follow Knobs</strong>.',
        '<strong>MIDI Channel</strong> — set <strong>Channel</strong> in the top bar to match the active Upper/Lower Performance channel.',
        '<strong>Tx/Rx Mode = MODE 2 (optional)</strong> — enables CC-based <strong>Follow Knobs</strong> alongside SysEx <code>DT1</code>.',
      ],
      notes: [
        '<strong>Device ID = 17</strong> — factory default (<code>10H</code>); the editor auto-captures other Device IDs on the first reply.',
      ],
      logHint: 'JP-8000 setup: EDIT -> MIDI Tx/Rx Edit=ON · Device ID=17 · match MIDI Channel',
    },
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'OSCILLATORS (SUPER SAW / X-MOD) & PITCH ENV',
          bodyClass: 'osc-tri-layout',
          headerButton: {
            id: 'btn-one-osc-mode',
            label: '1-Osc Mode',
            title: 'Solo OSC 1 (set Balance full left, Ring Mod & X-Mod off) for clean Super Saw / waveform shaping',
          },
          subpanels: [
            { title: 'Oscillator 1 (Dynamic Ctrl 1 & 2)', items: [{ id: 'ctrl-osc1' }] },
            { title: 'Oscillator 2 & Sync', items: [{ id: 'ctrl-osc2' }] },
            { title: 'OSC Common, X-Mod & Pitch Env', span: true, items: [{ id: 'ctrl-osc-common', layout: 'grid2' }] },
          ],
        },
        {
          role: 'amp',
          title: 'AMPLIFIER, PAN & VOICE',
          tag: '8-VOICE · MONO / LEGATO / BEND',
          subpanels: [
            {
              title: 'Amp Envelope & Output',
              pillsId: 'pills-voice',
              envSvgId: 'svg-env-amp',
              items: [{ id: 'ctrl-env-amp' }, { kind: 'divider' }, { id: 'ctrl-amp' }],
            },
            { title: 'Keyboard, Glide & Pitch Bend', items: [{ id: 'ctrl-voice' }] },
          ],
        },
        {
          role: 'lfo',
          title: 'LFO 1 & LFO 2',
          tag: '4 WAVES · FADE · VIBRATO / MOD',
          bodyClass: 'osc-tri-layout',
          subpanels: [
            { title: 'LFO 1', items: [{ id: 'ctrl-lfo1' }] },
            { title: 'LFO 2 (Mod Lever)', items: [{ id: 'ctrl-lfo2' }] },
          ],
        },
        {
          role: 'filter',
          title: 'FILTER (HPF / BPF / LPF) & FILTER ENV',
          tag: '-12 / -24 dB/OCT · KEY FOLLOW',
          bodyClass: 'filter-layout',
          subpanels: [
            { title: 'Multimode Filter', items: [{ id: 'ctrl-filter' }] },
            { title: 'Filter Envelope', envSvgId: 'svg-env-filt', items: [{ id: 'ctrl-env-filt' }] },
          ],
        },
        {
          role: 'fx',
          title: 'TONE CONTROL EQ, MULTI-FX CHORUS & DELAY',
          span: true,
          tag: '12 CHORUS/FLANGER/PHASER · 5 DELAYS',
          bodyClass: 'deep-grid-3',
          subpanels: [
            { title: 'Tone Control (2-Band EQ)', items: [{ id: 'ctrl-fx-tone' }] },
            { title: 'Chorus / Flanger / Phaser', items: [{ id: 'ctrl-fx-chorus' }] },
            { title: 'Stereo / Mono Delay', items: [{ id: 'ctrl-fx-delay' }] },
          ],
        },
      ],
      deepDive: {
        summary: 'Deep Dive — Velocity Assign (40 Targets) & Ribbon Assign (40 Targets)',
        badgeId: 'deep-summary-badge',
        badgeInitial: 'All Velocity & Ribbon assigns neutral',
        tabs: [
          {
            id: 'tab-dd-vel',
            buttonId: 'tab-btn-vel',
            label: 'Velocity Assign (40 Targets)',
            blocks: [
              {
                kind: 'subpanel',
                title: 'Velocity Modulation Matrix',
                items: [
                  { id: 'ctrl-dd-vel-head', layout: 'grid2' },
                  { kind: 'html', html: '<div style="margin-top:4px"><button type="button" id="btn-reset-vel" class="btn btn-mini">Reset All Velocity Assigns to 0</button></div>' },
                  { kind: 'divider' },
                  { id: 'vel-assign-grid', className: 'param-grid-2' },
                ],
              },
            ],
          },
          {
            id: 'tab-dd-rib',
            buttonId: 'tab-btn-rib',
            label: 'Ribbon Assign (40 Targets)',
            blocks: [
              {
                kind: 'subpanel',
                title: 'Ribbon Controller Modulation Matrix',
                items: [
                  { id: 'ctrl-dd-rib-head', layout: 'grid2' },
                  { kind: 'html', html: '<div style="margin-top:4px"><button type="button" id="btn-reset-rib" class="btn btn-mini">Reset All Ribbon Assigns to 0</button></div>' },
                  { kind: 'divider' },
                  { id: 'rib-assign-grid', className: 'param-grid-2' },
                ],
              },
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
    normalizeHardwareName,
    createDefault: () => createInitPatch('saw'),
    clone: clonePatch,
    setName: (patch, name) => {
      patch.name = name;
      writeNameToBytes(patch.bytes, name || 'Init');
    },
    encodeSingleSyx: (patch, origin) => {
      const idx = memory.isWritableOrigin(origin) ? origin.id : 0;
      const bytes = encodePatchSysEx(patch, idx, { deviceId: getActiveDeviceId(), toEditBuffer: false });
      const slug = sanitizeFilename(patch.name || 'jp8000-patch');
      return { bytes, filename: `jp8000-${formatSlotCode(idx)}-${slug}.syx` };
    },
    encodePreviewSyx: (patch) => {
      const bytes = encodePatchSysEx(patch, 0, {
        deviceId: getActiveDeviceId(),
        toEditBuffer: true,
        part: activePart,
      });
      return {
        bytes,
        byteCountText: `${bytes.length} bytes (2 pkts)`,
      };
    },
  },

  params: {
    list: PARAMETERS,
    getBadgeText: (p) => `${p.byte.toString(16).toUpperCase().padStart(2, '0')}H`,
    getTooltip: (p, { isSlider }) =>
      `Offset ${p.byte.toString(16).toUpperCase().padStart(2, '0')}H${p.cc !== undefined ? ` (CC ${p.cc})` : ''}: ${p.name}${p.hint ? ' — ' + p.hint : ''}${isSlider ? ' · Double-click to reset' : ''}`,
    formatValue: formatParamValue,
    getValue: getParamValue,
    setValue: setParamValue,
    onAfterEdit: (ctx, key) => {
      const def = PARAM_BY_KEY.get(key);
      if (def?.modAssignKind) {
        const arr = def.modAssignKind === 'ribbon' ? ribAssignUi : velAssignUi;
        syncModAssignRow(ctx.displayedPatch(), def.modAssignKind, def.modAssignIdx, arr[def.modAssignIdx]);
      }
      if (COMPANION_DISPLAY[key]) {
        const ck = COMPANION_DISPLAY[key];
        ctx.paramControls.syncOne(ck, getParamValue(ctx.state.patch, PARAM_BY_KEY.get(ck)));
      }
      if (key === 'osc1wave') {
        syncOsc1DynamicLabels(ctx, ctx.displayedPatch());
      }
      refreshHeroPillsAndSummary(ctx);
    },
  },

  envelopes: [
    { elementId: 'svg-env-amp', max: 127, color: '#4ade80', keys: ['ampatk', 'ampdcy', 'ampsus', 'amprel'] },
    { elementId: 'svg-env-filt', max: 127, color: '#38bdf8', keys: ['filtatk', 'filtdcy', 'filtsus', 'filtrel'], invertWhen: (_p, gv) => gv('filtenvdepth') < 64 },
  ],

  initTemplates: [
    { buttonId: 'btn-init-saw', label: 'Init Saw', title: 'Clean single Sawtooth init (FX off)', create: () => createInitPatch('saw') },
    { buttonId: 'btn-init-supersaw', label: 'Init SuperSaw', title: 'Iconic JP-8000 Super Saw + Super Chorus + Panning Delay', create: () => createInitPatch('supersaw') },
    { buttonId: 'btn-init-pad', label: 'Init JP Pad', title: 'Lush Super Saw + PWM Pad with Auto Pan, Chorus & Delay', create: () => createInitPatch('pad') },
  ],

  oneOscMode: {
    buttonId: 'btn-one-osc-mode',
    apply: (ctx) => {
      ctx.onParamEdit('oscbalance', 0, { isFinal: true });
      ctx.onParamEdit('ringmod', 0, { isFinal: true });
      ctx.onParamEdit('xmod', 0, { isFinal: true });
      ctx.setActionStatus('1-Osc Mode: soloed OSC 1 (Balance -64, Ring/X-Mod off)', 'ok');
    },
  },

  randomize: () => {
    const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const adj = ['Super', 'Hyper', 'Neon', 'Crystal', 'Solar', 'Velvet', 'Liquid', 'Cyber'];
    const noun = ['Saw', 'Lead', 'Pad', 'Pluck', 'Strings', 'Brass', 'Bell', 'Wave'];
    const patch = createInitPatch('saw');
    patch.name = `${pick(adj)} ${pick(noun)}`.slice(0, 16);
    const set = (k, v) => setParamValue(patch, PARAM_BY_KEY.get(k), v);

    set('osc1wave', pick([0, 0, 0, 1, 3, 4, 5]));
    set('osc1ctrl1', randInt(24, 108));
    set('osc1ctrl2', randInt(32, 112));
    set('osc2wave', randInt(0, 2));
    set('osc2sync', Math.random() < 0.2 ? 1 : 0);
    set('osc2range', pick([13, 25, 25, 25, 32, 37]));
    set('osc2fine', randInt(40, 62));
    set('oscbalance', randInt(10, 88));
    set('xmod', Math.random() < 0.25 ? randInt(12, 64) : 0);

    set('filttype', 2); // LPF
    set('filtslope', pick([0, 1]));
    set('cutoff', randInt(38, 110));
    set('resonance', randInt(0, 68));
    set('keyfollow', randInt(64, 112));
    set('filtenvdepth', randInt(72, 120));
    set('filtatk', randInt(0, 48));
    set('filtdcy', randInt(32, 104));
    set('filtsus', randInt(16, 96));
    set('filtrel', randInt(24, 88));

    set('ampatk', randInt(0, 44));
    set('ampdcy', randInt(40, 100));
    set('ampsus', randInt(76, 127));
    set('amprel', randInt(24, 88));

    set('lfo1wave', randInt(0, 3));
    set('lfo1rate', randInt(20, 84));
    if (Math.random() < 0.7) {
      set('chorustype', randInt(0, 11));
      set('choruslevel', randInt(24, 80));
    }
    if (Math.random() < 0.65) {
      set('delaytype', randInt(0, 4));
      set('delaytime', randInt(36, 92));
      set('delayfb', randInt(20, 64));
      set('delaylevel', randInt(18, 58));
    }
    writeNameToBytes(patch.bytes, patch.name);
    updateActiveIndicators(patch);

    return {
      patch,
      originLabel: `Random · ${patch.name}`,
      statusMsg: `Generated musical random patch "${patch.name}"`,
    };
  },

  midi: {
    editThrottleMs: 22,
    groupStoreDelayMs: 140,
    groupFetchTimeoutMs: 1500,
    groupFetchDelayMs: 120,
    groupFetchRetries: 2,
    groupFetchRetryDelayMs: 220,

    onConnectionChange: (ctx, info) => {
      if (info.outChanged) {
        ctx.clearEditThrottle();
        cancelPendingLivePkt2();
      }
    },

    encodeParamMessages: (_ctx, patchObj, param) => {
      const msg = encodeParamMessages(patchObj, param, {
        part: activePart,
        deviceId: getActiveDeviceId(),
      });
      if (!msg) return null;
      const val = getParamValue(patchObj, param);
      return {
        messages: msg,
        description: `DT1 ${activePart.toUpperCase()} ${param.name} = ${formatParamValue(param, val, patchObj)}`,
      };
    },

    sendLiveScratch: (ctx, patchObj, { label = '', quiet = false } = {}) => {
      if (!ctx.state.midiOut) {
        if (!quiet) ctx.ensureMidiOut();
        return false;
      }
      cancelPendingLivePkt2();
      const [pkt1, pkt2] = encodePatchSysExPackets(patchObj, 0, {
        deviceId: getActiveDeviceId(),
        toEditBuffer: true,
        part: activePart,
      });
      const tag = activePart === 'lower' ? 'Temp Lower' : 'Temp Upper';
      const desc = label ? `${tag} DT1 — ${label}` : `${tag} DT1 "${patchObj.name || 'Init'}"`;
      if (!ctx.sendRawMidi(pkt1, `${desc} (pkt 1/2)`)) return false;
      pendingLivePkt2Timer = setTimeout(() => {
        pendingLivePkt2Timer = null;
        if (ctx.state.midiOut) {
          ctx.sendRawMidi(pkt2, `${desc} (pkt 2/2)`);
        }
      }, 32);
      ctx.clearEditThrottle();
      if (!quiet) ctx.setActionStatus(`Sent "${patchObj.name || 'patch'}" to JP-8000 ${tag}`, 'ok');
      return true;
    },

    storeSlotToHardware: (ctx, addr, hwPatch, { name, isEmpty, isGroupStore }) => {
      if (addr.id < 0 || addr.id >= NUM_USER_PATCHES) return false;
      const code = formatSlotCode(addr.id);
      const [pkt1, pkt2] = encodePatchSysExPackets(hwPatch, addr.id, {
        deviceId: getActiveDeviceId(),
        toEditBuffer: false,
      });
      const prefix = isGroupStore ? 'Group Store DT1 ->' : 'Store DT1 ->';
      const label = `${prefix} ${code} ${isEmpty ? '(empty/Init)' : `"${name || 'Init'}"`}`;
      if (!ctx.sendRawMidi(pkt1, `${label} (pkt 1/2)`)) return false;
      return new Promise((resolve) => {
        setTimeout(() => {
          if (!ctx.state.midiOut) {
            resolve(false);
            return;
          }
          resolve(ctx.sendRawMidi(pkt2, `${label} (pkt 2/2)`));
        }, 35);
      });
    },

    requestPatch: (ctx, { id: patchIdx, code }, { isGroupFetch }) => {
      const lbl = code || formatSlotCode(patchIdx);
      ctx.sendRawMidi(
        encodeRequestPatch(patchIdx, getActiveDeviceId()),
        isGroupFetch ? `Group Fetch RQ1 ${lbl}` : `RQ1 User Patch ${lbl}`
      );
    },

    requestEditBuffer: (ctx) => {
      const tag = activePart === 'lower' ? 'Temp Lower' : 'Temp Upper';
      ctx.sendRawMidi(encodeRequestEditBuffer(activePart, getActiveDeviceId()), `RQ1 ${tag} Edit Buffer`);
      return `${tag} Edit Buffer`;
    },

    selectOnSynth: (ctx, { id: patchIdx }) => {
      const msgs = encodeBankAndProgramChange(ctx.state.channel, patchIdx, { preset: false });
      ctx.sendRawMidi(msgs[0], 'Bank Select MSB CC0 = 80 (User)');
      ctx.sendRawMidi(msgs[1], 'Bank Select LSB CC32 = 0');
      ctx.sendRawMidi(msgs[2], `Program Change -> U:${formatSlotCode(patchIdx)}`);
      ctx.setActionStatus(`Selected U:${formatSlotCode(patchIdx)} on JP-8000 (Scratch unchanged)`, 'ok');
    },

    matchGroupFetchReply: (decoded, addr) =>
      Boolean(decoded && !decoded.isEditBuffer && decoded.patchIdx === addr.id),

    extractFetchedSlot: (decoded, addr) => ({
      empty: false,
      patch: decoded.patch,
      name: decoded.patch.name || `Patch ${addr.code}`,
    }),

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0 || data[0] >= 0xf8) return false;

      if (data[0] === 0xf0) {
        const dt1 = decodeDt1Frame(data);
        if (!dt1) {
          ctx.logMidi('rx', `SysEx (${data.length} bytes)`, data);
          return false;
        }
        detectedDeviceId = dt1.deviceId;
        const loc = classifyPatchAddress(dt1.addr);
        if (!loc) {
          ctx.logMidi('rx', `Roland DT1 (${data.length}B)`, data);
          return false;
        }

        // Complete monolithic 239-byte dump
        const finalizeDump = (rawBytes, checksumOk) => {
          const patch = clonePatch({ bytes: rawBytes });
          const isEditBuffer = loc.kind === 'temp';
          const code = formatSlotCode(loc.patchIdx);
          const tag = loc.part === 'lower' ? 'Temp Lower' : 'Temp Upper';
          const label = isEditBuffer ? `${tag} "${patch.name}"` : `User ${code} "${patch.name}"`;
          ctx.logMidi('rx', `Received DT1 ${label}${checksumOk ? '' : ' [CKSUM ERR]'}`, data);

          const decoded = {
            deviceId: dt1.deviceId,
            isEditBuffer,
            part: loc.part,
            patchIdx: loc.patchIdx,
            checksumOk,
            patch,
          };
          if (ctx.resolveGroupFetch(decoded)) return;

          const origin = isEditBuffer
            ? memory.makeNonSlotOrigin('editbuf', `${tag}${patch.name ? ' · ' + patch.name : ''}`)
            : memory.makeSlotOrigin(loc.patchIdx, patch.name);

          ctx.handleFetchedPatch({
            patch,
            origin,
            isLiveSlot: isEditBuffer && loc.part === activePart,
            checksumOk,
            statusMsg: `Fetched ${label} into Scratch`,
          });
        };

        if (loc.byteOffset === 0 && dt1.payload.length >= PATCH_DATA_LEN) {
          finalizeDump(dt1.payload.subarray(0, PATCH_DATA_LEN), dt1.checksumOk);
          return true;
        }

        // 2-packet RQ1 reply reassembly (128B at offset 0 + 111B at offset 128)
        const key = `${loc.kind}:${loc.part}:${loc.patchIdx}`;
        if (loc.byteOffset === 0 && dt1.payload.length === PACKET1_LEN) {
          pendingRxPackets.set(key, { part1: new Uint8Array(dt1.payload), checksumOk: dt1.checksumOk });
          return true;
        }
        if (loc.byteOffset === PACKET1_LEN && dt1.payload.length === PACKET2_LEN) {
          const first = pendingRxPackets.get(key);
          if (first) {
            pendingRxPackets.delete(key);
            const full = new Uint8Array(PATCH_DATA_LEN);
            full.set(first.part1, 0);
            full.set(dt1.payload, PACKET1_LEN);
            finalizeDump(full, first.checksumOk && dt1.checksumOk);
            return true;
          }
        }

        // Small DT1 packet targeting active Temp Patch -> Follow Knobs!
        if (loc.kind === 'temp' && loc.part === activePart && dt1.payload.length <= 16) {
          return applyIncomingDt1Payload(ctx, loc.byteOffset, dt1.payload);
        }
        return false;
      }

      // Incoming MIDI CC -> Factory MODE 2 Follow Knobs (Manual p. 116)
      if ((data[0] & 0xf0) === 0xb0 && data.length >= 3) {
        const cc = data[1] & 0x7f;
        const val = data[2] & 0x7f;
        const p = PARAM_BY_CC.get(cc);
        if (p) {
          // Scale 0..127 CC for narrower-range params like OSC2 Range (0..50) / Fine (0..100)
          const mapped = p.max === 127 ? val : Math.round((val / 127) * p.max);
          return applyIncomingParamByte(ctx, p.byte, mapped, `Knob CC${cc}`);
        }
        return false;
      }

      if ((data[0] & 0xf0) === 0xc0 && data.length >= 2) {
        const ch = (data[0] & 0x0f) + 1;
        ctx.logMidi('rx', `Program Change Ch ${ch} -> ${formatSlotCode(data[1] & 0x7f)}`, data);
      }
      return false;
    },
  },

  ui: {
    buildCustomControls: (ctx) => {
      bindCustomDom();
      buildModAssignGrid(ctx, 'velocity', dom.velGrid, velAssignUi);
      buildModAssignGrid(ctx, 'ribbon', dom.ribGrid, ribAssignUi);

      dom.btnResetVel?.addEventListener('click', () => resetModAssignKind(ctx, 'velocity'));
      dom.btnResetRib?.addEventListener('click', () => resetModAssignKind(ctx, 'ribbon'));
      dom.btnPartToggle?.addEventListener('click', () => {
        activePart = activePart === 'upper' ? 'lower' : 'upper';
        ctx.clearEditThrottle();
        dom.btnPartToggle.textContent = activePart === 'lower' ? 'Part: Lower' : 'Part: Upper';
        ctx.refreshSysExPreview();
        ctx.setActionStatus(
          `Live Edit Buffer target -> Performance Temporary ${activePart === 'lower' ? 'Lower (01 00 42 00)' : 'Upper (01 00 40 00)'}`,
          'ok'
        );
      });
    },
    syncCustomControls: (ctx, active) => {
      syncOsc1DynamicLabels(ctx, active);
      syncModAssignGrid(active, 'velocity', velAssignUi);
      syncModAssignGrid(active, 'ribbon', ribAssignUi);
      refreshHeroPillsAndSummary(ctx, active);
    },
  },
});

engine.boot();
