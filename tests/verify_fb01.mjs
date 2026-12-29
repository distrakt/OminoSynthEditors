import {
  NUM_BANKS,
  NUM_RAM_BANKS,
  VOICES_PER_BANK,
  VOICE_DATA_LEN,
  SINGLE_VOICE_SYSEX_LEN,
  BANK_SYSEX_LEN,
  BANK0_LEGACY_SYSEX_LEN,
  ROM_VOICE_NAMES,
  OPERATOR_SPECS,
  ALGORITHMS,
  PARAMETERS,
  PARAM_BY_KEY,
  isOperatorCarrier,
  formatSlotCode,
  getRomVoiceName,
  formatParamValue,
  createBankHeader,
  createInitPatch,
  clonePatch,
  getParamValue,
  setParamValue,
  computeFb01Checksum,
  encodeNibblizedPacket,
  decodeNibblizedPacket,
  encodeInstrumentParamChange,
  encodeVoiceByteParamChange,
  encodeSystemParamChange,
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
} from '../FB01/fb01-midi.js';
import {
  GROUP_SIZE,
  RAM_GROUPS,
  slotToHardwareAddress,
  createEmptyBank,
  encodeBankSysEx,
  decodeMultiSysEx,
  bankFromSysExPatches,
  serializeBankJson,
  parseBankJson,
} from '../FB01/bank-store.js';

const root = '.';

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

// 1. Check module syntax of FB01 app.js
const appSrc = read(`${root}/FB01/app.js`);
checkModuleSyntax(appSrc);

// 2. Check parameter definitions & 100% coverage of all 64 voice bytes
assert(PARAMETERS.length === 84, `Expected 84 canonical parameters, got ${PARAMETERS.length}`);
const keys = new Set(PARAMETERS.map((p) => p.key));
assert(keys.size === PARAMETERS.length, 'Duplicate parameter key');

const coveredBytes = new Set();
for (let i = 0; i < 7; i++) coveredBytes.add(i); // Voice Name $00..$06
for (const p of PARAMETERS) {
  coveredBytes.add(p.byte);
  if (p.byteHi !== undefined) coveredBytes.add(p.byteHi);
}
for (let i = 0x30; i <= 0x39; i++) coveredBytes.add(i); // Reserved $30..$39
for (let i = 0x3c; i <= 0x3f; i++) coveredBytes.add(i); // Reserved $3C..$3F
assert(coveredBytes.size === VOICE_DATA_LEN, `Expected 100% coverage of ${VOICE_DATA_LEN} voice bytes, got ${coveredBytes.size}`);

// Verify all 240 ROM voice names from manual p. 7 (Banks 3..7 = idx 2..6)
assert(NUM_BANKS === 7 && NUM_RAM_BANKS === 2 && VOICES_PER_BANK === 48, 'Bank geometry mismatch');
let romTotal = 0;
for (let b = 2; b <= 6; b++) {
  assert(Array.isArray(ROM_VOICE_NAMES[b]) && ROM_VOICE_NAMES[b].length === 48, `ROM bank ${b} count mismatch`);
  romTotal += ROM_VOICE_NAMES[b].length;
}
assert(romTotal === 240, `Expected 240 ROM voices, got ${romTotal}`);
assert(getRomVoiceName(2, 0) === 'Brass' && getRomVoiceName(6, 47) === 'SineWav', 'ROM name spot check failed');

// Verify algorithms & carrier topology (OP 1 always carrier, Alg 5 = OP1+OP3, Alg 8 = all 4)
assert(ALGORITHMS.length === 8 && OPERATOR_SPECS.length === 4, 'Algorithm/Operator spec count mismatch');
assert(isOperatorCarrier(0, 1) && !isOperatorCarrier(0, 4), 'Alg 1 carrier topology wrong');
assert(isOperatorCarrier(4, 1) && isOperatorCarrier(4, 3) && !isOperatorCarrier(4, 2) && !isOperatorCarrier(4, 4), 'Alg 5 carrier topology wrong');
assert([1, 2, 3, 4].every((n) => isOperatorCarrier(7, n)), 'Alg 8 all-carrier topology wrong');

// 3. Verify bitfield encodings: signed8 Transpose, DT1 sign-magnitude, split-byte KLS Type, inverted TL/SL
const probe = createInitPatch('saw');
setParamValue(probe, 'transpose', -12);
assert(probe.bytes[0x0f] === 0xf4 && getParamValue(probe, 'transpose') === -12, 'Transpose -12 2s complement failed');
setParamValue(probe, 'transpose', 24);
assert(probe.bytes[0x0f] === 0x18 && getParamValue(probe, 'transpose') === 24, 'Transpose +24 failed');

