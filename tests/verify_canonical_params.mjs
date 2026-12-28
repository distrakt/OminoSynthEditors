// Run with: jsc -m tests/verify_canonical_params.mjs
// Verifies the widget-agnostic canonical parameter contract (pure *-midi.js + Option-click Resend Params).

import * as maxMidi from '../Max/max-midi.js';
import * as k4Midi from '../K4r/k4r-midi.js';
import * as m1000Midi from '../Matrix1000/matrix1000-midi.js';
import * as pro800Midi from '../Pro800/pro800-midi.js';
import * as xd5Midi from '../XD5/xd5-midi.js';
import * as jp8000Midi from '../JP8000/jp8000-midi.js';
import * as dm12Midi from '../DeepMind12/deepmind12-midi.js';
import * as blofeldMidi from '../Blofeld/blofeld-midi.js';
import * as fb01Midi from '../FB01/fb01-midi.js';

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
}

function bytesEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

// ==================== 1. PURE HEADLESS MIDI MODULE CONTRACT (ZERO DOM) ====================
function verifyPureModule(name, {
  parameters,
  createInitPatch,
  clonePatch,
  getParamValue,
  setParamValue,
  formatValue,
  encodeParamMessages,
  expectedTotal,
  expectedWireUnits,
  expectedDumpOnly,
}) {
  assert(parameters.length === expectedTotal, `${name}: expected ${expectedTotal} params, got ${parameters.length}`);

  const patch = createInitPatch('saw');
  const seenWire = new Set();
  let dumpOnlyCount = 0;
  let wireUnits = 0;

  for (const p of parameters) {
    assert(typeof p.wireKey === 'string' && p.wireKey.length > 0, `${name}: missing wireKey on ${p.key}`);
    assert(
      ['cc', 'nrpn', 'param-sysex', 'dump-only', 'none'].includes(p.transport),
      `${name}: invalid transport "${p.transport}" on ${p.key}`
    );

    const orig = getParamValue(patch, p);
    assert(typeof orig === 'number' && orig >= p.min && orig <= p.max, `${name}: orig out of range on ${p.key}: ${orig}`);
    if (formatValue) {
      const txt = formatValue(p, orig, patch);
      assert(typeof txt === 'string', `${name}: formatValue failed on ${p.key}`);
    }

    // Round-trip min, max, and orig
    const probe = clonePatch(patch);
    setParamValue(probe, p, p.min);
    assert(getParamValue(probe, p) === p.min, `${name}: min round-trip failed on ${p.key}`);
    setParamValue(probe, p, p.max);
    assert(getParamValue(probe, p) === p.max, `${name}: max round-trip failed on ${p.key}`);
    setParamValue(probe, p, orig);
    assert(getParamValue(probe, p) === orig, `${name}: orig round-trip failed on ${p.key}`);

    if (p.transport === 'dump-only') {
      dumpOnlyCount++;
      assert(encodeParamMessages(patch, p) === null, `${name}: dump-only param ${p.key} should encode to null by default`);
      continue;
    }

    if (!seenWire.has(p.wireKey)) {
      seenWire.add(p.wireKey);
      wireUnits++;
      const msg = encodeParamMessages(patch, p);
      const validSingle = msg instanceof Uint8Array && msg.length > 0;
      const validMulti = Array.isArray(msg) && msg.length > 0 && msg.every((m) => m instanceof Uint8Array && m.length > 0);
      assert(validSingle || validMulti, `${name}: encodeParamMessages returned invalid frame(s) for ${p.key}`);
    }
  }

  assert(dumpOnlyCount === expectedDumpOnly, `${name}: expected ${expectedDumpOnly} dump-only params, got ${dumpOnlyCount}`);
  assert(wireUnits === expectedWireUnits, `${name}: expected ${expectedWireUnits} unique wire units, got ${wireUnits}`);
  print(`OK: ${name} pure canonical schema (${expectedTotal} params -> ${wireUnits} wire units, ${dumpOnlyCount} dump-only).`);
}

verifyPureModule('Max', {
  parameters: maxMidi.PARAMETERS,
  createInitPatch: maxMidi.createInitPatch,
  clonePatch: maxMidi.clonePatch,
  getParamValue: maxMidi.getParamValue,
  setParamValue: maxMidi.setParamValue,
  formatValue: maxMidi.formatParamValue,
  encodeParamMessages: (patch, p) => maxMidi.encodeParamMessages(patch, p, { channel: 3 }),
  expectedTotal: 35,
  expectedWireUnits: 35,
  expectedDumpOnly: 0,
});

// Verify MAX pure CC output reflects explicit patchObj and preserves Six-Trak Z5 Unison bit
{
  const pA = maxMidi.createInitPatch('saw');
  const pB = maxMidi.clonePatch(pA);
  pB.bytes[14] |= 0x80; // Z5 Unison
  const cutoff = maxMidi.PARAM_BY_KEY.get('filtCutoff');
  maxMidi.setParamValue(pA, cutoff, 20);
  maxMidi.setParamValue(pB, cutoff, 100);
  const msgA = maxMidi.encodeParamMessages(pA, cutoff, { channel: 3 });
  const msgB = maxMidi.encodeParamMessages(pB, cutoff, { channel: 3 });
  assert(msgA.length === 3 && msgA[0] === 0xb2 && msgA[1] === 21 && msgA[2] === 20, 'MAX cutoff CC mismatch');
  assert(msgB.length === 3 && msgB[0] === 0xb2 && msgB[1] === 21 && msgB[2] === 100, 'MAX cutoff CC mismatch (B)');
  assert((pB.bytes[14] & 0x80) === 0x80, 'MAX setParamValue must not clobber Z5 Unison bit');
}

verifyPureModule('K4r', {
  parameters: k4Midi.PARAMETERS,
  createInitPatch: k4Midi.createInitPatch,
  clonePatch: k4Midi.clonePatch,
  getParamValue: k4Midi.getParamValue,
  setParamValue: k4Midi.setParamValue,
  encodeParamMessages: (patch, p) => k4Midi.encodeParamMessages(patch, p, { channel: 2 }),
  expectedTotal: 142,
  expectedWireUnits: 138,
  expectedDumpOnly: 4,
});

// Verify K4r byte 14 split: s1mute..s4mute are dump-only, vibshape (same byte 14) still encodes 10H P17
{
  const p = k4Midi.createInitPatch('saw');
  const vib = k4Midi.PARAM_BY_KEY.get('vibshape');
  const s1m = k4Midi.PARAM_BY_KEY.get('s1mute');
  assert(vib.byte === 14 && s1m.byte === 14, 'K4r byte 14 assumption');
  assert(vib.transport === 'param-sysex' && s1m.transport === 'dump-only', 'K4r byte 14 transport split');
  const msg = k4Midi.encodeParamMessages(p, vib, { channel: 3 });
  assert(msg.length === 10 && msg[2] === 0x02 && msg[3] === 0x10 && msg[6] === 17, 'K4r vibshape 10H frame invalid');
  const dump = k4Midi.encodeParamMessages(p, s1m, { channel: 3, allowDumpFallback: true });
  assert(dump.length === 140 && dump[3] === 0x23, 'K4r s1mute allowDumpFallback must produce 23H Edit Buffer');
}

