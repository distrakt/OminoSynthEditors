/**
 * Kawai XD-5 — Working Drum Kit Group Store & File I/O
 *
 * Manages the 15 writable Internal Drum Kits (K01–K15) as a single Patch Group.
 * Kit 16 (K16, sub2=79, PC 79) is reserved as the live Kit Scratch slot because
 * the XD-5 has no dedicated Edit Buffer SysEx dump (23H).
 */

import {
  KIT_SCRATCH_SLOT,
  formatKitCode,
  createInitKit,
  cloneKit,
  normalizeHardwareName,
  encodeKitSysEx,
  decodeKitSysEx,
  decodeBlockKitsSysEx,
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

export const KIT_GROUP_SIZE = 15; // K01..K15 (K16 reserved as live Scratch)

const store = createBankStore({
  synthId: 'kawai-xd5-kit',
  defaultExportName: 'XD-5 Kits',
  idPrefix: 'xd5-kit',
  workingBankKey: 'kawai-xd5-kit-working-group-v1',
  scratchStateKey: 'kawai-xd5-kit-scratch-v1',
  handleDbName: 'kawai-xd5-kit-editor-fs-v1',
  filenameFallback: 'xd5-kits',
  defaultBankFilename: 'xd5-kits-1-15.json',
  defaultImportName: 'Imported XD-5 Kits',
  openPickerDesc: 'XD-5 Kit Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Kawai XD-5 Kit Group JSON (.json)',
  jsonSlotsError: 'Not a valid Kawai XD-5 Kit group JSON file (missing "slots" array)',
  slotCount: KIT_GROUP_SIZE,
  seedTemplates: ['std'],
  blankTemplate: 'blank',
  defaultOrigin: { kind: 'init', slotIndex: null, label: 'Init Kit' },
  syxExportEmptyMode: 'populated-only',
  slotToHardwareAddress: (slotIdx) => ({ kitIndex: slotIdx, code: formatKitCode(slotIdx) }),
  normalizeOrigin: (origin) => {
    if (!origin || typeof origin !== 'object') {
      return { kind: 'init', slotIndex: null, label: 'Init Kit' };
    }
    if (
      origin.kind === 'ram' &&
      typeof origin.slotIndex === 'number' &&
      origin.slotIndex >= 0 &&
      origin.slotIndex < KIT_SCRATCH_SLOT
    ) {
      return {
        kind: 'ram',
        slotIndex: origin.slotIndex,
        label: origin.label || formatKitCode(origin.slotIndex),
      };
    }
    return origin;
  },
  createInitPatch: createInitKit,
  clonePatch: cloneKit,
  normalizeHardwareName,
  encodeSlotSysEx: (patch, addr, channel = 1) => encodeKitSysEx(patch, addr.kitIndex, { channel }),
  decodeSingleSysEx: decodeKitSysEx,
  decodeMultiSysEx: (bytes) =>
    decodeMultiSysExStream(bytes, (frame) => {
      const singleKit = decodeKitSysEx(frame);
      if (singleKit) return singleKit;
      const block = decodeBlockKitsSysEx(frame);
      if (!block) return null;
      return block.map((entry) => ({
        kitIndex: entry.kitIndex,
        checksumOk: true,
        kit: { name: entry.name, bytes: entry.bytes },
      }));
    }),
  extractDecodedPatch: (d) => d?.kit || d?.patch || null,
  formatImportedPatchName: (_item, cloned, idx) =>
    normalizeHardwareName(cloned.name || `Kit ${idx + 1}`).trim(),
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

export const createEmptyKitSlot = createEmptySlot;
