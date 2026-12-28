// Runtime guard for the driver contract: fails fast, in production, with precise messages.
// Synth-agnostic driver contract checker for createEditorEngine(driver).
// Pure (no DOM): usable from the browser, from tests, and from headless CLIs.
// Returns a list of precise problem strings; empty list = contract satisfied.

const META_STRINGS = ['synthName', 'filePrefix', 'prefsStorageKey'];

const PATCH_REQUIRED = ['createDefault', 'clone', 'setName', 'encodeSingleSyx', 'encodePreviewSyx'];
const PARAMS_REQUIRED = ['getValue', 'setValue', 'formatValue', 'getBadgeText'];
const MIDI_REQUIRED = [
  'encodeParamMessages',
  'sendLiveScratch',
  'storeSlotToHardware',
  'requestPatch',
  'selectOnSynth',
  'matchGroupFetchReply',
  'extractFetchedSlot',
  'onMidiMessage',
];
// Needed on driver.addressing when no memory map derives them.
const ADDRESSING_FALLBACK_REQUIRED = ['getRangeInfo'];

function isFn(v) {
  return typeof v === 'function';
}

export function checkDriverContract(driver, label = 'driver') {
  const errors = [];
  const err = (msg) => errors.push(`${label}.${msg}`);

  if (!driver || typeof driver !== 'object') {
    return [`${label} is not an object`];
  }

  // meta
  if (!driver.meta || typeof driver.meta !== 'object') {
    err('meta is missing');
  } else {
    for (const k of META_STRINGS) {
      if (typeof driver.meta[k] !== 'string' || !driver.meta[k]) err(`meta.${k} must be a non-empty string`);
    }
  }

  // chrome (optional when a host mounts it, but must be an object if present)
  if (driver.chrome !== undefined && (driver.chrome === null || typeof driver.chrome !== 'object')) {
    err('chrome must be an object when present');
  }

  // bankStore
  if (!driver.bankStore || typeof driver.bankStore !== 'object') {
    err('bankStore is missing');
  } else if (!driver.bankStore.module || typeof driver.bankStore.module !== 'object') {
    err('bankStore.module is missing');
  } else if (!isFn(driver.bankStore.module.createEmptySlot)) {
    err('bankStore.module.createEmptySlot must be a function');
  }

  // memory / addressing
  if (driver.memory) {
    if (!driver.memory.addressing || typeof driver.memory.addressing !== 'object') {
      err('memory.addressing is missing (was it built with createMemoryMap?)');
    }
    if (!driver.memory.dialogs || typeof driver.memory.dialogs !== 'object') {
      err('memory.dialogs is missing (was it built with createMemoryMap?)');
    }
  } else {
    if (!driver.addressing) err('addressing is missing (provide driver.memory or driver.addressing)');
    else {
      for (const k of ADDRESSING_FALLBACK_REQUIRED) {
        if (!isFn(driver.addressing[k])) err(`addressing.${k} must be a function (no memory map provided)`);
      }
    }
    if (!driver.dialogs) err('dialogs is missing (provide driver.memory or driver.dialogs)');
  }

  // patch
  if (!driver.patch) err('patch is missing');
  else for (const k of PATCH_REQUIRED) if (!isFn(driver.patch[k])) err(`patch.${k} must be a function`);

  // params
  if (!driver.params) err('params is missing');
  else {
    if (!Array.isArray(driver.params.list) || driver.params.list.length === 0) {
      err('params.list must be a non-empty array');
    } else {
      const seen = new Set();
      const getId = isFn(driver.params.getId) ? driver.params.getId : (p) => p.key;
      driver.params.list.forEach((p, i) => {
        if (!p || typeof p !== 'object') {
          err(`params.list[${i}] is not an object`);
          return;
        }
        let id;
        try {
          id = getId(p);
        } catch (e) {
          err(`params.list[${i}] getId threw: ${e.message}`);
          return;
        }
        if (id === undefined || id === null || id === '') err(`params.list[${i}] has no id (key)`);
        else if (seen.has(String(id))) err(`params.list has duplicate id ${id}`);
        else seen.add(String(id));
      });
    }
    for (const k of PARAMS_REQUIRED) if (!isFn(driver.params[k])) err(`params.${k} must be a function`);
  }

  // envelopes
  if (driver.envelopes !== undefined) {
    if (!Array.isArray(driver.envelopes)) err('envelopes must be an array');
    else {
      driver.envelopes.forEach((e, i) => {
        if (!e || typeof e.elementId !== 'string') err(`envelopes[${i}].elementId must be a string`);
        if (!e || !Array.isArray(e.keys) || e.keys.length !== 4) err(`envelopes[${i}].keys must be [a, d, s, r]`);
        if (!e || typeof e.max !== 'number') err(`envelopes[${i}].max must be a number`);
      });
    }
  }

  // initTemplates
  if (driver.initTemplates !== undefined && !Array.isArray(driver.initTemplates)) {
    err('initTemplates must be an array');
  }

  // midi
  if (!driver.midi) err('midi is missing');
  else for (const k of MIDI_REQUIRED) if (!isFn(driver.midi[k])) err(`midi.${k} must be a function`);

  // Behavioral smoke checks (only when the structural ones above passed).
  if (errors.length === 0) {
    try {
      const p = driver.patch.createDefault();
      if (!p) err('patch.createDefault() returned nothing');
      else {
        const c = driver.patch.clone(p);
        if (!c || c === p) err('patch.clone() must return a distinct copy');
        const first = driver.params.list[0];
        const id = (driver.params.getId || ((q) => q.key))(first);
        const v = driver.params.getValue(p, id);
        if (v === undefined) err(`params.getValue(default, ${id}) returned undefined`);
      }
    } catch (e) {
      err(`behavioral smoke check threw: ${e.message}`);
    }
  }

  return errors;
}

export function assertDriverContract(driver, label = 'driver') {
  const errors = checkDriverContract(driver, label);
  if (errors.length) {
    throw new Error(`Invalid editor driver:\n  - ${errors.join('\n  - ')}`);
  }
}
