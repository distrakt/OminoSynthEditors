// Run with: jsc -m tests/verify_hardware_selftest.mjs
import { createMemoryMap } from '../common/memory-map.js';
import {
  AUDIBLE_CONTOURS,
  NOTE_COUNT,
  NOTE_LOW,
  classifyResult,
  classifyWireTransport,
  createSelfTestRunner,
  findSweepParams,
  msStats,
  noteSequence,
  pickRomTestSlot,
  pickTestSlots,
  planBatches,
  testValues,
} from '../common/hardware-selftest.js';
import { PARAMETERS as MAX_PARAMS } from '../Max/max-midi.js';
import { PARAMETERS as M1000_PARAMS } from '../Matrix1000/matrix1000-midi.js';
import { PARAMETERS as PRO800_PARAMS } from '../Pro800/pro800-midi.js';
import { PARAMETERS as BLOFELD_PARAMS } from '../Blofeld/blofeld-midi.js';
import { PARAMETERS as JP8000_PARAMS } from '../JP8000/jp8000-midi.js';
import { createStorySuite } from './story-harness.mjs';

const stories = createStorySuite(
  'Hardware Self-Test',
  typeof arguments !== 'undefined' ? arguments : []
);

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

// ==================== 1. PURE HELPERS ====================
{
  // 1D with ROM + trailing scratch slot (0..79 ROM, 80..98 user, 99 scratch)
  const mem1D = createMemoryMap({
    totalSlots: 100,
    slotKind: ({ id }) => (id < 80 ? 'rom' : id === 99 ? 'scratch' : 'user'),
    formatCode: ({ id }) => `#${String(id).padStart(2, '0')}`,
  });
  const picked1D = pickTestSlots(mem1D);
  assert(picked1D.length === 2, '1D should pick 2 slots');
  assert(picked1D[0].code === '#97' && picked1D[1].code === '#98', `1D expected #97,#98 got ${picked1D.map((s) => s.code)}`);
  const rom1D = pickRomTestSlot(mem1D);
  assert(rom1D && rom1D.code === '#00', `1D expected ROM slot #00, got ${rom1D?.code}`);

  // 2D with trailing scratch slot (4 banks x 100, D99 = scratch)
  const letters = ['A', 'B', 'C', 'D'];
  const mem2D = createMemoryMap({
    banks: 4,
    patchesPerBank: 100,
    bankNames: letters,
    slotKind: ({ id }) => (id === 399 ? 'scratch' : 'user'),
    formatCode: ({ bank, patchNum }) => `${letters[bank]}${String(patchNum).padStart(2, '0')}`,
  });
  const picked2D = pickTestSlots(mem2D);
  assert(picked2D.length === 2, '2D should pick 2 slots');
  assert(picked2D[0].code === 'D97' && picked2D[1].code === 'D98', `2D expected D97,D98 got ${picked2D.map((s) => s.code)}`);

  // Note sequence: 25 unique pitches 48..72
  const seq = noteSequence();
  assert(seq.length === NOTE_COUNT, 'noteSequence length must be 25');
  assert(seq[0] === NOTE_LOW && seq[1] === NOTE_LOW + 7, 'noteSequence must start at 48, +7');
  const uniq = new Set(seq);
  assert(uniq.size === NOTE_COUNT, 'noteSequence must hit every pitch once');
  for (const n of seq) assert(n >= NOTE_LOW && n < NOTE_LOW + NOTE_COUNT, `note out of range: ${n}`);

  // Audible contours: 5x5 = 25 steps, all cutoff values >= 0.30 (avoid silent bottom 20%)
  assert(AUDIBLE_CONTOURS.length === 5, 'Expected 5 audible groups');
  for (const g of AUDIBLE_CONTOURS) {
    assert(g.cut.length === 5, 'Each audible group must have 5 cutoff steps');
    for (const c of g.cut) assert(c >= 0.3 && c <= 1.0, `Audible cutoff out of [0.30..1.0]: ${c}`);
  }

  // Timing stats helper
  const st = msStats([10, 20, 30, 40, 100]);
  assert(st.min === 10 && st.avg === 40 && st.max === 100 && st.count === 5, `Unexpected msStats: ${JSON.stringify(st)}`);
  assert(msStats([]) === null, 'Empty msStats should return null');

  // Result classification
  assert(classifyResult({ wrote: 64, read: 64, before: 0, min: 0, max: 127 }) === 'PASS', 'exact match is PASS');
  assert(classifyResult({ wrote: 64, read: 0, before: 0, min: 0, max: 127 }) === 'LOST', 'unchanged is LOST');
  assert(classifyResult({ wrote: 64, read: 63, before: 0, min: 0, max: 127 }) === 'QUANT', 'within 3% is QUANT');
  assert(classifyResult({ wrote: 64, read: 12, before: 0, min: 0, max: 127 }) === 'FAIL', 'far off is FAIL');

  assert(classifyWireTransport([Uint8Array.from([0xf0, 0x10, 0x06, 0x00, 0x01, 0xf7])]) === 'SysEx', 'F0 is SysEx');
  assert(classifyWireTransport([Uint8Array.from([0xb0, 74, 64])]) === 'CC', 'B0 single CC is CC');
  assert(
    classifyWireTransport([
      Uint8Array.from([0xb0, 99, 0]),
      Uint8Array.from([0xb0, 98, 39]),
      Uint8Array.from([0xb0, 6, 1]),
      Uint8Array.from([0xb0, 38, 72]),
    ]) === 'NRPN',
    'CC 99/98/6/38 sequence is NRPN'
  );

  // 4-point checkerboard testValues across unsigned, non-power-of-two, tiny, and signed ranges
  assert(testValues({ min: 0, max: 63 }).join(',') === '0,21,42,63', `0..63 got ${testValues({ min: 0, max: 63 })}`);
  assert(testValues({ min: 0, max: 127 }).join(',') === '0,42,85,127', `0..127 got ${testValues({ min: 0, max: 127 })}`);
  assert(testValues({ min: 0, max: 32 }).join(',') === '0,10,21,32', `0..32 got ${testValues({ min: 0, max: 32 })}`);
  assert(testValues({ min: 0, max: 20 }).join(',') === '0,5,10,20', `0..20 got ${testValues({ min: 0, max: 20 })}`);
  assert(testValues({ min: 1, max: 20 }).join(',') === '1,5,10,20', `1..20 got ${testValues({ min: 1, max: 20 })}`);
  assert(testValues({ min: 0, max: 3 }).join(',') === '0,1,2,3', `0..3 got ${testValues({ min: 0, max: 3 })}`);
  assert(testValues({ min: 0, max: 1 }).join(',') === '0,1', `0..1 got ${testValues({ min: 0, max: 1 })}`);
  assert(testValues({ min: -63, max: 63 }).join(',') === '-63,-21,42,63', `-63..63 got ${testValues({ min: -63, max: 63 })}`);
  assert(testValues({ min: -31, max: 31 }).join(',') === '-31,-21,10,31', `-31..31 got ${testValues({ min: -31, max: 31 })}`);

  // Batch planning: distinct groups batch together, conditional/customUi stay solo
  const units = [
    { id: 'a', wireKey: 'w0', param: { byte: 0, section: 'osc', group: 'o1' } },
    { id: 'b', wireKey: 'w1', param: { byte: 1, section: 'filter', group: 'f1' } },
    { id: 'c', wireKey: 'w2', param: { byte: 2, section: 'osc', group: 'o1' } }, // same section:group as a
    { id: 'd', wireKey: 'w3', param: { byte: 3, section: 'amp', group: 'a1', isActive: () => true } }, // solo
    { id: 'e', wireKey: 'w4', param: { byte: 4, section: 'fx', group: 'x1', customUi: true } }, // solo
  ];
  const batches = planBatches(units, 8);
  assert(batches.length === 4, `Expected 4 batches, got ${batches.length}`);
  assert(batches[0].length === 2 && batches[0][0].id === 'a' && batches[0][1].id === 'b', 'a & b should batch');
  assert(batches[1].length === 1 && batches[1][0].id === 'c', 'c collides group with a');
  assert(batches[2].length === 1 && batches[2][0].id === 'd', 'isActive stays solo');
  assert(batches[3].length === 1 && batches[3][0].id === 'e', 'customUi stays solo');

  // Slot batching: allows customUi and same-section params with distinct bytes/wireKeys to batch
  const slotBatches = planBatches(units, 48, { allowCustomUi: true, groupBySection: false });
  assert(slotBatches.length === 2, `Expected 2 slot batches (4 batched + 1 isActive solo), got ${slotBatches.length}`);
  assert(slotBatches[0].length === 4, `Expected a,b,c,e batched together, got ${slotBatches[0].length}`);
  assert(slotBatches[1].length === 1 && slotBatches[1][0].id === 'd', 'isActive still stays solo in slot batching');

  // Container-based & ungrouped params must not spuriously collide with each other on empty ":"
  const containerUnits = [
    { id: 'x', wireKey: 'w0', param: { byte: 0, container: 'ctrl-a' } },
    { id: 'y', wireKey: 'w1', param: { byte: 1, container: 'ctrl-b' } },
    { id: 'z', wireKey: 'w2', param: { byte: 2 } },
    { id: 'w', wireKey: 'w3', param: { byte: 3 } },
  ];
  const cb = planBatches(containerUnits, 8);
  assert(cb.length === 1 && cb[0].length === 4, `Expected 1 batch of 4 for distinct containers/ungrouped, got ${cb.length}`);

  // Sweep param discovery (synthetic + real schemas)
  const synthList = [
    { key: 'cutoffMod', name: 'Cutoff Mod Amt', min: 0, max: 127, control: 'slider' },
    { key: 'filterEnv', name: 'Filter Env Cutoff', min: 0, max: 127, control: 'slider' },
    { key: 'vcfCutoff', name: 'Filter Cutoff', min: 0, max: 127, control: 'slider' },
    { key: 'vcfRes', name: 'Filter Resonance', min: 0, max: 127, control: 'slider' },
  ];
  const sw = findSweepParams(synthList);
  assert(sw.cutoff?.id === 'vcfCutoff', `Expected vcfCutoff, got ${sw.cutoff?.id}`);
  assert(sw.resonance?.id === 'vcfRes', `Expected vcfRes, got ${sw.resonance?.id}`);

  for (const [name, list] of [
    ['MAX', MAX_PARAMS],
    ['Matrix-1000', M1000_PARAMS],
    ['Pro-800', PRO800_PARAMS],
    ['Blofeld', BLOFELD_PARAMS],
    ['JP-8000', JP8000_PARAMS],
  ]) {
    const found = findSweepParams(list);
    assert(found.cutoff, `${name}: findSweepParams should find a cutoff param`);
  }
}

