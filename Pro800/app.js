import {
  PARAMETERS,
  PARAM_BY_KEY,
  PARAM_BY_CC_MSB,
  PARAM_BY_CC_LSB,
  PARAM_BY_CC_STEP,
  MAX_14BIT,
  SCRATCH_SLOT,
  MAX_USER_SLOT,
  BANK_LETTERS,
  EMPTY_SENTINEL_NAME,
  isEmptySentinelName,
  clampParam,
  getParamValue,
  setParamValue,
  formatParamValue,
  formatSlotCode,
  normalizeHardwareName,
  createInitPatch,
  clonePatch,
  encodePatchSysEx,
  decodePatchSysEx,
  decodeAckSysEx,
  decodeEmptySlotSysEx,
  encodeRequestPatch,
  encodeVersionRequest,
  decodeVersionResponse,
  encodeBankAndProgramChange,
  encodeContinuousCCPair,
  decodeContinuousCCMsb,
  applyContinuousCCLsb,
  encodeParamCCs,
  encodeParamMessages,
  decodeSteppedCCValue,
} from './pro800-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';

const { RAM_GROUPS, sanitizeFilename } = bankStoreMod;

const memory = createMemoryMap({
  banks: 4,
  patchesPerBank: 100,
  bankNames: BANK_LETTERS,
  ranges: RAM_GROUPS,
  slotKind: ({ id }) => (id === SCRATCH_SLOT ? 'scratch' : 'user'),
  formatCode: ({ id }) => formatSlotCode(id),
  emptyOriginLabel: (s) => `${s.code} · (Empty)`,
  nonSlotLed: { digits: 'D99', scratchBadge: 'SCR', badgeClass: 'rom' },
});

const dom = {};

// Gentle CC pacing + Pro-800 11-bit (0xF000 | lsb<<5) tracking
// Pro-800 FW 1.4.6 anti-zipper slews coarse MSB jumps at ~1.8 ms per MSB step,
// overwriting any Fine LSB that arrives before the slew finishes.
const CC_MIN_INTERVAL_MS = 20;
const LSB_SLEW_BASE_MS = 25;
const LSB_SLEW_PER_MSB_MS = 2.4;

const ccThrottle = new Map();
const hwCcState = new Map();
const incomingMsbTime = new Map(); // ccMsb -> timestamp (guards CC 80 Subdivision quirk)
const pendingUiKeys = new Set();

let uiRafId = null;
let pendingFetchSlot = null;
let pendingScratchPcTimer = null;

function clearPendingLsbTimers() {
  for (const st of hwCcState.values()) {
    if (st.lsbTimer) {
      clearTimeout(st.lsbTimer);
      st.lsbTimer = null;
    }
  }
}

function clearCcThrottle() {
  for (const entry of ccThrottle.values()) {
    if (entry.timer) clearTimeout(entry.timer);
  }
  ccThrottle.clear();
  clearPendingLsbTimers();
}

function syncHwCcStateFromPatch(patch) {
  clearPendingLsbTimers();
  hwCcState.clear();
  if (!patch?.params) return;
  for (const p of PARAMETERS) {
    if (p.kind === 'u16') {
      const pair = encodeContinuousCCPair(patch.params[p.key] ?? p.def);
      hwCcState.set(p.key, {
        top4: pair.top4,
        msb: pair.msb,
        lsb: pair.lsb,
        exactMax: pair.exactMax,
        lsbTimer: null,
      });
    }
  }
}

function sendParamLiveNow(ctx, key, value, { forceFull = false } = {}) {
  const p = PARAM_BY_KEY.get(key);
  if (!p || !ctx.state.midiOut) return;

  if (p.kind === 'u16') {
    const ch = Math.max(1, Math.min(16, Math.round(Number(ctx.state.channel) || 1))) - 1;
    const pair = encodeContinuousCCPair(value);
    const prev = hwCcState.get(key);
    if (prev?.lsbTimer) {
      clearTimeout(prev.lsbTimer);
      prev.lsbTimer = null;
    }

    if (
      !forceFull &&
      prev &&
      prev.top4 === pair.top4 &&
      prev.lsb === pair.lsb &&
      prev.exactMax === pair.exactMax
    ) {
      return;
    }

    const labelVal = formatParamValue(p, value, ctx.state.patch);
    const needMsb =
      forceFull || !prev || prev.top4 !== pair.top4 || pair.exactMax || prev.exactMax;

    const nextState = {
      top4: pair.top4,
      msb: pair.msb,
      lsb: pair.lsb,
      exactMax: pair.exactMax,
      lsbTimer: null,
    };
    hwCcState.set(key, nextState);

    if (pair.exactMax) {
      const msbMsg = new Uint8Array([0xB0 | ch, p.ccMsb, pair.msb]);
      ctx.sendRawMidi(msbMsg, `${p.shortName} = ${labelVal} (CC${p.ccMsb}=${pair.msb})`);
      return;
    }

    const lsbMsg = new Uint8Array([0xB0 | ch, p.ccLsb, pair.lsb]);
    if (!needMsb) {
      ctx.sendRawMidi(lsbMsg, `${p.shortName} = ${labelVal} (CC${p.ccLsb}=${pair.lsb})`);
      return;
    }

    const msbDelta = prev ? Math.abs(pair.msb - prev.msb) : 127;
    const lsbDelayMs = Math.round(LSB_SLEW_BASE_MS + msbDelta * LSB_SLEW_PER_MSB_MS);
    const msbMsg = new Uint8Array([0xB0 | ch, p.ccMsb, pair.msb]);
    ctx.sendRawMidi(msbMsg, `${p.shortName} = ${labelVal} (CC${p.ccMsb}=${pair.msb})`);
    nextState.lsbTimer = setTimeout(() => {
      nextState.lsbTimer = null;
      ctx.sendRawMidi(lsbMsg, `${p.shortName} = ${labelVal} (CC${p.ccLsb}=${pair.lsb})`);
    }, lsbDelayMs);
    return;
  }

  const msgs = encodeParamCCs(ctx.state.channel, key, value);
  for (const msg of msgs) {
    ctx.sendRawMidi(msg, `${p.shortName} = ${formatParamValue(p, value, ctx.state.patch)} (CC${msg[1]}=${msg[2]})`);
  }
}

