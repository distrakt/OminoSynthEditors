/**
 * Yamaha FB-01 FM Sound Generator — Pure MIDI / SysEx Codec & Parameter Schema
 *
 * Strictly zero DOM/browser dependencies.
 * Source: Yamaha FB-01 Owner's Manual (pp. 7, 10–28, 44–58, MIDI Impl v1.00, Jan 1986).
 *
 * Architecture:
 *   - 4-operator, 8-algorithm FM tone generator (Yamaha YM2164 OPP, 8 voices, 8 Instruments).
 *   - 7 Voice Banks × 48 voices = 336 voices:
 *       Bank 1 (idx 0): RAM 1 (48 writable user voices, 1-01..1-48)
 *       Bank 2 (idx 1): RAM 2 (48 writable user voices, 2-01..2-48)
 *       Banks 3–7 (idx 2–6): ROM 1–5 (240 factory read-only voices, 3-01..7-48)
 *   - True per-instrument Edit Buffer (Instruments #1..#8, idx 0..7):
 *       Single Voice Dump: F0 43 75 0s (08+i) 00 00 01 00 <128 nibbles> <cksum> F7 (139 bytes)
 *       Single Voice Req:  F0 43 75 0s (28+i) 00 00 F7 (8 bytes)
 *   - Voice Bank Bulk Dump (48 voices, required for permanent RAM Bank 1/2 storage):
 *       Bank x Dump:       F0 43 75 0s 00 00 0x <49 packets> F7 (6,363 bytes)
 *       Bank 0 Legacy:     F0 43 0s 0C <49 packets> F7 (6,360 bytes)
 *       Bank x Request:    F0 43 75 0s 20 00 0x F7 (8 bytes)
 *   - Live Voice Parameter Change (Table 2, System Channel + Instrument, 9 bytes):
 *       F0 43 75 0s (18+i) (40+offset) <data & 0x0F> <(data >> 4) & 0x0F> F7
 *   - Live Instrument Config Change (Table 1, System Channel + Instrument, 8 bytes):
 *       F0 43 75 0s (18+i) <param 00..17> <data 00..7F> F7
 *   - System Function Change (Table 3, System Channel, 8 bytes):
 *       F0 43 75 0s 10 <param 08..24> <data 00..7F> F7
 *   - Handshake Codes (5 bytes):
 *       F0 43 (60+s) 02 F7 (ACK), 03 (NAK), 04 (Cancel / Memory Protect ON)
 *
 * Operator Ordering in 64-byte Voice Data ($00..$3F) & YM2164 Key-On Byte ($0B):
 *   Byte $0B (%0wxyz000) maps 1-to-1 to YM2164 Reg $08 (Key On):
 *     $10..$17 (manual operator#0, $0B bit 3 z) = OP 4 (M1, Feedback operator)
 *     $18..$1F (manual operator#1, $0B bit 4 y) = OP 3 (C1)
 *     $20..$27 (manual operator#2, $0B bit 5 x) = OP 2 (M2)
 *     $28..$2F (manual operator#3, $0B bit 6 w) = OP 1 (C2, Always Carrier)
 */

export const YAMAHA_MFR_ID = 0x43;
export const FB01_SUBSTATUS = 0x75;

export const NUM_BANKS = 7;          // 0..1 RAM (Banks 1–2), 2..6 ROM (Banks 3–7)
export const NUM_RAM_BANKS = 2;      // Bank 1 (0), Bank 2 (1)
export const VOICES_PER_BANK = 48;   // 0..47 (displayed 01..48)
export const NUM_INSTRUMENTS = 8;    // Inst #1..#8 (0..7)

export const VOICE_NAME_LEN = 7;     // $00..$06
export const VOICE_DATA_LEN = 64;    // $00..$3F (raw 8-bit bytes)
export const VOICE_WIRE_LEN = 128;   // 64 bytes nibblized (lo, hi)
export const BANK_HEADER_LEN = 32;   // $000..$01F (8-byte name + 24 reserved)
export const BANK_HEADER_WIRE_LEN = 64;

export const SINGLE_VOICE_SYSEX_LEN = 139; // 7 hdr + (2 + 128 + 1) + 1 F7
export const BANK_SYSEX_LEN = 6363;        // 7 hdr + 67 hdrPkt + 48*131 voicePkts + 1 F7
export const BANK0_LEGACY_SYSEX_LEN = 6360; // 4 hdr (F0 43 0s 0C) + 67 + 48*131 + 1 F7

export const BANK_LABELS = [
  'Bank 1 (RAM 1)',
  'Bank 2 (RAM 2)',
  'Bank 3 (ROM 1)',
  'Bank 4 (ROM 2)',
  'Bank 5 (ROM 3)',
  'Bank 6 (ROM 4)',
  'Bank 7 (ROM 5)',
];

// Official 240 ROM voice names from Yamaha FB-01 Owner's Manual p. 7 (Banks 3–7)
export const ROM_VOICE_NAMES = {
  2: [
    'Brass', 'Horn', 'Trumpet', 'LoStrig', 'Strings', 'Piano', 'NewEP', 'EGrand',
    'Jazz Gt', 'EBass', 'WodBass', 'EOrgan1', 'EOrgan2', 'POrgan1', 'POrgan2', 'Flute',
    'Picolo', 'Oboe', 'Clarine', 'Glocken', 'Vibes', 'Xylophn', 'Koto', 'Zither',
    'Clav', 'Harpsic', 'Bells', 'Harp', 'SmadSyn', 'Harmoni', 'SteelDr', 'Timpani',
    'LoStrg2', 'Horn Lo', 'Whistle', 'zingPip', 'Metal', 'Heavy', 'FunkSyn', 'Voices',
    'Marimba', 'EBass2', 'SnareDr', 'RD Cymb', 'Tom Tom', 'Mars to', 'Storm', 'Windbel',
  ],
  3: [
    'UpPiano', 'Spiano', 'Piano2', 'Piano3', 'Piano4', 'Piano5', 'PhGrand', 'Grand',
    'DpGrand', 'LPiano1', 'LPiano2', 'EGrand2', 'Honkey1', 'Honkey2', 'Pfbell', 'PfVibe',
    'NewEP2', 'NewEP3', 'NewEP4', 'NewEP5', 'EPiano1', 'EPiano2', 'EPiano3', 'EPiano4',
    'EPiano5', 'HighTin', 'HardTin', 'PercPf', 'WoodPf', 'EPStrng', 'EPBrass', 'Clav2',
    'Clav3', 'Clav4', 'FuzzClv', 'MuteClv', 'MuteCl2', 'SynClv1', 'SynClv2', 'SynClv3',
    'SynClv4', 'Harpsi2', 'Harpsi3', 'Harpsi4', 'Harpsi5', 'Circust', 'Celeste', 'Squeeze',
  ],
  4: [
    'Horn2', 'Horn3', 'Horns', 'Flugelh', 'Trombon', 'Trumpt2', 'Brass2', 'Brass3',
    'HardBr1', 'HardBr2', 'HardBr3', 'HardBr4', 'HuffBrs', 'PercBr1', 'PercBr2', 'String1',
    'String2', 'String3', 'String4', 'SoloVio', 'RichSt1', 'RichSt2', 'RichSt3', 'RichSt4',
    'Cello1', 'Cello2', 'LoStrg3', 'LoStrg4', 'LoStrg5', 'Orchest', '5th Str', 'Pizzic1',
    'Pizzic2', 'Flute2', 'Flute3', 'Flute4', 'Pan Flt', 'SlowFlt', '5th Flt', 'Oboe2',
    'Bassoon', 'Reed', 'Harmon2', 'Harmon3', 'Harmon4', 'MonoSax', 'Sax 1', 'Sax 2',
  ],
  5: [
    'FnkSyn2', 'FnkSyn3', 'SynOrgn', 'SynFeed', 'SynHarm', 'SynClar', 'SynLead', 'HuffTak',
    'SoHeavy', 'Hollow', 'Schmooh', 'MonoSyn', 'Cheeky', 'SynBell', 'SynPluk', 'EBass3',
    'RubBass', 'SolBass', 'PlukBas', 'UprtBas', 'Fretles', 'FlapBs', 'MonoBas', 'SynBas1',
    'SynBas2', 'SynBas3', 'SynBas4', 'SynBas5', 'SynBas6', 'SynBas7', 'Marimb2', 'Marimb3',
    'Xyloph2', 'Vibe2', 'Vibe3', 'Glockn2', 'TubeBe1', 'TubeBe2', 'Bells 2', 'TempleG',
    'SteelDr', 'ElectDr', 'HandDr', 'SynTimp', 'clock', 'Heifer', 'SnareD2', 'SnareD3',
  ],
  6: [
    'JOrgan1', 'JOrgan2', 'COrgan1', 'COrgan2', 'EOrgan3', 'EOrgan4', 'EOrgan5', 'EOrgan6',
    'EOrgan7', 'EOrgan8', 'SmlPipe', 'MidPipe', 'BigPipe', 'SftPipe', 'Organ', 'Guitar',
    'Folk Gt', 'PluckGt', 'BriteGt', 'Fuzz Gt', 'Zither2', 'Lute', 'Banjo', 'SftHarp',
    'Harp2', 'Harp3', 'SftKoto', 'HitKoto', 'Sitar1', 'Sitar2', 'HuffSyn', 'Fantasy',
    'Synvoic', 'M.Voice', 'VSAR', 'Racing', 'Water', 'WildWar', 'Ghostie', 'Wave',
    'Space 1', 'SpChime', 'SpTalk', 'Winds', 'Smash', 'Alarm', 'Helicop', 'SineWav',
  ],
};