// DT1 sign-and-magnitude: -3 -> 7, -1 -> 5, 0 -> 0, +3 -> 3; incoming hw 4 (-0) reads as 0
setParamValue(probe, 'op4_dt1', -3);
assert(((probe.bytes[0x13] >> 4) & 0x07) === 7 && getParamValue(probe, 'op4_dt1') === -3, 'DT1 -3 encoding failed');
setParamValue(probe, 'op4_dt1', 2);
assert(((probe.bytes[0x13] >> 4) & 0x07) === 2 && getParamValue(probe, 'op4_dt1') === 2, 'DT1 +2 encoding failed');
probe.bytes[0x13] = (probe.bytes[0x13] & 0x8f) | (4 << 4); // raw hw 4 (-0)
assert(getParamValue(probe, 'op4_dt1') === 0, 'DT1 hw 4 (-0) decode failed');

// Split-byte KLS Type across op +01H bit 7 (bit 0) and +03H bit 7 (bit 1)
for (let t = 0; t <= 3; t++) {
  setParamValue(probe, 'op4_klstype', t);
  assert(((probe.bytes[0x11] >> 7) & 1) === (t & 1), `KLS bit0 mismatch for ${t}`);
  assert(((probe.bytes[0x13] >> 7) & 1) === ((t >> 1) & 1), `KLS bit1 mismatch for ${t}`);
  assert(getParamValue(probe, 'op4_klstype') === t, `KLS round-trip mismatch for ${t}`);
}
const klsMsgs = encodeParamMessages(probe, 'op4_klstype', { channel: 2, instrument: 3 });
assert(Array.isArray(klsMsgs) && klsMsgs.length === 2, 'KLS Type must emit 2 Table 2 frames');
assert(klsMsgs[0].length === 9 && klsMsgs[0][3] === 1 && klsMsgs[0][4] === 0x1b && klsMsgs[0][5] === 0x51, 'KLS msg 0 invalid');
assert(klsMsgs[1].length === 9 && klsMsgs[1][3] === 1 && klsMsgs[1][4] === 0x1b && klsMsgs[1][5] === 0x53, 'KLS msg 1 invalid');

// Inverted TL and SL sliders preserve exact hardware values
assert(PARAM_BY_KEY.get('op1_tl').invertSlider === true && PARAM_BY_KEY.get('op1_sl').invertSlider === true, 'TL & SL must be inverted in UI');
assert(formatParamValue('op1_tl', 0).includes('127') && formatParamValue('op1_tl', 127).includes('0 '), 'TL readout mismatch');
assert(formatParamValue('op1_sl', 0).includes('15') && formatParamValue('op1_sl', 15).includes('-93 dB'), 'SL readout mismatch');

// 4. Verify packet checksum & nibblization (low nibble first, high nibble second)
const pkt = encodeNibblizedPacket(new Uint8Array([0x49, 0xAB, 0x00, 0xFF]));
assert(pkt[0] === 0x00 && pkt[1] === 0x08, 'Packet byte count mismatch');
assert(pkt[2] === 0x09 && pkt[3] === 0x04 && pkt[4] === 0x0b && pkt[5] === 0x0a, 'Low-first nibble order mismatch');
assert(computeFb01Checksum(pkt.subarray(2, pkt.length - 1)) === pkt[pkt.length - 1], 'Checksum mismatch');
const decPkt = decodeNibblizedPacket(pkt, 0);
assert(decPkt && decPkt.checksumOk && decPkt.raw[0] === 0x49 && decPkt.raw[1] === 0xab && decPkt.raw[3] === 0xff, 'Packet decode failed');

