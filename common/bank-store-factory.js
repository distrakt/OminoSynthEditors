/**
 * Shared Bank Store Factory & Multi-SysEx Stream Framer
 *
 * Centralizes working-group & scratch persistence, slot/bank normalization,
 * File System Access API + IndexedDB handle wrappers, canonical JSON
 * serialization/parsing, and 0xF0..0xF7 SysEx stream framing across all editors.
 */

import {
  todayDateString,
  sanitizeFilename as sharedSanitizeFilename,
  supportsFileSystemAccess,
  createHandleStore,
  writeTextToHandle,
  pickOpenBankFile as sharedPickOpen,
  pickSaveBankFile as sharedPickSave,
  triggerDownload,
} from './file-io.js';

export {
  todayDateString,
  supportsFileSystemAccess,
  writeTextToHandle,
  triggerDownload,
};

/**
 * Pack raw MIDI/SysEx bytes into a compact single-line lowercase hex string.
 */
export function bytesToPackedHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * Decode a packed hex string (ignoring whitespace) back into a Uint8Array.
 */
export function packedHexToBytes(hex) {
  const clean = String(hex ?? '').replace(/\s+/g, '');
  if (clean.length === 0 || clean.length % 2 !== 0) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) return null;
    out[i] = byte;
  }
  return out;
}

/**
 * Scan a byte buffer for concatenated 0xF0..0xF7 SysEx frames and decode each.
 * Supports decoders returning a single decoded object, an array of objects, or null.
 */
export function decodeMultiSysExStream(bytes, decodeFrame) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const patches = [];
  let i = 0;
  while (i < data.length) {
    if (data[i] !== 0xF0) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < data.length && data[end] !== 0xF7) {
      end++;
    }
    if (end < data.length && data[end] === 0xF7) {
      const slice = data.subarray(i, end + 1);
      const decoded = decodeFrame(slice);
      if (Array.isArray(decoded)) {
        for (const item of decoded) {
          if (item) patches.push(item);
        }
      } else if (decoded) {
        patches.push(decoded);
      }
      i = end + 1;
    } else {
      break;
    }
  }
  return patches;
}

const VALID_EMPTY_EXPORT_MODES = new Set([
  'pad-init',
  'sentinel',
  'populated-or-all',
  'populated-only',
]);

const REQUIRED_STRING_KEYS = [
  'synthId',
  'defaultExportName',
  'idPrefix',
  'workingBankKey',
  'scratchStateKey',
  'handleDbName',
  'filenameFallback',
  'openPickerDesc',
  'savePickerDesc',
];

const REQUIRED_FUNCTION_KEYS = [
  'createInitPatch',
  'clonePatch',
  'encodeSlotSysEx',
  'decodeSingleSysEx',
];

const OPTIONAL_FUNCTION_KEYS = [
  'slotToHardwareAddress',
  'normalizeHardwareName',
  'normalizeOrigin',
  'isValidRawPatch',
  'isEmptySlotPatch',
  'prepareEmptySysExPatch',
  'decodeMultiSysEx',
  'extractDecodedPatch',
  'formatImportedPatchName',
  'mapImportedSysExPatches',
];

const ALLOWED_CONFIG_KEYS = new Set([
  ...REQUIRED_STRING_KEYS,
  ...REQUIRED_FUNCTION_KEYS,
  ...OPTIONAL_FUNCTION_KEYS,
  'ranges',
  'groupSize',
  'slotCount',
  'bankVersion',
  'seedTemplates',
  'blankTemplate',
  'defaultBankFilename',
  'defaultImportName',
  'defaultOrigin',
  'jsonSlotsError',
  'syxExportEmptyMode',
]);

function isNonEmptyString(val) {
  return typeof val === 'string' && val.trim().length > 0 && val !== 'undefined' && val !== 'null';
}

