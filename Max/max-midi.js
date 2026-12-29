/**
 * Sequential Circuits MAX — MIDI Parameter Definitions, CC Encoder & SysEx Codec
 * Reference: MAX MIDIGUIDE (Manual No. MG620B, Software Release PSIX0_0_0)
 */

export const SCI_MANUFACTURER_ID = 0x01;
export const MAX_DEVICE_ID = 0x08;
export const SIXTRAK_DEVICE_ID = 0x05;
export const SYSEX_DUMP_REQUEST = 0x00;
export const SYSEX_ENABLE_ALL = 0x7E;

export const MAX_PATCH_BYTES = 16;
export const MAX_PATCH_NIBBLES = 32;
export const MAX_SYSEX_LENGTH = 37; // F0 01 08 P <32 nibbles> F7

/**
 * All 35 voice parameters (#02–#36) from MAX MIDIGUIDE Table 1 (p.41) & Table 2 (p.42).
 *
 * Fields:
 *  - id: Parameter number (2..36), also used as MIDI CC number.
 *  - key: Stable internal identifier.
 *  - name: Display name.
 *  - shortName: Compact label for UI.
 *  - section: 'oscillator' | 'lfo' | 'filter' | 'amplifier'
 *  - group: Logical sub-group within the section.
 *  - type: 'slider' | 'toggle' | 'segmented'
 *  - min, max: Value range.
 *  - bits: Resolution in bits (CC data is left-justified: val << (7 - bits)).
 *  - options: Labels for toggle / segmented controls.
 *  - formatValue: Optional formatter for human-readable value readout.
 */