function sendParamLiveThrottled(ctx, key, value, { forceFull = false } = {}) {
  const now = performance.now();
  let entry = ccThrottle.get(key);
  if (!entry) {
    entry = { lastSent: 0, timer: null, pending: null, pendingForce: false };
    ccThrottle.set(key, entry);
  }
  const elapsed = now - entry.lastSent;
  if (forceFull || elapsed >= CC_MIN_INTERVAL_MS) {
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.lastSent = now;
    entry.pending = null;
    entry.pendingForce = false;
    sendParamLiveNow(ctx, key, value, { forceFull });
  } else {
    entry.pending = value;
    entry.pendingForce = entry.pendingForce || forceFull;
    if (!entry.timer) {
      entry.timer = setTimeout(() => {
        entry.timer = null;
        if (entry.pending !== null) {
          const v = entry.pending;
          const ff = entry.pendingForce;
          entry.pending = null;
          entry.pendingForce = false;
          entry.lastSent = performance.now();
          sendParamLiveNow(ctx, key, v, { forceFull: ff });
        }
      }, CC_MIN_INTERVAL_MS - elapsed);
    }
  }
}

function selectProgramOnSynth(ctx, slot) {
  if (!ctx.state.midiOut) return false;
  const code = formatSlotCode(slot);
  const [bankMsg, pcMsg] = encodeBankAndProgramChange(ctx.state.channel, slot);
  const ok1 = ctx.sendRawMidi(bankMsg, `Bank Select ${BANK_LETTERS[bankMsg[2]]} (CC0=${bankMsg[2]})`);
  const ok2 = ctx.sendRawMidi(pcMsg, `Program Change ${code} (PC=${pcMsg[1]})`);
  return ok1 && ok2;
}

function flushPendingKnobUi(ctx) {
  uiRafId = null;
  let envTouched = false;
  let syncFreqA = false;
  let syncFreqB = false;
  for (const key of pendingUiKeys) {
    ctx.paramControls.syncOne(key, ctx.state.patch.params[key]);
    if (key.startsWith('vcf') || key.startsWith('vca')) envTouched = true;
    if (key === 'oscAMode') syncFreqA = true;
    if (key === 'oscBMode') syncFreqB = true;
  }
  pendingUiKeys.clear();
  if (syncFreqA) ctx.paramControls.syncOne('freqA', ctx.state.patch.params.freqA);
  if (syncFreqB) ctx.paramControls.syncOne('freqB', ctx.state.patch.params.freqB);
  if (envTouched) ctx.refreshEnvelopes();
  syncHeroPills(ctx, ctx.state.patch);
  ctx.refreshSysExPreview();
  ctx.syncDirtyAndPersist();
}

const PITCH_MODE_LABELS = ['Free', 'Semi', 'Oct', 'Fixed'];
const ARP_MODE_LABELS = ['Off', 'Up', 'Down', 'U/D', 'U+D', 'Asgn', 'Rand'];
const KEY_TRACK_REF_LABELS = ['C1', 'C2', 'C3', 'C4'];
const PB_TARGET_LABELS = ['Off', 'VCO', 'VCF', 'VCA'];

function getUnisonChordIntervals(patch) {
  const chord = patch?.extra?.chord;
  if (!Array.isArray(chord)) return [];
  const intervals = [];
  for (const b of chord) {
    if (b > 0 && b < 128) intervals.push(b);
  }
  return intervals;
}