// ==================== 2. SIMULATED SYNTH HARNESS ====================
function makeSimSynth(faults = {}) {
  const PARAMS = [
    { key: 'oscPitch', byte: 0, name: 'Osc Pitch', min: 0, max: 63, section: 'osc', group: 'o1', control: 'slider' },
    { key: 'oscWave', byte: 1, name: 'Osc Wave', min: 0, max: 3, section: 'osc', group: 'o2', control: 'segmented' },
    { key: 'cutoff', byte: 2, name: 'Filter Cutoff', min: 0, max: 127, section: 'filter', group: 'f1', control: 'slider' },
    { key: 'res', byte: 3, name: 'Filter Resonance', min: 0, max: 127, section: 'filter', group: 'f2', control: 'slider' },
    { key: 'envAtk', byte: 4, name: 'Amp Attack', min: 0, max: 127, section: 'amp', group: 'a1', control: 'slider' },
    { key: 'envRel', byte: 5, name: 'Amp Release', min: 0, max: 127, section: 'amp', group: 'a2', control: 'slider' },
    { key: 'lfoRate', byte: 6, name: 'LFO Rate', min: 0, max: 127, section: 'lfo', group: 'l1', control: 'slider' },
    { key: 'packedLo', byte: 8, name: 'Packed Low', min: 0, max: 7, section: 'pack', group: 'p1', wireKey: 'b:8', bitMask: 0x07, bitShift: 0 },
    { key: 'packedHi', byte: 8, name: 'Packed High', min: 0, max: 1, section: 'pack', group: 'p2', wireKey: 'b:8', bitMask: 0x08, bitShift: 3 },
    { key: 'hiddenFlag', byte: 7, name: 'Dump Only Flag', min: 0, max: 1, section: 'misc', group: 'm1', transport: 'dump-only' },
  ];
  const byByte = new Map(PARAMS.map((p) => [p.byte, p]));

  const memory = createMemoryMap({
    totalSlots: 10,
    slotKind: ({ id }) => (id === 9 ? 'scratch' : 'user'),
    formatCode: ({ id }) => `#0${id}`,
  });

  const makeDefault = () => ({ name: 'Init', bytes: Uint8Array.from([24, 0, 100, 10, 5, 20, 40, 0, 0]) });
  const clone = (p) => ({ name: p.name, bytes: new Uint8Array(p.bytes) });

  // Hardware state: scratch buffer + 10 slots
  let hwScratch = makeDefault();
  const hwSlots = Array.from({ length: 10 }, (_, i) => ({
    name: `Orig${i}`,
    bytes: Uint8Array.from([10 + i, i % 4, 50 + i, 20 + i, i, 30 + i, 15 + i, i % 2, i & 0x0f]),
  }));

  const sentMidi = [];
  const shownPatches = [];
  let storeCount = 0;

  const env = {
    synthName: 'SimSynth',
    params: {
      list: PARAMS,
      getId: (p) => p.key,
      getValue: (p, id) => {
        const def = PARAMS.find((x) => x.key === id);
        if (def.bitMask) return (p.bytes[def.byte] & def.bitMask) >> def.bitShift;
        return p.bytes[def.byte];
      },
      setValue: (p, id, v) => {
        const def = PARAMS.find((x) => x.key === id);
        if (def.bitMask) {
          p.bytes[def.byte] = (p.bytes[def.byte] & ~def.bitMask) | ((v << def.bitShift) & def.bitMask);
        } else {
          p.bytes[def.byte] = v;
        }
      },
      getBadgeText: (p) => `#${p.byte}`,
    },
    patch: {
      createDefault: makeDefault,
      clone,
      setName: (p, name) => {
        p.name = String(name).slice(0, 8);
      },
      encodePreviewSyx: (p) => {
        // 8-byte name + 9 param bytes
        const out = new Uint8Array(17);
        const nm = (p.name || '').padEnd(8, ' ').slice(0, 8);
        for (let i = 0; i < 8; i++) out[i] = nm.charCodeAt(i) & 0x7f;
        out.set(p.bytes, 8);
        return { bytes: out };
      },
    },
    midi: {
      encodeParamMessages: (_ctx, patchObj, p) => {
        if (p.transport === 'dump-only') return null;
        return { messages: Uint8Array.from([0xf0, 0x7d, p.byte, patchObj.bytes[p.byte], 0xf7]) };
      },
    },
    encodeCtx: {},
    memory,
    canReadScratch: true,
    canStoreSlots: true,
    send: (messages) => {
      const list = Array.isArray(messages) && messages[0] instanceof Uint8Array ? messages : [messages];
      for (const m of list) {
        const arr = m instanceof Uint8Array ? m : Uint8Array.from(m);
        sentMidi.push(arr);
        // Handle simulated param SysEx: F0 7D <byte> <val> F7
        if (arr[0] === 0xf0 && arr[1] === 0x7d && arr.length === 5) {
          const b = arr[2];
          let v = arr[3];
          const p = byByte.get(b);
          if (p && (faults.ignoreKey === p.key || faults.ignoreKeys?.includes(p.key))) continue;
          if (p && faults.quantKey === p.key) v = v & ~1; // rounds odd to even
          if (p && faults.badWriteKey === p.key) v = (v + 33) & 0x7f; // wrong value -> FAIL
          if (faults.wrapMaxKey === 'packedLo' && b === 8 && (v & 0x07) === 7) v = v & ~0x07; // top value wraps to 0 (before) -> FAIL, not LOST
          hwScratch.bytes[b] = v;
          if (p && faults.crossKey === p.key) {
            hwScratch.bytes[6] = (hwScratch.bytes[6] + 17) & 0x7f; // firmware coupling -> COUPLED
          }
        }
      }
      return true;
    },
    writeScratch: async (patchObj) => {
      hwScratch = clone(patchObj);
      return true;
    },
    readScratch: async () => clone(hwScratch),
    readSlot: async (addr) => {
      if (faults.unreadableSlotId === addr.id) return null;
      return clone(hwSlots[addr.id]);
    },
    storeSlot: async (addr, patchObj) => {
      storeCount++;
      if (faults.failRestoreAfter && storeCount >= faults.failRestoreAfter) {
        // Silently ignore the restore write so verify read-back catches it
        return true;
      }
      hwSlots[addr.id] = clone(patchObj);
      return true;
    },
    sleep: async () => {},
    channel: () => 3,
    show: (p) => shownPatches.push(clone(p)),
    timing: {
      paramDelayMs: 0,
      settleMs: 0,
      storeSettleMs: 0,
      fetchGapMs: 0,
      estFetchMs: 10,
      estStoreMs: 10,
      progressNoteIntervalMs: faults.progressNoteIntervalMs ?? 60000,
      progressNoteMs: 0,
    },
    info: { portOut: 'Sim Out', portIn: 'Sim In', channel: 3, build: '2026-12-27 16:00:00' },
  };

  return { env, hwSlots, sentMidi, shownPatches };
}