verifyPureModule('Matrix-1000', {
  parameters: m1000Midi.PARAMETERS,
  createInitPatch: m1000Midi.createInitPatch,
  clonePatch: m1000Midi.clonePatch,
  getParamValue: m1000Midi.getParamValue,
  setParamValue: m1000Midi.setParamValue,
  formatValue: m1000Midi.formatParamValue,
  encodeParamMessages: m1000Midi.encodeParamMessages,
  expectedTotal: 126,
  expectedWireUnits: 106, // 96 scalar 06H + 10 atomic mod bus 0BH
  expectedDumpOnly: 0,
});

// Verify Matrix-1000 atomic 0BH encoding reflects explicit patchObj (not global state) and SysEx round-trips cleanly
{
  const pA = m1000Midi.createInitPatch('saw');
  const pB = m1000Midi.clonePatch(pA);
  m1000Midi.setParamValue(pB, m1000Midi.PARAM_BY_KEY.get('mod2_src'), 4);
  m1000Midi.setParamValue(pB, m1000Midi.PARAM_BY_KEY.get('mod2_amt'), -25);
  m1000Midi.setParamValue(pB, m1000Midi.PARAM_BY_KEY.get('mod2_dst'), 9);

  const msgA = m1000Midi.encodeParamMessages(pA, m1000Midi.PARAM_BY_KEY.get('mod2_src'));
  const msgB = m1000Midi.encodeParamMessages(pB, m1000Midi.PARAM_BY_KEY.get('mod2_amt'));
  assert(!bytesEqual(msgA, msgB), 'Matrix-1000 encodeParamMessages must reflect passed patchObj');
  assert(msgB.length === 9 && msgB[3] === 0x0b && msgB[4] === 2 && msgB[5] === 4 && msgB[6] === (-25 & 0x7f) && msgB[7] === 9,
    'Matrix-1000 mod bus 0BH frame invalid');

  const syx = m1000Midi.encodePatchSysEx(pB, { opcode: m1000Midi.OPCODE_EDIT_BUFFER });
  const dec = m1000Midi.decodePatchSysEx(syx);
  assert(dec && dec.checksumOk, 'Matrix-1000 SysEx round-trip failed');
  assert(m1000Midi.getParamValue(dec.patch, m1000Midi.PARAM_BY_KEY.get('mod2_src')) === 4, 'mod2_src lost in SysEx');
  assert(m1000Midi.getParamValue(dec.patch, m1000Midi.PARAM_BY_KEY.get('mod2_amt')) === -25, 'mod2_amt lost in SysEx');
  assert(m1000Midi.getParamValue(dec.patch, m1000Midi.PARAM_BY_KEY.get('mod2_dst')) === 9, 'mod2_dst lost in SysEx');
}

verifyPureModule('Pro-800', {
  parameters: pro800Midi.PARAMETERS,
  createInitPatch: pro800Midi.createInitPatch,
  clonePatch: pro800Midi.clonePatch,
  getParamValue: pro800Midi.getParamValue,
  setParamValue: pro800Midi.setParamValue,
  formatValue: pro800Midi.formatParamValue,
  encodeParamMessages: (patch, p) => pro800Midi.encodeParamMessages(patch, p, { channel: 4 }),
  expectedTotal: 64,
  expectedWireUnits: 64,
  expectedDumpOnly: 0,
});

// Verify Pro-800 pure CC output (zero SysEx), 2-CC u16 vs exactMax 1-CC, and explicit patchObj
{
  const pA = pro800Midi.createInitPatch('saw');
  const pB = pro800Midi.clonePatch(pA);
  const cutoff = pro800Midi.PARAM_BY_KEY.get('vcfCutoff');
  pro800Midi.setParamValue(pA, cutoff, 4096);
  pro800Midi.setParamValue(pB, cutoff, pro800Midi.MAX_14BIT);

  const msgsA = pro800Midi.encodeParamMessages(pA, cutoff, { channel: 4 });
  const msgsB = pro800Midi.encodeParamMessages(pB, cutoff, { channel: 4 });
  assert(Array.isArray(msgsA) && msgsA.length === 2, 'Pro-800 non-max u16 should emit 2 CC messages (MSB + LSB)');
  assert(msgsA.every((m) => m.length === 3 && m[0] === 0xb3), 'Pro-800 CC messages must be 3-byte 0xB3 on ch 4');
  assert(Array.isArray(msgsB) && msgsB.length === 1 && msgsB[0][0] === 0xb3 && msgsB[0][2] === 127,
    'Pro-800 exactMax u16 should emit single MSB=127 CC');
}

verifyPureModule('XD-5 Single', {
  parameters: xd5Midi.PARAMETERS,
  createInitPatch: () => xd5Midi.createInitPatch('kick'),
  clonePatch: xd5Midi.clonePatch,
  getParamValue: xd5Midi.getParamValue,
  setParamValue: xd5Midi.setParamValue,
  formatValue: xd5Midi.formatParamValue,
  encodeParamMessages: (patch, p) => xd5Midi.encodeParamMessages(patch, p, { channel: 2 }),
  expectedTotal: 94,
  expectedWireUnits: 90,
  expectedDumpOnly: 4,
});

// Verify XD-5 Single s14 dump-only vs 10H param-sysex and explicit patchObj isolation
{
  const pA = xd5Midi.createInitPatch('kick');
  const pB = xd5Midi.clonePatch(pA);
  const f1cut = xd5Midi.PARAM_BY_KEY.get('f1cutoff');
  const s1m = xd5Midi.PARAM_BY_KEY.get('s1mute');
  xd5Midi.setParamValue(pA, f1cut, 25);
  xd5Midi.setParamValue(pB, f1cut, 88);
  const msgA = xd5Midi.encodeParamMessages(pA, f1cut, { channel: 2 });
  const msgB = xd5Midi.encodeParamMessages(pB, f1cut, { channel: 2 });
  assert(msgA.length === 10 && msgA[2] === 0x01 && msgA[3] === 0x10 && msgA[6] === 35 && msgA[8] === 25, 'XD-5 Single 10H A invalid');
  assert(msgB.length === 10 && msgB[8] === 88, 'XD-5 Single 10H must reflect passed patchObj');
  const dumpMsgs = xd5Midi.encodeParamMessages(pB, s1m, { channel: 2, allowDumpFallback: true });
  assert(Array.isArray(dumpMsgs) && dumpMsgs.length === 2 && dumpMsgs[0].length === 104 && dumpMsgs[0][3] === 0x20 && dumpMsgs[1][0] === 0xc1 && dumpMsgs[1][1] === 63,
    'XD-5 Single s1mute allowDumpFallback must produce [20H D-16 dump, PC 63]');
}

