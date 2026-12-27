/**
 * Sequential Circuits MAX — 19-Slot User RAM Bank (80–98) Store & File I/O
 * Slot #99 is reserved as the live Scratchpad slot for instant atomic SysEx auditioning.
 */

import {
  createInitPatch,
  clonePatch,
  encodeSoundDumpSysEx,
  decodeSoundDumpSysEx,
} from './max-midi.js';
import {
  createBankStore,
  todayDateString,
  supportsFileSystemAccess,
  writeTextToHandle,
  triggerDownload,
  bytesToPackedHex,
  packedHexToBytes,
} from '../common/bank-store-factory.js';

export {
  todayDateString,
  supportsFileSystemAccess,
  writeTextToHandle,
  triggerDownload,
  bytesToPackedHex,
  packedHexToBytes,
};

export const RAM_SLOT_MIN = 80;
export const RAM_SLOT_MAX = 98;       // 19 user RAM slots (80–98)
export const RAM_SLOT_COUNT = 19;
export const SCRATCH_RAM_SLOT = 99;   // Reserved MAX RAM slot for live Scratchpad

const store = createBankStore({
  synthId: 'sci-max',
  defaultExportName: 'MAX Group',
  idPrefix: 'max',
  workingBankKey: 'sci-max-working-bank-v2',
  scratchStateKey: 'sci-max-scratch-v2',
  handleDbName: 'sci-max-fs-handles-v2',
  filenameFallback: 'max-80-98',
  defaultBankFilename: 'max-80-98.json',
  defaultImportName: 'Imported MAX SysEx',
  openPickerDesc: 'MAX Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Sequential Circuits MAX Patch Group JSON (.json)',
  jsonSlotsError:
    'Not a valid MAX patch group JSON file (expected array "slots"; legacy object-keyed MAX files are not supported)',
  bankVersion: 2,
  slotCount: RAM_SLOT_COUNT,
  seedTemplates: ['saw'],
  defaultOrigin: { kind: 'init', label: 'Init Saw', slot: null },
  syxExportEmptyMode: 'pad-init',
  slotToHardwareAddress: (slotIdx) => {
    const slot = RAM_SLOT_MIN + Math.max(0, Math.min(RAM_SLOT_COUNT - 1, Number(slotIdx) || 0));
    return { slot, code: `#${slot}` };
  },
  isValidRawPatch: (p) => Boolean(p?.bytes && typeof p.bytes === 'object'),
  createInitPatch,
  clonePatch,
  encodeSlotSysEx: (patch, addr) => encodeSoundDumpSysEx(addr.slot, patch),
  decodeSingleSysEx: decodeSoundDumpSysEx,
  mapImportedSysExPatches: (patches, _g, { slots, buildSlot, clonePatch: clone }) => {
    const ramPatches = patches.filter((p) => p.preset >= RAM_SLOT_MIN && p.preset <= RAM_SLOT_MAX);
    if (ramPatches.length > 0) {
      for (const p of ramPatches) {
        const idx = p.preset - RAM_SLOT_MIN;
        const cloned = clone(p.patch);
        const label = `SysEx #${p.preset}`;
        cloned.name = label;
        slots[idx] = buildSlot(cloned, label);
      }
      return;
    }
    patches.slice(0, RAM_SLOT_COUNT).forEach((p, idx) => {
      const cloned = clone(p.patch);
      const label = `Patch #${String(p.preset).padStart(2, '0')}`;
      cloned.name = label;
      slots[idx] = buildSlot(cloned, label);
    });
  },
});

export const {
  slotToHardwareAddress,
  createEmptySlot,
  createEmptyBank,
  normalizeBank,
  countPopulatedSlots,
  loadWorkingBank,
  saveWorkingBank,
  loadScratchState,
  saveScratchState,
  consumeStorageResetNotice,
  sanitizeFilename,
  saveRememberedFileHandle,
  loadRememberedFileHandle,
  pickOpenBankFile,
  pickSaveBankFile,
  serializeBankJson,
  parseBankJson,
  encodeBankSysEx,
  decodeMultiSysEx,
  bankFromSysExPatches,
} = store;