// ==================== 3. CLEAN FULL RUN ====================
{
  const sim = makeSimSynth();
  const orig7 = sim.env.patch.clone(sim.hwSlots[7]);
  const orig8 = sim.env.patch.clone(sim.hwSlots[8]);
  const runner = createSelfTestRunner(sim.env);

  const plan = runner.plan({ roundTrip: true, wholePatch: true, audible: true });
  assert(plan.liveCount === 9 && plan.dumpOnlyCount === 1, `Expected 9 live + 1 dump-only, got ${plan.liveCount}/${plan.dumpOnlyCount}`);
  assert(plan.slots.map((s) => s.code).join(',') === '#07,#08', `Expected #07,#08, got ${plan.slots.map((s) => s.code)}`);

  let lastFrac = -1;
  const res = await runner.run(
    { roundTrip: true, wholePatch: true, audible: true },
    {
      onProgress: ({ fraction }) => {
        lastFrac = fraction;
      },
    }
  );
  assert(!res.aborted && !res.fatal && !res.restoreFailed, `Clean run unexpected error: ${res.text}`);
  assert(res.failures === 0, `Clean run expected 0 failures, got ${res.failures}:\n${res.text}`);
  assert(lastFrac === 1, `Expected final progress 1, got ${lastFrac}`);
  assert(res.text.includes('Restore: OK (#07)  OK (#08)'), `Expected OK restore line:\n${res.text}`);
  assert(res.text.includes('PASS all params + name match'), `Expected random full patch + name PASS:\n${res.text}`);
  assert(res.text.includes('Hardware patch names:    OK ("SelfTest" round-trip exact)'), `Expected hardware patch name capability:\n${res.text}`);
  assert(res.text.includes('Loaded: 2026-12-27 16:00:00'), `Expected Loaded build line:\n${res.text}`);
  assert(res.text.includes('0 differing params, 0 differing bytes'), `Expected 0 diffs in whole-patch (including bit-packed wireKey):\n${res.text}`);
  assert(res.text.includes('Timing (elapsed ') && res.text.includes('Post-store read:'), `Expected timing benchmark lines:\n${res.text}`);
  assert(res.text.includes('25 notes played'), `Expected 25 notes played:\n${res.text}`);
  assert(res.text.includes('sweep: #2 Filter Cutoff + #3 Filter Resonance'), `Expected sweep line:\n${res.text}`);
  assert(sim.shownPatches.length > 5, 'Expected env.show to animate live patches');

  // Verify original slots were restored byte-for-byte
  assert(
    Array.from(sim.hwSlots[7].bytes).join(',') === Array.from(orig7.bytes).join(','),
    'Slot #07 must be restored to original bytes'
  );
  assert(
    Array.from(sim.hwSlots[8].bytes).join(',') === Array.from(orig8.bytes).join(','),
    'Slot #08 must be restored to original bytes'
  );

  // Verify 25 Note On + 25 Note Off + All Notes Off (CC123) sent on channel 3 (0x92 / 0x82 / 0xB2)
  // (plus 1 rising chromatic progress note on the first batch, vel 84 -> 26 total)
  const sweepOns = sim.sentMidi.filter((m) => m[0] === 0x92 && m[2] === 100);
  const progressOns = sim.sentMidi.filter((m) => m[0] === 0x92 && m[2] === 84);
  const noteOffs = sim.sentMidi.filter((m) => m[0] === 0x82);
  const allOff = sim.sentMidi.filter((m) => m[0] === 0xb2 && m[1] === 123);
  assert(sweepOns.length === 25, `Expected 25 sweep note-ons, got ${sweepOns.length}`);
  assert(progressOns.length >= 1 && progressOns[0][1] === NOTE_LOW, `Expected chromatic progress note starting at ${NOTE_LOW}`);
  assert(noteOffs.length === sweepOns.length + progressOns.length, `Expected balanced note-offs`);
  assert(allOff.length >= 1, 'Expected All Notes Off CC123');
}