function syncHeroPills(ctx, active) {
  if (!active?.params) return;
  const pr = active.params;

  // VCO A Pitch Mode (default: 1 = Semi)
  const pVcoA = [];
  if (pr.oscAMode !== 1) {
    const lbl = PITCH_MODE_LABELS[pr.oscAMode] || String(pr.oscAMode);
    pVcoA.push({
      label: lbl,
      tab: 'deep-env',
      tone: pr.oscAMode === 3 ? undefined : 'cyan',
      title: `Osc A Pitch Mode = ${lbl} — click to open Deep Dive`,
    });
  }
  ctx.renderStatusPills(dom.pillsVcoA, pVcoA);

  // VCO B Pitch Mode (default: 1 = Semi)
  const pVcoB = [];
  if (pr.oscBMode !== 1) {
    const lbl = PITCH_MODE_LABELS[pr.oscBMode] || String(pr.oscBMode);
    pVcoB.push({
      label: lbl,
      tab: 'deep-env',
      tone: pr.oscBMode === 3 ? undefined : 'cyan',
      title: `Osc B Pitch Mode = ${lbl} — click to open Deep Dive`,
    });
  }
  ctx.renderStatusPills(dom.pillsVcoB, pVcoB);

  // Noise, Glide & Unison (Voice Spread, Glide Speed, Unison Chord, Arp)
  const pGlobal = [];
  if (pr.voiceSpread === 1) {
    pGlobal.push({ label: 'Spread', tab: 'deep-env', tone: 'cyan', title: 'Voice Spread ON in Deep Dive' });
  }
  if (pr.glideMode === 1) {
    pGlobal.push({ label: 'Glide: Speed', tab: 'deep-env', tone: 'cyan', title: 'Glide Mode = Constant Speed in Deep Dive' });
  }
  if (pr.unison === 1) {
    const intervals = getUnisonChordIntervals(active);
    if (intervals.length > 0) {
      const desc = intervals.map((n) => `+${n}`).join(', ');
      pGlobal.push({ label: 'Chord', tab: 'deep-env', title: `Unison Chord Memory active (${desc} st)` });
    }
  }
  if (pr.arpMode > 0) {
    const arpLbl = ARP_MODE_LABELS[pr.arpMode] || String(pr.arpMode);
    pGlobal.push({ label: `Arp: ${arpLbl}`, tab: 'deep-expr', title: `Arpeggiator = ${arpLbl} in Deep Dive` });
  }
  ctx.renderStatusPills(dom.pillsGlobal, pGlobal);

  // Main LFO (Audio Rate, Vibrato LFO 2, LFO Aftertouch)
  const pLfo = [];
  if (pr.lfoSpeed === 1) {
    pLfo.push({ label: 'Audio Rate', tab: 'deep-vib', title: 'Main LFO Speed Range = Fast (Audio Rate) in Deep Dive' });
  }
  if (pr.vibAmt > 0) {
    pLfo.push({ label: 'Vib', tab: 'deep-vib', tone: 'cyan', title: 'Vibrato LFO (LFO 2) Amount active in Deep Dive' });
  }
  if (pr.lfoAftertouch > 0) {
    pLfo.push({ label: 'LFO AT', tab: 'deep-expr', tone: 'cyan', title: 'LFO Aftertouch depth active in Deep Dive' });
  }
  ctx.renderStatusPills(dom.pillsLfo, pLfo);

  // Low-Pass Filter (Key Track Ref ≠ C3, VCF Aftertouch)
  const pVcf = [];
  if (pr.vcfKeyTrack > 0 && pr.keyTrackRef !== 2) {
    const refLbl = KEY_TRACK_REF_LABELS[pr.keyTrackRef] || String(pr.keyTrackRef);
    pVcf.push({ label: `Ref ${refLbl}`, tab: 'deep-env', tone: 'cyan', title: `Filter Key Track Ref Note = ${refLbl} in Deep Dive` });
  }
  if (pr.vcfAftertouch > 0) {
    pVcf.push({ label: 'VCF AT', tab: 'deep-expr', tone: 'cyan', title: 'VCF Aftertouch depth active in Deep Dive' });
  }
  ctx.renderStatusPills(dom.pillsVcf, pVcf);

  // Filter Envelope (Linear curve, Slow speed)
  const pVcfEnv = [];
  if (pr.feShape === 0) {
    pVcfEnv.push({ label: 'Linear', tab: 'deep-env', tone: 'cyan', title: 'Filter Env Curve = Linear in Deep Dive' });
  }
  if (pr.feSpeed === 1) {
    pVcfEnv.push({ label: 'Slow', tab: 'deep-env', title: 'Filter Env Speed = Slow in Deep Dive' });
  }
  ctx.renderStatusPills(dom.pillsVcfEnv, pVcfEnv);

  // Amp Envelope (Linear curve, Slow speed, VCA Aftertouch, non-default Pitch Bend)
  const pVca = [];
  if (pr.aeShape === 0) {
    pVca.push({ label: 'Linear', tab: 'deep-env', tone: 'cyan', title: 'Amp Env Curve = Linear in Deep Dive' });
  }
  if (pr.aeSpeed === 1) {
    pVca.push({ label: 'Slow', tab: 'deep-env', title: 'Amp Env Speed = Slow in Deep Dive' });
  }
  if (pr.vcaAftertouch > 0) {
    pVca.push({ label: 'VCA AT', tab: 'deep-expr', tone: 'cyan', title: 'VCA Aftertouch depth active in Deep Dive' });
  }
  if (pr.pbTarget !== 1) {
    const pbLbl = PB_TARGET_LABELS[pr.pbTarget] || String(pr.pbTarget);
    pVca.push({ label: `Bend: ${pbLbl}`, tab: 'deep-expr', title: `Pitch Bend Target = ${pbLbl} in Deep Dive` });
  } else if (pr.pbRange !== 2) {
    pVca.push({ label: `Bend ±${pr.pbRange}`, tab: 'deep-expr', tone: 'cyan', title: `Pitch Bend Range = ±${pr.pbRange} semitones in Deep Dive` });
  }
  ctx.renderStatusPills(dom.pillsVca, pVca);
}

function applyIncomingKnobParam(ctx, key, newValue, ccNum, ccVal) {
  const clamped = clampParam(key, newValue);
  if (ctx.state.patch.params[key] === clamped) return;
  ctx.paramControls.deleteStash(key);
  ctx.state.patch.params[key] = clamped;
  pendingUiKeys.add(key);

  if (!uiRafId) {
    uiRafId = requestAnimationFrame(() => flushPendingKnobUi(ctx));
  }
  ctx.flashFollowKnobsLed();

  const p = PARAM_BY_KEY.get(key);
  if (p) ctx.setActionStatus(`Knob: ${p.shortName} = ${formatParamValue(p, clamped, ctx.state.patch)}`);
  ctx.logMidi('rx', `Knob ${p ? p.shortName : key} (CC${ccNum}=${ccVal})`, null);
}

