/**
 * Kawai K4 / K4r — 16-Slot Working Patch Group Store & File I/O
 *
 * Manages 16-slot patch groups mapped to the 4 Internal Single banks
 * (Bank A: A-1–A-16, Bank B: B-1–B-16, Bank C: C-1–C-16, Bank D: D-1–D-16).
 */

import {
  BANK_LETTERS,
  NUM_BANKS,
  PATCHES_PER_BANK,
  formatSlotCode,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodePatchSysEx,
  decodePatchSysEx,
  decodeBlockSinglesSysEx,
} from './k4r-midi.js';
import {
  createBankStore,
  decodeMultiSysExStream,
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

export const GROUP_SIZE = PATCHES_PER_BANK; // 16

export const RAM_GROUPS = Array.from({ length: NUM_BANKS }, (_, bank) => {
  const startCode = formatSlotCode(bank, 0);
  const endCode = formatSlotCode(bank, GROUP_SIZE - 1);
  return {
    id: bank,
    bank,
    start: 0,
    label: `Bank ${BANK_LETTERS[bank]} (${startCode}–${endCode})`,
    shortLabel: `${startCode}-${endCode}`,
  };
});

const store = createBankStore({
  synthId: 'kawai-k4r',
  defaultExportName: 'K4r Group',
  idPrefix: 'k4r',
  workingBankKey: 'kawai-k4r-editor-working-bank-v1',
  scratchStateKey: 'kawai-k4r-editor-scratch-v1',
  handleDbName: 'kawai-k4r-editor-handles-v1',
  filenameFallback: 'k4r-group',
  defaultImportName: 'Imported K4r SysEx',
  openPickerDesc: 'K4r Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Kawai K4r Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid K4r patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  seedTemplates: ['saw', 'brass', 'pad'],
  defaultOrigin: { kind: 'init', bank: null, patchNum: null, label: 'Init Saw' },
  syxExportEmptyMode: 'populated-or-all',
  slotToHardwareAddress: (groupId, slotIdx) => {
    const g = RAM_GROUPS[Math.max(0, Math.min(RAM_GROUPS.length - 1, Number(groupId) || 0))];
    const patchNum = g.start + slotIdx;
    return { bank: g.bank, patchNum, code: formatSlotCode(g.bank, patchNum) };
  },
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodeSlotSysEx: (patch, addr, channel = 1) =>
    encodePatchSysEx(patch, addr.bank, addr.patchNum, { channel, toEditBuffer: false }),
  decodeSingleSysEx: decodePatchSysEx,
  decodeMultiSysEx: (bytes) =>
    decodeMultiSysExStream(bytes, (frame) => decodePatchSysEx(frame) || decodeBlockSinglesSysEx(frame)),
  formatImportedPatchName: (item, p) => p.name || `Patch ${formatSlotCode(item.bank, item.patchNum)}`,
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