// ==================== 3b. RISING CHROMATIC PROGRESS NOTES ====================
{
  const sim = makeSimSynth({ progressNoteIntervalMs: 0 });
  const runner = createSelfTestRunner(sim.env);
  await runner.run({ roundTrip: true, wholePatch: false, audible: true });
  const prog = sim.sentMidi.filter((m) => m[0] === 0x92 && m[2] === 84).map((m) => m[1]);
  assert(prog.length >= 4, `Expected >= 4 progress notes, got ${prog.length}`);
  assert(
    prog[0] === 48 && prog[1] === 49 && prog[2] === 50 && prog[3] === 51,
    `Expected rising chromatic 48,49,50,51, got ${prog.slice(0, 6)}`
  );
}

// ==================== 4. FAULTY SYNTH (QUANT + ONE-LINE LOST + COUPLED + FAIL) ====================
stories.story(
  'Live rolling report, LOST wording, and partial-range wraps promoted to FAIL',
  'When a synth hangs mid-test you need the report updating live (and copyable immediately) instead of staying blank until the end. "LOST" clearly signals the synth dropped every write, whereas a parameter that accepts mid-range values and wraps at max (e.g. 32 → 0) is a real bit-width bug and must FAIL loudly.',
  async () => {
    const sim = makeSimSynth({
      quantKey: 'cutoff',
      ignoreKeys: ['envAtk', 'envRel', 'res'],
      crossKey: 'oscPitch',
      badWriteKey: 'oscWave',
      wrapMaxKey: 'packedLo',
    });
    const runner = createSelfTestRunner(sim.env);
    let sawFailFlagMidRun = false;
    let maxFrac = 0;
    let sawLiveCounts = false;
    const res = await runner.run(
      { roundTrip: true, wholePatch: false, audible: false },
      {
        onProgress: ({ fraction, hasFailure }) => {
          assert(fraction >= maxFrac, `Progress must be monotonic: ${fraction} < ${maxFrac}`);
          maxFrac = fraction;
          if (fraction < 1 && hasFailure) sawFailFlagMidRun = true;
        },
        onReport: (text) => {
          if (text.includes('running… (pass ')) sawLiveCounts = true;
        },
      }
    );
    assert(!res.aborted && !res.fatal, 'Faulty run should complete without fatal abort');
    assert(sawFailFlagMidRun, 'onProgress should flip hasFailure=true mid-run right after first failure');
    assert(sawLiveCounts, 'onReport should stream live rolling pass/result counts mid-section');
    assert(res.text.includes('QUANT 1'), `Expected QUANT 1:\n${res.text}`);
    assert(res.text.includes('COUPLED 1'), `Expected COUPLED 1:\n${res.text}`);
    assert(res.text.includes('LOST 3'), `Expected LOST 3:\n${res.text}`);
    const lostLines = res.formatReport({ verbose: false }).split('\n').filter((l) => l.trim().startsWith('LOST '));
    assert(lostLines.length === 1, `Expected LOST summary to fit on 1 line, got ${lostLines.length}:\n${res.text}`);
    assert(res.text.includes('FAIL 2'), `Expected FAIL 2 (badWriteKey + wrapMaxKey promoted from LOST):\n${res.text}`);
    assert(res.text.includes('Packed Low') && res.text.includes('wrote 7  read 0'), `Expected wrapMaxKey detail line:\n${res.text}`);
    assert(res.text.includes('also changed: #6 LFO Rate'), `Expected coupling attribution:\n${res.text}`);
    assert(res.failures === 2, `Expected 2 total failures, got ${res.failures}:\n${res.text}`);
  }
);