function assertValidConfig(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('createBankStore: config must be a plain object');
  }

  for (const key of Object.keys(config)) {
    if (!ALLOWED_CONFIG_KEYS.has(key)) {
      throw new Error(`createBankStore: unknown config key "${key}"`);
    }
  }

  for (const key of REQUIRED_STRING_KEYS) {
    if (!isNonEmptyString(config[key])) {
      throw new Error(`createBankStore: "${key}" must be a non-empty string`);
    }
  }

  for (const key of REQUIRED_FUNCTION_KEYS) {
    if (typeof config[key] !== 'function') {
      throw new Error(`createBankStore(${config.synthId}): "${key}" must be a function`);
    }
  }

  for (const key of OPTIONAL_FUNCTION_KEYS) {
    if (config[key] !== undefined && config[key] !== null && typeof config[key] !== 'function') {
      throw new Error(`createBankStore(${config.synthId}): "${key}" must be a function`);
    }
  }

  const hasRanges = Array.isArray(config.ranges) && config.ranges.length > 0;
  const hasSlotCount = Number.isInteger(config.slotCount) && config.slotCount > 0;
  if (hasRanges && hasSlotCount) {
    throw new Error(`createBankStore(${config.synthId}): specify either "ranges" or "slotCount", not both`);
  }
  if (!hasRanges && !hasSlotCount) {
    throw new Error(`createBankStore(${config.synthId}): must specify non-empty "ranges" array or positive integer "slotCount"`);
  }
  if (hasRanges) {
    if (typeof config.slotToHardwareAddress !== 'function') {
      throw new Error(`createBankStore(${config.synthId}): "slotToHardwareAddress" is required when "ranges" is set`);
    }
    for (let i = 0; i < config.ranges.length; i++) {
      const r = config.ranges[i];
      const c = r?.count ?? config.groupSize;
      if (!r || typeof r !== 'object' || !Number.isInteger(c) || c <= 0) {
        throw new Error(`createBankStore(${config.synthId}): range[${i}] must have a positive integer count (or set groupSize)`);
      }
    }
  }

  const emptyMode = config.syxExportEmptyMode ?? 'populated-or-all';
  if (!VALID_EMPTY_EXPORT_MODES.has(emptyMode)) {
    throw new Error(`createBankStore(${config.synthId}): invalid syxExportEmptyMode "${emptyMode}"`);
  }

  if (config.seedTemplates !== undefined && !Array.isArray(config.seedTemplates)) {
    throw new Error(`createBankStore(${config.synthId}): "seedTemplates" must be an array`);
  }
  if (
    config.defaultBankFilename !== undefined &&
    typeof config.defaultBankFilename !== 'string' &&
    typeof config.defaultBankFilename !== 'function'
  ) {
    throw new Error(`createBankStore(${config.synthId}): "defaultBankFilename" must be a string or function`);
  }
}

function concatUint8Arrays(arrays) {
  let total = 0;
  for (const arr of arrays) total += arr.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const arr of arrays) {
    out.set(arr, offset);
    offset += arr.length;
  }
  return out;
}

/**
 * Build a complete, contract-validated persistence, file-IO, JSON, and SysEx
 * bank store from a concise declarative per-instrument configuration.
 */