function handleIncomingCC(ctx, ccNum, ccVal) {
  if (!ctx.state.followKnobs || ctx.state.bankTransferActive || ctx.state.comparingOriginal) return false;

  const pMsb = PARAM_BY_CC_MSB.get(ccNum);
  if (pMsb) {
    incomingMsbTime.set(ccNum, performance.now());
    if (pMsb.kind === 'pbRange') {
      applyIncomingKnobParam(ctx, pMsb.key, Math.round(ccVal / 4), ccNum, ccVal);
    } else {
      const scaled = decodeContinuousCCMsb(ccVal);
      const pair = encodeContinuousCCPair(scaled);
      const prev = hwCcState.get(pMsb.key);
      if (prev?.lsbTimer) clearTimeout(prev.lsbTimer);
      hwCcState.set(pMsb.key, {
        top4: pair.top4,
        msb: ccVal,
        lsb: pair.lsb,
        exactMax: pair.exactMax,
        lsbTimer: null,
      });
      applyIncomingKnobParam(ctx, pMsb.key, scaled, ccNum, ccVal);
    }
    return true;
  }

  const pLsb = PARAM_BY_CC_LSB.get(ccNum);
  if (pLsb) {
    // Guard against FW 1.4.6 bug #5: Sync Clock Subdivision transmits CC 80 (0x50)
    // without a preceding CC 8 (Osc A Freq MSB). Ignore standalone CC 80.
    if (ccNum === 80) {
      const lastMsb = incomingMsbTime.get(8) || 0;
      if (performance.now() - lastMsb > 350) return false;
    }
    if (pLsb.kind === 'pbRange') return false;
    const combined = applyContinuousCCLsb(ctx.state.patch.params[pLsb.key], ccVal);
    const pair = encodeContinuousCCPair(combined);
    const prev = hwCcState.get(pLsb.key);
    if (prev?.lsbTimer) clearTimeout(prev.lsbTimer);
    hwCcState.set(pLsb.key, {
      top4: pair.top4,
      msb: pair.msb,
      lsb: pair.lsb,
      exactMax: pair.exactMax,
      lsbTimer: null,
    });
    applyIncomingKnobParam(ctx, pLsb.key, combined, ccNum, ccVal);
    return true;
  }

  const pStep = PARAM_BY_CC_STEP.get(ccNum);
  if (pStep) {
    applyIncomingKnobParam(ctx, pStep.key, decodeSteppedCCValue(pStep, ccVal), ccNum, ccVal);
    return true;
  }
  return false;
}