// ==================== 5. STOP MID-RUN STILL RESTORES SLOTS ====================
stories.story(
  'Mid-run Stop flushes partial results and still restores hardware slots',
  'Stopping a slow or stuck test should preserve the diagnostics collected so far (tagged [partial]) and still attempt to restore the user’s original hardware slots before exiting.',
  async () => {
    const sim = makeSimSynth();
    const orig7 = sim.env.patch.clone(sim.hwSlots[7]);
    const orig8 = sim.env.patch.clone(sim.hwSlots[8]);
    const runner = createSelfTestRunner(sim.env);
    let steps = 0;
    const res = await runner.run(
      { roundTrip: true, wholePatch: false, audible: false },
      {
        isAborted: () => ++steps > 18,
      }
    );
    assert(res.aborted === true, 'Run should report aborted=true');
    assert(res.text.includes('STOPPED by user.'), 'Report should mention user stop');
    assert(res.text.includes('SUMMARY: stopped,') && res.text.endsWith('STOPPED'), `Expected stopped summary & footer:\n${res.text}`);
    assert(res.text.includes('[partial]'), `Stopped run mid-section should flush partial summary:\n${res.text}`);
    assert(
      Array.from(sim.hwSlots[7].bytes).join(',') === Array.from(orig7.bytes).join(',') &&
        Array.from(sim.hwSlots[8].bytes).join(',') === Array.from(orig8.bytes).join(','),
      'Stopped run must still restore both slots'
    );
  }
);

