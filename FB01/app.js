import {
  NUM_BANKS,
  NUM_RAM_BANKS,
  VOICES_PER_BANK,
  NUM_INSTRUMENTS,
  BANK_LABELS,
  OPERATOR_SPECS,
  ALGORITHMS,
  DT2_SHORT,
  PARAMETERS,
  PARAM_BY_KEY,
  isOperatorCarrier,
  formatSlotCode,
  getRomVoiceName,
  formatParamValue,
  createBankHeader,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  writeNameToBytes,
  getParamValue,
  setParamValue,
  encodeParamMessages,
  encodeSelectBankAndVoice,
  encodeSelectConfiguration,
  encodeRequestVoiceBank,
  encodeRequestInstrumentVoice,
  encodeSingleVoiceSysEx,
  encodeVoiceBankSysEx,
  decodeSingleVoiceSysEx,
  decodeVoiceBankSysEx,
  decodeHandshakeSysEx,
} from './fb01-midi.js';
import * as bankStoreMod from './bank-store.js';
import { createEditorEngine } from '../common/editor-engine.js';
import { createMemoryMap } from '../common/memory-map.js';

const { GROUP_SIZE, RAM_GROUPS, sanitizeFilename } = bankStoreMod;

const dom = {};
let engineCtx = null;
let activeInstrument = 0; // 0..7 -> Instrument #1..#8
let pendingSingleFetchTimer = null;
let pendingSingleFetchTarget = null; // { bank, patchNum, code, isRom } | null

// Cached 48-voice RAM bank images (Bank 1 = idx 0, Bank 2 = idx 1) for Read-Modify-Write stores
const ramBankCache = [null, null];
let pendingBankDumpResolver = null;
let pendingHandshakeResolver = null;
let activeGroupStoreBatch = null;
let activeGroupFetchBank = null;

function getActiveChannel() {
  return engineCtx?.state?.channel || Number(document.getElementById('midi-channel')?.value) || 1;
}

function bindCustomDom() {
  dom.svgAlg = document.getElementById('svg-fb01-alg');
  dom.algDesc = document.getElementById('fb01-alg-desc');
  dom.pillsVoice = document.getElementById('pills-voice');
  dom.deepSummaryBadge = document.getElementById('deep-summary-badge');
  dom.btnInstToggle = document.getElementById('btn-inst-toggle');
  dom.btnSelectConfig17 = document.getElementById('btn-select-cfg17');
  dom.opUi = OPERATOR_SPECS.map((op) => {
    const subpanel = document.getElementById(`subpanel-${op.id}`);
    return {
      op,
      subpanel,
      ddSubpanel: document.getElementById(`subpanel-dd-${op.id}`),
      titleEl: subpanel?.querySelector?.('.subpanel-title') || null,
      pillsEl: document.getElementById(`pills-${op.id}`),
      envSvg: document.getElementById(`svg-env-${op.id}`),
    };
  });
}

const memory = createMemoryMap({
  banks: NUM_BANKS,
  patchesPerBank: VOICES_PER_BANK,
  bankNames: ['1', '2', '3', '4', '5', '6', '7'],
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  dynamicPatchOptions: true,
  slotKind: ({ bank }) => (bank < NUM_RAM_BANKS ? 'user' : 'rom'),
  formatCode: ({ bank, patchNum }) => formatSlotCode(bank, patchNum),
  formatBankOption: (bm) => BANK_LABELS[bm.bank] || `Bank ${bm.name}`,
  formatPatchOption: ({ bank, patchNum, code }, { mode }) => {
    if (mode === 'fetch' && bank >= NUM_RAM_BANKS) {
      const romName = getRomVoiceName(bank, patchNum);
      return romName ? `${code} ${romName}` : code;
    }
    return code;
  },
  userBadge: 'RAM',
  formatNonSlotLed: (o) => ({
    digits: `IN${activeInstrument + 1}`,
    badge: o?.kind === 'editbuf' ? 'BUF' : 'SCR',
    badgeClass: 'rom',
  }),
});

// ==================== LIVE 4-OP FM ALGORITHM SVG DIAGRAM ====================
// Nodes placed on a 260×104 coordinate canvas showing OP 4 (FB), OP 3, OP 2, OP 1
const ALG_LAYOUTS = [
  // Alg 1 (0): 4(fb) -> 3 -> 2 -> 1 -> OUT
  {
    nodes: { 4: [32, 34], 3: [94, 34], 2: [156, 34], 1: [218, 34] },
    edges: [[4, 3], [3, 2], [2, 1]],
    carriers: [1],
  },
  // Alg 2 (1): (4(fb) + 3) -> 2 -> 1 -> OUT
  {
    nodes: { 4: [46, 18], 3: [46, 56], 2: [130, 37], 1: [208, 37] },
    edges: [[4, 2], [3, 2], [2, 1]],
    carriers: [1],
  },
  // Alg 3 (2): (4(fb) + (3 -> 2)) -> 1 -> OUT
  {
    nodes: { 4: [122, 16], 3: [42, 56], 2: [122, 56], 1: [208, 36] },
    edges: [[3, 2], [4, 1], [2, 1]],
    carriers: [1],
  },
  // Alg 4 (3): ((4(fb) -> 3) + 2) -> 1 -> OUT
  {
    nodes: { 4: [42, 18], 3: [122, 18], 2: [122, 56], 1: [208, 37] },
    edges: [[4, 3], [3, 1], [2, 1]],
    carriers: [1],
  },
  // Alg 5 (4): (4(fb) -> 3 -> OUT) + (2 -> 1 -> OUT)
  {
    nodes: { 4: [76, 18], 3: [76, 58], 2: [182, 18], 1: [182, 58] },
    edges: [[4, 3], [2, 1]],
    carriers: [3, 1],
  },
  // Alg 6 (5): 4(fb) -> (3 + 2 + 1) -> OUT
  {
    nodes: { 4: [130, 16], 3: [54, 58], 2: [130, 58], 1: [206, 58] },
    edges: [[4, 3], [4, 2], [4, 1]],
    carriers: [3, 2, 1],
  },
  // Alg 7 (6): (4(fb) -> 3 -> OUT) + 2 -> OUT + 1 -> OUT
  {
    nodes: { 4: [54, 18], 3: [54, 58], 2: [130, 58], 1: [206, 58] },
    edges: [[4, 3]],
    carriers: [3, 2, 1],
  },
  // Alg 8 (7): 4(fb) + 3 + 2 + 1 -> OUT
  {
    nodes: { 4: [38, 46], 3: [100, 46], 2: [162, 46], 1: [224, 46] },
    edges: [],
    carriers: [4, 3, 2, 1],
  },
];