// The 4 operators ordered by memory block ($10, $18, $20, $28)
export const OPERATOR_SPECS = [
  { id: 'op4', num: 4, blockIdx: 0, base: 0x10, enableBit: 3, chipName: 'M1', hasFeedback: true },
  { id: 'op3', num: 3, blockIdx: 1, base: 0x18, enableBit: 4, chipName: 'C1', hasFeedback: false },
  { id: 'op2', num: 2, blockIdx: 2, base: 0x20, enableBit: 5, chipName: 'M2', hasFeedback: false },
  { id: 'op1', num: 1, blockIdx: 3, base: 0x28, enableBit: 6, chipName: 'C2', hasFeedback: false },
];

// 8 Yamaha 4-op FM Algorithms (YM2164 CON 0..7)
// carriers lists operator numbers (1..4) whose outputs go directly to the audio bus.
export const ALGORITHMS = [
  { index: 0, num: 1, name: 'Alg 1 · 4→3→2→1',        carriers: [1],          desc: '4-op serial stack (deepest FM)' },
  { index: 1, num: 2, name: 'Alg 2 · (4+3)→2→1',      carriers: [1],          desc: 'Dual mods into 2→1 stack' },
  { index: 2, num: 3, name: 'Alg 3 · (4+(3→2))→1',    carriers: [1],          desc: 'Branching mods into OP 1' },
  { index: 3, num: 4, name: 'Alg 4 · ((4→3)+2)→1',    carriers: [1],          desc: 'Feedback pair + OP 2 into OP 1' },
  { index: 4, num: 5, name: 'Alg 5 · (4→3)+(2→1)',    carriers: [1, 3],       desc: 'Two independent 2-op stacks (EP / Brass)' },
  { index: 5, num: 6, name: 'Alg 6 · 4→(3+2+1)',      carriers: [1, 2, 3],    desc: 'Shared feedback mod → 3 carriers' },
  { index: 6, num: 7, name: 'Alg 7 · (4→3)+2+1',      carriers: [1, 2, 3],    desc: 'One 2-op stack + 2 sine carriers' },
  { index: 7, num: 8, name: 'Alg 8 · 4+3+2+1',        carriers: [1, 2, 3, 4], desc: '4 parallel additive carriers (Organ)' },
];

export const LFO_WAVEFORMS = ['Sawtooth', 'Square', 'Triangle', 'Noise (S&H)'];
export const LFO_WAVEFORMS_SHORT = ['Saw', 'Sqr', 'Tri', 'Noise'];
export const PMD_CONTROLLERS = ['Off', 'Aftertouch', 'Mod Wheel', 'Breath', 'Foot'];
export const PMD_CONTROLLERS_SHORT = ['Off', 'Touch', 'Wheel', 'Breath', 'Foot'];
export const AMS_LABELS = ['Off (0 dB)', 'Low (1.4 dB)', 'Mid (5.9 dB)', 'High (11.8 dB)'];
export const AMS_SHORT = ['Off', '1.4 dB', '5.9 dB', '11.8 dB'];
export const PMS_LABELS = ['Off', '±3.4¢', '±6.7¢', '±10¢', '±14¢', '±20¢', '±40¢', '±80¢'];
export const DT2_LABELS = ['0¢ (×1.00)', '+600¢ (×1.41)', '+781¢ (×1.57)', '+950¢ (×1.73)'];
export const DT2_SHORT = ['0¢', '+600¢', '+781¢', '+950¢'];
export const KLS_TYPES = ['-Lin', '+Lin', '-Exp', '+Exp'];
export const PLAY_MODES = ['Poly', 'Mono'];

// YM2164 DT1 3-bit sign-and-magnitude lookup: UI bipolar (-3..+3) <-> hardware (0..7)
// Hardware: 0=0, 1=+1, 2=+2, 3=+3, 4=-0, 5=-1, 6=-2, 7=-3
const DT1_SIGNED_TO_HW = [7, 6, 5, 0, 1, 2, 3]; // index = val + 3
const DT1_HW_TO_SIGNED = [0, 1, 2, 3, 0, -1, -2, -3];

export function isOperatorCarrier(algIdx, opNum) {
  const alg = ALGORITHMS[algIdx & 7] || ALGORITHMS[0];
  return alg.carriers.includes(opNum);
}

export function formatSlotCode(bank, patchNum) {
  const b = Math.max(0, Math.min(NUM_BANKS - 1, Number(bank) || 0));
  const p = Math.max(0, Math.min(VOICES_PER_BANK - 1, Number(patchNum) || 0));
  return `${b + 1}-${String(p + 1).padStart(2, '0')}`;
}

export function getRomVoiceName(bank, patchNum) {
  return ROM_VOICE_NAMES[bank]?.[patchNum] || '';
}

export function toHex(bytes) {
  return Array.from(bytes, (b) => (b & 0xff).toString(16).toUpperCase().padStart(2, '0')).join(' ');
}

export function normalizeHardwareName(name) {
  const raw = String(name ?? '').slice(0, VOICE_NAME_LEN);
  let out = '';
  for (let i = 0; i < VOICE_NAME_LEN; i++) {
    const ch = i < raw.length ? raw.charCodeAt(i) : 0x20;
    out += ch >= 0x20 && ch <= 0x7e ? String.fromCharCode(ch) : ' ';
  }
  return out;
}

export function readNameFromBytes(bytes) {
  let s = '';
  for (let i = 0; i < VOICE_NAME_LEN; i++) {
    const c = bytes[i] & 0x7f;
    s += c >= 0x20 && c <= 0x7e ? String.fromCharCode(c) : ' ';
  }
  return s.trimEnd();
}

export function writeNameToBytes(bytes, name) {
  const norm = normalizeHardwareName(name);
  for (let i = 0; i < VOICE_NAME_LEN; i++) {
    bytes[i] = norm.charCodeAt(i) & 0x7f;
  }
}

