/**
 * Cross-synth bank-store persistence, resilience & contract verification (JSC).
 *
 * Ensures:
 *   1. createBankStore() rejects missing/invalid/unknown config keys loudly.
 *   2. Every bank-store module (all 9 stores across 8 editors) exports defined
 *      functions, omits removed archive-shelf functions, and uses globally
 *      unique sessionStorage and IndexedDB keys.
 *   3. Working bank & scratch state round-trip cleanly in sessionStorage
 *      (leaving localStorage strictly for long-lived rig prefs).
 *   4. Corrupt, legacy, or cross-synth sessionStorage payloads reset safely
 *      without throwing and populate consumeStorageResetNotice().
 *   5. Malformed or cross-synth .json files are rejected cleanly by parseBankJson().
 */

const storage = new Map();
const localWriteLog = [];
const writeLog = [];
const idbOpens = [];

globalThis.localStorage = {
  getItem() {
    return null;
  },
  setItem(key) {
    localWriteLog.push(String(key));
  },
  removeItem() {},
  clear() {},
};

globalThis.sessionStorage = {
  getItem(key) {
    const k = String(key);
    return storage.has(k) ? storage.get(k) : null;
  },
  setItem(key, value) {
    writeLog.push({ rawKey: key, key: String(key) });
    storage.set(String(key), String(value));
  },
  removeItem(key) {
    storage.delete(String(key));
  },
  clear() {
    storage.clear();
  },
};

globalThis.indexedDB = {
  open(dbName, version) {
    idbOpens.push({ rawName: dbName, name: String(dbName), version });
    const req = { error: new Error('mock IDB'), onupgradeneeded: null, onsuccess: null, onerror: null };
    Promise.resolve().then(() => {
      if (typeof req.onerror === 'function') req.onerror();
    });
    return req;
  },
};

import { createBankStore } from '../common/bank-store-factory.js';
import { createStorySuite } from './story-harness.mjs';

const stories = createStorySuite(
  'Session vs. Rig Persistence',
  typeof arguments !== 'undefined' ? arguments : []
);

const STORES = [
  { label: 'Max', path: '../Max/bank-store.js' },
  { label: 'Matrix1000', path: '../Matrix1000/bank-store.js' },
  { label: 'Pro800', path: '../Pro800/bank-store.js' },
  { label: 'Blofeld', path: '../Blofeld/bank-store.js' },
  { label: 'K4r', path: '../K4r/bank-store.js' },
  { label: 'XD5', path: '../XD5/bank-store.js' },
  { label: 'XD5-Kit', path: '../XD5/kit-bank-store.js' },
  { label: 'DeepMind12', path: '../DeepMind12/bank-store.js' },
  { label: 'JP8000', path: '../JP8000/bank-store.js' },
  { label: 'FB01', path: '../FB01/bank-store.js' },
];

const REMOVED_ARCHIVE_EXPORTS = [
  'loadArchiveBanks',
  'saveArchiveBanks',
  'addBankToArchive',
  'deleteArchiveBank',
];

const failures = [];
const seenStorageKeys = new Map(); // key -> "<label>.<kind>"
const seenIdbNames = new Map();    // name -> "<label>"

function expectThrows(label, fn) {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) failures.push(`validator (${label}): expected createBankStore() to throw`);
}

// 0. Strict config validation tests on createBankStore()
const minimalValidConfig = {
  synthId: 'test-synth',
  defaultExportName: 'Test Group',
  idPrefix: 'tst',
  workingBankKey: 'test-working-v1',
  scratchStateKey: 'test-scratch-v1',
  handleDbName: 'test-handles-v1',
  filenameFallback: 'test-group',
  openPickerDesc: 'Test (.json)',
  savePickerDesc: 'Test (.json)',
  slotCount: 8,
  createInitPatch: () => ({ name: 'Init', bytes: new Uint8Array(4) }),
  clonePatch: (p) => ({ name: p?.name || '', bytes: new Uint8Array(p?.bytes || 4) }),
  encodeSlotSysEx: () => new Uint8Array([0xf0, 0x7d, 0x00, 0xf7]),
  decodeSingleSysEx: () => ({ patch: { name: 'Init', bytes: new Uint8Array(4) } }),
};