function renderAlgorithmSvg(active) {
  if (!dom.svgAlg) return;
  const algIdx = getParamValue(active, 'alg');
  const fb = getParamValue(active, 'fb');
  const alg = ALGORITHMS[algIdx] || ALGORITHMS[0];
  const layout = ALG_LAYOUTS[algIdx] || ALG_LAYOUTS[0];

  const boxW = 34;
  const boxH = 22;
  const hw = boxW / 2;
  const hh = boxH / 2;
  const busY = 92;

  const opState = {};
  for (const op of OPERATOR_SPECS) {
    opState[op.num] = {
      en: getParamValue(active, `${op.id}_en`) === 1,
      tl: getParamValue(active, `${op.id}_tl`),
      car: layout.carriers.includes(op.num),
    };
  }

  let svg = '';
  // Output bus
  svg += `<line x1="20" y1="${busY}" x2="240" y2="${busY}" stroke="#4ade80" stroke-opacity="0.35" stroke-width="1.5" />`;
  svg += `<text x="244" y="${busY + 3}" fill="#4ade80" fill-opacity="0.7" font-size="8" font-family="monospace">OUT</text>`;

  // Modulation edges
  for (const [fromNum, toNum] of layout.edges) {
    const [x1, y1] = layout.nodes[fromNum];
    const [x2, y2] = layout.nodes[toNum];
    const vertical = Math.abs(x1 - x2) < 6;
    const sx = vertical ? x1 : x1 + hw;
    const sy = vertical ? y1 + hh : y1;
    const ex = vertical ? x2 : x2 - hw;
    const ey = vertical ? y2 - hh : y2;
    const activeEdge = opState[fromNum].en && opState[fromNum].tl < 127;
    const col = activeEdge ? '#f59e0b' : '#4b5563';
    svg += `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${col}" stroke-width="1.5" stroke-opacity="${activeEdge ? '0.85' : '0.4'}" />`;
    svg += `<circle cx="${ex}" cy="${ey}" r="2.2" fill="${col}" />`;
  }

  // Carrier drops to output bus
  for (const cNum of layout.carriers) {
    const [cx, cy] = layout.nodes[cNum];
    const on = opState[cNum].en && opState[cNum].tl < 127;
    const col = on ? '#4ade80' : '#4b5563';
    svg += `<line x1="${cx}" y1="${cy + hh}" x2="${cx}" y2="${busY}" stroke="${col}" stroke-width="1.6" stroke-opacity="${on ? '0.9' : '0.35'}" />`;
    svg += `<circle cx="${cx}" cy="${busY}" r="2.2" fill="${col}" />`;
  }

  // OP 4 self-feedback loop
  const [fx, fy] = layout.nodes[4];
  const fbActive = fb > 0 && opState[4].en;
  const fbCol = fbActive ? '#f59e0b' : '#4b5563';
  const fbPath = `M ${fx - hw} ${fy + 3} L ${fx - hw - 10} ${fy + 3} L ${fx - hw - 10} ${fy - hh - 7} L ${fx} ${fy - hh - 7} L ${fx} ${fy - hh}`;
  svg += `<path d="${fbPath}" fill="none" stroke="${fbCol}" stroke-width="1.3" ${fbActive ? '' : 'stroke-dasharray="2,2"'} stroke-opacity="${fbActive ? '0.95' : '0.45'}" />`;
  svg += `<text x="${fx - hw - 12}" y="${fy - hh - 2}" text-anchor="end" fill="${fbCol}" font-size="7.5" font-family="monospace">FB${fb}</text>`;

  // Operator boxes
  for (const num of [4, 3, 2, 1]) {
    const [cx, cy] = layout.nodes[num];
    const st = opState[num];
    const stroke = !st.en ? '#4b5563' : st.car ? '#4ade80' : '#f05a3e';
    const fill = !st.en ? '#161920' : st.car ? 'rgba(74,222,128,0.16)' : 'rgba(240,90,62,0.16)';
    const txtCol = !st.en ? '#6b7280' : st.tl >= 127 ? '#9ca3af' : '#f3f4f6';
    const dash = !st.en ? 'stroke-dasharray="3,2"' : '';
    svg += `<rect x="${cx - hw}" y="${cy - hh}" width="${boxW}" height="${boxH}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="1.5" ${dash} />`;
    svg += `<text x="${cx}" y="${cy + 3.5}" text-anchor="middle" fill="${txtCol}" font-size="10" font-weight="700" font-family="monospace">OP${num}</text>`;
  }

  dom.svgAlg.innerHTML = svg;
  if (dom.algDesc) {
    dom.algDesc.textContent = `${alg.name} — ${alg.desc}`;
  }
}

// ==================== AUTHENTIC 5-PARAM FM RATE/LEVEL ENVELOPE SVG ====================
function renderFmEnvelopeSvg(svgEl, active, opId, isCarrier) {
  if (!svgEl) return;
  const ar = getParamValue(active, `${opId}_ar`);     // 0..31 (31=instant)
  const d1r = getParamValue(active, `${opId}_d1r`);   // 0..31 (0=hold)
  const sl = getParamValue(active, `${opId}_sl`);     // 0..15 (0=max, 15=silent)
  const d2r = getParamValue(active, `${opId}_d2r`);   // 0..31 (0=flat sustain)
  const rr = getParamValue(active, `${opId}_rr`);     // 0..15 (15=instant)
  const tl = getParamValue(active, `${opId}_tl`);     // 0..127 (0=loudest)
  const en = getParamValue(active, `${opId}_en`) === 1;

  const w = 180;
  const h = 44;
  const padX = 6;
  const padY = 5;
  const innerH = h - padY * 2;
  const baseY = h - padY;

  const peakAmp = en ? Math.max(0.08, (127 - tl) / 127) : 0.08;
  const peakY = baseY - peakAmp * innerH;
  const slAmp = peakAmp * ((15 - sl) / 15);
  const susStartY = d1r === 0 ? peakY : baseY - slAmp * innerH;

  const atkLen = ar === 0 ? 44 : 2 + ((31 - ar) / 31) * 38;
  const ax = padX + atkLen;

  const d1Len = d1r === 0 ? 12 : 4 + ((31 - d1r) / 31) * 40;
  const dx = ax + d1Len;

  const holdLen = 44;
  const sx = Math.min(w - padX - 28, dx + holdLen);
  const d2Drop = d2r === 0 ? 0 : (d2r / 31) * (baseY - susStartY);
  const susEndY = Math.min(baseY, susStartY + d2Drop);

  const relLen = rr === 0 ? 34 : 3 + ((15 - rr) / 15) * 32;
  const rx = Math.min(w - padX, sx + relLen);

  const color = !en ? '#6b7280' : isCarrier ? '#4ade80' : '#f05a3e';
  const pathD = `M ${padX} ${baseY} L ${ax.toFixed(1)} ${peakY.toFixed(1)} L ${dx.toFixed(1)} ${susStartY.toFixed(1)} L ${sx.toFixed(1)} ${susEndY.toFixed(1)} L ${rx.toFixed(1)} ${baseY}`;
  const fillD = `${pathD} L ${padX} ${baseY} Z`;

  svgEl.innerHTML = `
    <path d="${fillD}" fill="${color}" fill-opacity="0.16" />
    <path d="${pathD}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
  `;
}