verifyPureModule('XD-5 Kit', {
  parameters: xd5Midi.KIT_PARAMETERS,
  createInitPatch: () => xd5Midi.createInitKit('std'),
  clonePatch: xd5Midi.cloneKit,
  getParamValue: xd5Midi.getKitParamValue,
  setParamValue: xd5Midi.setKitParamValue,
  formatValue: xd5Midi.formatKitParamValue,
  encodeParamMessages: (kit, p) => xd5Midi.encodeKitParamMessages(kit, p, { channel: 3 }),
  expectedTotal: 442,
  expectedWireUnits: 442,
  expectedDumpOnly: 0,
});

// Verify XD-5 Kit canonical byte offsets match real-HW wire order (+0 Single, +1 Submix, +2 Level, +3 Pitch, +4 Tune)
{
  const kit = xd5Midi.createInitKit('std');
  const keyIdx = 15; // C2 (MIDI 36)
  xd5Midi.setKitParamValue(kit, xd5Midi.kitKeyParamId(keyIdx, 'single'), 34);
  xd5Midi.setKitParamValue(kit, xd5Midi.kitKeyParamId(keyIdx, 'submix'), 5);
  xd5Midi.setKitParamValue(kit, xd5Midi.kitKeyParamId(keyIdx, 'level'), 80);
  xd5Midi.setKitParamValue(kit, xd5Midi.kitKeyParamId(keyIdx, 'pitch'), 56);
  xd5Midi.setKitParamValue(kit, xd5Midi.kitKeyParamId(keyIdx, 'tune'), 50);
  const off = 12 + keyIdx * 5;
  assert(
    kit.bytes[off] === 34 &&
      kit.bytes[off + 1] === 5 &&
      kit.bytes[off + 2] === 80 &&
      kit.bytes[off + 3] === 56 &&
      kit.bytes[off + 4] === 50,
    'XD-5 Kit canonical byte offsets mismatch verified HW wire order'
  );
  const msg = xd5Midi.encodeKitParamMessages(kit, xd5Midi.kitKeyParamId(keyIdx, 'pitch'), { channel: 3 });
  assert(msg.length === 10 && msg[2] === 0x02 && msg[3] === 0x10 && msg[6] === 58 && msg[7] === keyIdx && msg[8] === 56,
    'XD-5 Kit pitch 10H frame invalid');
}

verifyPureModule('JP-8000', {
  parameters: jp8000Midi.PARAMETERS,
  createInitPatch: jp8000Midi.createInitPatch,
  clonePatch: jp8000Midi.clonePatch,
  getParamValue: jp8000Midi.getParamValue,
  setParamValue: jp8000Midi.setParamValue,
  formatValue: jp8000Midi.formatParamValue,
  encodeParamMessages: (patch, p) => jp8000Midi.encodeParamMessages(patch, p, { part: 'upper', deviceId: 0x10 }),
  expectedTotal: 140,
  expectedWireUnits: 140,
  expectedDumpOnly: 0,
});

// Verify JP-8000 13B (1-byte) & 14B (2-byte Velocity/Ribbon) DT1 encoding + Upper/Lower part routing
{
  const p = jp8000Midi.createInitPatch('saw');
  jp8000Midi.setParamValue(p, 'cutoff', 96);
  const m1 = jp8000Midi.encodeParamMessages(p, 'cutoff', { part: 'upper', deviceId: 0x10 });
  assert(m1.length === 13 && m1[5] === 0x12 && m1[8] === 0x40 && m1[9] === 0x29 && m1[10] === 96,
    'JP-8000 13B Upper DT1 invalid');

  jp8000Midi.setParamValue(p, 'rib_osc2Range', -50);
  const m2 = jp8000Midi.encodeParamMessages(p, 'rib_osc2Range', { part: 'lower', deviceId: 0x11 });
  assert(m2.length === 14 && m2[2] === 0x11 && m2[5] === 0x12 && m2[8] === 0x42 && m2[10] === 0x00 && m2[11] === 0x4d,
    'JP-8000 14B Lower Ribbon DT1 invalid');

  jp8000Midi.setParamValue(p, 'vel_cutoff', 127);
  const m3 = jp8000Midi.encodeParamMessages(p, 'vel_cutoff', { part: 'upper', deviceId: 0x10 });
  assert(m3.length === 14 && m3[8] === 0x41 && m3[10] === 0x01 && m3[11] === 0x7e,
    'JP-8000 14B Upper Velocity DT1 invalid');
}

verifyPureModule('DeepMind 12', {
  parameters: dm12Midi.PARAMETERS,
  createInitPatch: dm12Midi.createInitPatch,
  clonePatch: dm12Midi.clonePatch,
  getParamValue: dm12Midi.getParamValue,
  setParamValue: dm12Midi.setParamValue,
  formatValue: dm12Midi.formatParamValue,
  encodeParamMessages: (patch, p) => dm12Midi.encodeParamMessages(patch, p, { channel: 1 }),
  expectedTotal: 225,
  expectedWireUnits: 225,
  expectedDumpOnly: 0,
});

// Verify DeepMind 12 NRPN encoding across valueMap (fx1type), invBool (vcfenvpol), Mod, Seq, FX sub-params
{
  const p = dm12Midi.createInitPatch('saw');
  dm12Midi.setParamValue(p, 'fx1type', 29); // UI 29 = Chorus-D -> hw byte 17
  const fxTypeMsgs = dm12Midi.encodeParamMessages(p, 'fx1type', { channel: 4 });
  assert(
    fxTypeMsgs.length === 4 &&
      fxTypeMsgs[0][0] === 0xb3 && fxTypeMsgs[0][1] === 99 && fxTypeMsgs[0][2] === 1 &&
      fxTypeMsgs[1][1] === 98 && fxTypeMsgs[1][2] === 38 &&
      fxTypeMsgs[2][1] === 6 && fxTypeMsgs[2][2] === 0 &&
      fxTypeMsgs[3][1] === 38 && fxTypeMsgs[3][2] === 17,
    'DeepMind 12 fx1type Chorus-D NRPN encoding invalid'
  );
  // FX Types must precede FX sub-params in schema order
  const fx1TypeIdx = dm12Midi.PARAMETERS.findIndex((x) => x.key === 'fx1type');
  const fx1P1Idx = dm12Midi.PARAMETERS.findIndex((x) => x.key === 'fx1_p1');
  assert(fx1TypeIdx >= 0 && fx1P1Idx > fx1TypeIdx, 'DeepMind 12 fx1type must precede fx1_p1');
}

verifyPureModule('Blofeld', {
  parameters: blofeldMidi.PARAMETERS,
  createInitPatch: blofeldMidi.createInitPatch,
  clonePatch: blofeldMidi.clonePatch,
  getParamValue: blofeldMidi.getParamValue,
  setParamValue: blofeldMidi.setParamValue,
  formatValue: blofeldMidi.formatParamValue,
  encodeParamMessages: (patch, p) => blofeldMidi.encodeParamMessages(patch, p),
  expectedTotal: 352,
  expectedWireUnits: 283,
  expectedDumpOnly: 0,
});