export function normalizeBankHeaderName(name) {
  const raw = String(name ?? 'FB01BANK').slice(0, 8);
  let out = '';
  for (let i = 0; i < 8; i++) {
    const ch = i < raw.length ? raw.charCodeAt(i) : 0x20;
    out += ch >= 0x20 && ch <= 0x7e ? String.fromCharCode(ch) : ' ';
  }
  return out;
}

export function createBankHeader(name = 'USERBNK1') {
  const header = new Uint8Array(BANK_HEADER_LEN);
  const norm = normalizeBankHeaderName(name);
  for (let i = 0; i < 8; i++) header[i] = norm.charCodeAt(i) & 0x7f;
  return header;
}

// ==================== CANONICAL PARAMETER SCHEMA (84 PARAMETERS, 100% OF 64B VOICE) ====================

function byteWireKey(byteOffset) {
  return `vb:${byteOffset.toString(16).toUpperCase().padStart(2, '0')}`;
}

function buildOperatorParams(op) {
  const b = op.base;
  const pfx = op.id; // 'op4', 'op3', 'op2', 'op1'
  const label = `OP ${op.num}`;
  const heroContainer = `ctrl-${pfx}-hero`;
  const ddContainer = `ctrl-dd-${pfx}`;
  const headerSlot = `hdr-${pfx}-en`;

  return [
    {
      key: `${pfx}_en`,
      name: `${label} Enable`,
      shortName: `${label} On`,
      byte: 0x0b,
      shift: op.enableBit,
      mask: 0x01,
      min: 0,
      max: 1,
      control: 'header-toggle',
      onLabel: 'ON',
      offLabel: 'OFF',
      container: headerSlot,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(0x0b),
      transport: 'param-sysex',
      hint: `Enable/mute ${label} (${op.chipName}${op.hasFeedback ? ', Feedback' : ''}) — Byte 0BH bit ${op.enableBit}`,
    },
    {
      key: `${pfx}_tl`,
      name: `${label} Level (TL)`,
      shortName: 'Level (TL)',
      byte: b + 0,
      shift: 0,
      mask: 0x7f,
      min: 0,
      max: 127,
      invertSlider: true,
      control: 'slider',
      sliderRole: 'level',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 0),
      transport: 'param-sysex',
      hint: `${label} Output Level (hardware TL attenuation 0=loudest 0 dB, 127=silent -95 dB; slider inverted so right = louder)`,
    },
    {
      key: `${pfx}_mul`,
      name: `${label} Freq Multiple`,
      shortName: 'Multiple',
      byte: b + 3,
      shift: 0,
      mask: 0x0f,
      min: 0,
      max: 15,
      control: 'slider',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 3),
      transport: 'param-sysex',
      hint: `${label} harmonic frequency multiplier (0 = ×0.5 sub-octave, 1..15 = ×1..×15)`,
    },
    {
      key: `${pfx}_dt1`,
      name: `${label} Fine Detune (DT1)`,
      shortName: 'Detune 1',
      byte: b + 3,
      shift: 4,
      mask: 0x07,
      min: -3,
      max: 3,
      encoding: 'dt1',
      bipolar: true,
      control: 'slider',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 3),
      transport: 'param-sysex',
      hint: `${label} fine pitch detune (-3..+3; stored in YM2164 sign-and-magnitude format)`,
    },
    {
      key: `${pfx}_ar`,
      name: `${label} Attack Rate`,
      shortName: 'Attack (AR)',
      byte: b + 4,
      shift: 0,
      mask: 0x1f,
      min: 0,
      max: 31,
      control: 'slider',
      sliderRole: 'env-a',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 4),
      transport: 'param-sysex',
      hint: `${label} envelope Attack Rate (31 = instant attack, 0 = slowest/silent)`,
    },
    {
      key: `${pfx}_d1r`,
      name: `${label} Decay 1 Rate`,
      shortName: 'Decay 1',
      byte: b + 5,
      shift: 0,
      mask: 0x1f,
      min: 0,
      max: 31,
      control: 'slider',
      sliderRole: 'env-d',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 5),
      transport: 'param-sysex',
      hint: `${label} primary Decay Rate from peak down to Sustain Level (0 = hold at peak, 31 = fastest)`,
    },
    {
      key: `${pfx}_sl`,
      name: `${label} Sustain Level`,
      shortName: 'Sustain (SL)',
      byte: b + 7,
      shift: 4,
      mask: 0x0f,
      min: 0,
      max: 15,
      invertSlider: true,
      control: 'slider',
      sliderRole: 'env-s',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 7),
      transport: 'param-sysex',
      hint: `${label} Sustain Level (hardware attenuation 0 = 0 dB max, 15 = -93 dB; slider inverted so right = louder)`,
    },
    {
      key: `${pfx}_rr`,
      name: `${label} Release Rate`,
      shortName: 'Release (RR)',
      byte: b + 7,
      shift: 0,
      mask: 0x0f,
      min: 0,
      max: 15,
      control: 'slider',
      sliderRole: 'env-r',
      container: heroContainer,
      section: 'ops',
      group: pfx,
      wireKey: byteWireKey(b + 7),
      transport: 'param-sysex',
      hint: `${label} Release Rate after note-off (15 = fastest cutoff, 0 = longest release)`,
    },
    // ---- Deep Dive per-operator parameters (9 per operator) ----
    {
      key: `${pfx}_d2r`,
      name: `${label} Decay 2 Rate`,
      shortName: 'Decay 2 (D2R)',
      byte: b + 6,
      shift: 0,
      mask: 0x1f,
      min: 0,
      max: 31,
      control: 'slider',
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 6),
      transport: 'param-sysex',
      hint: `${label} secondary decay rate during sustained hold (0 = flat sustain, 1..31 = gradual fade while held)`,
    },
    {
      key: `${pfx}_dt2`,
      name: `${label} Coarse Detune (DT2)`,
      shortName: 'Detune 2',
      byte: b + 6,
      shift: 6,
      mask: 0x03,
      min: 0,
      max: 3,
      control: 'segmented',
      options: DT2_SHORT,
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 6),
      transport: 'param-sysex',
      hint: `${label} inharmonic frequency ratio offset (0¢ / +600¢ / +781¢ / +950¢ — great for bells & metallic tones)`,
    },
    {
      key: `${pfx}_caram`,
      name: `${label} Carrier / AM Enable`,
      shortName: 'Carrier / AM',
      byte: b + 5,
      shift: 7,
      mask: 0x01,
      min: 0,
      max: 1,
      control: 'toggle',
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 5),
      transport: 'param-sysex',
      hint: `${label} Byte +05H bit 7: 0 = Modulator (AM off), 1 = Carrier / AM Enable (LFO AMD & Instrument Volume active)`,
    },
    {
      key: `${pfx}_veltl`,
      name: `${label} Velocity → Level`,
      shortName: 'Vel → Level',
      byte: b + 1,
      shift: 4,
      mask: 0x07,
      min: 0,
      max: 7,
      control: 'slider',
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 1),
      transport: 'param-sysex',
      hint: `${label} key velocity sensitivity for Total Level (0 = off, 7 = maximum dynamics)`,
    },
    {
      key: `${pfx}_velar`,
      name: `${label} Velocity → Attack`,
      shortName: 'Vel → Attack',
      byte: b + 5,
      shift: 5,
      mask: 0x03,
      min: 0,
      max: 3,
      control: 'segmented',
      options: ['0', '1', '2', '3'],
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 5),
      transport: 'param-sysex',
      hint: `${label} key velocity sensitivity for Attack Rate (harder hits produce snappier attack)`,
    },
    {
      key: `${pfx}_krs`,
      name: `${label} Key Rate Scale (KRS)`,
      shortName: 'Key Rate Scale',
      byte: b + 4,
      shift: 6,
      mask: 0x03,
      min: 0,
      max: 3,
      control: 'segmented',
      options: ['0', '1', '2', '3'],
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 4),
      transport: 'param-sysex',
      hint: `${label} Keyboard Rate Scaling — higher notes play shorter/faster envelopes`,
    },
    {
      key: `${pfx}_klstype`,
      name: `${label} Key Level Scale Curve`,
      shortName: 'KLS Curve',
      byte: b + 1,
      byteHi: b + 3,
      encoding: 'klsType',
      min: 0,
      max: 3,
      control: 'segmented',
      options: KLS_TYPES,
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: `vb:${pfx}_kls`,
      transport: 'param-sysex',
      hint: `${label} Keyboard Level Scaling curve (split across Byte +01H bit 7 [bit 0] and Byte +03H bit 7 [bit 1])`,
    },
    {
      key: `${pfx}_klsdepth`,
      name: `${label} Key Level Scale Depth`,
      shortName: 'KLS Depth',
      byte: b + 2,
      shift: 4,
      mask: 0x0f,
      min: 0,
      max: 15,
      control: 'slider',
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 2),
      transport: 'param-sysex',
      hint: `${label} Keyboard Level Scaling depth across keyboard pitch (0 = off, 15 = max)`,
    },
    {
      key: `${pfx}_tladj`,
      name: `${label} TL Adjust`,
      shortName: 'TL Adjust',
      byte: b + 2,
      shift: 0,
      mask: 0x0f,
      min: 0,
      max: 15,
      control: 'slider',
      container: ddContainer,
      section: 'deep',
      group: pfx,
      wireKey: byteWireKey(b + 2),
      transport: 'param-sysex',
      hint: `${label} fine attenuation offset (0..15) added to Total Level`,
    },
  ];
}

