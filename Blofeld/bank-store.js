/**
 * Waldorf Blofeld — 16-Slot Working Patch Group Store & File I/O
 *
 * Manages 16-slot patch groups mapped to any of 64 hardware ranges
 * across Blofeld Banks A–H (8 groups per 128-patch bank: A001–A016 .. H113–H128).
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
} from './blofeld-midi.js';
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

export const GROUP_SIZE = 16;
const GROUPS_PER_BANK = PATCHES_PER_BANK / GROUP_SIZE; // 8

export const RAM_GROUPS = [];
for (let bank = 0; bank < NUM_BANKS; bank++) {
  for (let g = 0; g < GROUPS_PER_BANK; g++) {
    const start = g * GROUP_SIZE;
    const id = bank * GROUPS_PER_BANK + g;
    const startCode = formatSlotCode(bank, start);
    const endCode = formatSlotCode(bank, start + GROUP_SIZE - 1);
    RAM_GROUPS.push({
      id,
      bank,
      start,
      label: `Bank ${BANK_LETTERS[bank]} (${startCode}–${endCode})`,
      shortLabel: `${startCode}–${endCode}`,
    });
  }
}

const store = createBankStore({
  synthId: 'waldorf-blofeld',
  defaultExportName: 'Blofeld Group',
  idPrefix: 'blo',
  workingBankKey: 'waldorf-blofeld-editor-working-bank-v1',
  scratchStateKey: 'waldorf-blofeld-editor-scratch-v1',
  handleDbName: 'waldorf-blofeld-editor-handles-v1',
  filenameFallback: 'blofeld-group',
  defaultImportName: 'Imported Blofeld SysEx',
  openPickerDesc: 'Blofeld Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Waldorf Blofeld Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid Blofeld patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  seedTemplates: ['saw', 'wavetable', 'pad'],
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
  encodeSlotSysEx: (patch, addr) =>
    encodePatchSysEx(patch, addr.bank, addr.patchNum, { toEditBuffer: false }),
  decodeSingleSysEx: decodePatchSysEx,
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