// Verify Blofeld generic mask/shift Arp step bitfield packing + FX Type ordering
{
  const p = blofeldMidi.createInitPatch('saw');
  blofeldMidi.setParamValue(p, 'arp1_step', 6);
  blofeldMidi.setParamValue(p, 'arp1_glide', 1);
  blofeldMidi.setParamValue(p, 'arp1_accent', 7);
  assert(p.bytes[327] === 0x6f, `Blofeld arp1 packed byte 327 expected 0x6F, got 0x${p.bytes[327].toString(16)}`);
  const sndp = blofeldMidi.encodeParamMessages(p, 'arp1_glide');
  assert(sndp.length === 10 && sndp[4] === 0x20 && sndp[6] === 2 && sndp[7] === 71 && sndp[8] === 0x6f,
    'Blofeld arp1_glide SNDP frame invalid');
  const fx1Idx = blofeldMidi.PARAMETERS.findIndex((x) => x.key === 'effect1type');
  const fx2Idx = blofeldMidi.PARAMETERS.findIndex((x) => x.key === 'effect2type');
  const firstFxSubIdx = blofeldMidi.PARAMETERS.findIndex((x) => Boolean(x.fxSlot));
  assert(fx1Idx >= 0 && fx2Idx > fx1Idx && firstFxSubIdx > fx2Idx,
    'Blofeld effect1type & effect2type must precede FX sub-params');
}

verifyPureModule('FB-01', {
  parameters: fb01Midi.PARAMETERS,
  createInitPatch: fb01Midi.createInitPatch,
  clonePatch: fb01Midi.clonePatch,
  getParamValue: fb01Midi.getParamValue,
  setParamValue: fb01Midi.setParamValue,
  formatValue: fb01Midi.formatParamValue,
  encodeParamMessages: (patch, p) => fb01Midi.encodeParamMessages(patch, p, { channel: 2, instrument: 1 }),
  expectedTotal: 84,
  expectedWireUnits: 47,
  expectedDumpOnly: 0,
});

// Verify FB-01 Table 2 nibblization + split-byte KLS Type + lossless reserved byte preservation
{
  const p = fb01Midi.createInitPatch('saw');
  p.bytes[0x35] = 0x77;
  fb01Midi.setParamValue(p, 'alg', 4);
  fb01Midi.setParamValue(p, 'fb', 6);
  const algMsg = fb01Midi.encodeParamMessages(p, 'alg', { channel: 1, instrument: 0 });
  assert(
    algMsg.length === 9 && algMsg[4] === 0x18 && algMsg[5] === 0x4c && algMsg[6] === 0x04 && algMsg[7] === 0x03,
    'FB-01 alg/fb Table 2 frame invalid'
  );
  fb01Midi.setParamValue(p, 'op1_klstype', 3);
  const klsMsgs = fb01Midi.encodeParamMessages(p, 'op1_klstype', { channel: 1, instrument: 0 });
  assert(
    Array.isArray(klsMsgs) && klsMsgs.length === 2 && klsMsgs[0][5] === 0x69 && klsMsgs[1][5] === 0x6b,
    'FB-01 op1_klstype must emit two Table 2 frames (69H & 6BH)'
  );
  assert(p.bytes[0x35] === 0x77, 'FB-01 setParamValue clobbered reserved byte');
}

// ==================== 2. ENGINE INTEGRATION: OPTION-CLICK RESEND & DIFF ====================
function setupFakeDom(html) {
  const byId = new Map();
  const bySecGroup = new Map();
  const winListeners = {};

  class FakeClassList {
    constructor() { this.set = new Set(); }
    add(...cs) { cs.forEach((c) => this.set.add(c)); }
    remove(...cs) { cs.forEach((c) => this.set.delete(c)); }
    toggle(c, force) {
      if (force === undefined) { if (this.set.has(c)) this.set.delete(c); else this.set.add(c); }
      else if (force) this.set.add(c); else this.set.delete(c);
    }
    contains(c) { return this.set.has(c); }
  }

  class FakeElement {
    constructor(tag = 'div', attrs = {}) {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.id = attrs.id || '';
      this.title = attrs.title || '';
      this.className = attrs.class || '';
      this.classList = new FakeClassList();
      if (this.className) this.className.split(/\s+/).forEach((c) => c && this.classList.add(c));
      this.dataset = {};
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = v;
        }
      }
      this.children = [];
      this.style = { setProperty() {}, removeProperty() {} };
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.textContent = '';
      this._innerHTML = '';
      this.open = false;
      this._listeners = {};
    }
    appendChild(c) {
      this.children.push(c);
      if (c?.id) byId.set(c.id, c);
      return c;
    }
    append(...cs) {
      cs.forEach((c) => {
        this.children.push(c);
        if (c?.id) byId.set(c.id, c);
      });
    }
    prepend(c) { this.children.unshift(c); }
    remove() {}
    get firstChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || new FakeElement('span'); }
    get lastChild() { return this.children[this.children.length - 1] || null; }
    removeChild(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) this.children.splice(idx, 1);
      return c;
    }
    get options() { return this.children; }
    set innerHTML(v) {
      this._innerHTML = v;
      if (v === '') this.children = [];
      else if (this.id === 'editor-root' && typeof v === 'string' && v.includes('<')) registerHtml(v);
    }
    get innerHTML() { return this._innerHTML || ''; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return this.attrs[k] ?? null; }
    addEventListener(ev, fn) { (this._listeners[ev] ||= []).push(fn); }
    removeEventListener() {}
    emit(ev, payload = {}) {
      for (const fn of this._listeners[ev] || []) fn(payload);
    }
    focus() {}
    blur() {}
    click() { this.emit('click', { altKey: false }); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    querySelector(sel) {
      const mRole = sel.match(/^\[data-role="([^"]+)"\]$/);
      if (mRole) return this.children.find((c) => c.attrs?.['data-role'] === mRole[1]) || new FakeElement('span');
      const mAct = sel.match(/^\[data-action="([^"]+)"\]$/);
      if (mAct) return this.children.find((c) => c.attrs?.['data-action'] === mAct[1]) || new FakeElement('button');
      return new FakeElement('span');
    }
    querySelectorAll(sel) {
      if (sel === '.mode-switch-btn') {
        return allEls.filter((e) => e.classList.contains('mode-switch-btn'));
      }
      return [];
    }
  }

  const allEls = [];
  function registerHtml(srcHtml) {
    const tagRe = /<([a-zA-Z0-9-]+)([^>]*)>/g;
    let m;
    while ((m = tagRe.exec(srcHtml)) !== null) {
      const attrs = {};
      const attrRe = /([a-zA-Z0-9-]+)="([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(m[2])) !== null) attrs[am[1]] = am[2];
      const el = new FakeElement(m[1], attrs);
      allEls.push(el);
      if (attrs.id) byId.set(attrs.id, el);
      if (attrs['data-section'] && attrs['data-group']) {
        bySecGroup.set(`${attrs['data-section']}|${attrs['data-group']}`, el);
      }
    }
    const unsavedDlg = byId.get('unsaved-dialog');
    if (unsavedDlg) {
      for (const el of allEls) {
        if (el.attrs['data-role'] || el.attrs['data-action']) unsavedDlg.appendChild(el);
      }
    }
  }
  registerHtml(html);

  const storage = new Map();
  globalThis.localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
  };
  globalThis.window = globalThis;
  globalThis.addEventListener = (ev, fn) => { (winListeners[ev] ||= []).push(fn); };
  globalThis.emitWindow = (ev, payload = {}) => {
    for (const fn of winListeners[ev] || []) fn(payload);
  };
  globalThis.navigator = { clipboard: { writeText: async () => {} } };
  // Resolve sleep timers immediately so async sendPatchAsParams finishes synchronously in tests
  globalThis.setTimeout = (fn) => { fn(); return 0; };
  globalThis.clearTimeout = () => {};
  globalThis.performance = { now: () => Date.now() };
  globalThis.indexedDB = undefined;
  globalThis.document = {
    hidden: false,
    hasFocus: () => true,
    activeElement: null,
    getElementById: (id) => byId.get(id) || null,
    querySelector: (sel) => {
      const m = sel.match(/\[data-section="([^"]+)"\]\[data-group="([^"]+)"\]/);
      if (m) return bySecGroup.get(`${m[1]}|${m[2]}`) || null;
      return new FakeElement('div');
    },
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (_ns, tag) => new FakeElement(tag),
    addEventListener: () => {},
  };

  return { byId };
}