export const PARAMETERS = [
  // ======================== OSCILLATOR ========================
  {
    id: 2,
    key: 'oscCoarseFreq',
    name: 'Osc Coarse Frequency',
    shortName: 'Coarse Freq',
    section: 'oscillator',
    group: 'pitch',
    type: 'slider',
    min: 0,
    max: 48,
    bits: 6,
    hint: 'Semitones over 4 octaves (00, 12, 24=Mid C, 36, 48)',
    formatValue: (v) => {
      const oct = Math.floor(v / 12);
      const semi = v % 12;
      const notes = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
      return `${String(v).padStart(2, '0')} (${notes[semi]}${oct})`;
    },
  },
  {
    id: 3,
    key: 'oscFineFreq',
    name: 'Osc Fine Frequency',
    shortName: 'Fine Freq',
    section: 'oscillator',
    group: 'pitch',
    type: 'slider',
    min: 0,
    max: 31,
    bits: 5,
    hint: 'Detune up to just under 1 semitone (32 = 1 semitone)',
    formatValue: (v) => `${String(v).padStart(2, '0')} (+${Math.round((v / 32) * 100)}¢)`,
  },
  {
    id: 4,
    key: 'oscGlide',
    name: 'Osc Glide Rate',
    shortName: 'Glide',
    section: 'oscillator',
    group: 'pitch',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Portamento rate (0=off, 15≈10s over 4 octaves)',
  },
  {
    id: 12,
    key: 'oscSaw',
    name: 'Osc Sawtooth Wave',
    shortName: 'Sawtooth',
    section: 'oscillator',
    group: 'waves',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Enable full-level sawtooth waveform',
  },
  {
    id: 13,
    key: 'oscTri',
    name: 'Osc Triangle Wave',
    shortName: 'Triangle',
    section: 'oscillator',
    group: 'waves',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Enable full-level triangle waveform',
  },
  {
    id: 14,
    key: 'oscPulse',
    name: 'Osc Pulse Wave',
    shortName: 'Pulse',
    section: 'oscillator',
    group: 'waves',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Enable full-level pulse waveform',
  },
  {
    id: 15,
    key: 'oscPulseWidth',
    name: 'Osc Pulse Width',
    shortName: 'Pulse Width',
    section: 'oscillator',
    group: 'waves',
    type: 'slider',
    min: 0,
    max: 63,
    bits: 6,
    hint: 'Duty cycle 1%–99% (31 ≈ 50% square wave)',
    formatValue: (v) => {
      const pct = Math.max(1, Math.min(99, Math.round((v / 63) * 98 + 1)));
      return `${String(v).padStart(2, '0')} (${v === 31 ? '50% Sq' : pct + '%'})`;
    },
  },
  {
    id: 5,
    key: 'oscLfo',
    name: 'Osc Freq LFO Mod',
    shortName: 'Freq LFO',
    section: 'oscillator',
    group: 'mod',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Route LFO to oscillator pitch (vibrato / trill)',
  },
  {
    id: 16,
    key: 'oscPulseLfo',
    name: 'Osc Pulse Width LFO Mod',
    shortName: 'PW LFO',
    section: 'oscillator',
    group: 'mod',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Route LFO to oscillator pulse width (PWM)',
  },
  {
    id: 6,
    key: 'oscEnvAmt',
    name: 'Osc Envelope Amount',
    shortName: 'Env Amt',
    section: 'oscillator',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Depth of oscillator pitch envelope modulation',
  },
  {
    id: 7,
    key: 'oscEnvInv',
    name: 'Osc Envelope Invert',
    shortName: 'Env Polarity',
    section: 'oscillator',
    group: 'env',
    type: 'segmented',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Normal', 'Invert'],
    hint: 'Normal drives pitch sharp; Invert drives pitch flat',
  },
  {
    id: 8,
    key: 'oscEnvAttack',
    name: 'Osc Env Attack',
    shortName: 'Attack',
    section: 'oscillator',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Envelope attack time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 9,
    key: 'oscEnvDecay',
    name: 'Osc Env Decay',
    shortName: 'Decay',
    section: 'oscillator',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Envelope decay time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 10,
    key: 'oscEnvSustain',
    name: 'Osc Env Sustain',
    shortName: 'Sustain',
    section: 'oscillator',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Envelope sustain level',
  },
  {
    id: 11,
    key: 'oscEnvRelease',
    name: 'Osc Env Release',
    shortName: 'Release',
    section: 'oscillator',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Envelope release time',
  },

  // ======================== LFO ========================
  {
    id: 17,
    key: 'lfoFreq',
    name: 'LFO Frequency',
    shortName: 'Frequency',
    section: 'lfo',
    group: 'main',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'LFO rate (~0.25 Hz to 20 Hz)',
  },
  {
    id: 18,
    key: 'lfoAmount',
    name: 'LFO Prog Amount',
    shortName: 'Prog Amount',
    section: 'lfo',
    group: 'main',
    type: 'slider',
    min: 0,
    max: 31,
    bits: 5,
    hint: 'Initial LFO depth independent of Mod Wheel',
  },
  {
    id: 19,
    key: 'lfoShape',
    name: 'LFO Tri/Square Wave',
    shortName: 'Wave Shape',
    section: 'lfo',
    group: 'main',
    type: 'segmented',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Triangle', 'Square'],
    hint: '0=Triangle (vibrato), 1=Square (trill); verified same polarity for CC #19 and SysEx Z6',
  },

  // ======================== FILTER ========================
  {
    id: 20,
    key: 'mixer',
    name: 'Osc/Noise Mixer',
    shortName: 'Osc / Noise',
    section: 'filter',
    group: 'core',
    type: 'slider',
    min: 0,
    max: 31,
    bits: 5,
    hint: '00=Max Osc, 15=Even Mix, 31=Max Noise',
    formatValue: (v) => {
      if (v === 0) return '00 (Osc)';
      if (v === 15 || v === 16) return `${v} (50/50)`;
      if (v === 31) return '31 (Noise)';
      return String(v).padStart(2, '0');
    },
  },
  {
    id: 21,
    key: 'filtCutoff',
    name: 'Filter Cutoff Frequency',
    shortName: 'Cutoff',
    section: 'filter',
    group: 'core',
    type: 'slider',
    sliderRole: 'cutoff',
    min: 0,
    max: 127,
    bits: 7,
    hint: '24 dB/oct 4-pole low-pass cutoff (0–127)',
  },
  {
    id: 22,
    key: 'filtResonance',
    name: 'Filter Resonance',
    shortName: 'Resonance',
    section: 'filter',
    group: 'core',
    type: 'slider',
    sliderRole: 'resonance',
    min: 0,
    max: 63,
    bits: 6,
    hint: 'Filter Q / emphasis (~43 = self-oscillation)',
    formatValue: (v) => (v >= 43 ? `${String(v).padStart(2, '0')} (Osc)` : String(v).padStart(2, '0')),
  },
  {
    id: 31,
    key: 'filtOscTriMod',
    name: 'Filter Osc Tri Mod Amt',
    shortName: 'Osc Tri FM',
    section: 'filter',
    group: 'core',
    type: 'slider',
    min: 0,
    max: 63,
    bits: 6,
    hint: 'Audio-rate filter FM from oscillator triangle (ring/bell effects)',
  },
  {
    id: 29,
    key: 'filtLfo',
    name: 'Filter LFO Mod',
    shortName: 'Filter LFO',
    section: 'filter',
    group: 'mod',
    type: 'toggle',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Off', 'On'],
    hint: 'Route LFO to filter cutoff frequency',
  },
  {
    id: 30,
    key: 'filtKeyboard',
    name: 'Filter Keyboard Amount',
    shortName: 'Key Track',
    section: 'filter',
    group: 'mod',
    type: 'segmented',
    min: 0,
    max: 2,
    bits: 2,
    options: ['Off', 'Half', 'Full'],
    hint: 'Keyboard tracking applied to filter cutoff',
  },
  {
    id: 23,
    key: 'filtEnvAmt',
    name: 'Filter Envelope Amount',
    shortName: 'Env Amt',
    section: 'filter',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Depth of filter cutoff envelope modulation',
  },
  {
    id: 24,
    key: 'filtEnvInv',
    name: 'Filter Envelope Invert',
    shortName: 'Env Polarity',
    section: 'filter',
    group: 'env',
    type: 'segmented',
    min: 0,
    max: 1,
    bits: 1,
    options: ['Normal', 'Invert'],
    hint: 'Normal drives cutoff up; Invert reverses contour',
  },
  {
    id: 25,
    key: 'filtEnvAttack',
    name: 'Filter Env Attack',
    shortName: 'Attack',
    section: 'filter',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Filter envelope attack time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 26,
    key: 'filtEnvDecay',
    name: 'Filter Env Decay',
    shortName: 'Decay',
    section: 'filter',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Filter envelope decay time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 27,
    key: 'filtEnvSustain',
    name: 'Filter Env Sustain',
    shortName: 'Sustain',
    section: 'filter',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Filter envelope sustain level',
  },
  {
    id: 28,
    key: 'filtEnvRelease',
    name: 'Filter Env Release',
    shortName: 'Release',
    section: 'filter',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Filter envelope release time',
  },

  // ======================== AMPLIFIER ========================
  {
    id: 32,
    key: 'ampAttack',
    name: 'Amp Env Attack',
    shortName: 'Attack',
    section: 'amplifier',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'VCA envelope attack time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 33,
    key: 'ampDecay',
    name: 'Amp Env Decay',
    shortName: 'Decay',
    section: 'amplifier',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'VCA envelope decay time (8 ≈ 1s, 15 ≈ 11s)',
  },
  {
    id: 34,
    key: 'ampSustain',
    name: 'Amp Env Sustain',
    shortName: 'Sustain',
    section: 'amplifier',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'VCA envelope sustain level',
  },
  {
    id: 35,
    key: 'ampRelease',
    name: 'Amp Env Release',
    shortName: 'Release',
    section: 'amplifier',
    group: 'env',
    type: 'slider',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'VCA envelope release time',
  },
  {
    id: 36,
    key: 'voiceVolume',
    name: 'Voice Volume',
    shortName: 'Voice Volume',
    section: 'amplifier',
    group: 'output',
    type: 'slider',
    sliderRole: 'level',
    min: 0,
    max: 15,
    bits: 4,
    hint: 'Programmable voice level (15 = max SNR)',
  },
];