// ==================== 6. GRACEFUL SYSEX READ FAILURE (X COLUMNS + NOTHING OVERWRITTEN) ====================
stories.story(
  'Graceful SysEx read failure: skip dependent writes, keep running working sections, mark X in table',
  'If initial backup slot read fails (e.g. virtual synth without slot requests or loose cable), skip slot writes so nothing is overwritten, report SysEx read failed, still run Scratch/Audible tests, and mark failed columns with X in the parameter table (even X X if both fail).',
  async () => {
    // 6a. Slot backup read fails (#07 unreadable), Scratch still succeeds -> PASS  X
    const sim = makeSimSynth({ unreadableSlotId: 7 });
    const orig8 = sim.env.patch.clone(sim.hwSlots[8]);
    const res = await createSelfTestRunner(sim.env).run({ roundTrip: true, wholePatch: false, audible: false });
    assert(!res.fatal, `Unreadable slot should fail gracefully without fatal abort: ${res.fatal}`);
    assert(res.failures === 1, `Expected 1 failure for failed slot SysEx read, got ${res.failures}:\n${res.text}`);
    assert(
      res.text.includes('SysEx read failed') &&
        res.text.includes('[1] PARAM ROUND-TRIP (scratch)') &&
        res.text.includes('PASS 9'),
      `Expected Scratch PASS + slot SysEx read failed:\n${res.text}`
    );
    assert(
      res.text.includes('PASS     X        #0 Osc Pitch'),
      `Expected PASS / X row when Scratch worked and Slot failed:\n${res.text}`
    );
    assert(
      Array.from(sim.hwSlots[8].bytes).join(',') === Array.from(orig8.bytes).join(','),
      'Must not overwrite slot #08 when backup of #07 fails'
    );

    // 6b. Both Scratch and Slot SysEx reads fail -> still prints param table with X  X
    const simDead = makeSimSynth({ unreadableSlotId: 7 });
    simDead.env.readScratch = async () => null;
    const resDead = await createSelfTestRunner(simDead.env).run({ roundTrip: true, wholePatch: true, audible: false });
    assert(!resDead.fatal && resDead.failures === 2, `Expected 2 failures (scratch + slot), got ${resDead.failures}:\n${resDead.text}`);
    assert(
      resDead.text.includes('X        X        #0 Osc Pitch') &&
        resDead.text.includes('X        X        #7 Dump Only Flag'),
      `Expected X / X param rows when neither SysEx read works:\n${resDead.text}`
    );
  }
);

// ==================== 7. RESTORE FAILURE REPORTED ====================
{
  const sim = makeSimSynth({ failRestoreAfter: 4 });
  const runner = createSelfTestRunner(sim.env);
  const res = await runner.run({ roundTrip: true, wholePatch: false, audible: false });
  assert(res.restoreFailed === true, 'Expected restoreFailed=true');
  assert(res.text.includes('RESTORE FAILED'), `Expected RESTORE FAILED in report:\n${res.text}`);
  assert(res.failures >= 1, 'Restore failure must count as a failure');
}

