// Unit tests for tests/driver-contract.mjs (negative cases against a toy driver).
// The real drivers are checked by verify_all_drivers_contract.mjs.
import { checkDriverContract, assertDriverContract } from './driver-contract.mjs';

let failed = 0;
function check(name, cond) {
  if (!cond) {
    failed++;
    print(`FAIL: ${name}`);
  }
}

function toyDriver() {
  const PARAMS = [{ key: 'cutoff' }, { key: 'res' }];
  return {
    meta: { synthName: 'Toy', filePrefix: 'toy', prefsStorageKey: 'toy-v1' },
    bankStore: { module: { createEmptySlot: () => ({}) } },
    memory: { addressing: {}, dialogs: {} },
    patch: {
      createDefault: () => ({ cutoff: 0, res: 0, name: '' }),
      clone: (p) => ({ ...p }),
      setName: (p, n) => { p.name = n; },
      encodeSingleSyx: () => [],
      encodePreviewSyx: () => [],
    },
    params: {
      list: PARAMS,
      getValue: (p, id) => p[id],
      setValue: (p, id, v) => { p[id] = v; return v; },
      formatValue: (_p, v) => String(v),
      getBadgeText: (p) => p.key,
    },
    envelopes: [{ elementId: 'env-amp', max: 127, color: 'green', keys: ['a', 'd', 's', 'r'] }],
    initTemplates: [],
    midi: Object.fromEntries(
      ['encodeParamMessages', 'sendLiveScratch', 'storeSlotToHardware', 'requestPatch',
        'selectOnSynth', 'matchGroupFetchReply', 'extractFetchedSlot', 'onMidiMessage'].map((k) => [k, () => null])
    ),
  };
}

// Positive: the toy driver is valid.
check('toy driver is valid', checkDriverContract(toyDriver(), 'toy').length === 0);

// Negative: each mutation yields an error that names the offending path.
const mutations = [
  ['meta.synthName', (d) => { delete d.meta.synthName; }],
  ['bankStore.module.createEmptySlot', (d) => { delete d.bankStore.module.createEmptySlot; }],
  ['memory.addressing', (d) => { delete d.memory.addressing; }],
  ['patch.clone', (d) => { delete d.patch.clone; }],
  ['patch.encodePreviewSyx', (d) => { d.patch.encodePreviewSyx = 5; }],
  ['params.getBadgeText', (d) => { delete d.params.getBadgeText; }],
  ['params.list has duplicate id', (d) => { d.params.list.push({ key: 'cutoff' }); }],
  ['params.list must be a non-empty array', (d) => { d.params.list = []; }],
  ['midi.requestPatch', (d) => { delete d.midi.requestPatch; }],
  ['midi.onMidiMessage', (d) => { d.midi.onMidiMessage = null; }],
  ['envelopes[0].keys', (d) => { d.envelopes[0].keys = ['a', 'd']; }],
  ['patch.clone() must return a distinct copy', (d) => { d.patch.clone = (p) => p; }],
  ['midi is missing', (d) => { delete d.midi; }],
];
for (const [needle, mutate] of mutations) {
  const d = toyDriver();
  mutate(d);
  const errs = checkDriverContract(d, 'toy');
  check(`mutation "${needle}" detected`, errs.some((e) => e.includes(needle)));
}

// assertDriverContract throws with all problems listed.
let threw = '';
try {
  const d = toyDriver();
  delete d.midi.requestPatch;
  delete d.patch.clone;
  assertDriverContract(d, 'toy');
} catch (e) {
  threw = e.message;
}
check('assertDriverContract throws listing every problem', threw.includes('midi.requestPatch') && threw.includes('patch.clone'));

check('non-object driver rejected', checkDriverContract(null, 'x').length === 1);

if (failed) {
  print(`driver-contract: ${failed} failure(s)`);
  throw new Error('driver contract tests failed');
}
print('OK: driver contract validator (positive + negative cases) passed.');