// Verify Option-click Resend + Alt label swap + unified requestPatch on K4r
{
  const { byId } = setupFakeDom(readFile('./K4r/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-k4r', name: 'Virtual K4', onmidimessage: null };
  const fakeOut = { id: 'out-k4r', name: 'Virtual K4', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-k4r', fakeIn]]),
    outputs: new Map([['out-k4r', fakeOut]]),
    onstatechange: null,
  });

  await import('../K4r/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-k4r';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-k4r';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'K4r btn-resend tooltip should mention Option/Alt-click');

  // Alt key preview
  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `Expected Resend Params on Alt down, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `Expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 1 Edit Buffer 23H SysEx dump
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 1 && sent[0].length === 140 && sent[0][3] === 0x23, `K4r normal Resend expected 1x 23H dump, got ${sent.length}`);

  // Option/Alt-click -> 138x 10H param messages, zero 23H dumps
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 200; i++) await Promise.resolve();
  assert(sent.length === 138, `K4r Option-click Resend expected 138 param msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 10 && m[3] === 0x10), 'K4r Option-click Resend must emit only 10H param frames');
  assert(statusEl.textContent.includes('138') && statusEl.textContent.includes('4 dump-only skipped'),
    `Unexpected K4r status toast: "${statusEl.textContent}"`);

  // Unified single-fetch requestPatch -> 9B 00H request
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 9 && sent[0][3] === 0x00,
    `K4r Fetch expected 9B 00H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: K4r Option-click Resend Params & Fetch (138x 10H frames, 4 dump-only skipped, 00H request).');
}

// Verify Option-click Resend + Alt label swap + Mod Matrix edit via onParamEdit on Matrix-1000
{
  const { byId } = setupFakeDom(readFile('./Matrix1000/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-m1k', name: 'Virtual Matrix-1000', onmidimessage: null };
  const fakeOut = { id: 'out-m1k', name: 'Virtual Matrix-1000', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-m1k', fakeIn]]),
    outputs: new Map([['out-m1k', fakeOut]]),
    onstatechange: null,
  });

  await import('../Matrix1000/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  const midiInSel = byId.get('midi-in');
  midiInSel.value = 'in-m1k';
  midiInSel.emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-m1k';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'Matrix-1000 btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `Expected Resend Params on Alt down, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `Expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 1 Edit Buffer 0DH SysEx dump
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 1 && sent[0].length === 275 && sent[0][3] === 0x0d, `Matrix-1000 normal Resend expected 1x 0DH dump, got ${sent.length}`);

  // Option/Alt-click -> 106 messages (96x 06H + 10x 0BH), zero 0DH dumps
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 200; i++) await Promise.resolve();
  assert(sent.length === 106, `Matrix-1000 Option-click Resend expected 106 param msgs, got ${sent.length}`);
  const count06 = sent.filter((m) => m.length === 7 && m[3] === 0x06).length;
  const count0B = sent.filter((m) => m.length === 9 && m[3] === 0x0b).length;
  assert(count06 === 96 && count0B === 10, `Matrix-1000 expected 96x 06H + 10x 0BH, got ${count06} + ${count0B}`);
  assert(statusEl.textContent.includes('106'), `Unexpected Matrix-1000 status toast: "${statusEl.textContent}"`);

  // Verify custom Deep Dive Mod Matrix row dispatches via canonical onParamEdit (emits 0BH)
  const modRows = byId.get('mod-matrix-rows');
  assert(modRows.children.length === 10, `Expected 10 Mod Matrix rows, got ${modRows.children.length}`);
  const row0 = modRows.children[0];
  const srcSel = row0.children[1];
  const amtSlider = row0.children[2].children[0];
  const dstSel = row0.children[3];
  const clearBtn = row0.children[4];

  sent.length = 0;
  srcSel.value = '4';
  srcSel.emit('change');
  dstSel.value = '9';
  dstSel.emit('change');
  amtSlider.value = '30';
  amtSlider.emit('change');
  assert(sent.length >= 1 && sent[sent.length - 1][3] === 0x0b && sent[sent.length - 1][6] === 30,
    'Matrix-1000 Mod Matrix edit should emit 0BH frame');

  // Clear button must send exactly 1 atomic 0BH clear message (0,0,0)
  sent.length = 0;
  clearBtn.emit('click');
  assert(sent.length === 1 && sent[0][3] === 0x0b && sent[0][5] === 0 && sent[0][6] === 0 && sent[0][7] === 0,
    `Matrix-1000 Mod Clear expected 1x 0BH clear frame, got ${sent.length}`);

  // Verify Fetch preserves in-memory slot name ("Init Saw") when Matrix-1000 fabricates "BNK0: 00"
  // for matching params, and adopts "BNK0: 00" when any parameter differs
  const nameInput = byId.get('hw-name-input');
  const matchingDump = m1000Midi.createInitPatch('saw');
  matchingDump.name = 'BNK0: 00';
  fakeIn.onmidimessage({
    data: m1000Midi.encodePatchSysEx(matchingDump, { opcode: m1000Midi.OPCODE_SINGLE_PATCH, patchNum: 0 }),
  });
  assert(nameInput.value === 'INIT SAW',
    `Matrix-1000 Fetch with matching params should keep in-memory name "INIT SAW", got "${nameInput.value}"`);

  const diffDump = m1000Midi.createInitPatch('saw');
  diffDump.name = 'BNK0: 00';
  m1000Midi.setParamValue(diffDump, m1000Midi.PARAM_BY_KEY.get('vcfFreq'), 12);
  fakeIn.onmidimessage({
    data: m1000Midi.encodePatchSysEx(diffDump, { opcode: m1000Midi.OPCODE_SINGLE_PATCH, patchNum: 0 }),
  });
  assert(nameInput.value === 'BNK0: 00',
    `Matrix-1000 Fetch with different params should use fetched name "BNK0: 00", got "${nameInput.value}"`);

  // Unified single-fetch requestPatch (Set Bank 0AH + Request 04H) & requestEditBuffer (04H type=4)
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert(sent.length === 2 && sent[0][3] === 0x0a && sent[1][3] === 0x04 && sent[1][4] === 0x01,
    `Matrix-1000 Fetch expected 0AH + 04H patch req, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  sent.length = 0;
  byId.get('btn-fetch-editbuf').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][3] === 0x04 && sent[0][4] === 0x04,
    `Matrix-1000 Edit Buffer Fetch expected 04H type=4, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  // Real Matrix-1000 hardware replies to 04H 04 00 with opcode 01H + front-panel patch# (not 0DH)
  sent.length = 0;
  const ebReply = m1000Midi.createInitPatch('brass');
  ebReply.name = 'BNK0: 81';
  fakeIn.onmidimessage({
    data: m1000Midi.encodePatchSysEx(ebReply, { opcode: m1000Midi.OPCODE_SINGLE_PATCH, patchNum: 81 }),
  });
  assert(byId.get('origin-label').textContent.startsWith('Edit Buffer'),
    `Matrix-1000 01H reply to Edit Buffer Fetch should show Edit Buffer origin, got "${byId.get('origin-label').textContent}"`);
  assert(byId.get('led-preset-num').textContent === '---' && byId.get('btn-store-origin').classList.contains('hidden'),
    'Matrix-1000 Edit Buffer origin should display --- SCR and hide Store -> slot');
  assert(sent.length === 0,
    `Matrix-1000 Edit Buffer Fetch should not bounce redundant 0DH back to synth, sent ${sent.length}`);

  print('OK: Matrix-1000 Option-click Resend Params & Fetch (106 msgs, Mod Matrix, Fetch name preservation, 04H/EditBuf).');
}