export const PARAMETERS = [
  // ---- Global FM Algorithm & Voice (Hero) ----
  {
    key: 'alg',
    name: 'FM Algorithm',
    shortName: 'Algorithm',
    byte: 0x0c,
    shift: 0,
    mask: 0x07,
    min: 0,
    max: 7,
    control: 'slider',
    container: 'ctrl-alg',
    section: 'voice',
    group: 'alg',
    wireKey: byteWireKey(0x0c),
    transport: 'param-sysex',
    hint: '4-operator FM connection routing (Algorithms 1–8)',
  },
  {
    key: 'fb',
    name: 'OP 4 Feedback',
    shortName: 'Feedback (OP 4)',
    byte: 0x0c,
    shift: 3,
    mask: 0x07,
    min: 0,
    max: 7,
    control: 'slider',
    container: 'ctrl-alg',
    section: 'voice',
    group: 'alg',
    wireKey: byteWireKey(0x0c),
    transport: 'param-sysex',
    hint: 'Self-modulation feedback loop on Operator 4 (0 = pure sine, 7 = bright saw/noise)',
  },
  {
    key: 'transpose',
    name: 'Voice Transpose',
    shortName: 'Transpose',
    byte: 0x0f,
    shift: 0,
    mask: 0xff,
    min: -64,
    max: 63,
    encoding: 'signed8',
    bipolar: true,
    control: 'slider',
    container: 'ctrl-alg',
    section: 'voice',
    group: 'alg',
    wireKey: byteWireKey(0x0f),
    transport: 'param-sysex',
    hint: 'Voice pitch transpose in semitones (2\'s complement, 100 cents resolution)',
  },

  // ---- Voice Function Parameters (stored in voice $3A/$3B, recalled when Combine=ON) ----
  {
    key: 'monoMode',
    name: 'Play Mode (Poly / Mono)',
    shortName: 'Play Mode',
    byte: 0x3a,
    shift: 7,
    mask: 0x01,
    min: 0,
    max: 1,
    control: 'segmented',
    options: PLAY_MODES,
    container: 'ctrl-voice-fn',
    section: 'voice',
    group: 'fn',
    wireKey: byteWireKey(0x3a),
    transport: 'param-sysex',
    hint: 'Polyphonic or Monophonic legato/fingered-portamento mode (recalled when Combine = ON)',
  },
  {
    key: 'portaTime',
    name: 'Portamento Time',
    shortName: 'Portamento',
    byte: 0x3a,
    shift: 0,
    mask: 0x7f,
    min: 0,
    max: 127,
    control: 'slider',
    container: 'ctrl-voice-fn',
    section: 'voice',
    group: 'fn',
    wireKey: byteWireKey(0x3a),
    transport: 'param-sysex',
    hint: 'Pitch glide time (0 = off, 127 ≈ 6.5 s/octave; fingered in Mono mode)',
  },
  {
    key: 'bendRange',
    name: 'Pitch Bend Range',
    shortName: 'Bend Range',
    byte: 0x3b,
    shift: 0,
    mask: 0x0f,
    min: 0,
    max: 12,
    control: 'slider',
    container: 'ctrl-voice-fn',
    section: 'voice',
    group: 'fn',
    wireKey: byteWireKey(0x3b),
    transport: 'param-sysex',
    hint: 'Pitch bender range in semitones (0..12)',
  },
  {
    key: 'pmdCtrl',
    name: 'PMD Controller',
    shortName: 'PMD Controller',
    byte: 0x3b,
    shift: 4,
    mask: 0x07,
    min: 0,
    max: 4,
    control: 'segmented',
    options: PMD_CONTROLLERS_SHORT,
    container: 'ctrl-voice-fn',
    section: 'voice',
    group: 'fn',
    wireKey: byteWireKey(0x3b),
    transport: 'param-sysex',
    hint: 'MIDI controller routed to Pitch Modulation Depth (Off / Aftertouch / Mod Wheel / Breath / Foot)',
  },

  // ---- Global LFO & Modulation (Hero) ----
  {
    key: 'lfoWave',
    name: 'LFO Waveform',
    shortName: 'Waveform',
    byte: 0x0e,
    shift: 5,
    mask: 0x03,
    min: 0,
    max: 3,
    control: 'segmented',
    options: LFO_WAVEFORMS_SHORT,
    container: 'ctrl-lfo',
    section: 'lfo',
    group: 'main',
    wireKey: byteWireKey(0x0e),
    transport: 'param-sysex',
    hint: 'Shared YM2164 LFO waveform (Sawtooth, Square, Triangle, Noise S&H)',
  },
  {
    key: 'lfoSpeed',
    name: 'LFO Speed',
    shortName: 'LFO Speed',
    byte: 0x08,
    shift: 0,
    mask: 0xff,
    min: 0,
    max: 255,
    control: 'slider',
    container: 'ctrl-lfo',
    section: 'lfo',
    group: 'main',
    wireKey: byteWireKey(0x08),
    transport: 'param-sysex',
    hint: 'Global LFO frequency (0..255)',
  },
  {
    key: 'lfoLoad',
    name: 'Load LFO on Select',
    shortName: 'Load LFO',
    byte: 0x09,
    shift: 7,
    mask: 0x01,
    min: 0,
    max: 1,
    control: 'toggle',
    container: 'ctrl-lfo-sw',
    section: 'lfo',
    group: 'sw',
    wireKey: byteWireKey(0x09),
    transport: 'param-sysex',
    hint: 'When ON, selecting this voice loads its LFO Speed & Waveform into the FB-01 global LFO',
  },
  {
    key: 'lfoSync',
    name: 'LFO Key Sync',
    shortName: 'Key Sync',
    byte: 0x0a,
    shift: 7,
    mask: 0x01,
    min: 0,
    max: 1,
    control: 'toggle',
    container: 'ctrl-lfo-sw',
    section: 'lfo',
    group: 'sw',
    wireKey: byteWireKey(0x0a),
    transport: 'param-sysex',
    hint: 'Reset LFO phase at Note On',
  },
  {
    key: 'pmd',
    name: 'Pitch Mod Depth (PMD)',
    shortName: 'PM Depth',
    byte: 0x0a,
    shift: 0,
    mask: 0x7f,
    min: 0,
    max: 127,
    control: 'slider',
    container: 'ctrl-lfo-mod',
    section: 'lfo',
    group: 'mod',
    wireKey: byteWireKey(0x0a),
    transport: 'param-sysex',
    hint: 'LFO Pitch Modulation Depth (vibrato depth, scaled by PMS & PMD Controller)',
  },
  {
    key: 'pms',
    name: 'Pitch Mod Sensitivity (PMS)',
    shortName: 'PM Sens (PMS)',
    byte: 0x0d,
    shift: 4,
    mask: 0x07,
    min: 0,
    max: 7,
    control: 'slider',
    container: 'ctrl-lfo-mod',
    section: 'lfo',
    group: 'mod',
    wireKey: byteWireKey(0x0d),
    transport: 'param-sysex',
    hint: 'LFO Pitch Modulation Sensitivity (Off to ±80 cents)',
  },
  {
    key: 'amd',
    name: 'Amp Mod Depth (AMD)',
    shortName: 'AM Depth',
    byte: 0x09,
    shift: 0,
    mask: 0x7f,
    min: 0,
    max: 127,
    control: 'slider',
    container: 'ctrl-lfo-mod',
    section: 'lfo',
    group: 'mod',
    wireKey: byteWireKey(0x09),
    transport: 'param-sysex',
    hint: 'LFO Amplitude Modulation Depth (tremolo depth on AM-enabled operators)',
  },
  {
    key: 'ams',
    name: 'Amp Mod Sensitivity (AMS)',
    shortName: 'AM Sens (AMS)',
    byte: 0x0d,
    shift: 0,
    mask: 0x03,
    min: 0,
    max: 3,
    control: 'segmented',
    options: AMS_SHORT,
    container: 'ctrl-lfo-mod',
    section: 'lfo',
    group: 'mod',
    wireKey: byteWireKey(0x0d),
    transport: 'param-sysex',
    hint: 'LFO Amplitude Modulation Sensitivity (0 / 1.4 / 5.9 / 11.8 dB)',
  },

  // ---- Deep Dive Global Metadata ----
  {
    key: 'userCode',
    name: 'User Code',
    shortName: 'User Code',
    byte: 0x07,
    shift: 0,
    mask: 0xff,
    min: 0,
    max: 255,
    control: 'slider',
    container: 'ctrl-dd-meta',
    section: 'deep',
    group: 'meta',
    wireKey: byteWireKey(0x07),
    transport: 'param-sysex',
    hint: 'User-defined 8-bit voice tag byte ($07, 0..255)',
  },

  // ---- 4 Operators (OP 4, OP 3, OP 2, OP 1 — 17 params each = 68 params) ----
  ...OPERATOR_SPECS.flatMap(buildOperatorParams),
];