// ==================== 8. KNOWN HARDWARE QUIRKS (XFAIL + XPASS + EXACT GUARD) ====================
stories.story(
  'Documented hardware quirks (KNOWN / XPASS)',
  'Real vintage firmware (like Matrix-1000 v1.16) can have permanent packed-RAM bit-truncation bugs. Matching the exact documented corruption reports KNOWN (0 failures) so real regressions stand out, rejects unexpected wrong values as FAIL, and prints a calm XPASS note if fixed firmware ever passes.',
  async () => {
    // 8a. Exact quirk match in slot section becomes KNOWN (0 failures), while mismatch stays FAIL
    const sim = makeSimSynth();
    sim.hwSlots[7].bytes[8] = 3; // physically valid initial RAM value (< 7)
    const origStore = sim.env.storeSlot;
    sim.env.storeSlot = async (addr, patchObj) => {
      const mutated = sim.env.patch.clone(patchObj);
      if (mutated.bytes[0] >= 32) mutated.bytes[0] &= 0x1f;
      if ((mutated.bytes[8] & 0x07) === 7) mutated.bytes[8] &= ~0x07;
      return origStore(addr, mutated);
    };
    sim.env.knownQuirks = [
      {
        section: 'slot',
        key: 'oscPitch',
        matches: ({ wrote, read }) => wrote >= 32 && read === (wrote & 0x1f),
        expected: ({ wrote }) => wrote >= 32,
        reason: 'packed RAM drops bit 5',
      },
      { section: 'slot', key: /^packedLo$/, wrote: 7, read: 0, reason: 'packed RAM wraps 7 to 0' },
    ];
    const runner = createSelfTestRunner(sim.env);
    const res = await runner.run({ roundTrip: true, wholePatch: false, audible: false });
    assert(res.failures === 0, `Expected 0 failures when all diffs match knownQuirks:\n${res.text}`);
    assert(res.knownCount === 2, `Expected knownCount=2, got ${res.knownCount}:\n${res.text}`);
    assert(res.text.includes('KNOWN 2') && res.text.includes('(2 known hardware quirks)'), `Expected KNOWN summary:\n${res.text}`);
    assert(res.text.includes('packed RAM drops bit 5'), `Expected quirk reason in report:\n${res.text}`);

    // 8b. Wrong observed value (63 -> 12 instead of 31) must STILL FAIL (never blanket-suppressed)
    const simWrong = makeSimSynth();
    const origStoreW = simWrong.env.storeSlot;
    simWrong.env.storeSlot = async (addr, patchObj) => {
      const mutated = simWrong.env.patch.clone(patchObj);
      if (mutated.bytes[0] === 63) mutated.bytes[0] = 12;
      return origStoreW(addr, mutated);
    };
    simWrong.env.knownQuirks = [
      { section: 'slot', key: 'oscPitch', wrote: 63, read: 31, reason: 'packed RAM drops bit 5' },
    ];
    const resWrong = await createSelfTestRunner(simWrong.env).run({ roundTrip: true, wholePatch: false, audible: false });
    assert(resWrong.failures === 1, `Non-matching read value must still FAIL:\n${resWrong.text}`);

    // 8c. Clean synth with a declared quirk emits a calm XPASS NOTE and 0 failures
    const simClean = makeSimSynth();
    simClean.env.knownQuirks = [
      { section: 'slot', key: 'oscPitch', wrote: 63, read: 31, reason: 'packed RAM drops bit 5' },
    ];
    const resXpass = await createSelfTestRunner(simClean.env).run({ roundTrip: true, wholePatch: false, audible: false });
    assert(resXpass.failures === 0 && resXpass.knownCount === 0, `XPASS should have 0 failures and 0 known:\n${resXpass.text}`);
    assert(resXpass.text.includes('known quirk did not occur'), `Expected XPASS NOTE line:\n${resXpass.text}`);
  }
);

// ==================== 9. DETAILED REPORT (CAPABILITIES + DIFFABLE PARAM TABLE + FOOTER) ====================
stories.story(
  'Always-detailed self-test report (capabilities + diffable param table + repeat footer)',
  'Every completed report leads with the crisp executive summary and follows with a human-scale capabilities checklist, a diffable 1-line-per-param probe table (with self-contained [scratch: ok; slot: ...] notes), and an end-of-report repeat summary footer so pasted reports are clearly unclipped.',
  async () => {
    const sim = makeSimSynth();
    sim.hwSlots[7].bytes[8] = 3;
    const origStore = sim.env.storeSlot;
    sim.env.storeSlot = async (addr, patchObj) => {
      const mutated = sim.env.patch.clone(patchObj);
      if (mutated.bytes[0] >= 32) mutated.bytes[0] &= 0x1f;
      return origStore(addr, mutated);
    };
    sim.env.knownQuirks = [
      {
        section: 'slot',
        key: 'oscPitch',
        matches: ({ wrote, read }) => wrote >= 32 && read === (wrote & 0x1f),
        expected: ({ wrote }) => wrote >= 32,
        reason: 'packed RAM drops bit 5',
      },
    ];
    const res = await createSelfTestRunner(sim.env).run({
      roundTrip: true,
      wholePatch: true,
      audible: false,
    });
    const verboseText = res.text;
    const compactText = res.formatReport({ verbose: false });
    assert(!compactText.includes('VERIFIED CAPABILITIES'), 'Compact formatReport({ verbose: false }) omits appendix');
    assert(verboseText.startsWith(compactText), 'Default detailed report preserves compact summary verbatim at top');
    assert(verboseText.includes('VERIFIED CAPABILITIES'), 'Detailed report must include VERIFIED CAPABILITIES');
    assert(
      verboseText.includes('Edit buffer read/write:  OK (4/4 staggered full-patch SysEx passes + read-back)'),
      `Expected edit buffer capability with 4/4 staggered SysEx passes:\n${verboseText}`
    );
    assert(verboseText.includes('[1b] SYSEX FULL PATCH (scratch)') && verboseText.includes('PASS 4/4 staggered passes'), `Expected [1b] scratch SysEx pass:\n${verboseText}`);
    assert(verboseText.includes('Whole-patch vs params:   OK'), `Expected whole-patch capability:\n${verboseText}`);
    assert(verboseText.includes('Dump-only params:        1'), `Expected dump-only count:\n${verboseText}`);
    assert(verboseText.includes('Pacing used:'), `Expected pacing line:\n${verboseText}`);
    assert(verboseText.includes('TESTED PARAMETERS (9 live, 1 dump-only)'), `Expected param table header:\n${verboseText}`);
    assert(
      verboseText.includes(
        'SCRATCH: set via individual live SysEx, retrieved via Edit Buffer SysEx\n' +
          '  SLOT:    set via full-patch SysEx to #07, retrieved via slot SysEx request\n\n' +
          '  SCRATCH  SLOT     PARAM'
      ),
      `Expected SCRATCH/SLOT method lines followed by blank line before table header:\n${verboseText}`
    );
    assert(
      verboseText.includes('PASS     KNOWN') &&
        verboseText.includes('0, 21, 42→10, 63→31') &&
        verboseText.includes('[scratch: ok; slot: packed RAM drops bit 5]'),
      `Expected self-contained quirk row with scratch: ok:\n${verboseText}`
    );
    assert(verboseText.includes('DUMP     DUMP') && verboseText.includes('whole-patch only'), `Expected dump-only row:\n${verboseText}`);
    const vLines = verboseText.split('\n');
    assert(vLines[vLines.length - 2] === '-----', `Expected ----- divider above footer:\n${verboseText}`);
    assert(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} SimSynth \d+\.\ds 8 PASS 1 KNOWN 0 FAIL$/.test(vLines[vLines.length - 1]),
      `Unexpected verbose footer line: "${vLines[vLines.length - 1]}"`
    );
  }
);

