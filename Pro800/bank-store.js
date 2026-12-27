/**
 * Behringer PRO-800 — 20-Slot Working RAM Group Store & File I/O
 *
 * Manages working groups across all 399 writable Pro-800 user RAM slots
 * (A00–D98). Slot D99 (399) is reserved as the live Scratchpad so full-patch
 * auditioning never overwrites a user slot.
 */

import {
  BANK_LETTERS,
  SCRATCH_SLOT,
  MAX_USER_SLOT,
  EMPTY_SENTINEL_NAME,
  isEmptySentinelName,
  formatSlotCode,
  createInitPatch,
  clonePatch,
  encodePatchSysEx,
  decodePatchSysEx,
} from './pro800-midi.js';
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

export const MAX_GROUP_SIZE = 20;

// 20 groups spanning A00–D98 (group 19 has 19 slots: D80–D98; D99 = Scratch)
export const RAM_GROUPS = (() => {
  const groups = [];
  let id = 0;
  for (let b = 0; b < 4; b++) {
    const letter = BANK_LETTERS[b];
    for (let start = 0; start < 100; start += 20) {
      const isLast = b === 3 && start === 80;
      const count = isLast ? 19 : 20;
      const end = start + count - 1;
      const startStr = `${letter}${String(start).padStart(2, '0')}`;
      const endStr = `${letter}${String(end).padStart(2, '0')}`;
      const shortLabel = `${startStr}–${endStr}`;
      groups.push({
        id,
        bank: b,
        start,
        count,
        baseSlot: b * 100 + start,
        shortLabel,
        label: isLast
          ? `${shortLabel} (19 · D99 Scratch)`
          : `${shortLabel} (Bank ${letter})`,
      });
      id++;
    }
  }
  return groups;
})();

const store = createBankStore({
  synthId: 'behringer-pro-800',
  defaultExportName: 'Pro-800 Group',
  idPrefix: 'p800',
  workingBankKey: 'behringer-pro800-working-bank-v1',
  scratchStateKey: 'behringer-pro800-scratch-v1',
  handleDbName: 'behringer-pro800-fs-handles-v1',
  filenameFallback: 'pro800-group',
  defaultImportName: 'Imported Pro-800 SysEx',
  openPickerDesc: 'Pro-800 Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Behringer Pro-800 Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid Pro-800 patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  seedTemplates: ['saw', 'brass', 'pad'],
  defaultOrigin: { kind: 'init', slot: null, label: 'Init 1-Osc Saw' },
  syxExportEmptyMode: 'sentinel',
  slotToHardwareAddress: (groupId, slotIdx) => {
    const g = RAM_GROUPS[Math.max(0, Math.min(RAM_GROUPS.length - 1, Number(groupId) || 0))];
    const patchNum = g.start + slotIdx;
    const fullSlot = g.bank * 100 + patchNum;
    return { bank: g.bank, patchNum, fullSlot, code: formatSlotCode(fullSlot) };
  },
  isEmptySlotPatch: (src, patch) => isEmptySentinelName(src?.name) || isEmptySentinelName(patch?.name),
  prepareEmptySysExPatch: (patch) => {
    patch.name = EMPTY_SENTINEL_NAME;
  },
  createInitPatch,
  clonePatch,
  encodeSlotSysEx: (patch, addr) => encodePatchSysEx(patch, Math.min(MAX_USER_SLOT, addr.fullSlot)),
  decodeSingleSysEx: decodePatchSysEx,
  mapImportedSysExPatches: (patches, g, { slots, createBlankSlot, buildSlot, clonePatch: clone }) => {
    const filtered = patches.filter((item) => item.slot !== SCRATCH_SLOT);
    const subset = (filtered.length > 0 ? filtered : patches).slice(0, g.count);
    subset.forEach((item, idx) => {
      const p = clone(item.patch);
      if (isEmptySentinelName(p.name)) {
        slots[idx] = createBlankSlot();
        return;
      }
      slots[idx] = buildSlot(p, p.name || `Patch ${formatSlotCode(item.slot)}`);
    });
  },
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