export function createBankStore(config) {
  assertValidConfig(config);

  const {
    synthId,
    defaultExportName,
    idPrefix,
    workingBankKey,
    scratchStateKey,
    handleDbName,
    filenameFallback,
    openPickerDesc,
    savePickerDesc,
    ranges = null,
    groupSize = null,
    slotCount = null,
    bankVersion = 1,
    seedTemplates = ['saw'],
    blankTemplate = seedTemplates[0] || 'saw',
    defaultBankFilename = null,
    defaultImportName = `Imported ${defaultExportName} SysEx`,
    defaultOrigin = { kind: 'init', label: 'Init' },
    jsonSlotsError = `Not a valid ${defaultExportName} JSON file (missing "slots" array)`,
    syxExportEmptyMode = 'populated-or-all',
    createInitPatch,
    clonePatch,
    encodeSlotSysEx,
    decodeSingleSysEx,
    slotToHardwareAddress: customSlotToAddr = null,
    normalizeHardwareName = null,
    normalizeOrigin = null,
    isValidRawPatch = null,
    isEmptySlotPatch = null,
    prepareEmptySysExPatch = null,
    decodeMultiSysEx: customDecodeMultiSysEx = null,
    extractDecodedPatch = (d) => d?.patch ?? null,
    formatImportedPatchName = null,
    mapImportedSysExPatches = null,
  } = config;

  const hasRanges = Array.isArray(ranges) && ranges.length > 0;
  const normalizedRanges = hasRanges
    ? ranges.map((r, idx) => ({
        ...r,
        id: r.id ?? idx,
        count: r.count ?? groupSize,
      }))
    : null;
  const maxGroupSize = hasRanges
    ? Math.max(...normalizedRanges.map((r) => r.count))
    : slotCount;

  const handleStore = createHandleStore(handleDbName);
  let storageResetNotice = '';

  function getGroupInfo(groupId = 0) {
    if (!hasRanges) {
      return { id: 0, count: maxGroupSize, label: defaultExportName, shortLabel: '' };
    }
    const idx = Math.max(0, Math.min(normalizedRanges.length - 1, Number(groupId) || 0));
    return normalizedRanges[idx];
  }

  function getGroupSlotCount(groupId = 0) {
    return getGroupInfo(groupId).count;
  }

  function resolveHardwareAddress(groupId, slotIdx) {
    if (hasRanges) {
      return customSlotToAddr(groupId, slotIdx);
    }
    if (customSlotToAddr) {
      return customSlotToAddr(slotIdx);
    }
    return { slotIdx };
  }

  function slotToHardwareAddress(arg1, arg2) {
    if (hasRanges) {
      return customSlotToAddr(arg1, arg2);
    }
    return resolveHardwareAddress(0, arg1);
  }

  function resolveDefaultBankName(groupInfo) {
    if (typeof defaultBankFilename === 'function') {
      return defaultBankFilename(groupInfo);
    }
    if (typeof defaultBankFilename === 'string' && defaultBankFilename) {
      return defaultBankFilename;
    }
    if (hasRanges && groupInfo?.shortLabel) {
      const slug = groupInfo.shortLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      const prefix = filenameFallback.replace(/-group$/i, '');
      return `${prefix}-${slug}.json`;
    }
    return `${filenameFallback}.json`;
  }

  function sanitizeFilename(name) {
    return sharedSanitizeFilename(name, filenameFallback);
  }

  const saveRememberedFileHandle = (h) => handleStore.save(h);
  const loadRememberedFileHandle = () => handleStore.load();
  const pickOpenBankFile = () => sharedPickOpen(openPickerDesc);
  const pickSaveBankFile = (name) => sharedPickSave(name, savePickerDesc);

  /**
   * Create a blank (or init-seeded) slot object.
   * Accepts createEmptySlot(seedTemplate?) or legacy createEmptySlot(index, seedTemplate?).
   */
  function createEmptySlot(arg1 = null, arg2 = undefined) {
    const seedTemplate = typeof arg1 === 'number' ? (arg2 ?? null) : arg1;
    const patch = createInitPatch(seedTemplate || blankTemplate);
    if (!seedTemplate) patch.name = '';
    const now = seedTemplate ? new Date().toISOString() : '';
    return {
      name: seedTemplate ? patch.name : '',
      notes: '',
      created: now,
      updated: now,
      patch,
      empty: !seedTemplate,
      synced: false,
      diskSynced: false,
      synthNeedsClear: false,
    };
  }

  function createEmptyBank(name = '', groupId = 0) {
    const today = todayDateString();
    const g = getGroupInfo(groupId);
    const slots = [];
    for (let i = 0; i < maxGroupSize; i++) {
      const seed = i < seedTemplates.length ? seedTemplates[i] : null;
      slots.push(createEmptySlot(seed));
    }
    const bank = {
      version: bankVersion,
      synth: synthId,
      id: `${idPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name || resolveDefaultBankName(g),
      created: today,
      updated: new Date().toISOString(),
      slots,
    };
    if (hasRanges) {
      bank.groupId = g.id;
    }
    return bank;
  }

  function normalizeBank(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.slots)) {
      return createEmptyBank();
    }
    if (typeof raw.synth === 'string' && raw.synth && raw.synth !== synthId) {
      return createEmptyBank();
    }
    const gId = hasRanges ? getGroupInfo(raw.groupId ?? 0).id : 0;
    const base = createEmptyBank(
      typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : undefined,
      gId
    );
    if (typeof raw.id === 'string' && raw.id) base.id = raw.id;
    if (typeof raw.created === 'string' && raw.created) base.created = raw.created;
    if (typeof raw.updated === 'string' && raw.updated) base.updated = raw.updated;

    const rawSlots = raw.slots;
    for (let i = 0; i < maxGroupSize; i++) {
      const src = rawSlots[i];
      if (src && typeof src === 'object') {
        let cloned = null;
        if (typeof src.sysex === 'string' && src.sysex.trim()) {
          const syxBytes = packedHexToBytes(src.sysex);
          const decoded = syxBytes ? decodeSingleSysEx(syxBytes) : null;
          const extracted = decoded ? extractDecodedPatch(decoded) : null;
          if (extracted) cloned = clonePatch(extracted);
        } else if (src.patch && (!isValidRawPatch || isValidRawPatch(src.patch))) {
          cloned = clonePatch(src.patch);
        }

        if (cloned) {
          const label = typeof src.name === 'string' ? src.name.slice(0, 40) : cloned.name;
          const isEmpty =
            Boolean(src.empty) ||
            (isEmptySlotPatch ? Boolean(isEmptySlotPatch(src, cloned)) : false);

          if (isEmpty) {
            cloned.name = '';
            const blank = createEmptySlot(null);
            if (isEmptySlotPatch) {
              blank.patch = cloned;
              blank.notes = typeof src.notes === 'string' ? src.notes.slice(0, 200) : '';
              blank.synced = Boolean(src.synced);
              blank.diskSynced = Boolean(src.diskSynced);
            }
            blank.synthNeedsClear = Boolean(src.synthNeedsClear);
            base.slots[i] = blank;
          } else {
            if (!cloned.name && label) {
              cloned.name = normalizeHardwareName ? normalizeHardwareName(label).trim() : label;
            } else if (!normalizeHardwareName && typeof src.name === 'string') {
              cloned.name = label || '';
            }
            base.slots[i] = {
              name: label || '',
              notes: typeof src.notes === 'string' ? src.notes.slice(0, 200) : '',
              created: typeof src.created === 'string' ? src.created : '',
              updated: typeof src.updated === 'string' ? src.updated : '',
              patch: cloned,
              empty: false,
              synced: Boolean(src.synced),
              diskSynced: Boolean(src.diskSynced),
              synthNeedsClear: false,
            };
          }
        } else {
          const blank = createEmptySlot(null);
          blank.synthNeedsClear = Boolean(src.synthNeedsClear);
          base.slots[i] = blank;
        }
      } else if (rawSlots.length > 0) {
        base.slots[i] = createEmptySlot(null);
      }
    }
    return base;
  }

  function countPopulatedSlots(bank) {
    const count = hasRanges ? getGroupSlotCount(bank?.groupId ?? 0) : maxGroupSize;
    let total = 0;
    for (let i = 0; i < count; i++) {
      const slot = bank?.slots?.[i];
      if (slot && !slot.empty) total++;
    }
    return total;
  }

  function noteReset(msg) {
    storageResetNotice = storageResetNotice
      ? 'Reset incompatible saved workspace data'
      : msg;
  }

  function consumeStorageResetNotice() {
    const msg = storageResetNotice;
    storageResetNotice = '';
    return msg;
  }

  function loadWorkingBank() {
    try {
      const raw = localStorage.getItem(workingBankKey);
      if (!raw) return createEmptyBank();
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray(parsed.slots) ||
        (typeof parsed.synth === 'string' && parsed.synth && parsed.synth !== synthId)
      ) {
        noteReset('Ignored incompatible saved patch group (started fresh)');
        return createEmptyBank();
      }
      return normalizeBank(parsed);
    } catch {
      noteReset('Ignored unreadable saved patch group (started fresh)');
      return createEmptyBank();
    }
  }

  function saveWorkingBank(bank) {
    bank.updated = new Date().toISOString();
    try {
      localStorage.setItem(workingBankKey, JSON.stringify(bank));
      return true;
    } catch {
      return false;
    }
  }

  function normalizeScratch(obj) {
    if (!obj || typeof obj !== 'object' || !obj.patch) return null;
    if (isValidRawPatch && !isValidRawPatch(obj.patch)) return null;
    const cleanSource =
      obj.cleanPatch && (!isValidRawPatch || isValidRawPatch(obj.cleanPatch))
        ? obj.cleanPatch
        : obj.patch;
    const origin = normalizeOrigin
      ? normalizeOrigin(obj.origin)
      : obj.origin && typeof obj.origin === 'object'
        ? obj.origin
        : { ...defaultOrigin };
    return {
      patch: clonePatch(obj.patch),
      cleanPatch: clonePatch(cleanSource),
      origin,
      dirty: Boolean(obj.dirty),
    };
  }

  function loadScratchState() {
    try {
      const raw = localStorage.getItem(scratchStateKey);
      if (!raw) return null;
      const obj = JSON.parse(raw);
      const norm = normalizeScratch(obj);
      if (!norm) {
        noteReset('Ignored incompatible saved scratch patch');
        return null;
      }
      return norm;
    } catch {
      noteReset('Ignored unreadable saved scratch patch');
      return null;
    }
  }

  function saveScratchState(payload) {
    try {
      localStorage.setItem(scratchStateKey, JSON.stringify(payload));
    } catch {
      // Ignore storage errors
    }
  }

  function serializeBankJson(bank) {
    const g = getGroupInfo(bank?.groupId ?? 0);
    const count = g.count;
    const clean = {
      version: 1,
      synth: synthId,
      name: bank.name || `${todayDateString()} ${defaultExportName}`,
    };
    if (hasRanges) {
      clean.groupId = g.id;
    }
    clean.created = bank.created || todayDateString();
    clean.updated = new Date().toISOString();
    clean.slots = bank.slots.slice(0, count).map((slot, i) => {
      if (!slot || slot.empty) {
        return {
          name: '',
          notes: '',
          created: '',
          updated: '',
          empty: true,
          sysex: '',
        };
      }
      const patchCopy = clonePatch(slot.patch);
      if (slot.name && !patchCopy.name) {
        patchCopy.name = normalizeHardwareName ? normalizeHardwareName(slot.name).trim() : slot.name;
      }
      const addr = resolveHardwareAddress(g.id, i);
      const syx = encodeSlotSysEx(patchCopy, addr);
      return {
        name: slot.name || patchCopy.name || '',
        notes: slot.notes || '',
        created: slot.created || '',
        updated: slot.updated || '',
        empty: false,
        sysex: bytesToPackedHex(syx),
      };
    });
    return JSON.stringify(clean, null, 2) + '\n';
  }

  function parseBankJson(text) {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(jsonSlotsError);
    }
    if (typeof parsed.synth === 'string' && parsed.synth && parsed.synth !== synthId) {
      throw new Error(`This file is for "${parsed.synth}", not "${synthId}"`);
    }
    if (!Array.isArray(parsed.slots)) {
      throw new Error(jsonSlotsError);
    }
    return normalizeBank(parsed);
  }

  function encodeBankSysEx(bank, extraArg) {
    const g = getGroupInfo(bank?.groupId ?? 0);
    const count = g.count;
    let indices;

    if (syxExportEmptyMode === 'pad-init' || syxExportEmptyMode === 'sentinel') {
      indices = Array.from({ length: count }, (_, i) => i);
    } else if (syxExportEmptyMode === 'populated-only') {
      indices = [];
      for (let i = 0; i < count; i++) {
        if (bank.slots[i] && !bank.slots[i].empty) indices.push(i);
      }
    } else {
      // 'populated-or-all'
      const active = [];
      for (let i = 0; i < count; i++) {
        if (bank.slots[i] && !bank.slots[i].empty) active.push(i);
      }
      indices = active.length > 0 ? active : Array.from({ length: count }, (_, i) => i);
    }

    const frames = indices.map((slotIdx) => {
      const slot = bank.slots[slotIdx];
      const addr = resolveHardwareAddress(g.id, slotIdx);
      let patch;
      if (syxExportEmptyMode === 'sentinel' && (!slot || slot.empty)) {
        patch = slot?.patch ? clonePatch(slot.patch) : createInitPatch(blankTemplate);
        if (prepareEmptySysExPatch) prepareEmptySysExPatch(patch);
      } else {
        patch = slot?.patch ? clonePatch(slot.patch) : createInitPatch(blankTemplate);
        if (slot?.name && !patch.name) {
          patch.name = normalizeHardwareName ? normalizeHardwareName(slot.name).trim() : slot.name;
        }
      }
      return encodeSlotSysEx(patch, addr, extraArg);
    });

    return concatUint8Arrays(frames);
  }

  function decodeMultiSysEx(bytes) {
    if (customDecodeMultiSysEx) {
      return customDecodeMultiSysEx(bytes);
    }
    return decodeMultiSysExStream(bytes, decodeSingleSysEx);
  }

  function buildImportedSlot(patchObj, name, now) {
    return {
      name,
      notes: '',
      created: now,
      updated: now,
      patch: patchObj,
      empty: false,
      synced: false,
      diskSynced: false,
      synthNeedsClear: false,
    };
  }

  function bankFromSysExPatches(patches, bankName = defaultImportName, groupId = 0) {
    const g = getGroupInfo(groupId);
    const bank = hasRanges ? createEmptyBank(bankName, g.id) : createEmptyBank(bankName);
    for (let i = 0; i < maxGroupSize; i++) {
      bank.slots[i] = createEmptySlot(null);
    }

    const now = new Date().toISOString();
    const list = Array.isArray(patches) ? patches : [];

    if (mapImportedSysExPatches) {
      mapImportedSysExPatches(list, g, {
        slots: bank.slots,
        now,
        createBlankSlot: () => createEmptySlot(null),
        buildSlot: (patchObj, name) => buildImportedSlot(patchObj, name, now),
        clonePatch,
      });
      return bank;
    }

    const subset = list.slice(0, g.count);
    subset.forEach((item, idx) => {
      const rawPatch = extractDecodedPatch(item);
      if (!rawPatch) return;
      const cloned = clonePatch(rawPatch);
      const name = formatImportedPatchName
        ? formatImportedPatchName(item, cloned, idx)
        : cloned.name || `Patch ${idx + 1}`;
      bank.slots[idx] = buildImportedSlot(cloned, name, now);
    });
    return bank;
  }

  return {
    RAM_GROUPS: normalizedRanges,
    GROUP_SIZE: maxGroupSize,
    MAX_GROUP_SIZE: maxGroupSize,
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
  };
}