const engine = createEditorEngine({
  meta: {
    windowName: 'omino-synth-editor-pro800',
    synthName: 'Pro-800',
    hostSynthName: 'Behringer Pro-800',
    filePrefix: 'pro800',
    defaultGroupLabel: 'Pro-800 Group',
    prefsStorageKey: 'behringer-pro800-editor-prefs-v1',
    defaultChannel: 1,
    portNameMatch: /pro[\s-]?800/i,
    readyLogMessage: 'Web MIDI SysEx access granted (Behringer Pro-800 FW 1.4.4+ / 0x6F)',
    logCompactThreshold: 18,
    supportsFollowKnobs: true,
    followKnobsOnMsg: 'Follow Knobs ON (Pro-800 MIDI CC Tx updates web sliders)',
    persistScratchDebounceMs: 250,
    syxInvalidMessage: 'No valid Pro-800 SysEx patches found in file',
    auditionTooltip: 'Send directly to Pro-800 live slot D99 without modifying your working bank',
    sysexCopyLabel: '210-byte Pro-800 SysEx hex',
  },

  chrome: {
    brandBadge: 'P800',
    brandPrefix: 'BEHRINGER',
    brandAccent: 'PRO-800',
    subtitle: '8-Voice Analog Synthesizer · Web MIDI Voice & Patch Group Editor',
    fwBadgeText: 'FW 1.4.4+',
    midiChannelTitle: 'Pro-800 MIDI Channel (defaults to Channel 1)',
    initialLedDigits: 'A00',
    originTitle: 'Where the current scratch patch was loaded from (uses synth slot D99 for live editing; user slots only change when you Store)',
    patchNameTitle: 'Patch name (first 16 ASCII chars stored on Pro-800; full name kept in your group file)',
    fetchBtnTitle: 'Fetch any patch (A00–D99) from Pro-800 into the scratch patch',
    resendBtnTitle: 'Re-send the scratch patch to Pro-800 (uses scratch slot D99)',
    storeToBtnTitle: 'Choose any writable user slot (A00–D98; D99 is used for the scratch patch)',
    initialStatusText: 'Ready · Live editing active (D99 scratch)',
    monitor: {
      byteCountText: '210 bytes (FW 1.4.4+ / 0x6F)',
      headerHtml: 'Scratch Patch SysEx Dump (Reserved Live Slot <code>D99</code> &middot; <code>78 0F 03</code>)',
    },
    storeDialog: {
      title: 'Store Patch to Pro-800',
      subtitle: 'Writes to Pro-800 user slots (A00–D98) and updates the sidebar if inside your active group.',
      bankLabel: 'Bank (A–D)',
      bankOptions: [
        { value: '0', label: 'Bank A (A00–A99)' },
        { value: '1', label: 'Bank B (B00–B99)' },
        { value: '2', label: 'Bank C (C00–C99)' },
        { value: '3', label: 'Bank D (D00–D98)' },
      ],
      patchLabel: 'Patch',
      hintHtml: 'Requires Pro-800 <strong>Firmware 1.4.4+</strong>. Up to 16 ASCII characters are stored on hardware (full 40-char name is kept in your group JSON). Slot <strong>D99</strong> is reserved for live Scratchpad.',
    },
    storeGroupDialog: {
      subtitle: 'Write all slots in this patch group to a Pro-800 slot range (A00–D98).',
      hintHtml: 'Overwrites the chosen slot range on Pro-800. Slot <strong>D99</strong> remains reserved for the live scratch patch.',
    },
    fetchDialog: {
      title: 'Fetch from Pro-800',
      subtitle: 'Read any preset (A00–D99) from Pro-800 via SysEx into Scratch (FW 1.4.4+).',
      bankLabel: 'Bank (A–D)',
      bankOptions: [
        { value: '0', label: 'Bank A (A00–A99)' },
        { value: '1', label: 'Bank B (B00–B99)' },
        { value: '2', label: 'Bank C (C00–C99)' },
        { value: '3', label: 'Bank D (D00–D99)' },
      ],
      patchLabel: 'Patch (00–99)',
      selectOnlyLabel: 'Select on Pro-800',
      selectOnlyTitle: 'Send Bank Select + Program Change on Pro-800 without changing Scratch',
    },
    setupGuide: {
      title: 'Behringer PRO-800 — Front-Panel Setup',
      intro: 'Check these settings on your PRO-800 for smooth SysEx and live CC editing:',
      actions: [
        '<strong>Firmware 1.4.4+</strong> — required for reliable SysEx patch fetch and store (update via SynthTribe if needed).',
        '<strong>MIDI Channel</strong> — set <strong>Channel</strong> in the top bar to match your PRO-800 MIDI Receive Channel.',
      ],
      notes: [
        '<strong>Scratch Slot (D99)</strong> — this editor reserves Slot <code>D99</code> for editing patches.',
        '<strong>Stray Knob Chatter</strong> — if panel pots occasionally transmit phantom CC updates, uncheck <strong>Follow Knobs</strong> in the utility strip.',
      ],
      logHint: 'PRO-800 setup: FW 1.4.4+ · match MIDI Channel · D99 Scratch · toggle Follow Knobs if pots chatter',
    },
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'OSCILLATORS (VCO A & VCO B)',
          bodyClass: 'osc-tri-layout',
          headerButton: {
            id: 'btn-one-osc-mode',
            label: '1-Osc Mode',
            title: 'Mute VCO B for fast single-oscillator sound design',
          },
          subpanels: [
            {
              title: 'VCO A',
              pillsId: 'pills-vcoa',
              items: [
                { section: 'osc', group: 'vcoa' },
                { section: 'osc', group: 'vcoa-waves', layout: 'switches' },
              ],
            },
            {
              title: 'VCO B & Sync',
              pillsId: 'pills-vcob',
              items: [
                { section: 'osc', group: 'vcob' },
                { section: 'osc', group: 'vcob-waves', layout: 'switches' },
              ],
            },
            {
              title: 'Noise, Glide & Unison',
              pillsId: 'pills-global',
              span: true,
              items: [{ section: 'osc', group: 'global', layout: 'grid2' }],
            },
          ],
        },
        {
          role: 'lfo',
          title: 'POLY-MOD & LFO',
          tag: 'CROSS-MOD & MODULATION',
          subpanels: [
            {
              title: 'Poly-Mod',
              items: [
                { section: 'mod', group: 'polymod' },
                { section: 'mod', group: 'polymod-dest', layout: 'switches' },
              ],
            },
            {
              title: 'Main LFO',
              pillsId: 'pills-lfo',
              items: [
                { section: 'mod', group: 'lfo' },
                { section: 'mod', group: 'lfo-dest', layout: 'switches' },
              ],
            },
          ],
        },
        {
          role: 'filter',
          title: 'FILTER & FILTER ENV',
          tag: '24dB/OCT ANALOG VCF',
          bodyClass: 'filter-layout',
          subpanels: [
            { title: 'Low-Pass Filter', pillsId: 'pills-vcf', items: [{ section: 'filter', group: 'core' }] },
            { title: 'Filter Envelope', pillsId: 'pills-vcf-env', envSvgId: 'env-svg-vcf', items: [{ section: 'filter', group: 'env' }] },
          ],
        },
        {
          role: 'amp',
          title: 'AMPLIFIER (VCA & DYNAMICS)',
          tag: 'ADSR & VELOCITY',
          subpanels: [
            {
              title: 'Amp Envelope',
              pillsId: 'pills-vca',
              envSvgId: 'env-svg-vca',
              items: [
                { section: 'amp', group: 'env' },
                { kind: 'divider' },
                { section: 'amp', group: 'vel' },
              ],
            },
          ],
        },
      ],
      deepDive: {
        summary: 'Deep Dive — Env Curves/Speed, Voice Spread, Vibrato (LFO 2), Expression, Aftertouch & Arp',
        badgeId: 'deep-badge',
        badgeInitial: '21 menu params',
        tabs: [
          {
            id: 'deep-env',
            label: 'Envelopes & Voice',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Envelope Curve & Speed', items: [{ section: 'deep-env', group: 'env' }] },
              { title: 'Voice Spread, Glide & Pitch Modes', items: [{ section: 'deep-env', group: 'voice' }] },
            ],
          },
          {
            id: 'deep-vib',
            label: 'Vibrato (LFO 2) & Range',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Vibrato LFO (LFO 2)', items: [{ section: 'deep-vib', group: 'vib' }] },
              { title: 'Main LFO Range', items: [{ section: 'deep-vib', group: 'lfo' }] },
            ],
          },
          {
            id: 'deep-expr',
            label: 'Expression, Aftertouch & Arp',
            gridClass: 'deep-grid-2',
            subpanels: [
              { title: 'Pitch Bend, Mod Wheel & Arp', items: [{ section: 'deep-expr', group: 'perf' }] },
              { title: 'Aftertouch Depths', items: [{ section: 'deep-expr', group: 'at' }] },
            ],
          },
        ],
      },
    },
  },

  bankStore: {
    module: bankStoreMod,
    getEyebrowText: (_bank, rangeInfo) => `PATCH GROUP (${rangeInfo.count} SLOTS)`,
  },

  memory,

  patch: {
    normalizeHardwareName,
    createDefault: () => createInitPatch('saw'),
    clone: clonePatch,
    isModified: (patch, cleanPatch) => JSON.stringify(patch) !== JSON.stringify(cleanPatch),
    setName: (patch, name) => { patch.name = name; },
    prepareHardwarePatch: (patch, { name }) => {
      const p = clonePatch(patch);
      p.name = name || p.name;
      return p;
    },
    encodeSingleSyx: (patch) => {
      const bytes = encodePatchSysEx(patch, SCRATCH_SLOT);
      const tag = sanitizeFilename(patch.name || 'pro800-patch');
      return { bytes, filename: `${tag}.syx` };
    },
    encodePreviewSyx: (patch) => ({
      bytes: encodePatchSysEx(patch, SCRATCH_SLOT),
    }),
    onSingleSyxImported: (decoded, fileName) => {
      const p = clonePatch(decoded.patch);
      const label = p.name || fileName.replace(/\.(syx|bin)$/i, '');
      p.name = label;
      return {
        patch: p,
        origin: memory.makeNonSlotOrigin('syx', `File · ${fileName}`),
        statusMsg: `Imported "${label}" into Scratch & D99`,
      };
    },
  },

  params: {
    list: PARAMETERS,
    getBadgeText: (p) =>
      typeof p.ccMsb === 'number'
        ? `CC${p.ccMsb}`
        : typeof p.cc === 'number'
          ? `CC${p.cc}`
          : '',
    getCompactBadgeText: (p) => String(p.cc ?? ''),
    getTooltip: (p, { badgeText, isSlider }) =>
      `${p.name}${badgeText ? ' (' + badgeText + ')' : ''}${p.hint ? ' — ' + p.hint : ''}${isSlider ? ' · Double-click to reset' : ''}`,
    formatValue: formatParamValue,
    getValue: (patch, key) => getParamValue(patch, PARAM_BY_KEY.get(key)),
    setValue: (patch, key, rawVal) => {
      const def = PARAM_BY_KEY.get(key);
      return def ? setParamValue(patch, def, rawVal) : null;
    },
    onAfterEdit: (ctx, key) => {
      if (key === 'oscAMode') {
        ctx.paramControls.syncOne('freqA', ctx.state.patch.params.freqA);
      } else if (key === 'oscBMode') {
        ctx.paramControls.syncOne('freqB', ctx.state.patch.params.freqB);
      }
      syncHeroPills(ctx, ctx.state.patch);
    },
  },

  envelopes: [
    {
      elementId: 'env-svg-vcf',
      max: MAX_14BIT,
      color: '#48b8f0',
      keys: ['vcfAttack', 'vcfDecay', 'vcfSustain', 'vcfRelease'],
      invertWhen: (p) => p.params.vcfEnvAmt < 8100,
    },
    {
      elementId: 'env-svg-vca',
      max: MAX_14BIT,
      color: '#2fd67b',
      keys: ['vcaAttack', 'vcaDecay', 'vcaSustain', 'vcaRelease'],
    },
  ],

  initTemplates: [
    {
      buttonId: 'btn-init-saw',
      label: 'Saw',
      title: 'Simple 1-Oscillator Sawtooth (VCO B muted) (/saw)',
      create: () => createInitPatch('saw'),
      statusMsg: 'Loaded /saw into Scratch & D99',
    },
    {
      buttonId: 'btn-init-brass',
      label: 'Brass',
      title: 'Detuned 2-oscillator Prophet-600 Brass (/brass)',
      create: () => createInitPatch('brass'),
      statusMsg: 'Loaded /brass into Scratch & D99',
    },
    {
      buttonId: 'btn-init-pad',
      label: 'Pad',
      title: 'Lush dual-PWM Pad (/pad)',
      create: () => createInitPatch('pad'),
      statusMsg: 'Loaded /pad into Scratch & D99',
    },
    {
      id: 'silent',
      buttonId: 'btn-init-silent',
      label: 'Silent',
      title: 'Muted placeholder patch (/silent)',
      create: () => createInitPatch('silent'),
      statusMsg: 'Loaded /silent into Scratch & D99',
    },
  ],

  oneOscMode: {
    buttonId: 'btn-one-osc-mode',
    apply: (ctx) => {
      ctx.onParamEdit('volB', 0);
      if (ctx.state.patch.params.volA < 9000) ctx.onParamEdit('volA', 13107);
      if (!ctx.state.patch.params.sawA && !ctx.state.patch.params.triA && !ctx.state.patch.params.sqrA) {
        ctx.onParamEdit('sawA', 1);
      }
      ctx.setActionStatus('1-Osc Mode: VCO B muted (VCO A solo)', 'ok');
    },
  },

  randomize: () => {
    const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
    const p = createInitPatch('saw');
    const pr = p.params;
    const useOscB = Math.random() > 0.25;
    pr.freqA = [0, 8192, 8192, 16383][rand(0, 3)];
    pr.volA = rand(9500, 14500);
    pr.pwA = rand(3600, 12800);
    pr.sawA = Math.random() > 0.35 ? 1 : 0;
    pr.triA = Math.random() > 0.7 ? 1 : 0;
    pr.sqrA = !pr.sawA || Math.random() > 0.55 ? 1 : 0;
    pr.freqB = useOscB ? [0, 8192, 8192, 12971, 16383][rand(0, 4)] : 8192;
    pr.fineB = rand(7600, 8800);
    pr.volB = useOscB ? rand(7000, 13800) : 0;
    pr.pwB = rand(3600, 12800);
    pr.sawB = Math.random() > 0.35 ? 1 : 0;
    pr.triB = Math.random() > 0.75 ? 1 : 0;
    pr.sqrB = !pr.sawB || Math.random() > 0.5 ? 1 : 0;
    pr.sync = useOscB && Math.random() > 0.8 ? 1 : 0;
    pr.noise = Math.random() > 0.75 ? rand(1500, 5200) : 0;
    pr.glide = Math.random() > 0.7 ? rand(1200, 5000) : 0;
    pr.voiceSpread = Math.random() > 0.45 ? 1 : 0;
    pr.vcfCutoff = rand(3200, 11800);
    pr.vcfReso = rand(1200, 9200);
    pr.vcfEnvAmt = Math.random() < 0.8 ? rand(9600, 14800) : rand(2400, 6800);
    pr.vcfKeyTrack = rand(0, 2);
    const isPad = Math.random() > 0.65;
    pr.vcfAttack = isPad ? rand(3500, 9200) : rand(0, 1800);
    pr.vcfDecay = rand(3200, 10500);
    pr.vcfSustain = rand(2400, 10500);
    pr.vcfRelease = isPad ? rand(5500, 11000) : rand(1800, 6800);
    pr.vcaAttack = isPad ? rand(3200, 8800) : rand(0, 900);
    pr.vcaDecay = rand(3000, 9800);
    pr.vcaSustain = isPad ? rand(10000, 14800) : rand(6000, 13800);
    pr.vcaRelease = isPad ? rand(6000, 11500) : rand(1500, 6200);
    if (Math.random() > 0.45) {
      pr.lfoFreq = rand(1800, 8200);
      pr.lfoAmt = rand(1400, 5200);
      pr.lfoShape = rand(0, 3);
      pr.lfoDestPW = pr.sqrA || pr.sqrB ? 1 : 0;
      pr.lfoDestFilter = !pr.lfoDestPW ? 1 : 0;
    }
    p.name = isPad ? 'Rand Pad' : pr.sync ? 'Rand Sync' : 'Rand Poly';
    return {
      patch: p,
      originLabel: `Randomized · ${p.name}`,
      statusMsg: `Generated random patch "${p.name}" into Scratch & D99`,
    };
  },

  midi: {
    groupStoreDelayMs: 75,
    groupFetchTimeoutMs: 1500,
    groupFetchDelayMs: 30,

    onConnectionChange: (ctx, { midiIn, midiOut, inChanged, outChanged }) => {
      if (midiIn && midiOut && (inChanged || outChanged)) {
        ctx.sendRawMidi(encodeVersionRequest(), 'Version Request (08 00)');
      }
    },

    onPatchLoadedIntoScratch: (_ctx, patch) => {
      syncHwCcStateFromPatch(patch);
    },

    clearThrottle: () => {
      clearCcThrottle();
    },

    encodeParamMessages: (ctx, patchObj, param) => {
      const msgs = encodeParamMessages(patchObj, param, { channel: ctx.state.channel });
      if (!msgs || msgs.length === 0) return null;
      const val = getParamValue(patchObj, param);
      if (param.kind === 'u16') {
        const pair = encodeContinuousCCPair(val);
        hwCcState.set(param.key, {
          top4: pair.top4,
          msb: pair.msb,
          lsb: pair.lsb,
          exactMax: pair.exactMax,
          lsbTimer: null,
        });
      }
      const ccList = msgs.map((m) => `CC${m[1]}=${m[2]}`).join(', ');
      return {
        messages: msgs,
        description: `${param.shortName} = ${formatParamValue(param, val, patchObj)} (${ccList})`,
      };
    },

    onLiveParamEdit: (ctx, key, val, { changed, fromBadge }) => {
      if (!changed && !fromBadge) return;
      const isPitchMode = key === 'oscAMode' || key === 'oscBMode';
      sendParamLiveThrottled(ctx, key, val, { forceFull: Boolean(fromBadge || isPitchMode) });
      // FW 1.4.6 only applies a new Pitch Mode on the next Freq update or slot recall;
      // re-send Freq immediately so live sound matches recall.
      if (key === 'oscAMode') {
        sendParamLiveNow(ctx, 'freqA', ctx.state.patch.params.freqA, { forceFull: true });
      } else if (key === 'oscBMode') {
        sendParamLiveNow(ctx, 'freqB', ctx.state.patch.params.freqB, { forceFull: true });
      }
    },

    sendLiveScratch: (ctx, patchObj, { label = '', quiet = false } = {}) => {
      if (!ctx.state.midiOut) {
        if (!quiet) ctx.ensureMidiOut();
        return false;
      }
      const sysex = encodePatchSysEx(patchObj, SCRATCH_SLOT);
      const nameTag = patchObj.name ? ` "${normalizeHardwareName(patchObj.name)}"` : '';
      const ok = ctx.sendRawMidi(sysex, `Scratch Dump -> D99${nameTag} ${label}`.trim());
      if (!ok) return false;
      syncHwCcStateFromPatch(patchObj);
      if (pendingScratchPcTimer) clearTimeout(pendingScratchPcTimer);
      pendingScratchPcTimer = setTimeout(() => {
        pendingScratchPcTimer = null;
        selectProgramOnSynth(ctx, SCRATCH_SLOT);
      }, 45);
      return true;
    },

    storeSlotToHardware: (ctx, addr, hwPatch, { isEmpty, isGroupStore }) => {
      const targetSlot = Math.max(0, Math.min(MAX_USER_SLOT, Math.round(Number(addr.id) || 0)));
      const code = formatSlotCode(targetSlot);
      const sysex = encodePatchSysEx(hwPatch, targetSlot);
      const desc = isGroupStore
        ? `Group Store -> ${code}${isEmpty ? ' (/empty)' : ''}`
        : `Store Patch -> ${code} "${normalizeHardwareName(hwPatch.name)}"`;
      return ctx.sendRawMidi(sysex, desc);
    },

    requestPatch: (ctx, target, { isGroupFetch }) => {
      const slot = target.id;
      const code = target.code || formatSlotCode(slot);
      if (!isGroupFetch) pendingFetchSlot = slot;
      ctx.sendRawMidi(
        encodeRequestPatch(slot),
        isGroupFetch ? `Group Fetch Req ${code}` : `Fetch Patch Request ${code}`
      );
    },

    selectOnSynth: (ctx, { id: slot }) => {
      if (selectProgramOnSynth(ctx, slot)) {
        ctx.setActionStatus(`Selected ${formatSlotCode(slot)} on Pro-800`, 'ok');
      }
    },

    matchGroupFetchReply: () => true,

    extractFetchedSlot: (decoded, addr) => {
      if (decoded?.empty || isEmptySentinelName(decoded?.patch?.name)) {
        return { empty: false, patch: createInitPatch('silent'), name: '/silent' };
      }
      const name = decoded.patch.name || `Patch ${addr.code}`;
      return { empty: false, patch: decoded.patch, name };
    },

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0) return false;

      if (data[0] === 0xF0) {
        const ver = decodeVersionResponse(data);
        if (ver) {
          if (dom.fwLabel) dom.fwLabel.textContent = `FW ${ver.text}`;
          ctx.logMidi('rx', `Pro-800 Firmware v${ver.text}`, data);
          const isTooOld =
            ver.major < 1 ||
            (ver.major === 1 && ver.minor < 4) ||
            (ver.major === 1 && ver.minor === 4 && ver.patch < 4);
          if (isTooOld) {
            ctx.midiHost.showBanner(
              `Detected Pro-800 firmware <strong>v${ver.text}</strong>. SysEx patch dumps work best on <strong>Firmware 1.4.4+</strong> (update via Behringer SynthTribe).`
            );
          }
          return true;
        }

        const decoded = decodePatchSysEx(data);
        if (decoded) {
          if (ctx.resolveGroupFetch(decoded)) return true;
          pendingFetchSlot = null;

          const code = formatSlotCode(decoded.slot);
          const isScratch = decoded.slot === SCRATCH_SLOT;
          const isSentinelEmpty = isEmptySentinelName(decoded.patch.name);

          if (isSentinelEmpty) {
            decoded.patch = createInitPatch('silent');
          } else {
            const groupIdx = memory.addressing.addressToGroupSlotKey(ctx.state.workingBank, { id: decoded.slot });
            const existingName = groupIdx !== null ? ctx.state.workingBank.slots[groupIdx]?.name : '';
            if (!decoded.patch.name && existingName) decoded.patch.name = existingName;
          }

          const displayName = isSentinelEmpty
            ? '/silent'
            : decoded.patch.name || (isScratch ? 'Live Scratch' : `Patch ${code}`);

          ctx.logMidi(
            'rx',
            `Received ${code} "${displayName}" (fmt 0x${decoded.formatVersion.toString(16).toUpperCase()})`,
            data
          );

          const origin = isScratch
            ? memory.makeNonSlotOrigin('scratch', `Fetched D99 · ${displayName}`)
            : memory.makeSlotOrigin(decoded.slot, displayName);

          ctx.handleFetchedPatch({
            patch: decoded.patch,
            origin,
            isLiveSlot: isScratch,
            statusMsg: isScratch
              ? `Fetched live Scratch D99 ("${displayName}")`
              : `Fetched ${code} ("${displayName}") into Scratch & D99`,
          });
          return true;
        }

        const ack = decodeAckSysEx(data);
        if (ack) {
          ctx.logMidi('rx', 'Write ACK (OK)', data);
          return true;
        }

        const emptyResp = decodeEmptySlotSysEx(data);
        if (emptyResp) {
          const slotNum = emptyResp.slot ?? pendingFetchSlot;
          const code = typeof slotNum === 'number' ? formatSlotCode(slotNum) : 'slot';
          ctx.logMidi('rx', `Empty/unwritten ${code} (${emptyResp.reason}) -> /silent`, data);
          if (ctx.resolveGroupFetch(emptyResp)) return true;
          ctx.clearPendingFetchTimer();
          pendingFetchSlot = null;
          if (typeof slotNum === 'number') {
            const silentPatch = createInitPatch('silent');
            const isScratch = slotNum === SCRATCH_SLOT;
            const origin = isScratch
              ? memory.makeNonSlotOrigin('scratch', 'Fetched D99 · /silent')
              : memory.makeSlotOrigin(slotNum, '/silent');
            ctx.handleFetchedPatch({
              patch: silentPatch,
              origin,
              isLiveSlot: isScratch,
              statusMsg: `Fetched ${code} (empty flash -> /silent)`,
            });
          } else {
            ctx.setActionStatus(`Pro-800 ${code} is empty/unwritten in flash`, 'warn');
          }
          return true;
        }

        ctx.logMidi('rx', `Unrecognized SysEx (${data.length}B)`, data);
        return false;
      }

      const status = data[0] & 0xF0;
      const ch = (data[0] & 0x0F) + 1;
      if (status === 0xB0 && ch === ctx.state.channel && data.length >= 3) {
        return handleIncomingCC(ctx, data[1] & 0x7F, data[2] & 0x7F);
      }
      return false;
    },
  },

  ui: {
    bindCustomEvents: () => {
      dom.fwLabel = document.getElementById('fw-label');
      dom.pillsVcoA = document.getElementById('pills-vcoa');
      dom.pillsVcoB = document.getElementById('pills-vcob');
      dom.pillsGlobal = document.getElementById('pills-global');
      dom.pillsLfo = document.getElementById('pills-lfo');
      dom.pillsVcf = document.getElementById('pills-vcf');
      dom.pillsVcfEnv = document.getElementById('pills-vcf-env');
      dom.pillsVca = document.getElementById('pills-vca');
    },
    syncCustomControls: (ctx, activePatch) => {
      syncHeroPills(ctx, activePatch);
    },
  },
});

engine.boot();