// Verify Option-click Resend Params + unified requestPatch on Pro-800
{
  const { byId } = setupFakeDom(readFile('./Pro800/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-p8', name: 'Virtual Pro-800', onmidimessage: null };
  const fakeOut = { id: 'out-p8', name: 'Virtual Pro-800', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-p8', fakeIn]]),
    outputs: new Map([['out-p8', fakeOut]]),
    onstatechange: null,
  });

  await import('../Pro800/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-p8';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-p8';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'Pro-800 btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `Expected Resend Params on Alt down, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `Expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> SysEx dump (210 bytes) + Bank/PC
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.some((m) => m[0] === 0xf0 && m.length === 210), 'Pro-800 normal Resend expected 210B SysEx dump');

  // Option/Alt-click -> pure MIDI CC messages across all 64 params, zero SysEx
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 200; i++) await Promise.resolve();
  assert(sent.length >= 64, `Pro-800 Option-click Resend expected >=64 CC msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 3 && (m[0] & 0xf0) === 0xb0),
    'Pro-800 Option-click Resend must emit only 3-byte MIDI CC messages (zero SysEx)');
  assert(statusEl.textContent.includes('64'), `Unexpected Pro-800 status toast: "${statusEl.textContent}"`);

  // Unified single-fetch requestPatch
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][0] === 0xf0 && sent[0][sent[0].length - 1] === 0xf7,
    `Pro-800 Fetch expected 1 SysEx request, got ${sent.length}`);

  print(`OK: Pro-800 Option-click Resend Params & Fetch (64 params -> ${sent.length ? '97+' : ''} pure CC msgs, requestPatch).`);
}

// Verify Option-click Resend Params + unified requestPatch on MAX
{
  const { byId } = setupFakeDom(readFile('./Max/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-max', name: 'Virtual MAX', onmidimessage: null };
  const fakeOut = { id: 'out-max', name: 'Virtual MAX', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-max', fakeIn]]),
    outputs: new Map([['out-max', fakeOut]]),
    onstatechange: null,
  });

  await import('../Max/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-max';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-max';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'MAX btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `Expected Resend Params on Alt down, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `Expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> auto 7EH + 37B Sound Dump to #99
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.some((m) => m[0] === 0xf0 && m.length === 37 && m[3] === 99), 'MAX normal Resend expected 37B SysEx dump to #99');

  // Option/Alt-click -> 35 pure CC messages on Ch 3 (0xB2), zero SysEx
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 120; i++) await Promise.resolve();
  assert(sent.length === 35, `MAX Option-click Resend expected 35 CC msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 3 && m[0] === 0xb2),
    'MAX Option-click Resend must emit only 3-byte MIDI CC messages on Ch 3 (zero SysEx)');
  assert(statusEl.textContent.includes('35'), `Unexpected MAX status toast: "${statusEl.textContent}"`);

  // Unified single-fetch requestPatch -> 5B [F0 01 00 <preset> F7]
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 5 && sent[0][0] === 0xf0 && sent[0][1] === 0x01 && sent[0][2] === 0x00,
    `MAX Fetch expected 5B dump request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: MAX Option-click Resend Params & Fetch (35 pure CC msgs on Ch 3, 5B dump req).');
}

// Verify Option-click Resend Params + unified requestPatch on XD-5 (Single & Kit)
{
  const { byId } = setupFakeDom(readFile('./XD5/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-xd5', name: 'Virtual XD-5', onmidimessage: null };
  const fakeOut = { id: 'out-xd5', name: 'Virtual XD-5', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-xd5', fakeIn]]),
    outputs: new Map([['out-xd5', fakeOut]]),
    onstatechange: null,
  });

  await import('../XD5/app.js');
  for (let i = 0; i < 20; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-xd5';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-xd5';
  midiOutSel.emit('change');

  // 1. Single pane Option-click Resend -> 90x 10H frames (4 s14 dump-only skipped)
  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'XD-5 Single btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `XD-5 Single expected Resend Params on Alt, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `XD-5 Single expected Resend on Alt up, got "${btnResend.textContent}"`);

  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 220; i++) await Promise.resolve();
  assert(sent.length === 90, `XD-5 Single Option-click Resend expected 90x 10H msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 10 && m[3] === 0x10 && m[5] === 0x06), 'XD-5 Single frames must be 10B 10H');
  assert(statusEl.textContent.includes('90'), `Unexpected XD-5 Single status toast: "${statusEl.textContent}"`);
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 9 && sent[0][3] === 0x00 && sent[0][5] === 0x06,
    `XD-5 Single Fetch expected 9B 00H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);
  print('OK: XD-5 Single Option-click Resend Params & Fetch (90x 10H frames, 00H request).');

  // 2. Flip to Kit pane -> Option-click Resend -> 442x 10H frames + key inspector edit via onParamEdit
  const modeSwitch = byId.get('mode-switch');
  const modeBtns = modeSwitch?.querySelectorAll('.mode-switch-btn') || [];
  const modeKitBtn = modeBtns.find((b) => b.dataset.modeId === 'kit');
  assert(modeKitBtn, 'Missing XD-5 Kit mode button');
  modeKitBtn.emit('click');
  for (let i = 0; i < 10; i++) await Promise.resolve();

  const kitBtnResend = byId.get('kit-btn-resend');
  const kitStatusEl = byId.get('kit-action-status');
  assert(kitBtnResend && kitBtnResend.title.includes('Option/Alt-click'), 'XD-5 Kit btn-resend should support Option/Alt-click');

  sent.length = 0;
  kitBtnResend.emit('click', { altKey: true });
  for (let i = 0; i < 1000; i++) await Promise.resolve();
  assert(sent.length === 442, `XD-5 Kit Option-click Resend expected 442x 10H msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 10 && m[3] === 0x10 && m[5] === 0x06), 'XD-5 Kit frames must be 10B 10H');
  assert(kitStatusEl.textContent.includes('442'), `Unexpected XD-5 Kit status toast: "${kitStatusEl.textContent}"`);

  // Verify Kit Selected Key Inspector edits route through onParamEdit -> 10H frame
  const pitchSlider = byId.get('kit-key-pitch');
  assert(pitchSlider, 'Missing kit-key-pitch slider');
  sent.length = 0;
  pitchSlider.value = '64';
  pitchSlider.emit('change');
  assert(sent.length === 1 && sent[0][3] === 0x10 && sent[0][6] === 58 && sent[0][8] === 64,
    'XD-5 Kit key inspector pitch change should emit 10H P58 = 64');
  // Revert scratch cleanly before Kit Fetch click so unsaved guard does not open
  byId.get('kit-btn-revert-scratch').emit('click');
  sent.length = 0;
  byId.get('kit-btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 9 && sent[0][3] === 0x00 && sent[0][5] === 0x06,
    `XD-5 Kit Fetch expected 9B 00H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);
  print('OK: XD-5 Kit Option-click Resend Params & Fetch (442x 10H frames, Key Inspector, 00H request).');
}