// 5. Verify 139B Single Voice Dump round-trip + lossless reserved byte preservation
for (const tpl of ['saw', 'ep', 'brass']) {
  const p = createInitPatch(tpl);
  p.bytes[0x35] = 0xa5; // reserved byte must survive round-trip losslessly
  p.bytes[0x3f] = 0x5a;
  const syx = encodeSingleVoiceSysEx(p, { channel: 4, instrument: 5 });
  assert(syx.length === SINGLE_VOICE_SYSEX_LEN, `Expected ${SINGLE_VOICE_SYSEX_LEN}B single voice, got ${syx.length}`);
  assert(syx[0] === 0xf0 && syx[1] === 0x43 && syx[2] === 0x75 && syx[3] === 3 && syx[4] === 0x0d, 'Single voice header mismatch');
  assert(syx[7] === 0x01 && syx[8] === 0x00, 'Single voice packet length bytes must be 01 00');
  for (let i = 1; i < syx.length - 1; i++) assert(syx[i] <= 0x7f, `Non-7-bit byte at ${i}`);

  const dec = decodeSingleVoiceSysEx(syx);
  assert(dec && dec.checksumOk && dec.channel === 4 && dec.instrument === 5, 'Single voice decode header/cksum failed');
  assert(dec.patch.name === p.name, `Voice name mismatch: "${dec.patch.name}" vs "${p.name}"`);
  assert(dec.patch.bytes[0x35] === 0xa5 && dec.patch.bytes[0x3f] === 0x5a, 'Reserved bytes clobbered in single voice round-trip');
}

// 6. Verify 6,363B 48-Voice Bank Dump & 6,360B Legacy Bank 0 Dump round-trips
const voices48 = Array.from({ length: 48 }, (_, i) => {
  const p = createInitPatch(i % 3 === 0 ? 'saw' : i % 3 === 1 ? 'ep' : 'brass');
  p.name = `Vce${String(i + 1).padStart(2, '0')}  `;
  return p;
});
const bankSyx = encodeVoiceBankSysEx(1, voices48, { channel: 3, header: createBankHeader('MYBANK2 ') });
assert(bankSyx.length === BANK_SYSEX_LEN, `Expected ${BANK_SYSEX_LEN}B bank syx, got ${bankSyx.length}`);
assert(bankSyx[3] === 2 && bankSyx[4] === 0 && bankSyx[5] === 0 && bankSyx[6] === 1, 'Bank 2 header mismatch');
assert(bankSyx[7] === 0x00 && bankSyx[8] === 0x40, 'Bank header packet length must be 00 40');
for (let i = 1; i < bankSyx.length - 1; i++) assert(bankSyx[i] <= 0x7f, `Non-7-bit byte in bank dump at ${i}`);

const decBank = decodeVoiceBankSysEx(bankSyx);
assert(decBank && decBank.checksumOk && decBank.bank === 1 && decBank.channel === 3 && decBank.bankName === 'MYBANK2', 'Bank 2 decode failed');
assert(decBank.voices.length === 48 && decBank.voices[0].patch.name === 'Vce01' && decBank.voices[47].patch.name === 'Vce48', 'Bank 2 voices mismatch');

// Construct a 6,360B legacy Bank 0 dump (F0 43 0s 0C + 49 packets + F7)
const legacyBank0 = new Uint8Array(BANK0_LEGACY_SYSEX_LEN);
legacyBank0[0] = 0xf0; legacyBank0[1] = 0x43; legacyBank0[2] = 0x02; legacyBank0[3] = 0x0c;
legacyBank0.set(bankSyx.subarray(7, bankSyx.length - 1), 4);
legacyBank0[legacyBank0.length - 1] = 0xf7;
const decLegacy = decodeVoiceBankSysEx(legacyBank0);
assert(decLegacy && decLegacy.checksumOk && decLegacy.bank === 0 && decLegacy.channel === 3 && decLegacy.voices.length === 48, 'Legacy 6360B Bank 0 decode failed');

// 7. Verify Table 1/2/3 messages, Requests, and Handshakes
const t1 = encodeInstrumentParamChange(0x04, 2, { channel: 1, instrument: 0 });
assert(t1.length === 8 && t1[4] === 0x18 && t1[5] === 0x04 && t1[6] === 0x02, 'Table 1 msg invalid');
const [sb, sv] = encodeSelectBankAndVoice(2, 47, { channel: 1, instrument: 7 });
assert(sb[4] === 0x1f && sb[5] === 0x04 && sb[6] === 2 && sv[5] === 0x05 && sv[6] === 47, 'SelectBankAndVoice invalid');
const t2 = encodeVoiceByteParamChange(0x0c, 0x34, { channel: 1, instrument: 0 });
assert(t2.length === 9 && t2[4] === 0x18 && t2[5] === 0x4c && t2[6] === 0x04 && t2[7] === 0x03, 'Table 2 msg invalid');
const t3 = encodeSystemParamChange(0x22, 16, { channel: 1 });
assert(t3.length === 8 && t3[4] === 0x10 && t3[5] === 0x22 && t3[6] === 0x10, 'Table 3 msg invalid');
const cfg17 = encodeSelectConfiguration(16, { channel: 1 });
assert(cfg17[5] === 0x22 && cfg17[6] === 16, 'Select Config #17 invalid');
const reqBank = encodeRequestVoiceBank(2, { channel: 1 });
assert(reqBank.length === 8 && reqBank[4] === 0x20 && reqBank[5] === 0x00 && reqBank[6] === 2, 'Request Voice Bank invalid');
const reqInst = encodeRequestInstrumentVoice({ channel: 1, instrument: 0 });
assert(reqInst.length === 8 && reqInst[4] === 0x28 && reqInst[5] === 0x00 && reqInst[6] === 0x00, 'Request Inst Voice invalid');