export const PARAM_BY_ID = new Map(PARAMETERS.map((p) => [p.id, p]));
export const PARAM_BY_KEY = new Map(PARAMETERS.map((p) => [p.key, p]));

/**
 * Table 1 (Manual p.41) bit layout for all 35 parameters:
 *  - 25 continuous pot fields (A..Y, bits 0..113)
 *  - 10 switch fields (Z0..Z4 in Byte 14 bits 2..6; Z6..ZB in Byte 15 bits 0..5)
 * Unmapped bits (Byte 14 bit 7 = Six-Trak Z5 Unison; Byte 15 bits 6..7) are
 * preserved losslessly inside the 16-byte raw patch buffer.
 */
const POT_BIT_MAP = [
  { paramId: 2,  offset: 0,   bits: 6 }, // A: OSC FREQ/6        (Byte 0: b0..b5)
  { paramId: 3,  offset: 6,   bits: 5 }, // B: FINE/5            (Byte 0: b6..b7, Byte 1: b0..b2)
  { paramId: 4,  offset: 11,  bits: 4 }, // C: GLIDE/4           (Byte 1: b3..b6)
  { paramId: 6,  offset: 15,  bits: 4 }, // D: OSC ENV AMOUNT/4  (Byte 1: b7, Byte 2: b0..b2)
  { paramId: 8,  offset: 19,  bits: 4 }, // E: OSC ENV ATTACK/4  (Byte 2: b3..b6)
  { paramId: 9,  offset: 23,  bits: 4 }, // F: OSC ENV DECAY/4   (Byte 2: b7, Byte 3: b0..b2)
  { paramId: 10, offset: 27,  bits: 4 }, // G: OSC ENV SUSTAIN/4 (Byte 3: b3..b6)
  { paramId: 11, offset: 31,  bits: 4 }, // H: OSC ENV RELEASE/4 (Byte 3: b7, Byte 4: b0..b2)
  { paramId: 15, offset: 35,  bits: 6 }, // I: PULSE WIDTH/6     (Byte 4: b3..b7, Byte 5: b0)
  { paramId: 17, offset: 41,  bits: 4 }, // J: LFO FREQ/4        (Byte 5: b1..b4)
  { paramId: 18, offset: 45,  bits: 5 }, // K: LFO AMOUNT/5      (Byte 5: b5..b7, Byte 6: b0..b1)
  { paramId: 20, offset: 50,  bits: 5 }, // L: MIXER/5           (Byte 6: b2..b6)
  { paramId: 21, offset: 55,  bits: 7 }, // M: FILTER CUTOFF/7   (Byte 6: b7, Byte 7: b0..b5)
  { paramId: 22, offset: 62,  bits: 6 }, // N: RESONANCE/6       (Byte 7: b6..b7, Byte 8: b0..b3)
  { paramId: 23, offset: 68,  bits: 4 }, // O: FIL ENV AMT/4     (Byte 8: b4..b7)
  { paramId: 25, offset: 72,  bits: 4 }, // P: FIL ENV ATTACK/4  (Byte 9: b0..b3)
  { paramId: 26, offset: 76,  bits: 4 }, // Q: FIL ENV DECAY/4   (Byte 9: b4..b7)
  { paramId: 27, offset: 80,  bits: 4 }, // R: FIL ENV SUSTAIN/4 (Byte A: b0..b3)
  { paramId: 28, offset: 84,  bits: 4 }, // S: FIL ENV RELEASE/4 (Byte A: b4..b7)
  { paramId: 31, offset: 88,  bits: 6 }, // T: OSC TRI AMOUNT/6  (Byte B: b0..b5)
  { paramId: 36, offset: 94,  bits: 4 }, // U: VOICE VOLUME/4    (Byte B: b6..b7, Byte C: b0..b1)
  { paramId: 32, offset: 98,  bits: 4 }, // V: AMP ENV ATTACK/4  (Byte C: b2..b5)
  { paramId: 33, offset: 102, bits: 4 }, // W: AMP ENV DECAY/4   (Byte C: b6..b7, Byte D: b0..b1)
  { paramId: 34, offset: 106, bits: 4 }, // X: AMP ENV SUSTAIN/4 (Byte D: b2..b5)
  { paramId: 35, offset: 110, bits: 4 }, // Y: AMP ENV RELEASE/4 (Byte D: b6..b7, Byte E: b0..b1)
];