export const PARAM_BY_KEY = new Map(PARAMETERS.map((p) => [p.key, p]));

// ==================== GENERIC PARAMETER GET / SET / FORMAT ====================

function resolveParam(paramOrKey) {
  return typeof paramOrKey === 'string' ? PARAM_BY_KEY.get(paramOrKey) : paramOrKey;
}

export function getParamValue(patch, paramOrKey) {
  const p = resolveParam(paramOrKey);
  if (!p || !patch?.bytes) return 0;
  const bytes = patch.bytes;

  if (p.encoding === 'klsType') {
    const bit0 = (bytes[p.byte] >> 7) & 0x01;
    const bit1 = (bytes[p.byteHi] >> 7) & 0x01;
    return (bit1 << 1) | bit0;
  }
  if (p.encoding === 'signed8') {
    const raw = bytes[p.byte] & 0xff;
    const signed = raw >= 128 ? raw - 256 : raw;
    return Math.max(p.min, Math.min(p.max, signed));
  }
  if (p.encoding === 'dt1') {
    const raw = (bytes[p.byte] >> p.shift) & p.mask;
    return DT1_HW_TO_SIGNED[raw] ?? 0;
  }
  const raw = (bytes[p.byte] >> p.shift) & p.mask;
  return Math.max(p.min, Math.min(p.max, raw));
}

export function setParamValue(patch, paramOrKey, rawVal) {
  const p = resolveParam(paramOrKey);
  if (!p || !patch?.bytes) return null;
  const v = Math.max(p.min, Math.min(p.max, Math.round(Number(rawVal) || 0)));
  const bytes = patch.bytes;

  if (p.encoding === 'klsType') {
    const bit0 = v & 0x01;
    const bit1 = (v >> 1) & 0x01;
    bytes[p.byte] = (bytes[p.byte] & 0x7f) | (bit0 << 7);
    bytes[p.byteHi] = (bytes[p.byteHi] & 0x7f) | (bit1 << 7);
    return v;
  }
  if (p.encoding === 'signed8') {
    bytes[p.byte] = v & 0xff;
    return v;
  }
  if (p.encoding === 'dt1') {
    const hw = DT1_SIGNED_TO_HW[v + 3] ?? 0;
    const clearMask = ~(p.mask << p.shift) & 0xff;
    bytes[p.byte] = (bytes[p.byte] & clearMask) | ((hw & p.mask) << p.shift);
    return v;
  }
  const clearMask = ~(p.mask << p.shift) & 0xff;
  bytes[p.byte] = (bytes[p.byte] & clearMask) | ((v & p.mask) << p.shift);
  return v;
}

export function formatParamValue(param, val) {
  const p = resolveParam(param);
  if (!p) return String(val);

  if (p.key === 'alg') return ALGORITHMS[val]?.name || `Alg ${val + 1}`;
  if (p.key === 'transpose') {
    if (val === 0) return '0 st';
    return `${val > 0 ? '+' : ''}${val} st`;
  }
  if (p.key === 'bendRange') return val === 0 ? 'Off' : `±${val} st`;
  if (p.key === 'portaTime') return val === 0 ? 'Off' : String(val);
  if (p.key === 'pms') return PMS_LABELS[val] ?? String(val);
  if (p.key === 'ams') return AMS_LABELS[val] ?? String(val);
  if (p.key === 'lfoWave') return LFO_WAVEFORMS[val] ?? String(val);
  if (p.key === 'pmdCtrl') return PMD_CONTROLLERS[val] ?? String(val);
  if (p.key === 'userCode') return `${val} (${val.toString(16).toUpperCase().padStart(2, '0')}H)`;

  if (p.key.endsWith('_tl')) {
    const lvl = 127 - val;
    const db = val === 0 ? '0 dB' : `-${(val * 0.75).toFixed(1)} dB`;
    return `${lvl} (${db})`;
  }
  if (p.key.endsWith('_mul')) return val === 0 ? '×0.5' : `×${val}`;
  if (p.key.endsWith('_dt1')) return val > 0 ? `+${val}` : String(val);
  if (p.key.endsWith('_dt2')) return DT2_LABELS[val] ?? String(val);
  if (p.key.endsWith('_sl')) {
    const lvl = 15 - val;
    const db = val === 0 ? '0 dB' : val === 15 ? '-93 dB' : `-${val * 3} dB`;
    return `${lvl} (${db})`;
  }
  if (p.key.endsWith('_ar')) return val === 31 ? '31 (Fast)' : val === 0 ? '0 (Off)' : String(val);
  if (p.key.endsWith('_d1r')) return val === 0 ? '0 (Hold)' : String(val);
  if (p.key.endsWith('_d2r')) return val === 0 ? '0 (Hold)' : String(val);
  if (p.key.endsWith('_rr')) return val === 15 ? '15 (Fast)' : val === 0 ? '0 (Hold)' : String(val);
  if (p.key.endsWith('_klstype')) return KLS_TYPES[val] ?? String(val);
  if (p.options) return p.options[val] ?? String(val);
  if (p.control === 'toggle' || p.control === 'header-toggle') return val ? 'On' : 'Off';
  return String(val);
}