// ==================== HERO VISUAL SYNC, ROLE COLORS & STATUS PILLS ====================
function refreshOperatorVisualsAndPills(ctx, active = ctx.displayedPatch()) {
  const algIdx = getParamValue(active, 'alg');
  renderAlgorithmSvg(active);

  const deepNotes = [];

  if (dom.opUi) {
    for (const item of dom.opUi) {
      const { op, subpanel, ddSubpanel, titleEl, pillsEl, envSvg } = item;
      const isCar = isOperatorCarrier(algIdx, op.num);
      const isEn = getParamValue(active, `${op.id}_en`) === 1;
      const ddTab = op.num >= 3 ? 'tab-dd-op43' : 'tab-dd-op21';

      if (subpanel) {
        subpanel.classList.toggle('subpanel-amp', isCar);
        subpanel.classList.toggle('subpanel-osc', !isCar);
        subpanel.classList.toggle('subpanel-muted', !isEn);
      }
      if (ddSubpanel) {
        ddSubpanel.classList.toggle('subpanel-amp', isCar);
        ddSubpanel.classList.toggle('subpanel-osc', !isCar);
        ddSubpanel.classList.toggle('subpanel-muted', !isEn);
      }
      if (titleEl) {
        const roleTag = isCar ? 'CAR' : 'MOD';
        const fbTag = op.hasFeedback ? ' · FB' : '';
        titleEl.textContent = `OP ${op.num} · ${roleTag}${fbTag}`;
      }

      renderFmEnvelopeSvg(envSvg, active, op.id, isCar);

      const pills = [];
      const d2r = getParamValue(active, `${op.id}_d2r`);
      const dt2 = getParamValue(active, `${op.id}_dt2`);
      const veltl = getParamValue(active, `${op.id}_veltl`);
      const velar = getParamValue(active, `${op.id}_velar`);
      const krs = getParamValue(active, `${op.id}_krs`);
      const klsDepth = getParamValue(active, `${op.id}_klsdepth`);
      const tlAdj = getParamValue(active, `${op.id}_tladj`);
      const carAm = getParamValue(active, `${op.id}_caram`);

      if (d2r > 0) pills.push({ label: `D2R ${d2r}`, tab: ddTab, title: `OP ${op.num} Decay 2 Rate = ${d2r}` });
      if (dt2 > 0) pills.push({ label: `DT2 ${DT2_SHORT[dt2]}`, tab: ddTab, tone: 'cyan', title: `OP ${op.num} Coarse Detune = ${DT2_SHORT[dt2]}` });
      if (veltl > 0 || velar > 0) {
        pills.push({ label: `VEL ${veltl}${velar ? `/A${velar}` : ''}`, tab: ddTab, title: `OP ${op.num} Velocity sensitivity active` });
      }
      if (klsDepth > 0 || krs > 0) {
        pills.push({ label: klsDepth > 0 ? `KLS ${klsDepth}` : `KRS ${krs}`, tab: ddTab, tone: 'cyan', title: `OP ${op.num} Keyboard Scaling active` });
      }
      if (tlAdj > 0) pills.push({ label: `ADJ ${tlAdj}`, tab: ddTab, title: `OP ${op.num} TL Adjust = ${tlAdj}` });
      if (!isCar && carAm === 1) {
        pills.push({ label: 'AM ON', tab: ddTab, title: `OP ${op.num} AM / Carrier bit enabled` });
      }

      ctx.renderStatusPills(pillsEl, pills);
      if (pills.length > 0) deepNotes.push(`OP${op.num}`);
    }
  }

  const userCode = getParamValue(active, 'userCode');
  const voicePills = [];
  if (userCode > 0) {
    voicePills.push({
      label: `CODE ${userCode.toString(16).toUpperCase().padStart(2, '0')}H`,
      tab: 'tab-dd-meta',
      title: 'Non-zero User Code byte ($07) in Deep Dive',
    });
    deepNotes.push('Code');
  }
  ctx.renderStatusPills(dom.pillsVoice, voicePills);

  if (dom.deepSummaryBadge) {
    dom.deepSummaryBadge.textContent =
      deepNotes.length > 0 ? `Active detail: ${deepNotes.join(' · ')}` : 'All operator detail neutral';
  }
}

// ==================== ASYNC READ-MODIFY-WRITE BANK HELPERS ====================
function cancelPendingSingleFetch() {
  if (pendingSingleFetchTimer) {
    clearTimeout(pendingSingleFetchTimer);
    pendingSingleFetchTimer = null;
  }
  pendingSingleFetchTarget = null;
}

function waitForVoiceBankDump(targetBank, timeoutMs = 6000) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      pendingBankDumpResolver = null;
      resolve(null);
    }, timeoutMs);

    pendingBankDumpResolver = (decoded) => {
      if (done || !decoded || decoded.bank !== targetBank) return;
      done = true;
      clearTimeout(timer);
      pendingBankDumpResolver = null;
      resolve(decoded);
    };
  });
}

function waitForHandshake(timeoutMs = 700) {
  return new Promise((resolve) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      pendingHandshakeResolver = null;
      resolve(null);
    }, timeoutMs);

    pendingHandshakeResolver = (hs) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pendingHandshakeResolver = null;
      resolve(hs);
    };
  });
}

function cacheBankDump(decoded) {
  if (!decoded || decoded.bank < 0 || decoded.bank >= NUM_RAM_BANKS) return;
  ramBankCache[decoded.bank] = {
    header: new Uint8Array(decoded.header),
    voices: decoded.voices.map((v) => new Uint8Array(v.patch.bytes)),
    fromHardware: true,
  };
}

function makeFreshBankImage(bank) {
  const initBytes = createInitPatch('saw').bytes;
  return {
    header: createBankHeader(`USERBNK${bank + 1}`),
    voices: Array.from({ length: VOICES_PER_BANK }, () => new Uint8Array(initBytes)),
    fromHardware: false,
  };
}

