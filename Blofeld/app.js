import {
  BANK_LETTERS,
  NUM_BANKS,
  PATCHES_PER_BANK,
  ENVELOPE_TYPES,
  GLIDE_MODES,
  MOD_SOURCES,
  MODIFIER_B_SOURCES,
  MOD_DESTINATIONS,
  MODIFIER_OPERATORS,
  ARP_STEP_TYPES,
  MOD_MATRIX_SLOTS,
  MODIFIER_COUNT,
  ARP_STEP_COUNT,
  PARAMETERS,
  FX_SUB_PARAMS,
  PARAM_BY_KEY,
  PARAMS_BY_BYTE,
  formatSlotCode,
  formatSigned64,
  formatArpAccent,
  formatArpStepLength,
  formatArpStepTiming,
  formatParamValue,
  modSlotParamKey,
  modifierParamKey,
  arpStepParamKey,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  writeNameToBytes,
  getParamValue,
  setParamValue,
  encodeParamMessages,
  decodeParamSysEx,
  encodePatchSysEx,
  decodePatchSysEx,
  encodeRequestPatch,
  encodeRequestEditBuffer,
  encodeBankAndProgramChange,
  toHex,
} from './blofeld-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';
import { fillSelectOptions } from '../common/ui-helpers.js';

const { GROUP_SIZE, RAM_GROUPS, sanitizeFilename } = bankStoreMod;

const memory = createMemoryMap({
  banks: NUM_BANKS,
  patchesPerBank: PATCHES_PER_BANK,
  bankNames: BANK_LETTERS,
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  formatCode: ({ bank, patchNum }) => formatSlotCode(bank, patchNum),
  formatPatchOption: ({ patchNum }) => String(patchNum + 1).padStart(3, '0'),
});

const COMPANION_DISPLAY = {
  lfo1clocked: 'lfo1speed',
  lfo2clocked: 'lfo2speed',
  lfo3clocked: 'lfo3speed',
  osc1samplebank: 'osc1shape',
  osc2samplebank: 'osc2shape',
  filter1drivecurve: 'filter1drive',
  filter2drivecurve: 'filter2drive',
};

const dom = {};
const modMatrixUi = [];
const modifierUi = [];
const arpStepUi = [];

function bindCustomDom() {
  dom.fx1BypassNote = document.getElementById('fx1-bypass-note');
  dom.fx2BypassNote = document.getElementById('fx2-bypass-note');
  dom.pillsOsc1 = document.getElementById('pills-osc1');
  dom.pillsOsc2 = document.getElementById('pills-osc2');
  dom.pillsEnv2 = document.getElementById('pills-env2');
  dom.pillsLfo1 = document.getElementById('pills-lfo1');
  dom.pillsFilter1 = document.getElementById('pills-filter1');
  dom.pillsEnv1 = document.getElementById('pills-env1');
  dom.deepSummaryBadge = document.getElementById('deep-summary-badge');
  dom.tabBtnMod = document.getElementById('tab-btn-mod');
  dom.tabBtnArp = document.getElementById('tab-btn-arp');
  dom.modMatrixRows = document.getElementById('mod-matrix-rows');
  dom.modifierGrid = document.getElementById('modifier-grid');
  dom.arpStepRows = document.getElementById('arp-step-rows');
}

// ==================== HERO STATUS PILLS & DYNAMIC FX VISIBILITY ====================
function countActiveModMatrix(patch) {
  let active = 0;
  for (let i = 0; i < MOD_MATRIX_SLOTS; i++) {
    const src = getParamValue(patch, modSlotParamKey(i, 'source'));
    const amt = getParamValue(patch, modSlotParamKey(i, 'amount'));
    if (src !== 0 && amt !== 64) active++;
  }
  return active;
}