// ==================== INIT VOICE TEMPLATES (100% CLEAN 64-BYTE INIT) ====================

function applyOperatorDefaults(patch, opId, cfg = {}) {
  const s = (suffix, val) => setParamValue(patch, `${opId}_${suffix}`, val);
  s('en', cfg.en ?? 1);
  s('tl', cfg.tl ?? 127);       // silent by default unless enabled in template
  s('mul', cfg.mul ?? 1);
  s('dt1', cfg.dt1 ?? 0);
  s('dt2', cfg.dt2 ?? 0);
  s('ar', cfg.ar ?? 31);
  s('d1r', cfg.d1r ?? 0);
  s('d2r', cfg.d2r ?? 0);
  s('sl', cfg.sl ?? 0);         // 0 = max sustain (0 dB)
  s('rr', cfg.rr ?? 7);
  s('caram', cfg.caram ?? 0);
  s('veltl', cfg.veltl ?? 0);
  s('velar', cfg.velar ?? 0);
  s('krs', cfg.krs ?? 0);
  s('klstype', cfg.klstype ?? 0);
  s('klsdepth', cfg.klsdepth ?? 0);
  s('tladj', cfg.tladj ?? 0);
}

export function createInitPatch(template = 'saw') {
  const bytes = new Uint8Array(VOICE_DATA_LEN);
  const patch = { name: '/saw', bytes };

  // Global neutral defaults
  setParamValue(patch, 'userCode', 0);
  setParamValue(patch, 'lfoSpeed', 96);
  setParamValue(patch, 'lfoWave', 2);   // Triangle
  setParamValue(patch, 'lfoLoad', 1);
  setParamValue(patch, 'lfoSync', 0);
  setParamValue(patch, 'amd', 0);
  setParamValue(patch, 'pmd', 0);
  setParamValue(patch, 'ams', 0);
  setParamValue(patch, 'pms', 2);       // subtle ±6.7¢ ready for Mod Wheel
  setParamValue(patch, 'transpose', 0);
  setParamValue(patch, 'monoMode', 0);  // Poly
  setParamValue(patch, 'portaTime', 0);
  setParamValue(patch, 'bendRange', 2); // ±2 st
  setParamValue(patch, 'pmdCtrl', 2);   // Mod Wheel

  if (template === 'silent') {
    patch.name = '/silent';
    setParamValue(patch, 'alg', 4);
    setParamValue(patch, 'fb', 0);
    applyOperatorDefaults(patch, 'op4', { en: 0, tl: 127 });
    applyOperatorDefaults(patch, 'op3', { en: 0, tl: 127 });
    applyOperatorDefaults(patch, 'op2', { en: 0, tl: 127 });
    applyOperatorDefaults(patch, 'op1', { en: 0, tl: 127 });
  } else if (template === 'ep') {
    // Classic 4-op FM Electric Piano (Alg 5: (4→3) tine + (2→1) warm body)
    patch.name = '/fm ep';
    setParamValue(patch, 'alg', 4);     // Alg 5: (4→3) + (2→1)
    setParamValue(patch, 'fb', 3);
    setParamValue(patch, 'lfoSpeed', 88);
    setParamValue(patch, 'amd', 18);
    setParamValue(patch, 'ams', 1);

    // Pair A (Tine): OP 4 -> OP 3
    applyOperatorDefaults(patch, 'op4', {
      tl: 48, mul: 14, dt1: 1, ar: 31, d1r: 14, d2r: 6, sl: 10, rr: 7, veltl: 5, krs: 1,
    });
    applyOperatorDefaults(patch, 'op3', {
      tl: 16, mul: 1, dt1: 1, ar: 31, d1r: 9, d2r: 5, sl: 8, rr: 6, caram: 1, veltl: 3, krs: 1,
    });
    // Pair B (Warm Body): OP 2 -> OP 1
    applyOperatorDefaults(patch, 'op2', {
      tl: 34, mul: 1, dt1: -1, ar: 31, d1r: 10, d2r: 4, sl: 9, rr: 6, veltl: 4, krs: 1,
    });
    applyOperatorDefaults(patch, 'op1', {
      tl: 6, mul: 1, dt1: 0, ar: 31, d1r: 6, d2r: 4, sl: 6, rr: 6, caram: 1, veltl: 2, krs: 1,
    });
  } else if (template === 'brass') {
    // Classic FM Poly Brass (Alg 5: (4→3) bright bite + (2→1) detuned fat body)
    patch.name = '/brass';
    setParamValue(patch, 'alg', 4);     // Alg 5: (4→3) + (2→1)
    setParamValue(patch, 'fb', 6);
    setParamValue(patch, 'lfoSpeed', 102);
    setParamValue(patch, 'pms', 3);

    applyOperatorDefaults(patch, 'op4', {
      tl: 24, mul: 1, dt1: 2, ar: 17, d1r: 10, d2r: 0, sl: 4, rr: 7, veltl: 4,
    });
    applyOperatorDefaults(patch, 'op3', {
      tl: 10, mul: 1, dt1: 2, ar: 20, d1r: 5, d2r: 0, sl: 2, rr: 7, caram: 1, veltl: 2,
    });
    applyOperatorDefaults(patch, 'op2', {
      tl: 30, mul: 2, dt1: -2, ar: 16, d1r: 12, d2r: 0, sl: 6, rr: 7, veltl: 4,
    });
    applyOperatorDefaults(patch, 'op1', {
      tl: 8, mul: 1, dt1: -1, ar: 22, d1r: 4, d2r: 0, sl: 1, rr: 7, caram: 1, veltl: 2,
    });
  } else {
    // 'saw' — Clean bright FM Sawtooth init (Alg 5: OP 4 feedback mod -> OP 3 carrier; OP 2/1 ready)
    patch.name = '/saw';
    setParamValue(patch, 'alg', 4);     // Alg 5: (4→3) + (2→1)
    setParamValue(patch, 'fb', 6);      // rich saw-like feedback on OP 4

    applyOperatorDefaults(patch, 'op4', {
      tl: 22, mul: 1, dt1: 0, ar: 31, d1r: 0, d2r: 0, sl: 0, rr: 7, veltl: 2,
    });
    applyOperatorDefaults(patch, 'op3', {
      tl: 8, mul: 1, dt1: 0, ar: 31, d1r: 0, d2r: 0, sl: 0, rr: 7, caram: 1, veltl: 2,
    });
    applyOperatorDefaults(patch, 'op2', {
      tl: 127, mul: 1, dt1: 0, ar: 31, d1r: 0, d2r: 0, sl: 0, rr: 7,
    });
    applyOperatorDefaults(patch, 'op1', {
      tl: 127, mul: 1, dt1: 0, ar: 31, d1r: 0, d2r: 0, sl: 0, rr: 7, caram: 1,
    });
  }

  writeNameToBytes(patch.bytes, patch.name);
  return patch;
}

export function clonePatch(patch) {
  const bytes = new Uint8Array(VOICE_DATA_LEN);
  if (patch?.bytes && patch.bytes.length >= VOICE_DATA_LEN) {
    bytes.set(patch.bytes.subarray(0, VOICE_DATA_LEN));
  } else {
    bytes.set(createInitPatch('saw').bytes);
  }
  const name = typeof patch?.name === 'string' && patch.name.length > 0
    ? patch.name
    : readNameFromBytes(bytes);
  return { name, bytes };
}

