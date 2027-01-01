import * as maxMidi from '../Max/max-midi.js';
import * as maxBank from '../Max/bank-store.js';
import * as m1000Midi from '../Matrix1000/matrix1000-midi.js';
import * as m1000Bank from '../Matrix1000/bank-store.js';

const root = '.';

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
}

// 1. Check module syntax for all shared + MAX + Matrix-1000 JS files
const files = [
  'common/file-io.js',
  'common/kbd-play.js',
  'common/midi-activity.js',
  'common/ui-helpers.js',
  'common/dialogs.js',
  'common/webmidi-host.js',
  'common/bank-store-factory.js',
  'common/param-controls.js',
  'common/archive-browser.js',
  'common/group-file-io.js',
  'common/group-sidebar.js',
  'common/memory-map.js',
  'common/hardware-selftest.js',
  'common/selftest-modal.js',
  'common/editor-chrome.js',
  'common/multimode-editor.js',
  'common/editor-engine.js',
  'Max/max-midi.js',
  'Max/bank-store.js',
  'Max/app.js',
  'Matrix1000/matrix1000-midi.js',
  'Matrix1000/bank-store.js',
  'Matrix1000/app.js',
];

for (const rel of files) {
  const src = readFile(`${root}/${rel}`);
  checkModuleSyntax(src);
}
print(`OK: checkModuleSyntax passed for all ${files.length} JS modules.`);

// 2. MAX bank-store & lossless codec checks
assert(maxBank.RAM_SLOT_MIN === 80, `MAX RAM_SLOT_MIN=${maxBank.RAM_SLOT_MIN}`);
assert(maxBank.RAM_SLOT_MAX === 98, `MAX RAM_SLOT_MAX=${maxBank.RAM_SLOT_MAX}`);
assert(maxBank.RAM_SLOT_COUNT === 19, `MAX RAM_SLOT_COUNT=${maxBank.RAM_SLOT_COUNT}`);
assert(maxBank.SCRATCH_RAM_SLOT === 99, `MAX SCRATCH_RAM_SLOT=${maxBank.SCRATCH_RAM_SLOT}`);

const maxB = maxBank.createEmptyBank('Test MAX');
assert(Array.isArray(maxB.slots) && maxB.slots.length === 19, `MAX slots array length=${maxB.slots?.length}`);
assert(maxB.slots[0].patch?.bytes instanceof Uint8Array && maxB.slots[0].patch.bytes.length === 16, 'MAX slot 0 patch.bytes must be 16-byte Uint8Array');
assert(maxBank.slotToHardwareAddress(0).slot === 80 && maxBank.slotToHardwareAddress(18).slot === 98, 'MAX slot address range 80..98');

// Verify lossless raw-byte preservation (Six-Trak Z5 Unison = Byte 14 bit 7 & Byte 15 bits 6..7)
const z5Probe = maxMidi.createInitPatch('saw');
z5Probe.bytes[14] |= 0x80; // Z5 Unison
z5Probe.bytes[15] |= 0xc0; // Reserved bits 6..7
maxMidi.setParamValue(z5Probe, 12, 0); // Toggle Z0 on same Byte 14
maxMidi.setParamValue(z5Probe, 19, 1); // Toggle Z6 on same Byte 15
const z5Syx = maxMidi.encodeSoundDumpSysEx(80, z5Probe);
const z5Dec = maxMidi.decodeSoundDumpSysEx(z5Syx);
assert(z5Dec && (z5Dec.patch.bytes[14] & 0x80) === 0x80, 'MAX codec must preserve Six-Trak Z5 Unison bit losslessly');
assert((z5Dec.patch.bytes[15] & 0xc0) === 0xc0, 'MAX codec must preserve Byte 15 reserved bits losslessly');
assert(maxMidi.getParamValue(z5Dec.patch, 12) === 0 && maxMidi.getParamValue(z5Dec.patch, 19) === 1, 'MAX bit edits lost across SysEx');