async function fetchRamBankForRmw(ctx, bank) {
  if (ctx.state.midiIn && ctx.state.midiOut) {
    const req = encodeRequestVoiceBank(bank, { channel: ctx.state.channel });
    const waitP = waitForVoiceBankDump(bank, 5500);
    ctx.sendRawMidi(req, `Read-Modify-Write Fetch Bank ${bank + 1} (48 voices)`);
    const dump = await waitP;
    if (dump) {
      cacheBankDump(dump);
      return {
        header: new Uint8Array(dump.header),
        voices: dump.voices.map((v) => new Uint8Array(v.patch.bytes)),
        fromHardware: true,
      };
    }
    ctx.logMidi('info', `No Bank ${bank + 1} reply — falling back to ${ramBankCache[bank] ? 'cached' : 'Init'} bank image`);
  }
  if (ramBankCache[bank]) {
    return {
      header: new Uint8Array(ramBankCache[bank].header),
      voices: ramBankCache[bank].voices.map((b) => new Uint8Array(b)),
      fromHardware: ramBankCache[bank].fromHardware,
    };
  }
  return makeFreshBankImage(bank);
}

async function commitRamBankToHardware(ctx, bank, header, voices, label) {
  const syx = encodeVoiceBankSysEx(bank, voices, { channel: ctx.state.channel, header });
  const hsPromise = ctx.state.midiIn ? waitForHandshake(800) : null;
  if (!ctx.sendRawMidi(syx, `${label} (6,363B Bank ${bank + 1} dump)`)) {
    pendingHandshakeResolver = null;
    return { ok: false, reason: 'MIDI Out unavailable' };
  }
  if (hsPromise) {
    const hs = await hsPromise;
    if (hs?.status === 'CANCEL') {
      const msg = 'FB-01 rejected Store (Cancel 04H) — turn Memory Protect OFF (SYSTEM SET UP → Protect OFF)';
      ctx.logMidi('err', msg);
      ctx.setActionStatus(msg, 'error');
      setTimeout(() => ctx.setActionStatus(msg, 'error'), 0);
      return { ok: false, reason: msg };
    }
    if (hs?.status === 'NAK') {
      const msg = 'FB-01 returned NAK (03H) on Bank Store — check MIDI cabling & retry';
      ctx.logMidi('err', msg);
      ctx.setActionStatus(msg, 'error');
      setTimeout(() => ctx.setActionStatus(msg, 'error'), 0);
      return { ok: false, reason: msg };
    }
  }
  ramBankCache[bank] = {
    header: new Uint8Array(header),
    voices: voices.map((b) => new Uint8Array(b)),
    fromHardware: true,
  };
  return { ok: true };
}