// ==================== 10. ROM SLOT READ, PATCH NAME QUIRKS, AND [1b] NEGATIVE SYSEX TEST ====================
stories.story(
  'Read-only ROM slot check, hardware patch-name round-trip, and [1b] Scratch SysEx corruption detection',
  'Synths with ROM banks get a zero-risk read-only check on the first ROM slot; synths with hardware names verify name round-trip inside [2b] while nameless synths (like MAX and Matrix-1000) report "none on hardware" without failing; and [1b] catches full-patch Scratch SysEx corruption that single-param tests might miss.',
  async () => {
    // 10a. ROM slot read + hasHardwareName: false (Matrix-1000 style fabricated name)
    const simRom = makeSimSynth();
    const memWithRom = createMemoryMap({
      totalSlots: 10,
      slotKind: ({ id }) => (id < 2 ? 'rom' : id === 9 ? 'scratch' : 'user'),
      formatCode: ({ id }) => `#0${id}`,
    });
    simRom.env.memory = memWithRom;
    simRom.hwSlots[0].name = 'ROM BRASS';
    simRom.env.patch.hasHardwareName = false;
    const origStoreRom = simRom.env.storeSlot;
    simRom.env.storeSlot = async (addr, patchObj) => {
      const copy = simRom.env.patch.clone(patchObj);
      copy.name = 'BNK1: 99'; // Matrix-1000 fabricates name on dump
      return origStoreRom(addr, copy);
    };
    const resRom = await createSelfTestRunner(simRom.env).run({
      roundTrip: true,
      wholePatch: false,
      audible: false,
    });
    assert(resRom.failures === 0, `ROM + hasHardwareName:false should have 0 failures:\n${resRom.text}`);
    assert(resRom.text.includes('[2c] ROM SLOT READ (#00)') && resRom.text.includes('PASS read cleanly ("ROM BRASS")'), `Expected [2c] ROM PASS:\n${resRom.text}`);
    assert(resRom.text.includes('ROM slot read:           OK (#00 "ROM BRASS")'), `Expected ROM capability line:\n${resRom.text}`);
    assert(
      resRom.text.includes('Hardware patch names:    none on hardware (synth returned "BNK1: 99")'),
      `Expected fabricated-name note:\n${resRom.text}`
    );

    // 10b. Hardware patch name corruption fails [2b] loudly
    const simBadName = makeSimSynth();
    const origStoreBN = simBadName.env.storeSlot;
    simBadName.env.storeSlot = async (addr, patchObj) => {
      const copy = simBadName.env.patch.clone(patchObj);
      if (copy.name === 'SelfTest') copy.name = 'GARBLED!';
      return origStoreBN(addr, copy);
    };
    const resBadName = await createSelfTestRunner(simBadName.env).run({
      roundTrip: true,
      wholePatch: false,
      audible: false,
    });
    assert(resBadName.failures === 1, `Corrupted hardware patch name must count as 1 failure:\n${resBadName.text}`);
    assert(resBadName.text.includes('FAIL patch name differs') && resBadName.text.includes('wrote "SelfTest"  read "GARBLED!"'), `Expected patch name FAIL detail:\n${resBadName.text}`);

    // 10c. [1b] negative test: corrupting a byte in writeScratch causes [1b] SYSEX FULL PATCH (scratch) to FAIL
    const simBadSyx = makeSimSynth();
    const origWriteSc = simBadSyx.env.writeScratch;
    simBadSyx.env.writeScratch = async (patchObj) => {
      const copy = simBadSyx.env.patch.clone(patchObj);
      // Corrupt dump-only byte 7 whenever set to 1 in a full-patch Scratch SysEx dump
      if (copy.bytes[7] === 1) copy.bytes[7] = 0;
      return origWriteSc(copy);
    };
    const resBadSyx = await createSelfTestRunner(simBadSyx.env).run({
      roundTrip: true,
      wholePatch: false,
      audible: false,
    });
    assert(resBadSyx.failures >= 1, `Corrupted Scratch SysEx dump must FAIL [1b]:\n${resBadSyx.text}`);
    assert(
      resBadSyx.text.includes('[1b] SYSEX FULL PATCH (scratch)') &&
        resBadSyx.text.includes('FAIL 1 params differ') &&
        resBadSyx.text.includes('#7 Dump Only Flag'),
      `Expected [1b] to catch corrupted dump-only byte:\n${resBadSyx.text}`
    );
  }
);

await stories.run();

if (!stories.showStories) {
  print('OK: hardware-selftest unit & simulated-synth verification passed (10 test groups).');
}