// Verify hardware-confirmed Z1 (Byte 14 bit 3 = Pulse #14), Z2 (Byte 14 bit 4 = Tri #13),
// and Z6 (Byte 15 bit 0 = LFO Shape #19: 0=Tri, 1=Square — same polarity as CC #19).
const pulsePatch = maxMidi.createInitPatch('pulse');
assert((pulsePatch.bytes[14] & 0x1c) === 0x08, `Expected Pulse = Z1 (0x08), got 0x${(pulsePatch.bytes[14] & 0x1c).toString(16)}`);
assert((pulsePatch.bytes[15] & 0x01) === 0x00, `Expected Init LFO Tri -> Z6=0, got 0x${(pulsePatch.bytes[15] & 0x01).toString(16)}`);
maxMidi.setParamValue(pulsePatch, 19, 1);
assert((pulsePatch.bytes[15] & 0x01) === 0x01, `Expected LFO Square -> Z6=1, got 0x${(pulsePatch.bytes[15] & 0x01).toString(16)}`);
maxMidi.setParamValue(pulsePatch, 14, 0);
maxMidi.setParamValue(pulsePatch, 13, 1);
assert((pulsePatch.bytes[14] & 0x1c) === 0x10, `Expected Tri = Z2 (0x10), got 0x${(pulsePatch.bytes[14] & 0x1c).toString(16)}`);

const maxSyx = maxBank.encodeBankSysEx(maxB);
assert(maxSyx.length === 19 * 37, `MAX bank syx length=${maxSyx.length}, expected 703`);

const decodedMax = maxBank.decodeMultiSysEx(maxSyx);
assert(decodedMax.length === 19, `decodedMax.length=${decodedMax.length}`);
assert(decodedMax[0].preset === 80 && decodedMax[18].preset === 98, 'decodedMax preset range 80..98');

// JSON round-trip (packed 74-char hex sysex) & safe non-crashing rejection of legacy object-keyed MAX data
const maxDefault = maxBank.createEmptyBank();
assert(maxDefault.name === 'max-80-98.json', `Expected default MAX filename max-80-98.json, got ${maxDefault.name}`);
const maxJsonStr = maxBank.serializeBankJson(maxB);
const maxJson = JSON.parse(maxJsonStr);
assert(Array.isArray(maxJson.slots) && maxJson.slots.length === 19, 'MAX serialized JSON slots must be 19-element array');
assert(typeof maxJson.slots[0].sysex === 'string' && maxJson.slots[0].sysex.length === 74, `Expected 74-char packed hex sysex, got ${maxJson.slots[0].sysex?.length}`);
assert(maxJson.slots[0].sysex.startsWith('f001') && maxJson.slots[0].sysex.endsWith('f7'), 'MAX packed hex sysex framing invalid');
assert(maxJson.slots[1].empty === false && maxJson.slots[1].name === '/silent' && maxJson.slots[1].sysex.length === 74, 'MAX /silent slot must serialize full packed sysex');
const maxRt = maxBank.parseBankJson(maxJsonStr);
assert(maxRt.slots[0].name === '/saw' && maxRt.slots[0].empty === false && maxRt.slots[1].name === '/silent', 'MAX packed hex JSON round-trip failed');

// Legacy object-keyed MAX JSON must reject cleanly in parseBankJson and reset safely in normalizeBank
const legacyObjBank = { version: 1, synth: 'sci-max', name: 'old.json', slots: { 80: { name: 'Old', empty: false, params: {} } } };
let legacyRejected = false;
try {
  maxBank.parseBankJson(JSON.stringify(legacyObjBank));
} catch (err) {
  legacyRejected = /array|legacy/i.test(err.message);
}
assert(legacyRejected, 'Expected MAX parseBankJson to cleanly reject legacy object-keyed JSON');
const normalizedLegacy = maxBank.normalizeBank(legacyObjBank);
assert(Array.isArray(normalizedLegacy.slots) && normalizedLegacy.slots.length === 19, 'MAX normalizeBank must safely reset legacy object data to 19-slot array');
print('OK: MAX bank-store (19-slot array 80..98, #99 reserved, lossless 16B patch, 703B syx, safe legacy rejection).');