// Verify Option-click Resend Params + Velocity/Ribbon Assign + Fetch on JP-8000
{
  const { byId } = setupFakeDom(readFile('./JP8000/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-jp8k', name: 'Virtual JP-8000', onmidimessage: null };
  const fakeOut = { id: 'out-jp8k', name: 'Virtual JP-8000', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-jp8k', fakeIn]]),
    outputs: new Map([['out-jp8k', fakeOut]]),
    onstatechange: null,
  });

  await import('../JP8000/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-jp8k';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-jp8k';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'JP-8000 btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `JP-8000 expected Resend Params on Alt, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `JP-8000 expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 2-packet DT1 Edit Buffer dump (140B + 123B)
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 2 && sent[0].length === 140 && sent[1].length === 123,
    `JP-8000 normal Resend expected 140B+123B DT1 pair, got ${sent.map((m) => m.length).join(',')}`);

  // Option/Alt-click -> 140 DT1 frames (60 x 13B + 80 x 14B)
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 320; i++) await Promise.resolve();
  assert(sent.length === 140, `JP-8000 Option-click Resend expected 140 DT1 msgs, got ${sent.length}`);
  const len13 = sent.filter((m) => m.length === 13 && m[5] === 0x12).length;
  const len14 = sent.filter((m) => m.length === 14 && m[5] === 0x12).length;
  assert(len13 === 60 && len14 === 80, `JP-8000 expected 60x13B + 80x14B DT1 frames, got ${len13}x13B + ${len14}x14B`);
  assert(statusEl.textContent.includes('140'), `Unexpected JP-8000 status toast: "${statusEl.textContent}"`);

  // Verify Velocity Assign custom slider routes through onParamEdit -> 14B DT1
  const velCutoff = byId.get('param-velocity-cutoff');
  assert(velCutoff, 'Missing param-velocity-cutoff slider');
  sent.length = 0;
  velCutoff.value = '64';
  velCutoff.emit('change');
  assert(sent.length === 1 && sent[0].length === 14 && sent[0][5] === 0x12 && sent[0][10] === 0x01 && sent[0][11] === 0x3f,
    `JP-8000 Velocity Cutoff +64 expected 14B DT1 [01, 3F], got ${JSON.stringify(Array.from(sent[0] || []))}`);

  // Revert then verify unified requestPatch (RQ1) & requestEditBuffer (RQ1 Temp Upper)
  byId.get('btn-revert-scratch').emit('click');
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][5] === 0x11 && sent[0][6] === 0x02,
    `JP-8000 Fetch expected RQ1 User Patch (addr 02..), got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  sent.length = 0;
  byId.get('btn-fetch-editbuf').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][5] === 0x11 && sent[0][6] === 0x01,
    `JP-8000 Edit Buffer Fetch expected RQ1 Temp Patch (addr 01..), got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: JP-8000 Option-click Resend Params & Fetch (140x DT1, Vel/Rib Assign, RQ1/EditBuf).');
}

// Verify Option-click Resend Params + FX/Mod/Seq + Fetch on DeepMind 12
{
  const { byId } = setupFakeDom(readFile('./DeepMind12/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-dm12', name: 'Virtual DeepMind12', onmidimessage: null };
  const fakeOut = { id: 'out-dm12', name: 'Virtual DeepMind12', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-dm12', fakeIn]]),
    outputs: new Map([['out-dm12', fakeOut]]),
    onstatechange: null,
  });

  await import('../DeepMind12/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-dm12';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-dm12';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'DeepMind 12 btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `DeepMind 12 expected Resend Params on Alt, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `DeepMind 12 expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 289B Edit Buffer SysEx (04H)
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 1 && sent[0].length === 289 && sent[0][6] === 0x04,
    `DeepMind 12 normal Resend expected 289B 04H SysEx, got ${sent.map((m) => m.length).join(',')}`);

  // Option/Alt-click -> 225 NRPN units x 4 CCs = 900 pure 3-byte CC messages (zero SysEx)
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 500; i++) await Promise.resolve();
  assert(sent.length === 225 * 4, `DeepMind 12 Option-click Resend expected 900 CC msgs (225 NRPNs), got ${sent.length}`);
  assert(sent.every((m) => m.length === 3 && (m[0] & 0xf0) === 0xb0),
    'DeepMind 12 Option-click Resend must emit only 3-byte NRPN CC messages (zero SysEx)');
  assert(statusEl.textContent.includes('225'), `Unexpected DeepMind 12 status toast: "${statusEl.textContent}"`);

  // Verify FX slot custom slider routes through onParamEdit -> 4-CC NRPN
  const fx1p1 = byId.get('param-fx1-p1');
  assert(fx1p1, 'Missing param-fx1-p1 slider');
  sent.length = 0;
  fx1p1.value = '180';
  fx1p1.emit('change');
  assert(
    sent.length === 4 &&
      sent[0][1] === 99 && sent[0][2] === 1 &&
      sent[1][1] === 98 && sent[1][2] === (167 & 0x7f) &&
      sent[2][1] === 6 && sent[2][2] === 1 &&
      sent[3][1] === 38 && sent[3][2] === (180 & 0x7f),
    `DeepMind 12 FX1 P1=180 expected 4-CC NRPN #167, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`
  );

  // Revert then verify unified requestPatch (01H) & requestEditBuffer (03H)
  byId.get('btn-revert-scratch').emit('click');
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][6] === 0x01,
    `DeepMind 12 Fetch expected 01H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  sent.length = 0;
  byId.get('btn-fetch-editbuf').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0][6] === 0x03,
    `DeepMind 12 Edit Buffer Fetch expected 03H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: DeepMind 12 Option-click Resend Params & Fetch (225 NRPNs = 900 CCs, FX/Mod/Seq, 01H/03H).');
}