const hsAck = decodeHandshakeSysEx([0xf0, 0x43, 0x60, 0x02, 0xf7]);
const hsNak = decodeHandshakeSysEx([0xf0, 0x43, 0x62, 0x03, 0xf7]);
const hsCan = decodeHandshakeSysEx([0xf0, 0x43, 0x60, 0x04, 0xf7]);
assert(hsAck?.status === 'ACK' && hsAck.channel === 1, 'ACK decode failed');
assert(hsNak?.status === 'NAK' && hsNak.channel === 3, 'NAK decode failed');
assert(hsCan?.status === 'CANCEL' && hsCan.channel === 1, 'Cancel decode failed');

// 8. Verify 6×16 RAM groups, JSON packed-hex round-trip, 48-voice .syx range slicing & cross-synth guard
assert(GROUP_SIZE === 16 && RAM_GROUPS.length === 6, 'Expected 6 groups of 16 across RAM Banks 1–2');
assert(slotToHardwareAddress(0, 0).code === '1-01' && slotToHardwareAddress(5, 15).code === '2-48', 'RAM group bounds mismatch');
assert(formatSlotCode(6, 47) === '7-48', 'ROM formatSlotCode mismatch');

const grp = createEmptyBank('FB01 Test Group', 3); // Bank 2 (2-01..2-16)
const grpSyx = encodeBankSysEx(grp);
assert(grpSyx.length === 16 * SINGLE_VOICE_SYSEX_LEN, `Expected full 16-slot 139B cartridge = ${16 * SINGLE_VOICE_SYSEX_LEN}B, got ${grpSyx.length}`);
const decGrp = decodeMultiSysEx(grpSyx);
assert(decGrp.length === 16 && decGrp[0].patch.name === '/saw' && decGrp[1].patch.name === '/fm ep' && decGrp[3].patch.name === '/silent', 'Multi-SysEx 139B decode failed');

// Importing a 48-voice .syx bank dump slices matching 16-slot range (e.g. groupId 1 -> voices 16..31)
const dec48 = decodeMultiSysEx(bankSyx);
assert(dec48.length === 48, `Expected 48 voices from bank syx, got ${dec48.length}`);
const impSlice = bankFromSysExPatches(dec48, 'BankSlice', 1); // 1-17..1-32 (start=16)
assert(impSlice.slots[0].name === 'Vce17' && impSlice.slots[15].name === 'Vce32', `Range slice import failed: ${impSlice.slots[0].name}..${impSlice.slots[15].name}`);

const jsonStr = serializeBankJson(grp);
const parsed = JSON.parse(jsonStr);
assert(parsed.synth === 'yamaha-fb01', 'JSON synth id mismatch');
assert(parsed.slots[0].sysex.length === SINGLE_VOICE_SYSEX_LEN * 2, 'Packed hex length mismatch');
assert(parsed.slots[3].empty === false && parsed.slots[3].name === '/silent' && parsed.slots[3].sysex.length === SINGLE_VOICE_SYSEX_LEN * 2, '/silent slot serialization failed');
const rtBank = parseBankJson(jsonStr);
assert(rtBank.name === 'FB01 Test Group' && rtBank.groupId === 3 && rtBank.slots[2].name === '/brass', 'JSON round-trip failed');

let wrongSynthRejected = false;
try {
  parseBankJson(JSON.stringify({ ...parsed, synth: 'roland-jp8000' }));
} catch (err) {
  wrongSynthRejected = /roland-jp8000/i.test(String(err));
}
assert(wrongSynthRejected, 'Cross-synth JSON guard failed');

print('ALL FB-01 CODEC & BANK TESTS PASSED (84 params = 100% of 64B voice, 139B single / 6363B & 6360B bank, Table 1/2/3, Handshake, 6x16 RAM + 240 ROM)');