// ==================== ENGINE DRIVER ====================
const engine = createEditorEngine({
  meta: {
    windowName: 'webmidi-editor-fb01',
    synthName: 'FB-01',
    hostSynthName: 'Yamaha FB-01',
    filePrefix: 'fb01',
    defaultGroupLabel: 'FB-01 Group',
    prefsStorageKey: 'yamaha-fb01-editor-prefs-v1',
    defaultChannel: 1,
    portNameMatch: /fb-?01/i,
    readyLogMessage: 'Web MIDI SysEx access granted (Yamaha FB-01 4-op FM SysEx ready)',
    logCompactThreshold: 16,
    nameInputId: 'hw-name-input',
    supportsFollowKnobs: false,
    persistScratchDebounceMs: 200,
    syxInvalidMessage: 'No valid Yamaha FB-01 SysEx voices found (139B voice or 6,363B/6,360B bank)',
    auditionTooltip:
      'Send directly to the selected FB-01 Instrument Working Voice Edit Buffer without overwriting RAM Bank 1/2',
    sysexCopyLabel: '139-byte FB-01 Instrument Voice Edit Buffer SysEx hex',
    groupStoreSuccessNote: ' (48-voice RAM bank updated)',
  },

  chrome: {
    brandBadge: 'FB01',
    brandPrefix: 'YAMAHA',
    brandAccent: 'FB-01',
    subtitle: '4-Operator 8-Algorithm FM Sound Generator · Web MIDI SysEx Editor · Untested on Hardware',
    midiInTitle: 'Connect to FB-01 MIDI OUT (required for Fetch, Handshake ACKs & lossless RAM Store)',
    midiOutTitle: 'Connect to FB-01 MIDI IN',
    midiChannelTitle: 'FB-01 System Channel & Instrument MIDI Channel (1–16, factory default 1)',
    initialLedDigits: '1-01',
    patchNameTitle: 'Voice name (first 7 ASCII chars shown on FB-01 LCD; full name kept in your group file)',
    fetchBtnTitle: 'Fetch any RAM (1–2) or ROM (3–7) voice from FB-01, or read the active Instrument Edit Buffer',
    resendBtnTitle: "Re-send the scratch patch to the active FB-01 Instrument's Working Voice Edit Buffer (139B)",
    storeToBtnTitle: 'Choose any FB-01 RAM slot (1-01–2-48) to save in Group or store via Read-Modify-Write Bank Dump',
    importSyxTitle: 'Import a 139B FB-01 single voice or 6,363B/6,360B 48-voice bank .syx file',
    initialStatusText: 'Ready · Inst #1 Edit Buffer',
    extraUtilityButtons: [
      {
        id: 'btn-inst-toggle',
        label: 'Inst: #1',
        title: 'Cycle live Edit Buffer target between FB-01 Instruments #1–#8 (SysEx 08H–0FH / 18H–1FH / 28H–2FH)',
      },
    ],
    sidebarAriaLabel: '16-Slot Patch Group Manager',
    eyebrow: 'PATCH GROUP (16 SLOTS)',
    filenamePlaceholder: 'fb01-1-01-1-16.json',
    rangeSelectTitle: 'Switch to any 16-slot FB-01 RAM range (Bank 1: 1-01–1-48, Bank 2: 2-01–2-48)',
    storeBankTitle: 'Store populated slots to FB-01 RAM Bank via Read-Modify-Write 48-voice dump (Option-click for Store Group To…)',
    fetchBankTitle: 'Fetch the 48-voice RAM bank from FB-01 and populate this 16-slot range',
    exportBankSyxTitle: 'Export populated slots in this group as 139B FB-01 single-voice SysEx frames (.syx)',
    monitor: {
      byteCountText: '139 bytes',
      headerHtml: 'Scratch Patch SysEx Dump (Instrument Working Voice <code>08H+i</code> &middot; 64B nibblized)',
    },
    storeDialog: {
      picker: '2d',
      title: 'Store Voice to FB-01 RAM Memory',
      subtitle: 'Writes to FB-01 RAM Bank 1 or 2 (1-01–2-48) via a Read-Modify-Write 48-voice bank dump so untouched slots stay safe.',
      bankLabel: 'RAM Bank (1–2)',
      patchLabel: 'Voice Slot (01–48)',
      hintHtml: 'Turn <strong>Memory Protect OFF</strong> (SYSTEM SET UP → Protect OFF) and verify the rear <strong>BATTERY</strong> switch is ON. Stores the first 7 ASCII characters on FB-01 LCD.',
    },
    storeGroupDialog: {
      subtitle: 'Write all populated slots in this 16-slot group to any FB-01 RAM range (Bank 1 or Bank 2).',
      hintHtml: 'Performs a Read-Modify-Write 48-voice bank dump (6,363 bytes) preserving the other 32 voices in the target RAM bank.',
    },
    fetchDialog: {
      picker: '2d',
      title: 'Fetch from FB-01',
      subtitle: 'Fetch any RAM (Banks 1–2) or factory ROM (Banks 3–7, 240 voices) preset, or read the active Instrument Edit Buffer.',
      bankLabel: 'Voice Bank (1–2 RAM, 3–7 ROM)',
      patchLabel: 'Voice (01–48)',
      selectOnlyLabel: 'Select on FB-01',
      selectOnlyTitle: 'Send Table 1 Voice Bank ($04) + Voice # ($05) to the active Instrument without changing Scratch',
      editBufTitle: 'Request current Working Voice Edit Buffer from the active FB-01 Instrument',
    },
    archiveBrowserSubtitle: 'Audition voices directly into the FB-01 Instrument Edit Buffer or pull favorites from .json / 48-voice .syx bank files into your active 16-slot group.',
    setupGuide: {
      title: 'Yamaha FB-01 — Untested on Hardware & Front-Panel Setup',
      intro: 'This editor was built from the Yamaha FB-01 MIDI spec without physical hardware to test against. Back up RAM Banks 1–2 before storing, and check these settings:',
      actions: [
        '<strong>Back up RAM Banks 1–2 first!</strong> This editor is <strong>untested on real FB-01 hardware</strong>, and Store writes an entire 48-voice bank (6,363 bytes). Try Fetch &amp; live editing first, or run <strong>FB01 &#9662; → Run Hardware Self-Test…</strong>.',
        '<strong>Rear BATTERY switch = ON</strong> — required to retain stored RAM voices &amp; configs after power-off.',
        '<strong>Memory Protect = OFF</strong> — press <code>SYSTEM SET UP</code> until <code>Protect</code>, press <code>−1/NO</code> to set <code>OFF</code> (needed for Store).',
        '<strong>System Channel = 1</strong> — press <code>SYSTEM SET UP</code> → <code>System ch#</code> and match the top-bar <strong>Channel</strong>.',
        '<strong>Configuration #17 (single)</strong> — recommended 8-voice single mode on Ch 1 (or click <strong>Select Config #17</strong> in Deep Dive).',
      ],
      notes: [
        '<strong>Combine = ON</strong> recalls Pitch Bend, Portamento, Poly/Mono &amp; PMD Controller with each voice.',
        '<strong>Connect MIDI OUT → From Synth</strong> so single-slot and 16-slot Stores preserve the other voices in RAM Bank 1/2 via Read-Modify-Write.',
      ],
      logHint: 'FB-01 setup: Rear Battery=ON · Protect=OFF · System ch#=Channel · Config #17 (single)',
    },
    layout: {
      modules: [
        {
          role: 'osc',
          title: 'FM ALGORITHM, FEEDBACK & VOICE FUNCTION',
          bodyClass: 'osc-layout',
          headerButton: {
            id: 'btn-one-osc-mode',
            label: '1-Op Sine',
            title: 'Solo OP 1 (Carrier) as a pure sine wave and silence OP 2–4 for clean from-scratch FM sculpting',
          },
          subpanels: [
            {
              title: 'Algorithm & Routing',
              pillsId: 'pills-voice',
              items: [
                {
                  kind: 'html',
                  html: `<div style="background:rgba(0,0,0,0.28);border:1px solid var(--border-subtle);border-radius:6px;padding:6px 8px;text-align:center;">
                    <svg id="svg-fb01-alg" viewBox="0 0 260 104" style="width:100%;max-width:260px;height:auto;display:block;margin:0 auto;" aria-label="FM Algorithm Diagram"></svg>
                    <div id="fb01-alg-desc" style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);margin-top:3px;">Alg 5 · (4→3)+(2→1)</div>
                  </div>`,
                },
                { id: 'ctrl-alg' },
              ],
            },
            {
              title: 'Voice Function (Combine)',
              items: [{ id: 'ctrl-voice-fn' }],
            },
          ],
        },
        {
          role: 'lfo',
          title: 'LFO & MODULATION',
          tag: 'SHARED YM2164 LFO · PMS / AMS',
          subpanels: [
            {
              title: 'Global LFO',
              items: [
                { id: 'ctrl-lfo' },
                { id: 'ctrl-lfo-sw', layout: 'switches' },
              ],
            },
            {
              title: 'Pitch & Amp Modulation',
              items: [{ id: 'ctrl-lfo-mod' }],
            },
          ],
        },
        {
          role: 'amp',
          title: '4 OPERATORS — LEVEL, RATIO, DETUNE & ENVELOPE (OP 4 → OP 1)',
          span: true,
          tag: 'GREEN = CARRIER · RED = MODULATOR · OP 4 = FEEDBACK',
          bodyClass: 'deep-grid-2',
          subpanels: [
            {
              id: 'subpanel-op4',
              title: 'OP 4 · MOD · FB',
              headerSlotId: 'hdr-op4-en',
              pillsId: 'pills-op4',
              envSvgId: 'svg-env-op4',
              items: [{ id: 'ctrl-op4-hero', layout: 'grid2' }],
            },
            {
              id: 'subpanel-op3',
              title: 'OP 3 · CAR',
              headerSlotId: 'hdr-op3-en',
              pillsId: 'pills-op3',
              envSvgId: 'svg-env-op3',
              items: [{ id: 'ctrl-op3-hero', layout: 'grid2' }],
            },
            {
              id: 'subpanel-op2',
              title: 'OP 2 · MOD',
              headerSlotId: 'hdr-op2-en',
              pillsId: 'pills-op2',
              envSvgId: 'svg-env-op2',
              items: [{ id: 'ctrl-op2-hero', layout: 'grid2' }],
            },
            {
              id: 'subpanel-op1',
              title: 'OP 1 · CAR',
              headerSlotId: 'hdr-op1-en',
              pillsId: 'pills-op1',
              envSvgId: 'svg-env-op1',
              items: [{ id: 'ctrl-op1-hero', layout: 'grid2' }],
            },
          ],
        },
      ],
      deepDive: {
        summary: 'Deep Dive — Decay 2, Coarse Detune (DT2), Velocity, Key Scaling & Voice Metadata',
        badgeId: 'deep-summary-badge',
        badgeInitial: 'All operator detail neutral',
        tabs: [
          {
            id: 'tab-dd-op43',
            label: 'Operators 4 & 3 Detail',
            gridClass: 'deep-grid-2',
            subpanels: [
              {
                id: 'subpanel-dd-op4',
                title: 'OP 4 Detail ($10–$17 · M1 / Feedback)',
                items: [{ id: 'ctrl-dd-op4', layout: 'grid2' }],
              },
              {
                id: 'subpanel-dd-op3',
                title: 'OP 3 Detail ($18–$1F · C1)',
                items: [{ id: 'ctrl-dd-op3', layout: 'grid2' }],
              },
            ],
          },
          {
            id: 'tab-dd-op21',
            label: 'Operators 2 & 1 Detail',
            gridClass: 'deep-grid-2',
            subpanels: [
              {
                id: 'subpanel-dd-op2',
                title: 'OP 2 Detail ($20–$27 · M2)',
                items: [{ id: 'ctrl-dd-op2', layout: 'grid2' }],
              },
              {
                id: 'subpanel-dd-op1',
                title: 'OP 1 Detail ($28–$2F · C2 / Out)',
                items: [{ id: 'ctrl-dd-op1', layout: 'grid2' }],
              },
            ],
          },
          {
            id: 'tab-dd-meta',
            label: 'Voice Code & FB-01 Setup',
            gridClass: 'deep-grid-2',
            subpanels: [
              {
                title: 'Voice Metadata ($07)',
                items: [{ id: 'ctrl-dd-meta' }],
              },
              {
                title: 'Quick Hardware Helpers',
                items: [
                  {
                    kind: 'note',
                    html: 'If your FB-01 is in a multi-instrument configuration and ignoring notes on Channel 1, recall ROM <strong>Configuration #17 (single)</strong> to allocate all 8 voices to Instrument #1 on MIDI Channel 1.',
                  },
                  {
                    kind: 'html',
                    html: '<div><button type="button" id="btn-select-cfg17" class="btn btn-mini" title="Send Table 3 System Function $22 = 16 (ROM Configuration #17: Single 8-voice on Ch 1)">Select Config #17 (Single)</button></div>',
                  },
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
      const bytes = encodeSingleVoiceSysEx(patch, {
        channel: getActiveChannel(),
        instrument: activeInstrument,
      });
      const code = memory.isWritableOrigin(origin) ? formatSlotCode(origin.bank, origin.patchNum) : `inst${activeInstrument + 1}`;
      const slug = sanitizeFilename(patch.name || 'fb01-voice');
      return { bytes, filename: `fb01-${code}-${slug}.syx` };
    },
    encodePreviewSyx: (patch) => {
      const bytes = encodeSingleVoiceSysEx(patch, {
        channel: getActiveChannel(),
        instrument: activeInstrument,
      });
      return {
        bytes,
        byteCountText: `${bytes.length} bytes`,
      };
    },
  },

  params: {
    list: PARAMETERS,
    getBadgeText: (p) =>
      p.encoding === 'klsType'
        ? `${p.byte.toString(16).toUpperCase().padStart(2, '0')}/${p.byteHi.toString(16).toUpperCase().padStart(2, '0')}`
        : `${p.byte.toString(16).toUpperCase().padStart(2, '0')}H`,
    getTooltip: (p, { isSlider }) =>
      `Voice ${p.byte.toString(16).toUpperCase().padStart(2, '0')}H (Param ${(0x40 + p.byte).toString(16).toUpperCase()}H): ${p.name}${p.hint ? ' — ' + p.hint : ''}${isSlider ? ' · Double-click to reset' : ''}`,
    formatValue: formatParamValue,
    getValue: getParamValue,
    setValue: setParamValue,
    onAfterEdit: (ctx) => {
      refreshOperatorVisualsAndPills(ctx);
    },
  },

  initTemplates: [
    { buttonId: 'btn-init-saw', label: 'Init Saw', title: 'Clean bright 2-op FM Sawtooth init (Alg 5, OP 4→3)', create: () => createInitPatch('saw') },
    { buttonId: 'btn-init-ep', label: 'Init FM EP', title: 'Classic Yamaha 4-op FM Electric Piano (Alg 5: Tine + Body)', create: () => createInitPatch('ep') },
    { buttonId: 'btn-init-brass', label: 'Init Brass', title: 'Warm detuned 4-op FM Poly Brass (Alg 5)', create: () => createInitPatch('brass') },
  ],

  oneOscMode: {
    buttonId: 'btn-one-osc-mode',
    apply: (ctx) => {
      ctx.onParamEdit('alg', 7, { isFinal: true });
      ctx.onParamEdit('fb', 0, { isFinal: true });
      ctx.onParamEdit('op1_en', 1, { isFinal: true });
      ctx.onParamEdit('op1_tl', 8, { isFinal: true });
      ctx.onParamEdit('op1_mul', 1, { isFinal: true });
      ctx.onParamEdit('op1_caram', 1, { isFinal: true });
      ctx.onParamEdit('op2_tl', 127, { isFinal: true });
      ctx.onParamEdit('op3_tl', 127, { isFinal: true });
      ctx.onParamEdit('op4_tl', 127, { isFinal: true });
      ctx.setActionStatus('1-Op Sine: soloed OP 1 Carrier (pure sine wave, OP 2–4 silent)', 'ok');
    },
  },

  randomize: () => {
    const randInt = (lo, hi) => lo + Math.floor(Math.random() * (hi - lo + 1));
    const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
    const prefixes = ['FM ', 'Cry', 'Bel', 'Syn', 'Brs', 'Key', 'Pad', 'Clv', 'Bas', 'Org'];
    const suffixes = ['1', '2', '3', 'X', 'Pro', 'Air', 'Gem', 'Vox', 'Tap', 'Mix'];
    const patch = createInitPatch('saw');
    patch.name = `${pick(prefixes)}${pick(suffixes)}`.slice(0, 7);

    const alg = pick([0, 1, 3, 4, 4, 5, 6, 7]);
    const set = (k, v) => setParamValue(patch, PARAM_BY_KEY.get(k), v);
    set('alg', alg);
    set('fb', randInt(0, 7));
    set('lfoWave', randInt(0, 3));
    set('lfoSpeed', randInt(48, 130));
    set('pms', randInt(1, 3));
    set('ams', Math.random() < 0.35 ? randInt(1, 2) : 0);
    set('amd', Math.random() < 0.35 ? randInt(12, 42) : 0);

    const musicalMuls = [0, 1, 1, 1, 2, 2, 3, 4, 5, 7, 8, 10, 14];
    for (const op of OPERATOR_SPECS) {
      const isCar = isOperatorCarrier(alg, op.num);
      set(`${op.id}_en`, 1);
      set(`${op.id}_caram`, isCar ? 1 : 0);
      set(`${op.id}_tl`, isCar ? randInt(4, 24) : randInt(18, 62));
      set(`${op.id}_mul`, isCar ? pick([0, 1, 1, 1, 2]) : pick(musicalMuls));
      set(`${op.id}_dt1`, randInt(-2, 2));
      set(`${op.id}_dt2`, !isCar && Math.random() < 0.2 ? randInt(1, 3) : 0);
      set(`${op.id}_ar`, isCar ? randInt(18, 31) : randInt(16, 31));
      set(`${op.id}_d1r`, randInt(4, 18));
      set(`${op.id}_d2r`, isCar ? randInt(0, 8) : randInt(0, 12));
      set(`${op.id}_sl`, isCar ? randInt(0, 7) : randInt(2, 12));
      set(`${op.id}_rr`, randInt(4, 11));
      set(`${op.id}_veltl`, isCar ? randInt(1, 4) : randInt(2, 6));
      set(`${op.id}_krs`, randInt(0, 2));
    }
    writeNameToBytes(patch.bytes, patch.name);

    return {
      patch,
      originLabel: `Random · ${patch.name}`,
      statusMsg: `Generated musical 4-op FM patch "${patch.name}" (Alg ${alg + 1})`,
    };
  },

  midi: {
    editThrottleMs: 20,
    groupStoreDelayMs: 0,
    groupFetchTimeoutMs: 1200,
    groupFetchDelayMs: 0,
    groupFetchRetries: 1,

    onConnectionChange: (ctx, info) => {
      if (info.outChanged) {
        ctx.clearEditThrottle();
        cancelPendingSingleFetch();
      }
    },

    encodeParamMessages: (ctx, patchObj, param) => {
      const msgs = encodeParamMessages(patchObj, param, {
        channel: ctx.state.channel,
        instrument: activeInstrument,
      });
      if (!msgs) return null;
      const val = getParamValue(patchObj, param);
      return {
        messages: msgs,
        description: `Inst #${activeInstrument + 1} ${param.name} = ${formatParamValue(param, val, patchObj)}`,
      };
    },

    sendLiveScratch: (ctx, patchObj, { label = '', quiet = false } = {}) => {
      if (!ctx.state.midiOut) {
        if (!quiet) ctx.ensureMidiOut();
        return false;
      }
      const syx = encodeSingleVoiceSysEx(patchObj, {
        channel: ctx.state.channel,
        instrument: activeInstrument,
      });
      const desc = label
        ? `Inst #${activeInstrument + 1} Edit Buffer — ${label}`
        : `Inst #${activeInstrument + 1} Edit Buffer "${patchObj.name || 'Init'}"`;
      if (!ctx.sendRawMidi(syx, desc)) return false;
      ctx.clearEditThrottle();
      if (!quiet) {
        ctx.setActionStatus(`Sent "${patchObj.name || 'voice'}" to FB-01 Inst #${activeInstrument + 1}`, 'ok');
      }
      return true;
    },

    prepareGroupStore: async (ctx, rangeInfo) => {
      const bank = rangeInfo.bank;
      const img = await fetchRamBankForRmw(ctx, bank);
      activeGroupStoreBatch = {
        bank,
        header: img.header,
        voices: img.voices,
        label: `Group Store ${rangeInfo.label}`,
      };
    },

    storeSlotToHardware: async (ctx, addr, hwPatch, { name, isEmpty, isGroupStore }) => {
      if (addr.bank < 0 || addr.bank >= NUM_RAM_BANKS) return false;
      const patchBytes = new Uint8Array(hwPatch.bytes);
      if (isEmpty) {
        patchBytes.set(createInitPatch('saw').bytes);
        writeNameToBytes(patchBytes, 'InitSaw');
      } else if (name) {
        writeNameToBytes(patchBytes, name);
      }

      if (isGroupStore && activeGroupStoreBatch && activeGroupStoreBatch.bank === addr.bank) {
        activeGroupStoreBatch.voices[addr.patchNum] = patchBytes;
        return true;
      }

      // Single-slot Read-Modify-Write bank store
      const img = await fetchRamBankForRmw(ctx, addr.bank);
      img.voices[addr.patchNum] = patchBytes;
      const code = formatSlotCode(addr.bank, addr.patchNum);
      const res = await commitRamBankToHardware(
        ctx,
        addr.bank,
        img.header,
        img.voices,
        `Store ${code} ${isEmpty ? '(empty/Init)' : `"${name || 'Init'}"`}`
      );
      return res.ok;
    },

    afterGroupStore: async (ctx) => {
      const batch = activeGroupStoreBatch;
      activeGroupStoreBatch = null;
      if (!batch) return;
      const res = await commitRamBankToHardware(ctx, batch.bank, batch.header, batch.voices, batch.label);
      if (!res.ok) {
        throw new Error(res.reason || `Failed to store RAM Bank ${batch.bank + 1}`);
      }
    },

    prepareGroupFetch: async (ctx, rangeInfo) => {
      activeGroupFetchBank = null;
      const bank = rangeInfo.bank;
      const req = encodeRequestVoiceBank(bank, { channel: ctx.state.channel });
      const waitP = waitForVoiceBankDump(bank, 6000);
      ctx.sendRawMidi(req, `Group Fetch Bank ${bank + 1} (48 voices)`);
      const dump = await waitP;
      if (dump) {
        cacheBankDump(dump);
        activeGroupFetchBank = { bank, dump };
      }
    },

    requestPatch: (ctx, { bank, patchNum, code }, { isGroupFetch }) => {
      if (isGroupFetch) {
        const cached = activeGroupFetchBank?.bank === bank ? activeGroupFetchBank.dump : null;
        if (cached && cached.voices[patchNum]) {
          const v = cached.voices[patchNum];
          Promise.resolve().then(() => {
            ctx.resolveGroupFetch({
              kind: 'group-voice',
              bank,
              patchNum,
              checksumOk: v.checksumOk,
              patch: v.patch,
            });
          });
        }
        return;
      }

      // Single-voice Fetch (RAM 1–2 or ROM 3–7): select Bank + Voice on Instrument i, then request Edit Buffer (139B)
      cancelPendingSingleFetch();
      const [selBank, selVoice] = encodeSelectBankAndVoice(bank, patchNum, {
        channel: ctx.state.channel,
        instrument: activeInstrument,
      });
      const lbl = code || formatSlotCode(bank, patchNum);
      ctx.sendRawMidi(selBank, `Inst #${activeInstrument + 1} Bank = ${bank + 1}`);
      ctx.sendRawMidi(selVoice, `Inst #${activeInstrument + 1} Voice = ${patchNum + 1} (${lbl})`);
      pendingSingleFetchTarget = {
        bank,
        patchNum,
        code: lbl,
        isRom: bank >= NUM_RAM_BANKS,
      };
      pendingSingleFetchTimer = setTimeout(() => {
        pendingSingleFetchTimer = null;
        if (!ctx.state.midiOut) return;
        ctx.sendRawMidi(
          encodeRequestInstrumentVoice({ channel: ctx.state.channel, instrument: activeInstrument }),
          `Request Inst #${activeInstrument + 1} Voice (${lbl})`
        );
      }, 25);
    },

    requestEditBuffer: (ctx) => {
      cancelPendingSingleFetch();
      ctx.sendRawMidi(
        encodeRequestInstrumentVoice({ channel: ctx.state.channel, instrument: activeInstrument }),
        `Request Inst #${activeInstrument + 1} Edit Buffer`
      );
      return `Inst #${activeInstrument + 1} Edit Buffer`;
    },

    selectOnSynth: (ctx, { bank, patchNum, code }) => {
      const [selBank, selVoice] = encodeSelectBankAndVoice(bank, patchNum, {
        channel: ctx.state.channel,
        instrument: activeInstrument,
      });
      const lbl = code || formatSlotCode(bank, patchNum);
      const romName = bank >= NUM_RAM_BANKS ? getRomVoiceName(bank, patchNum) : '';
      ctx.sendRawMidi(selBank, `Inst #${activeInstrument + 1} Voice Bank -> ${bank + 1}`);
      ctx.sendRawMidi(selVoice, `Inst #${activeInstrument + 1} Voice # -> ${patchNum + 1} (${lbl})`);
      ctx.setActionStatus(
        `Selected ${lbl}${romName ? ' ' + romName : ''} on FB-01 Inst #${activeInstrument + 1} (Scratch unchanged)`,
        'ok'
      );
    },

    matchGroupFetchReply: (decoded, addr) =>
      Boolean(decoded && decoded.kind === 'group-voice' && decoded.bank === addr.bank && decoded.patchNum === addr.patchNum),

    extractFetchedSlot: (decoded, addr) => ({
      empty: false,
      patch: decoded.patch,
      name: decoded.patch.name || `Voice ${addr.code}`,
    }),

    onMidiMessage: (ctx, event) => {
      const data = event.data;
      if (!data || data.length === 0 || data[0] >= 0xf8) return false;

      if (data[0] !== 0xf0) return false;

      // 1. Handshake (ACK 02H / NAK 03H / Cancel 04H)
      const hs = decodeHandshakeSysEx(data);
      if (hs) {
        if (hs.status === 'ACK') {
          ctx.logMidi('rx', `FB-01 ACK (02H, Ch ${hs.channel})`, data);
        } else if (hs.status === 'CANCEL') {
          ctx.logMidi('err', `FB-01 Cancel (04H, Ch ${hs.channel}) — Memory Protect ON or ROM target`, data);
        } else {
          ctx.logMidi('err', `FB-01 NAK (03H, Ch ${hs.channel}) — checksum or framing error`, data);
        }
        if (pendingHandshakeResolver) {
          pendingHandshakeResolver(hs);
        }
        return true;
      }

      // 2. 48-Voice Bank Dump (6,363B or legacy 6,360B)
      const bankDump = decodeVoiceBankSysEx(data);
      if (bankDump) {
        ctx.logMidi(
          'rx',
          `Received Bank ${bankDump.bank + 1} "${bankDump.bankName || 'BANK'}" (48 voices)${bankDump.checksumOk ? '' : ' [CKSUM ERR]'}`,
          data
        );
        if (bankDump.bank < NUM_RAM_BANKS) cacheBankDump(bankDump);
        if (pendingBankDumpResolver) {
          pendingBankDumpResolver(bankDump);
          return true;
        }
        return true;
      }

      // 3. 139-byte Single Instrument Voice Dump (Edit Buffer or Single Fetch)
      const single = decodeSingleVoiceSysEx(data);
      if (single) {
        const target = pendingSingleFetchTarget;
        pendingSingleFetchTarget = null;
        const patch = clonePatch(single.patch);
        const tag = `Inst #${single.instrument + 1}`;
        const label = target
          ? `${target.isRom ? 'ROM ' : ''}${target.code} "${patch.name}"`
          : `${tag} Edit Buffer "${patch.name}"`;
        ctx.logMidi('rx', `Received Voice ${label}${single.checksumOk ? '' : ' [CKSUM ERR]'}`, data);

        const origin = target
          ? memory.makeSlotOrigin({ bank: target.bank, patchNum: target.patchNum }, patch.name)
          : memory.makeNonSlotOrigin('editbuf', `${tag}${patch.name ? ' · ' + patch.name : ''}`);

        ctx.handleFetchedPatch({
          patch,
          origin,
          isLiveSlot: single.instrument === activeInstrument,
          checksumOk: single.checksumOk,
          statusMsg: `Fetched ${label} into Scratch`,
        });
        return true;
      }

      ctx.logMidi('rx', `SysEx (${data.length} bytes)`, data);
      return false;
    },
  },

  ui: {
    buildCustomControls: (ctx) => {
      engineCtx = ctx;
      bindCustomDom();
    },

    syncCustomControls: (ctx, active) => {
      refreshOperatorVisualsAndPills(ctx, active);
      if (dom.btnInstToggle) {
        dom.btnInstToggle.textContent = `Inst: #${activeInstrument + 1}`;
      }
    },

    bindCustomEvents: (ctx) => {
      dom.btnInstToggle?.addEventListener('click', () => {
        activeInstrument = (activeInstrument + 1) % NUM_INSTRUMENTS;
        if (dom.btnInstToggle) dom.btnInstToggle.textContent = `Inst: #${activeInstrument + 1}`;
        ctx.refreshOriginDisplay();
        ctx.refreshSysExPreview();
        ctx.setActionStatus(`Live target switched to FB-01 Instrument #${activeInstrument + 1}`, 'ok');
      });

      dom.btnSelectConfig17?.addEventListener('click', () => {
        if (!ctx.ensureMidiOut()) return;
        const msg = encodeSelectConfiguration(16, { channel: ctx.state.channel }); // #17 single = 16
        ctx.sendRawMidi(msg, 'Select ROM Configuration #17 (single, 8-voice Ch 1)');
        ctx.setActionStatus('Selected FB-01 ROM Configuration #17 (Single 8-voice, Ch 1)', 'ok');
      });
    },
  },
});

engine.boot();