const SWITCH_BIT_MAP = [
  { paramId: 12, offset: 114, bits: 1 },                  // Z0: OSC SAW        (Byte 14: b2)
  { paramId: 14, offset: 115, bits: 1 },                  // Z1: OSC PULSE      (Byte 14: b3 — verified HW order vs CC #13/#14)
  { paramId: 13, offset: 116, bits: 1 },                  // Z2: OSC TRI        (Byte 14: b4 — verified HW order vs CC #13/#14)
  { paramId: 7,  offset: 117, bits: 1 },                  // Z3: OSC ENV INVERT (Byte 14: b5)
  { paramId: 24, offset: 118, bits: 1 },                  // Z4: FIL ENV INVERT (Byte 14: b6)
  // bit 119 (Byte 14: b7) = Z5 Unison on Six-Trak (preserved losslessly in patch.bytes)
  { paramId: 19, offset: 120, bits: 1 },                  // Z6: LFO SHAPE (verified HW: 0=Tri, 1=Square — same as CC #19)
  { paramId: 5,  offset: 121, bits: 1 },                  // Z7: LFO OSC        (Byte 15: b1)
  { paramId: 16, offset: 122, bits: 1 },                  // Z8: LFO PULSE      (Byte 15: b2)
  { paramId: 29, offset: 123, bits: 1 },                  // Z9: LFO FILTER     (Byte 15: b3)
  { paramId: 30, packing: 'filt-kbd' },                   // ZA/ZB: FIL HALF (b4) / FIL FULL (b5)
];

