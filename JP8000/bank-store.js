/**
 * Roland JP-8000 — 16-Slot Working Patch Group Store & File I/O
 *
 * Manages 16-slot patch groups mapped cleanly across the JP-8000's 128 User Patches
 * (8 groups of 16: A11–A28, A31–A48, A51–A68, A71–A88, B11–B28, B31–B48, B51–B68, B71–B88).
 */

import {
  NUM_USER_PATCHES,
  formatSlotCode,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodePatchSysEx,
  decodePatchSysExStream,
} from './jp8000-midi.js';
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
const NUM_GROUPS = NUM_USER_PATCHES / GROUP_SIZE; // 8

export const RAM_GROUPS = [];
for (let g = 0; g < NUM_GROUPS; g++) {
  const start = g * GROUP_SIZE;
  const startCode = formatSlotCode(start);
  const endCode = formatSlotCode(start + GROUP_SIZE - 1);
  const bankLabel = start < 64 ? 'User Bank A' : 'User Bank B';
  RAM_GROUPS.push({
    id: g,
    start,
    label: `${bankLabel} (${startCode}–${endCode})`,
    shortLabel: `${startCode}-${endCode}`,
  });
}

const store = createBankStore({
  synthId: 'roland-jp8000',
  defaultExportName: 'JP-8000 Group',
  idPrefix: 'jp8k',
  workingBankKey: 'roland-jp8000-editor-working-bank-v1',
  scratchStateKey: 'roland-jp8000-editor-scratch-v1',
  handleDbName: 'roland-jp8000-editor-handles-v1',
  filenameFallback: 'jp8000-group',
  defaultImportName: 'Imported JP-8000 SysEx',
  openPickerDesc: 'JP-8000 Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Roland JP-8000 Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid JP-8000 patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  seedTemplates: ['saw', 'supersaw', 'pad'],
  defaultOrigin: { kind: 'init', patchIdx: null, label: 'Init Saw' },
  syxExportEmptyMode: 'populated-or-all',
  slotToHardwareAddress: (groupId, slotIdx) => {
    const g = RAM_GROUPS[Math.max(0, Math.min(RAM_GROUPS.length - 1, Number(groupId) || 0))];
    const patchIdx = g.start + slotIdx;
    return { patchIdx, code: formatSlotCode(patchIdx) };
  },
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodeSlotSysEx: (patch, addr, deviceId) =>
    encodePatchSysEx(patch, addr.patchIdx, { deviceId, toEditBuffer: false }),
  decodeSingleSysEx: (frame) => decodePatchSysExStream(frame)[0] || null,
  decodeMultiSysEx: decodePatchSysExStream,
  formatImportedPatchName: (item, p, idx) => p.name || `Patch ${formatSlotCode(item.patchIdx ?? idx)}`,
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
