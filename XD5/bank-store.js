/**
 * Kawai XD-5 — Working Single Patch Group Store & File I/O
 *
 * Manages 4 hardware Single banks (A-1..D-15 = 63 writable slots).
 * Slot D-16 (index 63) is reserved as the live Scratch slot because the XD-5
 * has no dedicated Edit Buffer SysEx dump (23H).
 *   - Bank A: A-1–A-16 (16 slots)
 *   - Bank B: B-1–B-16 (16 slots)
 *   - Bank C: C-1–C-16 (16 slots)
 *   - Bank D: D-1–D-15 (15 slots; D-16 reserved as Scratch)
 */

import {
  BANK_LETTERS,
  NUM_BANKS,
  PATCHES_PER_BANK,
  SCRATCH_SLOT,
  formatSlotCode,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodePatchSysEx,
  decodePatchSysEx,
  decodeBlockSinglesSysEx,
} from './xd5-midi.js';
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

export const MAX_GROUP_SIZE = PATCHES_PER_BANK; // 16

export const RAM_GROUPS = Array.from({ length: NUM_BANKS }, (_, bank) => {
  const isLast = bank === NUM_BANKS - 1;
  const count = isLast ? PATCHES_PER_BANK - 1 : PATCHES_PER_BANK;
  const startCode = formatSlotCode(bank, 0);
  const endCode = formatSlotCode(bank, count - 1);
  const rangeLabel = `${startCode}–${endCode}`;
  const shortLabel = `${BANK_LETTERS[bank]}1-${count}`;
  return {
    id: bank,
    bank,
    start: 0,
    count,
    baseSlot: bank * PATCHES_PER_BANK,
    shortLabel,
    label: isLast
      ? `Bank ${BANK_LETTERS[bank]} (${rangeLabel} · D-16 Scratch)`
      : `Bank ${BANK_LETTERS[bank]} (${rangeLabel})`,
  };
});

const store = createBankStore({
  synthId: 'kawai-xd5',
  defaultExportName: 'XD-5 Group',
  idPrefix: 'xd5',
  workingBankKey: 'kawai-xd5-working-group-v1',
  scratchStateKey: 'kawai-xd5-scratch-v1',
  handleDbName: 'kawai-xd5-editor-fs-v1',
  filenameFallback: 'xd5-group',
  defaultImportName: 'Imported XD-5 Group',
  openPickerDesc: 'XD-5 Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Kawai XD-5 Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid Kawai XD-5 patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  seedTemplates: ['kick', 'snare', 'perc'],
  defaultOrigin: { kind: 'init', slotIndex: null, label: 'Init Kick' },
  syxExportEmptyMode: 'populated-only',
  slotToHardwareAddress: (groupId, slotIdx) => {
    const g = RAM_GROUPS[Math.max(0, Math.min(RAM_GROUPS.length - 1, Number(groupId) || 0))];
    const patchNum = g.start + slotIdx;
    const slotIndex = g.bank * PATCHES_PER_BANK + patchNum;
    return { bank: g.bank, patchNum, slotIndex, code: formatSlotCode(g.bank, patchNum) };
  },
  normalizeOrigin: (origin) => {
    if (!origin || typeof origin !== 'object') {
      return { kind: 'init', slotIndex: null, label: 'Init Kick' };
    }
    if (
      origin.kind === 'ram' &&
      typeof origin.slotIndex === 'number' &&
      origin.slotIndex >= 0 &&
      origin.slotIndex < SCRATCH_SLOT
    ) {
      const bank = Math.floor(origin.slotIndex / PATCHES_PER_BANK);
      const patchNum = origin.slotIndex % PATCHES_PER_BANK;
      return {
        kind: 'ram',
        slotIndex: origin.slotIndex,
        bank,
        patchNum,
        label: origin.label || formatSlotCode(bank, patchNum),
      };
    }
    return origin;
  },
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodeSlotSysEx: (patch, addr, channel = 1) => encodePatchSysEx(patch, addr.slotIndex, { channel }),
  decodeSingleSysEx: decodePatchSysEx,
  decodeMultiSysEx: (bytes) =>
    decodeMultiSysExStream(bytes, (frame) => {
      const single = decodePatchSysEx(frame);
      if (single) return single;
      const block = decodeBlockSinglesSysEx(frame);
      if (!block) return null;
      return block.map((entry) => ({
        slotIndex: entry.slotIndex,
        bank: entry.bank,
        patchNum: entry.patchNum,
        checksumOk: true,
        patch: { name: entry.name, bytes: entry.bytes },
      }));
    }),
  mapImportedSysExPatches: (decodedList, g, { slots, buildSlot, clonePatch: clone }) => {
    const slice =
      decodedList.length >= 64
        ? decodedList.slice(g.baseSlot, g.baseSlot + g.count)
        : decodedList.slice(0, g.count);
    for (let i = 0; i < Math.min(g.count, slice.length); i++) {
      const cloned = clone(slice[i].patch);
      const nm = normalizeHardwareName(cloned.name || `Single ${i + 1}`).trim();
      slots[i] = buildSlot(cloned, nm);
    }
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