const BIT_MAP_BY_ID = new Map([...POT_BIT_MAP, ...SWITCH_BIT_MAP].map((e) => [e.paramId, e]));

// Attach canonical wireKey, transport, and raw-byte bit metadata to every parameter.
for (const p of PARAMETERS) {
  p.wireKey = `cc:${p.id}`;
  p.transport = 'cc';
  const bm = BIT_MAP_BY_ID.get(p.id);
  if (bm) {
    if (bm.packing) {
      p.packing = bm.packing;
    } else {
      p.bitOffset = bm.offset;
      p.bitWidth = bm.bits;
      if (bm.invBool) p.invBool = true;
    }
  }
}

/**
 * Clamp a value to a parameter's valid integer range.
 */
export function clampParam(paramId, value) {
  const p = PARAM_BY_ID.get(paramId);
  if (!p) throw new Error(`Unknown parameter id: ${paramId}`);
  const n = Math.round(Number(value));
  if (Number.isNaN(n)) return p.min;
  return Math.max(p.min, Math.min(p.max, n));
}

/**
 * Helper to write `width` bits of `val` into a 16-byte Uint8Array starting at `bitOffset`
 * (LSB-first across bytes: bitOffset 0 = byte 0 bit 0, bitOffset 8 = byte 1 bit 0).
 */
function writeBits(bytes, bitOffset, width, val) {
  for (let i = 0; i < width; i++) {
    const bit = (val >> i) & 1;
    const pos = bitOffset + i;
    const byteIdx = pos >> 3;
    const bitIdx = pos & 7;
    if (bit) {
      bytes[byteIdx] |= 1 << bitIdx;
    } else {
      bytes[byteIdx] &= ~(1 << bitIdx);
    }
  }
}