expectThrows('unknown key typo workingKey', () =>
  createBankStore({ ...minimalValidConfig, workingKey: 'typo-key' })
);
expectThrows('missing workingBankKey', () => {
  const cfg = { ...minimalValidConfig };
  delete cfg.workingBankKey;
  createBankStore(cfg);
});
expectThrows('missing createInitPatch', () => {
  const cfg = { ...minimalValidConfig };
  delete cfg.createInitPatch;
  createBankStore(cfg);
});
expectThrows('neither ranges nor slotCount', () => {
  const cfg = { ...minimalValidConfig };
  delete cfg.slotCount;
  createBankStore(cfg);
});
expectThrows('both ranges and slotCount', () =>
  createBankStore({
    ...minimalValidConfig,
    ranges: [{ id: 0, count: 8, label: 'A', shortLabel: 'A' }],
    slotToHardwareAddress: (_g, i) => ({ i }),
  })
);
expectThrows('invalid syxExportEmptyMode', () =>
  createBankStore({ ...minimalValidConfig, syxExportEmptyMode: 'bogus-mode' })
);

function isValidKey(raw) {
  return typeof raw === 'string' && raw.length > 0 && raw !== 'undefined' && raw !== 'null';
}

function recordStorageKey(label, kind, writes) {
  if (writes.length !== 1) {
    failures.push(`${label} ${kind}: expected 1 sessionStorage write, saw ${writes.length}`);
    return null;
  }
  const { rawKey, key } = writes[0];
  if (!isValidKey(rawKey)) {
    failures.push(`${label} ${kind}: invalid sessionStorage key ${JSON.stringify(rawKey)}`);
    return null;
  }
  const prev = seenStorageKeys.get(key);
  if (prev) {
    failures.push(`${label} ${kind}: sessionStorage key "${key}" collides with ${prev}`);
    return null;
  }
  seenStorageKeys.set(key, `${label}.${kind}`);
  return key;
}

function findSamplePatch(bank) {
  const slots = bank?.slots;
  if (!Array.isArray(slots)) return null;
  for (const s of slots) {
    if (s && !s.empty && s.patch) return s.patch;
  }
  return null;
}