function refreshHeroPillsAndSummary(ctx, active = ctx.displayedPatch()) {
  const gv = (key) => getParamValue(active, PARAM_BY_KEY.get(key));

  const pOsc1 = [];
  if (gv('oscglide') && gv('oscglidemode') !== 0) {
    pOsc1.push({ label: GLIDE_MODES[gv('oscglidemode')], tab: 'tab-dd-osc', title: 'Glide Mode in Deep Dive → Oscillators & Mixer' });
  }
  if (gv('osc3level') > 0) pOsc1.push({ label: 'OSC 3', tab: 'tab-dd-osc', tone: 'cyan', title: 'Oscillator 3 active in Deep Dive' });
  if (gv('ringmodlevel') > 0) pOsc1.push({ label: 'RINGMOD', tab: 'tab-dd-osc', tone: 'cyan', title: 'Ring Mod active in Deep Dive' });
  if (gv('osc1samplebank') > 0) pOsc1.push({ label: 'SAMPLE', tab: 'tab-dd-osc', title: 'Osc 1 Sample Bank active in Deep Dive' });
  ctx.renderStatusPills(dom.pillsOsc1, pOsc1);

  const pOsc2 = [];
  if (gv('osc2synctoosc3')) pOsc2.push({ label: 'SYNC→O3', tab: 'tab-dd-osc', title: 'Osc 2 hard-synced to Osc 3 in Deep Dive' });
  if (gv('osc2samplebank') > 0) pOsc2.push({ label: 'SAMPLE', tab: 'tab-dd-osc', title: 'Osc 2 Sample Bank active in Deep Dive' });
  ctx.renderStatusPills(dom.pillsOsc2, pOsc2);

  const pEnv2 = [];
  if (gv('oscallocation') === 1) pEnv2.push({ label: 'MONO', tab: 'tab-dd-osc', tone: 'cyan', title: 'Voice Allocation = Mono (Deep Dive → Oscillators & Mixer)' });
  if (gv('envelope2mode') !== 0) pEnv2.push({ label: ENVELOPE_TYPES[gv('envelope2mode')], tab: 'tab-dd-env', title: 'Amp Envelope mode ≠ ADSR (Deep Dive → Envelopes)' });
  if (gv('envelope2trigger') === 1) pEnv2.push({ label: '1-TRIG', tab: 'tab-dd-env', tone: 'cyan', title: 'Amp Envelope Single Trigger (Deep Dive → Envelopes)' });
  ctx.renderStatusPills(dom.pillsEnv2, pEnv2);

  const pLfo1 = [];
  if (gv('lfo1sync') === 1) pLfo1.push({ label: 'SYNC', tab: 'tab-dd-lfo', tone: 'cyan', title: 'LFO 1 Key Sync active (Deep Dive → LFOs)' });
  if (gv('lfo1delay') > 0) pLfo1.push({ label: `DLY ${gv('lfo1delay')}`, tab: 'tab-dd-lfo', title: 'LFO 1 Delay > 0 (Deep Dive → LFOs)' });
  if (gv('lfo1fade') !== 64) pLfo1.push({ label: 'FADE', tab: 'tab-dd-lfo', title: 'LFO 1 Fade active (Deep Dive → LFOs)' });
  ctx.renderStatusPills(dom.pillsLfo1, pLfo1);

  const pF1 = [];
  if (gv('filter2type') > 0) pF1.push({ label: 'F2 ON', tab: 'tab-dd-filter', tone: 'cyan', title: 'Filter 2 active (Deep Dive → Filters & Amp)' });
  if (gv('filterrouting') === 1) pF1.push({ label: 'SERIAL', tab: 'tab-dd-filter', title: 'Serial Filter Routing F1 → F2 (Deep Dive → Filters & Amp)' });
  const oscToF2 =
    (gv('osc1level') > 0 && gv('osc1balance') > 64) ||
    (gv('osc2level') > 0 && gv('osc2balance') > 64) ||
    (gv('noiselevel') > 0 && gv('noisebalance') > 64);
  if (oscToF2) pF1.push({ label: 'OSC→F2', tab: 'tab-dd-osc', title: 'One or more active sources routed toward Filter 2 (Deep Dive → Oscillators & Mixer)' });
  ctx.renderStatusPills(dom.pillsFilter1, pF1);

  const pEnv1 = [];
  if (gv('envelope1mode') !== 0) pEnv1.push({ label: ENVELOPE_TYPES[gv('envelope1mode')], tab: 'tab-dd-env', title: 'Filter Envelope mode ≠ ADSR (Deep Dive → Envelopes)' });
  if (gv('envelope1trigger') === 1) pEnv1.push({ label: '1-TRIG', tab: 'tab-dd-env', tone: 'cyan', title: 'Filter Envelope Single Trigger (Deep Dive → Envelopes)' });
  ctx.renderStatusPills(dom.pillsEnv1, pEnv1);

  const activeModCount = countActiveModMatrix(active);
  if (dom.tabBtnMod) {
    dom.tabBtnMod.textContent = activeModCount > 0 ? `Mod Matrix (${activeModCount}) & Modifiers` : 'Mod Matrix & Modifiers';
  }
  const arpOn = gv('arpeggiatormode') > 0;
  if (dom.tabBtnArp) {
    dom.tabBtnArp.textContent = arpOn ? 'Arpeggiator (On)' : 'Arpeggiator';
  }
  if (dom.deepSummaryBadge) {
    const bits = [];
    if (gv('osc3level') > 0) bits.push('Osc 3');
    if (gv('filter2type') > 0) bits.push(gv('filterrouting') === 1 ? 'Filter 2 Serial' : 'Filter 2');
    if (activeModCount > 0) bits.push(`Mod Matrix (${activeModCount})`);
    if (arpOn) bits.push('Arp On');
    dom.deepSummaryBadge.textContent = bits.length > 0 ? bits.join(' · ') : 'All deep sections neutral';
  }
}

function refreshFxVisibility(ctx, { syncVisible = false, active = ctx.displayedPatch() } = {}) {
  const fx1Type = getParamValue(active, PARAM_BY_KEY.get('effect1type'));
  const fx2Type = getParamValue(active, PARAM_BY_KEY.get('effect2type'));

  for (const p of FX_SUB_PARAMS) {
    const activeType = p.fxSlot === 1 ? fx1Type : fx2Type;
    const visible = p.fxTypes.includes(activeType);
    ctx.paramControls.setVisible(p.key, visible);
    if (syncVisible && visible) {
      ctx.paramControls.syncOne(p.key, getParamValue(active, p));
    }
  }

  dom.fx1BypassNote?.classList.toggle('hidden', fx1Type !== 0);
  dom.fx2BypassNote?.classList.toggle('hidden', fx2Type !== 0);

  const unisonoVal = getParamValue(active, PARAM_BY_KEY.get('unisono'));
  ctx.paramControls.setVisible('unisonodetune', unisonoVal > 0);
}