// 3. Parameter counts & Matrix-1000 codec & bank-store checks
assert(maxMidi.PARAMETERS.length === 35, `MAX PARAMETERS.length=${maxMidi.PARAMETERS.length}`);
assert(m1000Midi.PARAMETERS.length === 126, `M1000 PARAMETERS.length=${m1000Midi.PARAMETERS.length}`);
assert(
  m1000Midi.PARAMETERS.filter((p) => !p.customUi).length === 96,
  `M1000 standard widget params=${m1000Midi.PARAMETERS.filter((p) => !p.customUi).length}`
);

const mixParam = m1000Midi.PARAMETERS.find(p => p.param === 20);
assert(mixParam && mixParam.invertSlider === true, 'Matrix-1000 param #20 should have invertSlider: true');
const sawInit = m1000Midi.createInitPatch('saw');
assert(sawInit.params[mixParam.byte] === 63, `Init 1-Osc Saw mix=${sawInit.params[mixParam.byte]}, expected 63 (DCO 1 solo)`);

const mB = m1000Bank.createEmptyBank('Test M1000', 0);
assert(mB.slots.length === 20, `M1000 slots.length=${mB.slots.length}`);
const mSyx = m1000Bank.encodeBankSysEx(mB);
assert(mSyx.length === 20 * 275, `M1000 bank syx length=${mSyx.length}, expected 5500`);
const decodedM = m1000Bank.decodeMultiSysEx(mSyx);
assert(decodedM.length === 20, `decodedM.length=${decodedM.length}`);
const mJsonStr = m1000Bank.serializeBankJson(mB);
const mRaw = JSON.parse(mJsonStr);
assert(typeof mRaw.slots[0].sysex === 'string' && mRaw.slots[0].sysex.length === 550, `Expected 550-char packed hex sysex, got ${mRaw.slots[0].sysex?.length}`);
assert(mRaw.slots[0].sysex.startsWith('f0100601') && mRaw.slots[0].sysex.endsWith('f7'), 'M1000 packed hex sysex framing invalid');
assert(mRaw.slots[3].empty === false && mRaw.slots[3].name === '/silent' && mRaw.slots[3].sysex.length === 550, 'M1000 /silent slot must serialize full packed sysex');
assert(typeof mRaw.slots[0].created === 'string' && mRaw.slots[0].created.length > 0, 'M1000 slot created timestamp missing');
const mParsed = m1000Bank.parseBankJson(mJsonStr);
assert(mParsed.slots.length === 20 && mParsed.name === 'Test M1000', 'M1000 JSON round-trip');
assert(mParsed.slots[0].synced === false && mParsed.slots[3].name === '/silent', 'M1000 parsed slots must start unsynced and preserve /silent');

// Verify cross-synth JSON rejection
let wrongSynthRejected = false;
try {
  m1000Bank.parseBankJson(maxJsonStr);
} catch (err) {
  wrongSynthRejected = /oberheim-matrix-1000/.test(err.message) && /sci-max/.test(err.message);
}
assert(wrongSynthRejected, 'Expected Matrix-1000 parseBankJson to reject MAX JSON');

let wrongSynthRejected2 = false;
try {
  maxBank.parseBankJson(mJsonStr);
} catch (err) {
  wrongSynthRejected2 = /sci-max/.test(err.message) && /oberheim-matrix-1000/.test(err.message);
}
assert(wrongSynthRejected2, 'Expected MAX parseBankJson to reject Matrix-1000 JSON');
print('OK: Matrix-1000 codec & bank-store (invertSlider, 5500-byte syx, packed hex JSON round-trip, cross-synth JSON guard).');