/**
 * Helper to read `width` bits from a 16-byte Uint8Array starting at `bitOffset`.
 */
function readBits(bytes, bitOffset, width) {
  let val = 0;
  for (let i = 0; i < width; i++) {
    const pos = bitOffset + i;
    const byteIdx = pos >> 3;
    const bitIdx = pos & 7;
    const bit = (bytes[byteIdx] >> bitIdx) & 1;
    val |= bit << i;
  }
  return val;
}

/**
 * Read a canonical parameter value directly from a lossless `{ name, bytes }` patch.
 */
export function getParamValue(patch, param) {
  const p = typeof param === 'number' ? PARAM_BY_ID.get(param) : param;
  if (!p || !patch?.bytes) return 0;
  if (p.packing === 'filt-kbd') {
    const za = readBits(patch.bytes, 124, 1);
    const zb = readBits(patch.bytes, 125, 1);
    return zb ? 2 : za ? 1 : 0;
  }
  const raw = readBits(patch.bytes, p.bitOffset, p.bitWidth);
  if (p.invBool) return raw ? 0 : 1;
  return clampParam(p.id, raw);
}

/**
 * Write a canonical parameter value in place into a lossless `{ name, bytes }` patch.
 * Unmapped bits (e.g., Six-Trak Z5 Unison in Byte 14 bit 7) are never modified.
 */
export function setParamValue(patch, param, rawVal) {
  const p = typeof param === 'number' ? PARAM_BY_ID.get(param) : param;
  if (!p || !patch?.bytes) return { value: 0, changed: false };
  const value = clampParam(p.id, rawVal);
  const prev = getParamValue(patch, p);
  if (p.packing === 'filt-kbd') {
    writeBits(patch.bytes, 124, 1, value === 1 ? 1 : 0);
    writeBits(patch.bytes, 125, 1, value === 2 ? 1 : 0);
  } else {
    const wireVal = p.invBool ? (value ? 0 : 1) : value;
    writeBits(patch.bytes, p.bitOffset, p.bitWidth, wireVal);
  }
  return { value, changed: prev !== value };
}

/**
 * Format a parameter value for UI/headless readouts.
 */
export function formatParamValue(param, val) {
  const p = typeof param === 'number' ? PARAM_BY_ID.get(param) : param;
  if (!p) return String(val ?? '');
  if (p.formatValue) return p.formatValue(val);
  if (p.options) return p.options[val] ?? String(val);
  return String(val).padStart(2, '0');
}

/**
 * Create a lossless `{ name, bytes: Uint8Array(16) }` Init patch.
 * Defaults to Basic Sound #1 (Manual p.35: Erase / SOUND SELECT 37).
 */
export function createInitPatch(variant = 'saw') {
  const bytes = new Uint8Array(MAX_PATCH_BYTES);
  const name = variant === 'silent' ? '/silent' : variant === 'pulse' ? '/pulse' : '/saw';
  const patch = { name, bytes };

  // Initialize all 35 parameters cleanly (sets #19 LFO SHAPE = 0 -> Z6 = 0 Triangle)
  for (const p of PARAMETERS) {
    setParamValue(patch, p, 0);
  }
  if (variant === 'silent') {
    return patch;
  }
  // Per Manual p.35 "THE BASIC SOUND": #12 SAWTOOTH = 1 (or #14 PULSE = 1 & #15 PW = 31),
  // #21 CUTOFF = 127, #30 FILTER KEYBOARD = 2 (full), #34 AMP SUSTAIN = 15, #36 VOICE VOLUME = 15
  setParamValue(patch, 2, variant === 'raw-saw' ? 0 : 24);
  if (variant === 'pulse') {
    setParamValue(patch, 14, 1);
    setParamValue(patch, 15, 31);
  } else {
    setParamValue(patch, 12, 1);
  }
  setParamValue(patch, 21, 127);
  setParamValue(patch, 30, 2);
  setParamValue(patch, 34, 15);
  setParamValue(patch, 36, 15);
  return patch;
}