// ==================== DEEP DIVE TABLES (MOD MATRIX, MODIFIERS, ARP STEPS) ====================
function buildModMatrix(ctx) {
  if (!dom.modMatrixRows) return;
  dom.modMatrixRows.innerHTML = '';
  modMatrixUi.length = 0;

  for (let i = 0; i < MOD_MATRIX_SLOTS; i++) {
    const row = document.createElement('div');
    row.className = 'mod-bus-row';

    const num = document.createElement('span');
    num.className = 'mod-bus-num';
    num.textContent = `#${String(i + 1).padStart(2, '0')}`;

    const srcSel = document.createElement('select');
    srcSel.setAttribute('aria-label', `Mod Slot ${i + 1} Source`);
    fillSelectOptions(srcSel, MOD_SOURCES);

    const amtWrap = document.createElement('div');
    amtWrap.className = 'mod-amt-cell';
    const amtInput = document.createElement('input');
    amtInput.type = 'range';
    amtInput.className = 'max-slider bipolar';
    amtInput.min = '0';
    amtInput.max = '127';
    amtInput.step = '1';
    amtInput.setAttribute('aria-label', `Mod Slot ${i + 1} Amount`);
    const amtVal = document.createElement('span');
    amtVal.className = 'param-value';
    amtWrap.append(amtInput, amtVal);

    const dstSel = document.createElement('select');
    dstSel.setAttribute('aria-label', `Mod Slot ${i + 1} Destination`);
    fillSelectOptions(dstSel, MOD_DESTINATIONS);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn btn-mini';
    clearBtn.textContent = '×';
    clearBtn.title = `Clear Mod Slot ${i + 1}`;

    const srcKey = modSlotParamKey(i, 'source');
    const dstKey = modSlotParamKey(i, 'destination');
    const amtKey = modSlotParamKey(i, 'amount');

    srcSel.addEventListener('change', () => {
      srcSel.blur();
      if (ctx.state.comparingOriginal) { syncModMatrixRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(srcKey, Number(srcSel.value), { isFinal: true });
    });

    dstSel.addEventListener('change', () => {
      dstSel.blur();
      if (ctx.state.comparingOriginal) { syncModMatrixRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(dstKey, Number(dstSel.value), { isFinal: true });
    });

    const onAmt = (isFinal) => {
      if (ctx.state.comparingOriginal) { syncModMatrixRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(amtKey, Number(amtInput.value), { isFinal });
    };
    amtInput.addEventListener('input', () => onAmt(false));
    amtInput.addEventListener('change', () => onAmt(true));
    amtInput.addEventListener('dblclick', () => {
      if (ctx.state.comparingOriginal) return;
      amtInput.value = '64';
      onAmt(true);
    });

    clearBtn.addEventListener('click', () => {
      if (ctx.state.comparingOriginal) return;
      ctx.onParamEdit(srcKey, 0, { isFinal: true });
      ctx.onParamEdit(dstKey, 0, { isFinal: true });
      ctx.onParamEdit(amtKey, 64, { isFinal: true });
    });

    row.append(num, srcSel, amtWrap, dstSel, clearBtn);
    dom.modMatrixRows.appendChild(row);
    modMatrixUi.push({ row, srcSel, amtInput, amtVal, dstSel, srcKey, dstKey, amtKey });
  }
}

function syncModMatrixRow(active, i) {
  const ui = modMatrixUi[i];
  if (!ui) return;
  const src = getParamValue(active, ui.srcKey);
  const dst = getParamValue(active, ui.dstKey);
  const amt = getParamValue(active, ui.amtKey);
  ui.srcSel.value = String(src);
  ui.dstSel.value = String(dst);
  ui.amtInput.value = String(amt);
  ui.amtInput.style.setProperty('--pct', `${(amt / 127) * 100}%`);
  ui.amtVal.textContent = formatSigned64(amt);
  ui.row.classList.toggle('active', src !== 0 && amt !== 64);
}

function syncModMatrix(active) {
  for (let i = 0; i < modMatrixUi.length; i++) {
    syncModMatrixRow(active, i);
  }
}

function buildModifiers(ctx) {
  if (!dom.modifierGrid) return;
  dom.modifierGrid.innerHTML = '';
  modifierUi.length = 0;

  for (let i = 0; i < MODIFIER_COUNT; i++) {
    const card = document.createElement('div');
    card.className = 'modifier-card';

    const hdr = document.createElement('div');
    hdr.className = 'param-label-row';
    const title = document.createElement('span');
    title.className = 'subpanel-title';
    title.textContent = `Modifier ${i + 1}`;
    const constVal = document.createElement('span');
    constVal.className = 'param-value';
    hdr.append(title, constVal);

    const sels = document.createElement('div');
    sels.className = 'modifier-selects';
    const srcASel = document.createElement('select');
    srcASel.setAttribute('aria-label', `Modifier ${i + 1} Source A`);
    fillSelectOptions(srcASel, MOD_SOURCES);

    const opSel = document.createElement('select');
    opSel.setAttribute('aria-label', `Modifier ${i + 1} Operator`);
    fillSelectOptions(opSel, MODIFIER_OPERATORS);

    const srcBSel = document.createElement('select');
    srcBSel.setAttribute('aria-label', `Modifier ${i + 1} Source B`);
    fillSelectOptions(srcBSel, MODIFIER_B_SOURCES);
    sels.append(srcASel, opSel, srcBSel);

    const constInput = document.createElement('input');
    constInput.type = 'range';
    constInput.className = 'max-slider bipolar';
    constInput.min = '0';
    constInput.max = '127';
    constInput.step = '1';
    constInput.title = `Modifier ${i + 1} Constant (−64 .. +63) · Double-click to reset`;

    const srcAKey = modifierParamKey(i, 'sourceA');
    const srcBKey = modifierParamKey(i, 'sourceB');
    const opKey = modifierParamKey(i, 'operation');
    const constKey = modifierParamKey(i, 'constant');

    srcASel.addEventListener('change', () => {
      srcASel.blur();
      if (ctx.state.comparingOriginal) { syncModifierCard(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(srcAKey, Number(srcASel.value), { isFinal: true });
    });
    opSel.addEventListener('change', () => {
      opSel.blur();
      if (ctx.state.comparingOriginal) { syncModifierCard(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(opKey, Number(opSel.value), { isFinal: true });
    });
    srcBSel.addEventListener('change', () => {
      srcBSel.blur();
      if (ctx.state.comparingOriginal) { syncModifierCard(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(srcBKey, Number(srcBSel.value), { isFinal: true });
    });

    const onConst = (isFinal) => {
      if (ctx.state.comparingOriginal) { syncModifierCard(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(constKey, Number(constInput.value), { isFinal });
    };
    constInput.addEventListener('input', () => onConst(false));
    constInput.addEventListener('change', () => onConst(true));
    constInput.addEventListener('dblclick', () => {
      if (ctx.state.comparingOriginal) return;
      constInput.value = '64';
      onConst(true);
    });

    card.append(hdr, sels, constInput);
    dom.modifierGrid.appendChild(card);
    modifierUi.push({ card, srcASel, opSel, srcBSel, constInput, constVal, srcAKey, srcBKey, opKey, constKey });
  }
}

function syncModifierCard(active, i) {
  const ui = modifierUi[i];
  if (!ui) return;
  const sourceA = getParamValue(active, ui.srcAKey);
  const operation = getParamValue(active, ui.opKey);
  const sourceB = getParamValue(active, ui.srcBKey);
  const constant = getParamValue(active, ui.constKey);
  ui.srcASel.value = String(sourceA);
  ui.opSel.value = String(operation);
  ui.srcBSel.value = String(sourceB);
  ui.constInput.value = String(constant);
  ui.constInput.style.setProperty('--pct', `${(constant / 127) * 100}%`);
  ui.constVal.textContent = `Const ${formatSigned64(constant)}`;
  ui.card.classList.toggle('active', sourceA !== 0 || sourceB !== 0);
}

function syncModifiers(active) {
  for (let i = 0; i < modifierUi.length; i++) {
    syncModifierCard(active, i);
  }
}

function buildArpStepGrid(ctx) {
  if (!dom.arpStepRows) return;
  dom.arpStepRows.innerHTML = '';
  arpStepUi.length = 0;

  const accentLabels = Array.from({ length: 8 }, (_, v) => formatArpAccent(v));
  const lengthLabels = Array.from({ length: 8 }, (_, v) => formatArpStepLength(v));
  const timingLabels = Array.from({ length: 8 }, (_, v) => formatArpStepTiming(v));

  for (let i = 0; i < ARP_STEP_COUNT; i++) {
    const row = document.createElement('div');
    row.className = 'step-row';

    const num = document.createElement('span');
    num.className = 'step-num';
    num.textContent = String(i + 1).padStart(2, '0');

    const stepSel = document.createElement('select');
    stepSel.setAttribute('aria-label', `Arp Step ${i + 1} Type`);
    fillSelectOptions(stepSel, ARP_STEP_TYPES);

    const glideBtn = document.createElement('button');
    glideBtn.type = 'button';
    glideBtn.className = 'step-glide-btn';
    glideBtn.textContent = 'Glide';

    const accentSel = document.createElement('select');
    accentSel.setAttribute('aria-label', `Arp Step ${i + 1} Accent`);
    fillSelectOptions(accentSel, accentLabels);

    const lenSel = document.createElement('select');
    lenSel.setAttribute('aria-label', `Arp Step ${i + 1} Length`);
    fillSelectOptions(lenSel, lengthLabels);

    const timeSel = document.createElement('select');
    timeSel.setAttribute('aria-label', `Arp Step ${i + 1} Timing`);
    fillSelectOptions(timeSel, timingLabels);

    const stepKey = arpStepParamKey(i, 'step');
    const glideKey = arpStepParamKey(i, 'glide');
    const accentKey = arpStepParamKey(i, 'accent');
    const lenKey = arpStepParamKey(i, 'length');
    const timeKey = arpStepParamKey(i, 'timing');

    stepSel.addEventListener('change', () => {
      stepSel.blur();
      if (ctx.state.comparingOriginal) { syncArpStepRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(stepKey, Number(stepSel.value), { isFinal: true });
    });
    glideBtn.addEventListener('click', () => {
      if (ctx.state.comparingOriginal) return;
      ctx.onParamEdit(glideKey, ctx.getParam(glideKey) ? 0 : 1, { isFinal: true });
    });
    accentSel.addEventListener('change', () => {
      accentSel.blur();
      if (ctx.state.comparingOriginal) { syncArpStepRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(accentKey, Number(accentSel.value), { isFinal: true });
    });
    lenSel.addEventListener('change', () => {
      lenSel.blur();
      if (ctx.state.comparingOriginal) { syncArpStepRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(lenKey, Number(lenSel.value), { isFinal: true });
    });
    timeSel.addEventListener('change', () => {
      timeSel.blur();
      if (ctx.state.comparingOriginal) { syncArpStepRow(ctx.displayedPatch(), i); return; }
      ctx.onParamEdit(timeKey, Number(timeSel.value), { isFinal: true });
    });

    row.append(num, stepSel, glideBtn, accentSel, lenSel, timeSel);
    dom.arpStepRows.appendChild(row);
    arpStepUi.push({ row, stepSel, glideBtn, accentSel, lenSel, timeSel, stepKey, glideKey, accentKey, lenKey, timeKey });
  }
}

function syncArpStepRow(active, i, patLen = getParamValue(active, PARAM_BY_KEY.get('arpeggiatorpatternlength')) + 1) {
  const ui = arpStepUi[i];
  if (!ui) return;
  ui.stepSel.value = String(getParamValue(active, ui.stepKey));
  ui.glideBtn.classList.toggle('active', Boolean(getParamValue(active, ui.glideKey)));
  ui.accentSel.value = String(getParamValue(active, ui.accentKey));
  ui.lenSel.value = String(getParamValue(active, ui.lenKey));
  ui.timeSel.value = String(getParamValue(active, ui.timeKey));
  ui.row.classList.toggle('dimmed', i >= patLen);
}

function syncArpStepGrid(active) {
  const patLen = getParamValue(active, PARAM_BY_KEY.get('arpeggiatorpatternlength')) + 1;
  for (let i = 0; i < arpStepUi.length; i++) {
    syncArpStepRow(active, i, patLen);
  }
}

// ==================== FOLLOW KNOBS (INCOMING 10-BYTE SNDP) ====================
function handleIncomingSNDP(ctx, msg) {
  if (!ctx.state.followKnobs || ctx.state.bankTransferActive || ctx.state.comparingOriginal) return false;

  const { index, rawVal } = msg;
  const patch = ctx.state.patch;
  if (index < 0 || index >= patch.bytes.length) return false;
  patch.bytes[index] = rawVal;
  if (index >= 363 && index < 379) {
    const ch = rawVal >= 0x20 && rawVal <= 0x7e ? String.fromCharCode(rawVal) : ' ';
    const chars = normalizeHardwareName(patch.name).split('');
    chars[index - 363] = ch;
    patch.name = chars.join('').trim();
    ctx.markScratchChanged();
    ctx.flashFollowKnobsLed();
    return true;
  }

  const matchingParams = PARAMS_BY_BYTE.get(index)?.filter((p) => !p.customUi);
  if (matchingParams && matchingParams.length > 0) {
    for (const p of matchingParams) {
      ctx.paramControls.deleteStash(p.key);
      ctx.paramControls.syncOne(p.key, getParamValue(patch, p));
      if (COMPANION_DISPLAY[p.key]) {
        const compKey = COMPANION_DISPLAY[p.key];
        ctx.paramControls.syncOne(compKey, getParamValue(patch, PARAM_BY_KEY.get(compKey)));
      }
    }
    if (index === 128 || index === 144 || index === 58) {
      refreshFxVisibility(ctx, { syncVisible: true, active: patch });
    }
    if (index === 323) {
      syncArpStepGrid(patch);
    }
    refreshHeroPillsAndSummary(ctx, patch);
    ctx.refreshEnvelopes();
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();

    const fx1Type = getParamValue(patch, PARAM_BY_KEY.get('effect1type'));
    const fx2Type = getParamValue(patch, PARAM_BY_KEY.get('effect2type'));
    const logged =
      matchingParams.find((p) => !p.fxSlot || p.fxTypes.includes(p.fxSlot === 1 ? fx1Type : fx2Type)) ||
      matchingParams[matchingParams.length - 1];
    ctx.logMidi(
      'rx',
      `Knob ${logged.shortName} (#${index}) = ${formatParamValue(logged, getParamValue(patch, logged), patch)}`
    );
  } else if (index >= 245 && index <= 260) {
    syncModifiers(patch);
    refreshHeroPillsAndSummary(ctx, patch);
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();
    ctx.logMidi('rx', `Knob Modifier (#${index}) = ${rawVal}`);
  } else if (index >= 261 && index <= 308) {
    syncModMatrix(patch);
    refreshHeroPillsAndSummary(ctx, patch);
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();
    ctx.logMidi('rx', `Knob Mod Matrix (#${index}) = ${rawVal}`);
  } else if (index >= 327 && index <= 358) {
    syncArpStepGrid(patch);
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
    ctx.flashFollowKnobsLed();
    ctx.logMidi('rx', `Knob Arp Pattern (#${index}) = ${rawVal}`);
  } else {
    ctx.refreshSysExPreview();
    ctx.syncDirtyAndPersist();
  }
  return true;
}

// ==================== ENGINE DRIVER ====================
const engine = createEditorEngine({
  meta: {
    windowName: 'webmidi-editor-blofeld',
    synthName: 'Blofeld',
    hostSynthName: 'Waldorf Blofeld',
    filePrefix: 'blofeld',
    defaultGroupLabel: 'Blofeld Group',
    prefsStorageKey: 'waldorf-blofeld-editor-prefs-v1',
    defaultChannel: 1,
    portNameMatch: /blofeld/i,
    readyLogMessage: 'Web MIDI SysEx access granted (Waldorf Blofeld SNDD/SNDP ready)',
    logCompactThreshold: 18,
    nameInputId: 'hw-name-input',
    supportsFollowKnobs: true,
    followKnobsOnMsg: 'Follow Knobs ON (listening for SNDP SysEx)',
    persistScratchDebounceMs: 250,
    syxInvalidMessage: 'No valid 392-byte Blofeld SysEx patches found',
    auditionTooltip:
      'Send directly to Blofeld Edit Buffer (7Fh 00h) without modifying flash or your working group',
    sysexCopyLabel: '392-byte SysEx hex',
  },

  chrome: {
    brandBadge: 'BLO',
    brandPrefix: 'WALDORF',
    brandAccent: 'BLOFELD',
    subtitle: 'Wavetable & VA Synthesizer · Web MIDI SysEx & Patch Group Editor',
    midiInTitle: 'Connect to Blofeld MIDI OUT (for Fetch & Follow Knobs)',
    midiOutTitle: 'Connect to Blofeld MIDI IN',
    midiChannelTitle: 'MIDI Channel for Qwerty Play & Program Changes (Blofeld defaults to Channel 1)',
    initialLedDigits: 'A001',
    patchNameTitle: 'Patch name (first 16 ASCII chars stored on Blofeld; full name kept in your group file)',
    fetchBtnTitle: "Fetch any patch (A001–H128) or Blofeld's live edit buffer into the scratch patch",
    resendBtnTitle: "Re-send the scratch patch to Blofeld's live edit buffer",
    storeToBtnTitle: 'Choose any Blofeld slot (A001–H128) to save or store the scratch patch',
    followKnobsTitle: 'Animate sliders live when turning knobs on Blofeld',
    importSyxTitle: 'Import a single or multi-patch Blofeld .syx file into the scratch patch',
    initialStatusText: 'Ready · Edit Buffer live',
    sidebarAriaLabel: '16-Slot Patch Group Manager',
    eyebrow: 'PATCH GROUP (16 SLOTS)',
    filenamePlaceholder: 'blofeld-group.json',
    rangeSelectTitle: 'Switch to any 16-slot Blofeld range (A001–H128)',
    storeBankTitle: 'Store all populated slots in this 16-slot group to Blofeld flash (Option-click to Store Group To… a different range)',
    fetchBankTitle: 'Fetch all 16 slots in the current bank range from Blofeld',
    exportBankSyxTitle: 'Export populated slots in this group as a multi-patch .syx file',
    monitor: {
      byteCountText: '392 bytes',
      headerHtml: 'Scratch Patch SysEx Dump (Edit Buffer <code>7F 00</code> &middot; Checksum <code id="sysex-checksum">--</code>)',
    },
    storeDialog: {
      title: 'Store Patch to Blofeld Bank',
      subtitle: 'Writes to Blofeld flash memory (A001–H128) and updates your sidebar if inside the active 16-slot group.',
      bankLabel: 'Bank (A–H)',
      patchLabel: 'Patch (001–128)',
      hintHtml: 'Blofeld preserves all 383 patch bytes losslessly (including Osc 3, Mod Matrix, Env 3/4, and Arp) and stores the first 16 ASCII characters of the patch name.',
    },
    storeGroupDialog: {
      subtitle: 'Write all non-empty slots in this 16-slot group to any Blofeld bank range (A001–H128).',
      hintHtml: 'Paces flash writes cleanly across the selected 16-slot range.',
    },
    fetchDialog: {
      title: 'Fetch from Blofeld',
      subtitle: 'Read any preset (A001–H128) or the live Edit Buffer from Blofeld into Scratch.',
      bankLabel: 'Bank (A–H)',
      patchLabel: 'Patch (001–128)',
      selectOnlyLabel: 'Select on Blofeld',
      selectOnlyTitle: 'Send Bank Select (CC32) + Program Change to Blofeld without changing Scratch',
      editBufTitle: 'Request current Sound Mode Edit Buffer (7Fh 00h)',
    },
    archiveBrowserSubtitle: 'Audition old patches straight into the Blofeld Edit Buffer (7Fh 00h) or pull favorites into your active 16-slot patch group.',
    setupGuide: {
      title: 'Waldorf Blofeld — Global MIDI Setup',
      intro: 'Check these settings in the Blofeld Global menu (press Shift + Global):',
      actions: [
        '<strong>Global → MIDI Channel</strong> — match <strong>Channel</strong> in the top bar (or set to <code>Omni</code>).',
        '<strong>Global → Device ID</strong> — leave at <code>0</code> (or broadcast <code>7Fh</code>) so SysEx dumps and edits are accepted.',
        '<strong>Global → Ctrl Receive = On</strong> — enables live parameter edits; set <strong>Ctrl Send = SysEx</strong> (or <code>Ctl+SysEx</code>) for <strong>Follow Knobs</strong>.',
      ],
      logHint: 'Blofeld setup: Global Ctrl Receive=On · Device ID=0 · match MIDI Channel · Ctrl Send=SysEx for Follow Knobs',
    },
    stashTitle: 'Archive Group & Start Fresh 16',
    stashSubtitle: 'Saves a dated snapshot to your local Group Archive, optionally saves a backup copy to disk, and starts a fresh 16-slot patch group.',
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'OSCILLATORS & MIX (WAVETABLE / VA)',
          bodyClass: 'osc-tri-layout',
          headerButton: {
            id: 'btn-one-osc-mode',
            label: '1-Osc Mode',
            title: 'Solo Osc 1 (mute Osc 2 & Noise) for clean single-oscillator shaping',
          },
          subpanels: [
            { title: 'Oscillator 1 & Noise & Glide', pillsId: 'pills-osc1', items: [{ id: 'ctrl-osc1' }] },
            { title: 'Oscillator 2', pillsId: 'pills-osc2', items: [{ id: 'ctrl-osc2' }] },
          ],
        },
        {
          role: 'amp',
          title: 'AMPLIFIER & VOICE',
          tag: 'AMP ENV · UNISONO',
          subpanels: [
            {
              title: 'Amp Envelope (Env 2)',
              pillsId: 'pills-env2',
              envSvgId: 'svg-env2',
              items: [{ id: 'ctrl-env2' }, { kind: 'divider' }, { id: 'ctrl-amp' }],
            },
          ],
        },
        {
          role: 'lfo',
          title: 'LFO 1 & MOD LANES',
          tag: 'LFO 1 · HARDWIRED MODS',
          subpanels: [
            { title: 'LFO 1', pillsId: 'pills-lfo1', items: [{ id: 'ctrl-lfo1' }] },
            { title: 'Dedicated Mod Lanes (Source → Target)', items: [{ id: 'ctrl-mod', layout: 'grid2' }] },
          ],
        },
        {
          role: 'filter',
          title: 'FILTER 1 & FILTER ENV (ENV 1)',
          tag: 'PPG / LP / BP / COMB & DRIVE',
          bodyClass: 'filter-layout',
          subpanels: [
            { title: 'Filter 1 & Drive', pillsId: 'pills-filter1', items: [{ id: 'ctrl-filter1' }] },
            { title: 'Filter Envelope (Env 1)', pillsId: 'pills-env1', envSvgId: 'svg-env1', items: [{ id: 'ctrl-env1' }] },
          ],
        },
        {
          role: 'fx',
          title: 'EFFECTS (FX 1 & FX 2)',
          span: true,
          tag: 'CHORUS · FLANGER · PHASER · DRIVE · DELAY · REVERB',
          bodyClass: 'deep-grid-2',
          subpanels: [
            {
              title: 'Effect 1 (Insert / Modulation & Drive)',
              items: [
                { id: 'ctrl-fx1-head' },
                { kind: 'divider' },
                { id: 'ctrl-fx1-params', layout: 'grid2' },
                { kind: 'note', id: 'fx1-bypass-note', className: 'fx-bypass-note', text: 'Effect 1 bypassed — choose an algorithm above to edit its parameters.' },
              ],
            },
            {
              title: 'Effect 2 (Mod, Drive, Delay & Reverb)',
              items: [
                { id: 'ctrl-fx2-head' },
                { kind: 'divider' },
                { id: 'ctrl-fx2-params', layout: 'grid2' },
                { kind: 'note', id: 'fx2-bypass-note', className: 'fx-bypass-note', text: 'Effect 2 bypassed — choose an algorithm above to edit its parameters.' },
              ],
            },
          ],
        },
      ],
      deepDive: {
        summary: 'Deep Dive — Full Blofeld Engine (Osc 3, Filter 2, LFOs 1–3, Envs 1–4, Mod Matrix, Arp)',
        badgeId: 'deep-summary-badge',
        badgeInitial: 'All parameters neutral',
        tabs: [
          {
            id: 'tab-dd-osc',
            label: 'Oscillators & Mixer',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Oscillator 1 Extras', items: [{ id: 'ctrl-dd-osc1' }] },
              { title: 'Oscillator 2 Extras', items: [{ id: 'ctrl-dd-osc2' }] },
              { title: 'Oscillator 3 (Full)', items: [{ id: 'ctrl-dd-osc3' }] },
              { title: 'Mixer Balances, Ring Mod, Glide & Voice', items: [{ id: 'ctrl-dd-mix' }] },
            ],
          },
          {
            id: 'tab-dd-filter',
            label: 'Filters & Amp',
            gridClass: 'deep-grid-3',
            subpanels: [
              { title: 'Filter 1 Extras', items: [{ id: 'ctrl-dd-filter1' }] },
              { title: 'Filter 2 (Full)', items: [{ id: 'ctrl-dd-filter2' }] },
              { title: 'Filter Routing & Amp Extras', items: [{ id: 'ctrl-dd-routing' }] },
            ],
          },
          {
            id: 'tab-dd-lfo',
            label: 'LFOs (1–3)',
            gridClass: 'deep-grid-3',
            subpanels: [
              { title: 'LFO 1 Advanced', items: [{ id: 'ctrl-dd-lfo1' }] },
              { title: 'LFO 2 (Full)', items: [{ id: 'ctrl-dd-lfo2' }] },
              { title: 'LFO 3 (Full)', items: [{ id: 'ctrl-dd-lfo3' }] },
            ],
          },
          {
            id: 'tab-dd-env',
            label: 'Envelopes (1–4)',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Filter Envelope (Env 1) Advanced', items: [{ id: 'ctrl-dd-env1' }] },
              { title: 'Amp Envelope (Env 2) Advanced', items: [{ id: 'ctrl-dd-env2' }] },
              { title: 'Envelope 3 (Assignable)', envSvgId: 'svg-env3', items: [{ id: 'ctrl-dd-env3' }] },
              { title: 'Envelope 4 (Assignable)', envSvgId: 'svg-env4', items: [{ id: 'ctrl-dd-env4' }] },
            ],
          },
          {
            id: 'tab-dd-mod',
            buttonId: 'tab-btn-mod',
            label: 'Mod Matrix & Modifiers',
            blocks: [
              {
                kind: 'table',
                headerClass: 'mod-matrix-header',
                columns: ['Slot', 'Source', 'Amount (−64 .. +63)', 'Destination', ''],
                rowsId: 'mod-matrix-rows',
                rowsClass: 'mod-matrix-rows',
              },
              { kind: 'heading', text: 'Math Modifiers (M1–M4)' },
              { kind: 'container', id: 'modifier-grid', className: 'modifier-grid' },
            ],
          },
          {
            id: 'tab-dd-arp',
            buttonId: 'tab-btn-arp',
            label: 'Arpeggiator',
            blocks: [
              { kind: 'subpanel', title: 'Arpeggiator Global Controls', items: [{ id: 'ctrl-dd-arp', layout: 'grid2' }] },
              { kind: 'heading', text: '16-Step User Pattern (Active when Pattern = User)' },
              {
                kind: 'table',
                headerClass: 'step-grid-header',
                columns: ['Step', 'Type', 'Glide', 'Accent', 'Length', 'Timing'],
                rowsId: 'arp-step-rows',
                rowsClass: 'step-grid-rows',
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
      const bank = memory.isWritableOrigin(origin) ? origin.bank : 0;
      const num = memory.isWritableOrigin(origin) ? origin.patchNum : 0;
      const bytes = encodePatchSysEx(patch, bank, num, { toEditBuffer: false });
      const slug = sanitizeFilename(patch.name || 'blofeld-patch');
      return { bytes, filename: `blofeld-${formatSlotCode(bank, num)}-${slug}.syx` };
    },
    encodePreviewSyx: (patch) => {
      const bytes = encodePatchSysEx(patch, 0, 0, { toEditBuffer: true });
      return {
        bytes,
        byteCountText: `${bytes.length} bytes`,
        checksumText: toHex([bytes[390]]),
      };
    },
  },

  params: {
    list: PARAMETERS,
    getBadgeText: (p) => `#${p.byte}`,
    getTooltip: (p, { isSlider }) =>
      `Byte #${p.byte}: ${p.name}${p.hint ? ' — ' + p.hint : ''}${isSlider ? ' · Double-click to reset' : ''}`,
    formatValue: formatParamValue,
    getValue: getParamValue,
    setValue: setParamValue,
    onAfterEdit: (ctx, key) => {
      const def = PARAM_BY_KEY.get(key);
      if (def?.modSlot !== undefined) {
        syncModMatrixRow(ctx.displayedPatch(), def.modSlot);
      } else if (def?.modifierIdx !== undefined) {
        syncModifierCard(ctx.displayedPatch(), def.modifierIdx);
      } else if (def?.arpStep !== undefined) {
        syncArpStepRow(ctx.displayedPatch(), def.arpStep);
      }
      if (COMPANION_DISPLAY[key]) {
        const compKey = COMPANION_DISPLAY[key];
        ctx.paramControls.syncOne(compKey, getParamValue(ctx.state.patch, PARAM_BY_KEY.get(compKey)));
      }
      if (key === 'effect1type' || key === 'effect2type' || key === 'unisono') {
        refreshFxVisibility(ctx, { syncVisible: true });
      }
      if (key === 'arpeggiatorpatternlength') {
        syncArpStepGrid(ctx.displayedPatch());
      }
      refreshHeroPillsAndSummary(ctx);
    },
  },

  envelopes: [
    { elementId: 'svg-env1', max: 127, color: '#38bdf8', keys: ['envelope1attack', 'envelope1decay', 'envelope1sustain', 'envelope1release'] },
    { elementId: 'svg-env2', max: 127, color: '#4ade80', keys: ['envelope2attack', 'envelope2decay', 'envelope2sustain', 'envelope2release'] },
    { elementId: 'svg-env3', max: 127, color: '#ff9f24', keys: ['envelope3attack', 'envelope3decay', 'envelope3sustain', 'envelope3release'] },
    { elementId: 'svg-env4', max: 127, color: '#a78bfa', keys: ['envelope4attack', 'envelope4decay', 'envelope4sustain', 'envelope4release'] },
  ],

  initTemplates: [
    { buttonId: 'btn-init-saw', label: 'Init Saw', title: 'Clean 1-Oscillator Sawtooth init', create: () => createInitPatch('saw') },
    { buttonId: 'btn-init-wt', buttonLabel: 'Init WT', label: 'Init Wavetable', title: 'Dual-oscillator PPG Wavetable init', create: () => createInitPatch('wavetable') },
    { buttonId: 'btn-init-pad', label: 'Init Pad', title: 'Warm detuned Wavetable + Chorus + Reverb Pad', create: () => createInitPatch('pad') },
  ],

  oneOscMode: {
    buttonId: 'btn-one-osc-mode',
    apply: (ctx) => {
      for (const key of ['osc2level', 'noiselevel']) {
        ctx.onParamEdit(key, 0, { isFinal: true });
      }
      ctx.setActionStatus('1-Osc Mode: muted Osc 2 & Noise', 'ok');
    },
  },

  randomize: () => {
    const randInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const patch = createInitPatch('saw');
    patch.name = `RND ${String(randInt(100, 999))}`;
    const set = (key, val) => setParamValue(patch, PARAM_BY_KEY.get(key), val);

    set('osc1shape', Math.random() < 0.3 ? randInt(1, 4) : randInt(5, 72));
    set('osc1pulsewidth', randInt(8, 120));
    set('osc1octave', [3, 4, 4, 5][randInt(0, 3)]);
    set('osc1level', randInt(90, 127));
    set('osc2shape', Math.random() < 0.3 ? randInt(1, 4) : randInt(5, 72));
    set('osc2pulsewidth', randInt(8, 120));
    set('osc2octave', [3, 4, 4, 5][randInt(0, 3)]);
    set('osc2semitone', [64, 64, 64, 71][randInt(0, 3)]);
    set('osc2detune', randInt(54, 74));
    set('osc2level', randInt(40, 120));
    set('noiselevel', Math.random() < 0.7 ? 0 : randInt(6, 36));
    set('oscglide', 0);
    set('filter1type', [1, 1, 2, 11][randInt(0, 3)]);
    set('filter1cutoff', randInt(32, 112));
    set('filter1resonance', randInt(0, 58));
    set('filter1drive', Math.random() < 0.6 ? 0 : randInt(10, 48));
    set('filter1envamount', randInt(44, 108));
    set('envelope1attack', randInt(0, 36));
    set('envelope1decay', randInt(24, 88));
    set('envelope1sustain', randInt(10, 90));
    set('envelope1release', randInt(18, 72));
    set('envelope2attack', randInt(0, 28));
    set('envelope2decay', randInt(28, 86));
    set('envelope2sustain', randInt(55, 127));
    set('envelope2release', randInt(18, 72));
    set('amplifiervolume', 112);
    set('lfo1shape', randInt(0, 3));
    set('lfo1speed', randInt(20, 74));
    set('osc1pwmsource', 1);
    set('osc1pwmamount', Math.random() < 0.4 ? 64 : randInt(48, 88));
    set('oscpitchsource', 1);
    set('oscpitchamount', Math.random() < 0.7 ? 64 : randInt(58, 70));
    set('filter1modsource', 1);
    set('filter1modamount', Math.random() < 0.5 ? 64 : randInt(46, 84));
    set('effect1type', Math.random() < 0.4 ? 0 : [1, 2, 3][randInt(0, 2)]);
    set('effect1mix', randInt(20, 56));
    set('effect2type', Math.random() < 0.35 ? 0 : [6, 7, 8][randInt(0, 2)]);
    set('effect2mix', randInt(16, 48));
    writeNameToBytes(patch.bytes, patch.name);

    return {
      patch,
      originLabel: `Random · ${patch.name}`,
      statusMsg: `Generated musical random patch "${patch.name}"`,
    };
  },

  midi: {
    editThrottleMs: 22,
    groupStoreDelayMs: 260,
    groupFetchTimeoutMs: 1000,
    groupFetchDelayMs: 180,
    groupFetchRetries: 2,
    groupFetchRetryDelayMs: 250,

    encodeParamMessages: (_ctx, patchObj, param) => {
      const msg = encodeParamMessages(patchObj, param);
      if (!msg) return null;
      const val = getParamValue(patchObj, param);
      return {
        messages: msg,
        description: `SNDP #${param.byte} ${param.shortName} = ${formatParamValue(param, val, patchObj)}`,
      };
    },

    sendLiveScratch: (ctx, patchObj, { label = '', quiet = false } = {}) => {
      if (!ctx.state.midiOut) {
        if (!quiet) ctx.ensureMidiOut();
        return false;
      }
      const sysex = encodePatchSysEx(patchObj, 0, 0, { toEditBuffer: true });
      const desc = label
        ? `SNDD Edit Buffer (7F 00) — ${label}`
        : `SNDD Edit Buffer (7F 00) "${patchObj.name || 'Init'}"`;
      if (!ctx.sendRawMidi(sysex, desc)) return false;
      ctx.clearEditThrottle();
      if (!quiet) ctx.setActionStatus(`Sent "${patchObj.name || 'patch'}" to Blofeld Edit Buffer`, 'ok');
      return true;
    },

    storeSlotToHardware: (ctx, addr, hwPatch, { name, isEmpty, isGroupStore }) => {
      if (addr.bank < 0 || addr.bank >= NUM_BANKS || addr.patchNum < 0 || addr.patchNum >= PATCHES_PER_BANK) {
        return false;
      }
      const code = formatSlotCode(addr.bank, addr.patchNum);
      const sysex = encodePatchSysEx(hwPatch, addr.bank, addr.patchNum, { toEditBuffer: false });
      const prefix = isGroupStore ? 'Group Store ->' : 'Store SNDD ->';
      return ctx.sendRawMidi(
        sysex,
        `${prefix} ${code} ${isEmpty ? '(empty/Init)' : `"${name || 'Init'}"`}`
      );
    },

    requestPatch: (ctx, { bank, patchNum, code }, { isGroupFetch }) => {
      const lbl = code || formatSlotCode(bank, patchNum);
      ctx.sendRawMidi(
        encodeRequestPatch(bank, patchNum),
        isGroupFetch ? `Group Fetch Req ${lbl}` : `SNDR Request ${lbl}`
      );
    },

    requestEditBuffer: (ctx) => {
      ctx.sendRawMidi(encodeRequestEditBuffer(), 'SNDR Request Edit Buffer (7F 00)');
      return 'Edit Buffer';
    },

    selectOnSynth: (ctx, { bank, patchNum }) => {
      const msgs = encodeBankAndProgramChange(ctx.state.channel, bank, patchNum);
      ctx.sendRawMidi(msgs[0], `Bank Select CC32 = ${BANK_LETTERS[bank]}`);
      ctx.sendRawMidi(msgs[1], `Program Change -> ${formatSlotCode(bank, patchNum)}`);
      ctx.setActionStatus(`Selected ${formatSlotCode(bank, patchNum)} on Blofeld (Scratch unchanged)`, 'ok');
    },

    matchGroupFetchReply: (decoded, addr) =>
      Boolean(decoded && !decoded.isEditBuffer && decoded.bank === addr.bank && decoded.patchNum === addr.patchNum),

    extractFetchedSlot: (decoded, addr) => ({
      empty: false,
      patch: decoded.patch,
      name: decoded.patch.name || `Patch ${addr.code}`,
    }),

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0 || data[0] >= 0xf8) return false;

      if (data[0] === 0xf0) {
        const sndd = decodePatchSysEx(data);
        if (sndd) {
          const cksumNote = sndd.checksumOk ? '' : ' [checksum mismatch]';
          const code = formatSlotCode(sndd.bank, sndd.patchNum);
          const label = sndd.isEditBuffer
            ? `Edit Buffer "${sndd.patch.name}"${cksumNote}`
            : `Patch ${code} "${sndd.patch.name}"${cksumNote}`;
          ctx.logMidi('rx', `Received SNDD ${label}`, data);

          if (ctx.resolveGroupFetch(sndd)) return true;

          const origin = sndd.isEditBuffer
            ? memory.makeNonSlotOrigin('editbuf', `Edit Buffer${sndd.patch.name ? ' · ' + sndd.patch.name : ''}`)
            : memory.makeSlotOrigin({ bank: sndd.bank, patchNum: sndd.patchNum }, sndd.patch.name);

          ctx.handleFetchedPatch({
            patch: sndd.patch,
            origin,
            isLiveSlot: sndd.isEditBuffer,
            checksumOk: sndd.checksumOk,
            statusMsg: `Fetched ${label} into Scratch`,
          });
          return true;
        }

        const sndp = decodeParamSysEx(data);
        if (sndp) {
          return handleIncomingSNDP(ctx, sndp);
        }

        ctx.logMidi('rx', `SysEx (${data.length} bytes)`, data);
        return false;
      }

      if ((data[0] & 0xf0) === 0xc0 && data.length >= 2) {
        const ch = (data[0] & 0x0f) + 1;
        ctx.logMidi('rx', `Program Change Ch ${ch} -> ${String((data[1] & 0x7f) + 1).padStart(3, '0')}`, data);
      }
      return false;
    },
  },

  ui: {
    buildCustomControls: (ctx) => {
      bindCustomDom();
      buildModMatrix(ctx);
      buildModifiers(ctx);
      buildArpStepGrid(ctx);
    },
    syncCustomControls: (ctx, active) => {
      refreshFxVisibility(ctx, { active });
      syncModMatrix(active);
      syncModifiers(active);
      syncArpStepGrid(active);
      refreshHeroPillsAndSummary(ctx, active);
    },
  },
});

engine.boot();