// ==================== WIRE PACKET FRAMING, NIBBLES & CHECKSUM ====================

export function computeFb01Checksum(wireBytes) {
  let sum = 0;
  for (let i = 0; i < wireBytes.length; i++) {
    sum = (sum + (wireBytes[i] & 0x7f)) & 0x7f;
  }
  return (-sum) & 0x7f;
}

export function encodeNibblizedPacket(rawBytes) {
  const wireLen = rawBytes.length * 2;
  const out = new Uint8Array(2 + wireLen + 1);
  out[0] = (wireLen >> 7) & 0x7f;
  out[1] = wireLen & 0x7f;
  let sum = 0;
  for (let i = 0; i < rawBytes.length; i++) {
    const b = rawBytes[i] & 0xff;
    const lo = b & 0x0f;
    const hi = (b >> 4) & 0x0f;
    out[2 + i * 2] = lo;
    out[2 + i * 2 + 1] = hi;
    sum = (sum + lo + hi) & 0x7f;
  }
  out[2 + wireLen] = (-sum) & 0x7f;
  return out;
}

export function decodeNibblizedPacket(frame, offset) {
  if (offset + 3 > frame.length) return null;
  const hiLen = frame[offset] & 0x7f;
  const loLen = frame[offset + 1] & 0x7f;
  const wireLen = (hiLen << 7) | loLen;
  if (wireLen <= 0 || wireLen % 2 !== 0) return null;
  if (offset + 2 + wireLen + 1 > frame.length) return null;

  const rawLen = wireLen / 2;
  const raw = new Uint8Array(rawLen);
  let sum = 0;
  for (let i = 0; i < rawLen; i++) {
    const lo = frame[offset + 2 + i * 2] & 0x0f;
    const hi = frame[offset + 2 + i * 2 + 1] & 0x0f;
    raw[i] = (hi << 4) | lo;
    sum = (sum + (frame[offset + 2 + i * 2] & 0x7f) + (frame[offset + 2 + i * 2 + 1] & 0x7f)) & 0x7f;
  }
  const rxCksum = frame[offset + 2 + wireLen] & 0x7f;
  const expectedCksum = (-sum) & 0x7f;
  return {
    raw,
    checksumOk: rxCksum === expectedCksum,
    nextOffset: offset + 2 + wireLen + 1,
  };
}

// ==================== SYSEX ENCODERS (REQUESTS, PARAMS, SINGLE VOICE, BANK) ====================

export function sysChannelByte(channel = 1) {
  return Math.max(0, Math.min(15, (Number(channel) || 1) - 1));
}

export function instrumentIndex(inst = 0) {
  return Math.max(0, Math.min(NUM_INSTRUMENTS - 1, Number(inst) || 0));
}

/**
 * Table 1 — Instrument Configuration Parameter Change (System Ch + Instrument, 8 bytes)
 * F0 43 75 0s (18+i) <param 00..17> <data 00..7F> F7
 */
export function encodeInstrumentParamChange(paramNum, value, { channel = 1, instrument = 0 } = {}) {
  return new Uint8Array([
    0xf0,
    YAMAHA_MFR_ID,
    FB01_SUBSTATUS,
    sysChannelByte(channel),
    0x18 + instrumentIndex(instrument),
    paramNum & 0x3f,
    value & 0x7f,
    0xf7,
  ]);
}

/**
 * Table 2 — Single Voice Byte Parameter Change (System Ch + Instrument, 9 bytes)
 * F0 43 75 0s (18+i) (40+offset) <lo> <hi> F7
 */
export function encodeVoiceByteParamChange(voiceOffset, byteValue, { channel = 1, instrument = 0 } = {}) {
  const b = byteValue & 0xff;
  return new Uint8Array([
    0xf0,
    YAMAHA_MFR_ID,
    FB01_SUBSTATUS,
    sysChannelByte(channel),
    0x18 + instrumentIndex(instrument),
    0x40 + (voiceOffset & 0x3f),
    b & 0x0f,
    (b >> 4) & 0x0f,
    0xf7,
  ]);
}

/**
 * Table 3 — System Function Parameter Change (System Ch, 8 bytes)
 * F0 43 75 0s 10 <param 08..24> <data 00..7F> F7
 */
export function encodeSystemParamChange(paramNum, value, { channel = 1 } = {}) {
  return new Uint8Array([
    0xf0,
    YAMAHA_MFR_ID,
    FB01_SUBSTATUS,
    sysChannelByte(channel),
    0x10,
    paramNum & 0x7f,
    value & 0x7f,
    0xf7,
  ]);
}

/**
 * Canonical widget-agnostic parameter encoder.
 * Always reads raw byte(s) directly from `patch.bytes` so packed fields never drift.
 * Returns a single 9B Uint8Array (or 2-element Array for split-byte KLS Curve).
 */
export function encodeParamMessages(patch, paramOrKey, { channel = 1, instrument = 0 } = {}) {
  const p = resolveParam(paramOrKey);
  if (!p || !patch?.bytes) return null;

  if (p.encoding === 'klsType') {
    return [
      encodeVoiceByteParamChange(p.byte, patch.bytes[p.byte], { channel, instrument }),
      encodeVoiceByteParamChange(p.byteHi, patch.bytes[p.byteHi], { channel, instrument }),
    ];
  }
  return encodeVoiceByteParamChange(p.byte, patch.bytes[p.byte], { channel, instrument });
}

/**
 * Select Voice Bank (0..6) and Voice Number (0..47) on Instrument i via Table 1 ($04, $05).
 */
export function encodeSelectBankAndVoice(bank, voiceNum, { channel = 1, instrument = 0 } = {}) {
  const b = Math.max(0, Math.min(NUM_BANKS - 1, Number(bank) || 0));
  const v = Math.max(0, Math.min(VOICES_PER_BANK - 1, Number(voiceNum) || 0));
  return [
    encodeInstrumentParamChange(0x04, b, { channel, instrument }),
    encodeInstrumentParamChange(0x05, v, { channel, instrument }),
  ];
}

/**
 * Select Configuration Memory #1..#20 (0..19 on wire; #17 Single = 16 = 0x10).
 */
export function encodeSelectConfiguration(configIdx, { channel = 1 } = {}) {
  return encodeSystemParamChange(0x22, Math.max(0, Math.min(19, Number(configIdx) || 0)), { channel });
}

/**
 * Dump Request — Voice Bank x (0..6): F0 43 75 0s 20 00 0x F7 (8 bytes)
 */
export function encodeRequestVoiceBank(bank, { channel = 1 } = {}) {
  const b = Math.max(0, Math.min(NUM_BANKS - 1, Number(bank) || 0));
  return new Uint8Array([
    0xf0, YAMAHA_MFR_ID, FB01_SUBSTATUS, sysChannelByte(channel), 0x20, 0x00, b, 0xf7,
  ]);
}

/**
 * Dump Request — Instrument i Working Voice Data (Edit Buffer): F0 43 75 0s (28+i) 00 00 F7 (8 bytes)
 */
export function encodeRequestInstrumentVoice({ channel = 1, instrument = 0 } = {}) {
  return new Uint8Array([
    0xf0, YAMAHA_MFR_ID, FB01_SUBSTATUS, sysChannelByte(channel), 0x28 + instrumentIndex(instrument), 0x00, 0x00, 0xf7,
  ]);
}

/**
 * Encode Single Instrument Voice Data Dump (Edit Buffer, 139 bytes):
 * F0 43 75 0s (08+i) 00 00 [01 00 <128 nibbles> <cksum>] F7
 */