/**
 * Alias for createInitPatch (returns `{ name, bytes }`).
 */
export function createBasicSound(variant = 'saw') {
  return createInitPatch(variant);
}

/**
 * Losslessly clone a `{ name, bytes }` patch (handles Uint8Array, Array, and JSON-parsed objects).
 */
export function clonePatch(src) {
  const bytes = new Uint8Array(MAX_PATCH_BYTES);
  if (src?.bytes) {
    for (let i = 0; i < MAX_PATCH_BYTES; i++) {
      bytes[i] = (src.bytes[i] ?? 0) & 0xff;
    }
  } else {
    bytes.set(createInitPatch('saw').bytes);
  }
  const name = typeof src?.name === 'string' ? src.name.slice(0, 40) : '';
  return { name, bytes };
}

/**
 * Encode a single MIDI CC Parameter Change message (Manual p.37 & Table 2 p.42).
 * All parameters #02–#36 are left-justified in the 7-bit data byte: val << (7 - bits).
 *
 * @param {number} channel MIDI channel 1..16
 * @param {number} paramId Parameter # 2..36
 * @param {number} value Parameter value within [min, max]
 * @returns {Uint8Array} 3-byte MIDI CC message [0xB0|(ch-1), paramId, ccVal]
 */
export function encodeParamCC(channel, paramId, value) {
  const p = PARAM_BY_ID.get(paramId);
  if (!p) throw new Error(`Unknown parameter id: ${paramId}`);
  const ch = Math.max(1, Math.min(16, Math.round(channel))) - 1;
  const clamped = clampParam(paramId, value);
  const shift = 7 - p.bits;
  const ccVal = (clamped << shift) & 0x7F;
  return new Uint8Array([0xB0 | ch, paramId & 0x7F, ccVal]);
}

/**
 * Canonical patch-explicit parameter encoder for live CC edits and Option-click Resend Params.
 */
export function encodeParamMessages(patch, param, { channel = 1 } = {}) {
  const p = typeof param === 'number' ? PARAM_BY_ID.get(param) : param;
  if (!p) return null;
  return encodeParamCC(channel, p.id, getParamValue(patch, p));
}

/**
 * Decode an incoming MIDI CC Parameter Change value back to parameter integer range.
 */
export function decodeParamCC(paramId, ccVal) {
  const p = PARAM_BY_ID.get(paramId);
  if (!p) return null;
  const shift = 7 - p.bits;
  const raw = (ccVal & 0x7F) >> shift;
  return clampParam(paramId, raw);
}

/**
 * Pack a `{ name, bytes }` patch or param-id map into 16 raw sound bytes per Table 1 (p.41).
 */
export function packPatchBytes(patch) {
  if (patch?.bytes) {
    const out = new Uint8Array(MAX_PATCH_BYTES);
    for (let i = 0; i < MAX_PATCH_BYTES; i++) {
      out[i] = (patch.bytes[i] ?? 0) & 0xff;
    }
    return out;
  }
  const tmp = { name: '', bytes: new Uint8Array(MAX_PATCH_BYTES) };
  for (const p of PARAMETERS) {
    setParamValue(tmp, p, patch?.[p.id] ?? 0);
  }
  return tmp.bytes;
}

/**
 * Unpack 16 raw sound bytes per Table 1 (p.41) into a param-id map (2..36).
 */
export function unpackPatchBytes(bytes) {
  if (!bytes || bytes.length !== MAX_PATCH_BYTES) {
    throw new Error(`Expected ${MAX_PATCH_BYTES} patch bytes, got ${bytes?.length}`);
  }
  const tmp = { name: '', bytes };
  const map = {};
  for (const p of PARAMETERS) {
    map[p.id] = getParamValue(tmp, p);
  }
  return map;
}