// Verify Option-click Resend Params + Mod Matrix / Modifiers / Arp Steps + Fetch on Blofeld
{
  const { byId } = setupFakeDom(readFile('./Blofeld/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-blo', name: 'Virtual Blofeld', onmidimessage: null };
  const fakeOut = { id: 'out-blo', name: 'Virtual Blofeld', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-blo', fakeIn]]),
    outputs: new Map([['out-blo', fakeOut]]),
    onstatechange: null,
  });

  await import('../Blofeld/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-blo';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-blo';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'Blofeld btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `Blofeld expected Resend Params on Alt, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `Blofeld expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 392B Edit Buffer SNDD (7F 00)
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 1 && sent[0].length === 392 && sent[0][4] === 0x10 && sent[0][5] === 0x7f,
    `Blofeld normal Resend expected 392B Edit Buffer SNDD, got ${sent.map((m) => m.length).join(',')}`);

  // Option/Alt-click -> 283 deduplicated 10B SNDP frames (352 params collapsed by wireKey 'b:' + byte)
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 650; i++) await Promise.resolve();
  assert(sent.length === 283, `Blofeld Option-click Resend expected 283 SNDP msgs, got ${sent.length}`);
  assert(sent.every((m) => m.length === 10 && m[1] === 0x3e && m[2] === 0x13 && m[4] === 0x20),
    'Blofeld Option-click Resend must emit only 10B SNDP frames');
  assert(statusEl.textContent.includes('283'), `Unexpected Blofeld status toast: "${statusEl.textContent}"`);

  // Verify Arp Step Glide button routes through onParamEdit -> 10B SNDP for byte 327
  const arpRows = byId.get('arp-step-rows');
  const glideBtn0 = arpRows?.children?.[0]?.children?.[2];
  assert(glideBtn0, 'Missing Arp Step 1 Glide button');
  sent.length = 0;
  glideBtn0.emit('click');
  assert(sent.length === 1 && sent[0].length === 10 && sent[0][6] === 2 && sent[0][7] === 71 && (sent[0][8] & 0x08) === 0x08,
    `Blofeld Arp Step 1 Glide click expected SNDP byte 327 bit 3 set, got ${JSON.stringify(Array.from(sent[0] || []))}`);

  // Revert then verify unified requestPatch (SNDR) & requestEditBuffer (SNDR 7F 00)
  byId.get('btn-revert-scratch').emit('click');
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 9 && sent[0][4] === 0x00 && sent[0][5] === 0x00,
    `Blofeld Fetch expected 9B SNDR request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  sent.length = 0;
  byId.get('btn-fetch-editbuf').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 9 && sent[0][4] === 0x00 && sent[0][5] === 0x7f,
    `Blofeld Edit Buffer Fetch expected 9B SNDR 7F 00, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: Blofeld Option-click Resend Params & Fetch (283x SNDP, Mod/Modf/Arp, SNDR/EditBuf).');
}

// Verify Option-click Resend Params + Fetch on Yamaha FB-01
{
  const { byId } = setupFakeDom(readFile('./FB01/index.html'));
  const sent = [];
  const fakeIn = { id: 'in-fb01', name: 'Virtual FB-01', onmidimessage: null };
  const fakeOut = { id: 'out-fb01', name: 'Virtual FB-01', send: (b) => sent.push(new Uint8Array(b)) };
  globalThis.navigator.requestMIDIAccess = async () => ({
    inputs: new Map([['in-fb01', fakeIn]]),
    outputs: new Map([['out-fb01', fakeOut]]),
    onstatechange: null,
  });

  await import('../FB01/app.js');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  byId.get('midi-in').value = 'in-fb01';
  byId.get('midi-in').emit('change');
  const midiOutSel = byId.get('midi-out');
  midiOutSel.value = 'out-fb01';
  midiOutSel.emit('change');

  const btnResend = byId.get('btn-resend');
  const statusEl = byId.get('action-status');
  assert(btnResend.title.includes('Option/Alt-click'), 'FB-01 btn-resend tooltip should mention Option/Alt-click');

  globalThis.emitWindow('keydown', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend Params', `FB-01 expected Resend Params on Alt, got "${btnResend.textContent}"`);
  globalThis.emitWindow('keyup', { key: 'Alt' });
  assert(btnResend.textContent === 'Resend', `FB-01 expected Resend on Alt up, got "${btnResend.textContent}"`);

  // Normal click -> 139B Instrument Edit Buffer Voice Dump (08H)
  sent.length = 0;
  btnResend.emit('click', { altKey: false });
  assert(sent.length === 1 && sent[0].length === 139 && sent[0][2] === 0x75 && sent[0][4] === 0x08,
    `FB-01 normal Resend expected 139B 08H SysEx, got ${sent.map((m) => m.length).join(',')}`);

  // Option/Alt-click -> 47 wire units = 51 9B Table 2 SysEx frames (43 single-byte + 4x2 split KLS)
  sent.length = 0;
  btnResend.emit('click', { altKey: true });
  for (let i = 0; i < 200; i++) await Promise.resolve();
  assert(sent.length === 51, `FB-01 Option-click Resend expected 51 Table 2 frames (47 wire units), got ${sent.length}`);
  assert(sent.every((m) => m.length === 9 && m[1] === 0x43 && m[2] === 0x75 && m[4] === 0x18 && m[5] >= 0x40),
    'FB-01 Option-click Resend must emit only 9B Table 2 SysEx frames');
  assert(statusEl.textContent.includes('47'), `Unexpected FB-01 status toast: "${statusEl.textContent}"`);

  // Verify unified requestPatch (Table 1 Bank/Voice + 28H) & requestEditBuffer (28H)
  sent.length = 0;
  byId.get('btn-fetch-confirm').emit('click');
  for (let i = 0; i < 10; i++) await Promise.resolve();
  assert(sent.length >= 2 && sent[0][5] === 0x04 && sent[1][5] === 0x05,
    `FB-01 Fetch expected Table 1 Bank/Voice select, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  sent.length = 0;
  byId.get('btn-fetch-editbuf').emit('click');
  for (let i = 0; i < 6; i++) await Promise.resolve();
  assert(sent.length === 1 && sent[0].length === 8 && sent[0][4] === 0x28,
    `FB-01 Edit Buffer Fetch expected 8B 28H request, got ${JSON.stringify(sent.map((m) => Array.from(m)))}`);

  print('OK: FB-01 Option-click Resend Params & Fetch (47 wire units = 51x 9B Table 2, 08H/28H EditBuf).');
}