export function encodeSingleVoiceSysEx(patch, { channel = 1, instrument = 0 } = {}) {
  const raw = new Uint8Array(VOICE_DATA_LEN);
  raw.set(patch.bytes.subarray(0, VOICE_DATA_LEN));
  if (patch.name) writeNameToBytes(raw, patch.name);

  const pkt = encodeNibblizedPacket(raw); // 131 bytes
  const out = new Uint8Array(7 + pkt.length + 1); // 139 bytes
  out[0] = 0xf0;
  out[1] = YAMAHA_MFR_ID;
  out[2] = FB01_SUBSTATUS;
  out[3] = sysChannelByte(channel);
  out[4] = 0x08 + instrumentIndex(instrument);
  out[5] = 0x00;
  out[6] = 0x00;
  out.set(pkt, 7);
  out[out.length - 1] = 0xf7;
  return out;
}

/**
 * Encode Full 48-Voice Bank Bulk Dump (6,363 bytes):
 * F0 43 75 0s 00 00 0x [Header pkt 67B] [48 × Voice pkt 131B] F7
 */
export function encodeVoiceBankSysEx(bank, voices, { channel = 1, header = null, bankName = '' } = {}) {
  const b = Math.max(0, Math.min(NUM_BANKS - 1, Number(bank) || 0));
  const hdrRaw = new Uint8Array(BANK_HEADER_LEN);
  if (header && header.length >= BANK_HEADER_LEN) {
    hdrRaw.set(header.subarray(0, BANK_HEADER_LEN));
  } else {
    hdrRaw.set(createBankHeader(bankName || `USERBNK${b + 1}`));
  }
  const hdrPkt = encodeNibblizedPacket(hdrRaw); // 67 bytes

  const out = new Uint8Array(BANK_SYSEX_LEN);
  out[0] = 0xf0;
  out[1] = YAMAHA_MFR_ID;
  out[2] = FB01_SUBSTATUS;
  out[3] = sysChannelByte(channel);
  out[4] = 0x00;
  out[5] = 0x00;
  out[6] = b;

  let pos = 7;
  out.set(hdrPkt, pos);
  pos += hdrPkt.length;

  const fallbackInit = createInitPatch('saw').bytes;
  for (let i = 0; i < VOICES_PER_BANK; i++) {
    const src = voices?.[i];
    const raw = new Uint8Array(VOICE_DATA_LEN);
    if (src instanceof Uint8Array && src.length >= VOICE_DATA_LEN) {
      raw.set(src.subarray(0, VOICE_DATA_LEN));
    } else if (src?.bytes instanceof Uint8Array && src.bytes.length >= VOICE_DATA_LEN) {
      raw.set(src.bytes.subarray(0, VOICE_DATA_LEN));
      if (src.name) writeNameToBytes(raw, src.name);
    } else {
      raw.set(fallbackInit);
    }
    const vp = encodeNibblizedPacket(raw);
    out.set(vp, pos);
    pos += vp.length;
  }

  out[pos] = 0xf7;
  return out;
}

// ==================== SYSEX DECODERS (SINGLE VOICE, BANK, HANDSHAKE) ====================

/**
 * Decode 139-byte Instrument i Working Voice Dump:
 * F0 43 75 0s (08+i) 00 00 [01 00 <128 nibbles> <cksum>] F7
 */
export function decodeSingleVoiceSysEx(frame) {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.length !== SINGLE_VOICE_SYSEX_LEN) return null;
  if (bytes[0] !== 0xf0 || bytes[bytes.length - 1] !== 0xf7) return null;
  if (bytes[1] !== YAMAHA_MFR_ID || bytes[2] !== FB01_SUBSTATUS) return null;
  const instByte = bytes[4];
  if (instByte < 0x08 || instByte > 0x0f) return null;
  if (bytes[5] !== 0x00 || bytes[6] !== 0x00) return null;

  const pkt = decodeNibblizedPacket(bytes, 7);
  if (!pkt || pkt.raw.length !== VOICE_DATA_LEN) return null;

  const name = readNameFromBytes(pkt.raw);
  return {
    kind: 'voice',
    channel: (bytes[3] & 0x0f) + 1,
    instrument: instByte - 0x08,
    checksumOk: pkt.checksumOk,
    patch: { name, bytes: pkt.raw },
  };
}

/**
 * Decode 48-Voice Bank Dump:
 *   Standard (6,363B): F0 43 75 0s 00 00 0x [49 packets] F7
 *   Legacy Bank 0 (6,360B): F0 43 0s 0C [49 packets] F7
 * Returns { kind: 'bank', bank, channel, bankName, header, checksumOk, voices: [{ bank, patchNum, checksumOk, patch }, ...] }
 */
export function decodeVoiceBankSysEx(frame) {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.length < 10 || bytes[0] !== 0xf0 || bytes[bytes.length - 1] !== 0xf7) return null;
  if (bytes[1] !== YAMAHA_MFR_ID) return null;

  let channel;
  let bank;
  let pos;

  if (
    bytes.length === BANK_SYSEX_LEN &&
    bytes[2] === FB01_SUBSTATUS &&
    bytes[4] === 0x00 &&
    bytes[5] === 0x00 &&
    bytes[6] <= 0x06
  ) {
    channel = (bytes[3] & 0x0f) + 1;
    bank = bytes[6];
    pos = 7;
  } else if (
    bytes.length === BANK0_LEGACY_SYSEX_LEN &&
    (bytes[2] & 0xf0) === 0x00 &&
    bytes[3] === 0x0c
  ) {
    channel = (bytes[2] & 0x0f) + 1;
    bank = 0;
    pos = 4;
  } else {
    return null;
  }

  const hdrPkt = decodeNibblizedPacket(bytes, pos);
  if (!hdrPkt || hdrPkt.raw.length !== BANK_HEADER_LEN) return null;
  pos = hdrPkt.nextOffset;

  let bankName = '';
  for (let i = 0; i < 8; i++) {
    const c = hdrPkt.raw[i] & 0x7f;
    bankName += c >= 0x20 && c <= 0x7e ? String.fromCharCode(c) : ' ';
  }
  bankName = bankName.trimEnd();

  let allOk = hdrPkt.checksumOk;
  const voices = [];
  for (let i = 0; i < VOICES_PER_BANK; i++) {
    const vp = decodeNibblizedPacket(bytes, pos);
    if (!vp || vp.raw.length !== VOICE_DATA_LEN) return null;
    pos = vp.nextOffset;
    if (!vp.checksumOk) allOk = false;
    const name = readNameFromBytes(vp.raw);
    voices.push({
      bank,
      patchNum: i,
      checksumOk: vp.checksumOk,
      patch: { name, bytes: vp.raw },
    });
  }

  return {
    kind: 'bank',
    channel,
    bank,
    bankName,
    header: hdrPkt.raw,
    checksumOk: allOk,
    voices,
  };
}

/**
 * Decode 5-byte FB-01 Handshake Message: F0 43 (60+s) <02|03|04> F7
 */
export function decodeHandshakeSysEx(frame) {
  const bytes = frame instanceof Uint8Array ? frame : new Uint8Array(frame);
  if (bytes.length !== 5) return null;
  if (bytes[0] !== 0xf0 || bytes[1] !== YAMAHA_MFR_ID || bytes[4] !== 0xf7) return null;
  if ((bytes[2] & 0xf0) !== 0x60) return null;
  const code = bytes[3];
  const labels = {
    0x02: 'ACK',
    0x03: 'NAK',
    0x04: 'CANCEL',
  };
  if (!labels[code]) return null;
  return {
    kind: 'handshake',
    channel: (bytes[2] & 0x0f) + 1,
    code,
    status: labels[code],
  };
}