/**
 * Build a MAX Sound Dump SysEx message (Manual p.36 & p.39).
 * Format: F0 01 08 P <32 nibbles (LS nibble first)> F7
 * Note: MAX only accepts writes to RAM slots P = 80..99.
 *
 * @param {number} presetNumber Sound number (80..99 for MAX receive; 0..99 allowed for file export)
 * @param {{ name?: string, bytes: Uint8Array } | Object<number, number>} patch
 * @returns {Uint8Array} 37-byte SysEx message
 */
export function encodeSoundDumpSysEx(presetNumber, patch) {
  const p = Math.max(0, Math.min(99, Math.round(presetNumber)));
  const packed = packPatchBytes(patch);
  const sysex = new Uint8Array(MAX_SYSEX_LENGTH);
  sysex[0] = 0xF0;
  sysex[1] = SCI_MANUFACTURER_ID;
  sysex[2] = MAX_DEVICE_ID;
  sysex[3] = p & 0x7F;
  for (let i = 0; i < MAX_PATCH_BYTES; i++) {
    const b = packed[i];
    sysex[4 + i * 2] = b & 0x0F;        // LS nibble first, right-justified
    sysex[4 + i * 2 + 1] = (b >> 4) & 0x0F; // MS nibble second, right-justified
  }
  sysex[36] = 0xF7;
  return sysex;
}

/**
 * Parse a received MAX (0x08) or Six-Trak (0x05) Sound Dump SysEx message.
 * Returns null if the message is not a valid 37-byte single-sound dump.
 *
 * @param {Uint8Array|number[]} data
 * @returns {{ deviceId: number, preset: number, patch: { name: string, bytes: Uint8Array }, rawBytes: Uint8Array } | null}
 */
export function decodeSoundDumpSysEx(data) {
  if (!data || data.length !== MAX_SYSEX_LENGTH) return null;
  if (data[0] !== 0xF0 || data[data.length - 1] !== 0xF7) return null;
  if (data[1] !== SCI_MANUFACTURER_ID) return null;
  if (data[2] !== MAX_DEVICE_ID && data[2] !== SIXTRAK_DEVICE_ID) return null;
  const preset = data[3] & 0x7F;
  if (preset > 99) return null; // P=127 is Song 1 & Song 2 dump

  const rawBytes = new Uint8Array(MAX_PATCH_BYTES);
  for (let i = 0; i < MAX_PATCH_BYTES; i++) {
    const lsn = data[4 + i * 2] & 0x0F;
    const msn = data[4 + i * 2 + 1] & 0x0F;
    rawBytes[i] = lsn | (msn << 4);
  }
  return {
    deviceId: data[2],
    preset,
    patch: { name: '', bytes: rawBytes },
    rawBytes,
  };
}

/**
 * Sound Dump Request SysEx (Manual p.39): F0 01 00 P F7 (P = 0..99).
 */
export function encodeSoundDumpRequest(presetNumber) {
  const p = Math.max(0, Math.min(99, Math.round(presetNumber)));
  return new Uint8Array([0xF0, SCI_MANUFACTURER_ID, SYSEX_DUMP_REQUEST, p & 0x7F, 0xF7]);
}

/**
 * Enable All MIDI Send/Receives SysEx (Manual p.40): F0 01 7E F7.
 * Forces wheels, sound changes, and parameter changes to be enabled on MAX.
 */
export function encodeEnableAllMIDI() {
  return new Uint8Array([0xF0, SCI_MANUFACTURER_ID, SYSEX_ENABLE_ALL, 0xF7]);
}

/**
 * Program (Sound) Change message (Manual p.37): Cn P (P = 0..99).
 */
export function encodeProgramChange(channel, presetNumber) {
  const ch = Math.max(1, Math.min(16, Math.round(channel))) - 1;
  const p = Math.max(0, Math.min(99, Math.round(presetNumber)));
  return new Uint8Array([0xC0 | ch, p & 0x7F]);
}

/**
 * Format a byte array as uppercase hex string, e.g. "F0 01 08 50 ... F7".
 */
export function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
}
