/**
 * Yamaha FB-01 — 16-Slot Working Patch Group Store & File I/O
 *
 * Divides the FB-01's 96 writable RAM voices (Bank 1: 1-01..1-48, Bank 2: 2-01..2-48)
 * cleanly into 6 Patch Groups of 16 slots (3 groups per 48-voice RAM bank).
 *
 * File formats:
 *   - Primary `.json`: stores 139-byte single-voice SysEx per slot as packed lowercase hex.
 *   - `.syx` Import: accepts 6,363B standard 48-voice bank dumps, 6,360B legacy Bank 0 dumps,
 *     and single or concatenated 139B Instrument Voice dumps.
 *   - `.syx` Export: exports concatenated 139B single-voice dumps (or use Store → Synth
 *     for full 6,363B Read-Modify-Write RAM bank dumps to hardware).
 */

import {
  NUM_RAM_BANKS,
  VOICES_PER_BANK,
  formatSlotCode,
  createInitPatch,
  clonePatch,
  normalizeHardwareName,
  encodeSingleVoiceSysEx,
  decodeSingleVoiceSysEx,
  decodeVoiceBankSysEx,
} from './fb01-midi.js';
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

export const GROUP_SIZE = 16;
const GROUPS_PER_BANK = VOICES_PER_BANK / GROUP_SIZE; // 3

export const RAM_GROUPS = [];
for (let bank = 0; bank < NUM_RAM_BANKS; bank++) {
  for (let sub = 0; sub < GROUPS_PER_BANK; sub++) {
    const start = sub * GROUP_SIZE;
    const startCode = formatSlotCode(bank, start);
    const endCode = formatSlotCode(bank, start + GROUP_SIZE - 1);
    RAM_GROUPS.push({
      id: bank * GROUPS_PER_BANK + sub,
      bank,
      start,
      label: `Bank ${bank + 1} RAM (${startCode}–${endCode})`,
      shortLabel: `${startCode}-${endCode}`,
    });
  }
}

function decodeAnyFb01Frame(frame) {
  const bankDump = decodeVoiceBankSysEx(frame);
  if (bankDump) return bankDump.voices;
  return decodeSingleVoiceSysEx(frame);
}

const store = createBankStore({
  synthId: 'yamaha-fb01',
  defaultExportName: 'FB-01 Group',
  idPrefix: 'fb01',
  workingBankKey: 'yamaha-fb01-editor-working-bank-v1',
  scratchStateKey: 'yamaha-fb01-editor-scratch-v1',
  handleDbName: 'yamaha-fb01-editor-handles-v1',
  filenameFallback: 'fb01-group',
  defaultImportName: 'Imported FB-01 SysEx',
  openPickerDesc: 'FB-01 Patch Group (.json) or SysEx (.syx)',
  savePickerDesc: 'Yamaha FB-01 Patch Group JSON (.json)',
  jsonSlotsError: 'Not a valid FB-01 patch group JSON file (missing "slots" array)',
  ranges: RAM_GROUPS,
  groupSize: GROUP_SIZE,
  seedTemplates: ['saw', 'ep', 'brass'],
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
  encodeSlotSysEx: (patch, _addr, channel = 1) =>
    encodeSingleVoiceSysEx(patch, { channel, instrument: 0 }),
  decodeSingleSysEx: decodeSingleVoiceSysEx,
  decodeMultiSysEx: (bytes) => decodeMultiSysExStream(bytes, decodeAnyFb01Frame),
  formatImportedPatchName: (item, p, idx) =>
    p.name || `Voice ${formatSlotCode(item.bank ?? 0, item.patchNum ?? idx)}`,
  mapImportedSysExPatches: (list, g, { slots, buildSlot, clonePatch: clone }) => {
    // When importing a full 48-voice FB-01 bank .syx, slice the 16 voices matching the active range
    const startIdx = list.length >= VOICES_PER_BANK && g.start + g.count <= list.length ? g.start : 0;
    const subset = list.slice(startIdx, startIdx + g.count);
    subset.forEach((item, idx) => {
      const rawPatch = item?.patch;
      if (!rawPatch) return;
      const cloned = clone(rawPatch);
      const name =
        cloned.name ||
        `Voice ${formatSlotCode(item.bank ?? g.bank, item.patchNum ?? startIdx + idx)}`;
      slots[idx] = buildSlot(cloned, name);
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