for (const entry of STORES) {
  const mod = await import(entry.path);
  const { label } = entry;

  // 1. No undefined exports & removed archive exports stay gone.
  for (const [name, value] of Object.entries(mod)) {
    if (value === undefined) {
      failures.push(`${label}: export "${name}" is undefined`);
    }
  }
  for (const removed of REMOVED_ARCHIVE_EXPORTS) {
    if (removed in mod) {
      failures.push(`${label}: removed archive export "${removed}" should not be present`);
    }
  }

  // 2. Working bank key validity, uniqueness & round-trip.
  const bankSentinel = `__verify_${label}_bank__`;
  const bank = mod.createEmptyBank(bankSentinel);
  writeLog.length = 0;
  let workingKey = null;
  if (typeof mod.saveWorkingBank === 'function') {
    mod.saveWorkingBank(bank);
    workingKey = recordStorageKey(label, 'workingBank', writeLog);
    const loadedBank = mod.loadWorkingBank();
    if (!loadedBank || loadedBank.name !== bankSentinel) {
      failures.push(
        `${label} workingBank: round-trip failed (expected name "${bankSentinel}", got ${JSON.stringify(loadedBank?.name)})`
      );
    }
  } else {
    failures.push(`${label}: missing saveWorkingBank()`);
  }

  // 3. Scratch key validity, uniqueness & round-trip.
  const samplePatch = findSamplePatch(bank);
  let scratchKey = null;
  if (!samplePatch) {
    failures.push(`${label}: could not find a populated sample patch in createEmptyBank()`);
  } else if (typeof mod.saveScratchState === 'function' && typeof mod.loadScratchState === 'function') {
    const scratchLabel = `__verify_${label}_scratch__`;
    writeLog.length = 0;
    mod.saveScratchState({
      patch: samplePatch,
      cleanPatch: samplePatch,
      origin: { kind: 'init', label: scratchLabel },
      dirty: true,
    });
    scratchKey = recordStorageKey(label, 'scratch', writeLog);
    const loadedScratch = mod.loadScratchState();
    if (!loadedScratch || loadedScratch.dirty !== true || loadedScratch.origin?.label !== scratchLabel) {
      failures.push(
        `${label} scratch: round-trip failed (got ${JSON.stringify(loadedScratch ? { dirty: loadedScratch.dirty, origin: loadedScratch.origin } : null)})`
      );
    }
  } else {
    failures.push(`${label}: missing saveScratchState() / loadScratchState()`);
  }

  // 4. Malformed / incompatible localStorage resilience + lightweight reset notice.
  if (workingKey) {
    storage.set(workingKey, '{not valid json');
    const recoveredCorrupt = mod.loadWorkingBank();
    const corruptNotice = mod.consumeStorageResetNotice?.();
    if (!recoveredCorrupt || !Array.isArray(recoveredCorrupt.slots) || !corruptNotice) {
      failures.push(`${label}: corrupt workingBank did not safely reset with notice`);
    }
    if (mod.consumeStorageResetNotice?.() !== '') {
      failures.push(`${label}: consumeStorageResetNotice() did not clear after reading`);
    }

    storage.set(workingKey, JSON.stringify({ synth: 'incompatible-synth', slots: { 0: {} } }));
    const recoveredLegacy = mod.loadWorkingBank();
    const legacyNotice = mod.consumeStorageResetNotice?.();
    if (!recoveredLegacy || !Array.isArray(recoveredLegacy.slots) || !legacyNotice) {
      failures.push(`${label}: incompatible workingBank did not safely reset with notice`);
    }
  }

  if (scratchKey) {
    storage.set(scratchKey, '{broken');
    const recoveredScratch = mod.loadScratchState();
    const scratchNotice = mod.consumeStorageResetNotice?.();
    if (recoveredScratch !== null || !scratchNotice) {
      failures.push(`${label}: corrupt scratchState did not safely return null with notice`);
    }
  }

  // 5. Malformed & cross-synth JSON file rejection.
  for (const [caseName, payload] of [
    ['corrupt JSON', '{bad'],
    ['missing slots', JSON.stringify({ name: 'bad' })],
    ['cross-synth', JSON.stringify({ synth: 'totally-other-synth', slots: [] })],
  ]) {
    let threw = false;
    try {
      mod.parseBankJson(payload);
    } catch {
      threw = true;
    }
    if (!threw) {
      failures.push(`${label} parseBankJson(${caseName}): expected error`);
    }
  }

  // 6. IndexedDB handle store DB name validity & uniqueness.
  if (typeof mod.loadRememberedFileHandle === 'function') {
    idbOpens.length = 0;
    await mod.loadRememberedFileHandle();
    if (idbOpens.length !== 1) {
      failures.push(`${label} idb: expected 1 indexedDB.open call, saw ${idbOpens.length}`);
    } else {
      const { rawName, name } = idbOpens[0];
      if (!isValidKey(rawName)) {
        failures.push(`${label} idb: invalid DB name ${JSON.stringify(rawName)}`);
      } else if (seenIdbNames.has(name)) {
        failures.push(`${label} idb: DB name "${name}" collides with ${seenIdbNames.get(name)}`);
      } else {
        seenIdbNames.set(name, label);
      }
    }
  }

  // 7. Filename fallback validity.
  if (typeof mod.sanitizeFilename === 'function') {
    const fallback = mod.sanitizeFilename('');
    if (!isValidKey(fallback)) {
      failures.push(`${label}: sanitizeFilename('') returned invalid fallback ${JSON.stringify(fallback)}`);
    }
  }
}

stories.story(
  'Workbench lives in sessionStorage; rig prefs stay in localStorage',
  'A web synth editor feels more ephemeral than a desktop app: hitting Reload keeps your live workbench intact, closing the tab over the weekend gives you a calm fresh slate, while MIDI ports and channel prefs stay remembered long-term.',
  () => {
    if (localWriteLog.length > 0) {
      throw new Error(
        `Workbench bank-stores must use sessionStorage, not localStorage (saw ${localWriteLog.join(', ')})`
      );
    }
  }
);

await stories.run();

if (failures.length > 0) {
  print(`FAIL: bank-store verification found ${failures.length} issue(s):`);
  for (const msg of failures) {
    print(`  - ${msg}`);
  }
  throw new Error(`${failures.length} bank-store contract failure(s)`);
}

if (!stories.showStories) {
  print(
    `OK: All ${STORES.length} bank stores passed contract, strict validator, key-uniqueness, resilience, and round-trip checks.`
  );
}
