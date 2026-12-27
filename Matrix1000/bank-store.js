/**
 * Oberheim Matrix-1000 — 20-Slot Working Bank Store & File I/O
 *
 * Manages groups of 20 patches mapped to any of the 10 user-writable ranges
 * in Matrix-1000 Banks 0–1 (000–019 through 180–199).
 */

import {
  OPCODE_SINGLE_PATCH,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodePatchSysEx,
  decodePatchSysEx,
} from './matrix1000-midi.js';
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

export const GROUP_SIZE = 20;
export const RAM_GROUPS = [
  { id: 0, bank: 0, start: 0,  label: '000–019 (Bank 0)', shortLabel: '000–019' },
  { id: 1, bank: 0, start: 20, label: '020–039 (Bank 0)', shortLabel: '020–039' },
  { id: 2, bank: 0, start: 40, label: '040–059 (Bank 0)', shortLabel: '040–059' },
  { id: 3, bank: 0, start: 60, label: '060–079 (Bank 0)', shortLabel: '060–079' },
  { id: 4, bank: 0, start: 80, label: '080–099 (Bank 0)', shortLabel: '080–099' },
  { id: 5, bank: 1, start: 0,  label: '100–119 (Bank 1)', shortLabel: '100–119' },
  { id: 6, bank: 1, start: 20, label: '120–139 (Bank 1)', shortLabel: '120–139' },
  { id: 7, bank: 1, start: 40, label: '140–159 (Bank 1)', shortLabel: '140–159' },
  { id: 8, bank: 1, start: 60, label: '160–179 (Bank 1)', shortLabel: '160–179' },
  { id: 9, bank: 1, start: 80, label: '180–199 (Bank 1)', shortLabel: '180–199' },
];

const store = createBankStore({
  synthId: 'oberheim-matrix-1000',
  defaultExportName: 'Matrix-1000 Group',
  idPrefix: 'm1k',
  workingBankKey: 'oberheim-m1000-working-bank-v1',
  scratchStateKey: 'oberheim-m1000-scratch-v1',
  handleDbName: 'oberheim-m1000-fs-handles-v1',
  filenameFallback: 'matrix1000-group',
  defaultImportName: 'Imported Matrix SysEx',
  openPickerDesc: 'Matrix-1000 Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Oberheim Matrix-1000 Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid Matrix-1000 patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  seedTemplates: ['saw', 'brass', 'pad'],
  defaultOrigin: { kind: 'init', bank: null, patchNum: null, label: 'Init 1-Osc Saw' },
  syxExportEmptyMode: 'pad-init',
  slotToHardwareAddress: (groupId, slotIdx) => {
    const g = RAM_GROUPS[Math.max(0, Math.min(RAM_GROUPS.length - 1, Number(groupId) || 0))];
    const patchNum = g.start + slotIdx;
    return { bank: g.bank, patchNum, fullNum: g.bank * 100 + patchNum };
  },
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodeSlotSysEx: (patch, addr) =>
    encodePatchSysEx(patch, { opcode: OPCODE_SINGLE_PATCH, patchNum: addr.patchNum }),
  decodeSingleSysEx: decodePatchSysEx,
  formatImportedPatchName: (item, p) => p.name || `Patch ${String(item.patchNum).padStart(2, '0')}`,
});

export const {
  getGroupInfo,
  getGroupSlotCount,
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
