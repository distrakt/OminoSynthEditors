// Checks every real synth driver against the driver contract.
// Run via tests/run_all.sh, which builds a throwaway shadow copy of the repo whose
// editor-engine.js is patched to hand each driver to globalThis.__captureDriver
// (and skip all DOM work). The real common/ code is never modified.
import { checkDriverContract } from './driver-contract.mjs';

const shadow = arguments[0];
if (!shadow) throw new Error('usage: jsc -m verify_all_drivers_contract.mjs -- <shadow-dir>');

const SYNTHS = ['Max', 'Matrix1000', 'Pro800', 'Blofeld', 'K4r', 'XD5', 'DeepMind12', 'JP8000'];

// Minimal globals so synth app.js top-level code can load.
globalThis.window = { name: '', addEventListener() {} };
globalThis.document = { getElementById: () => null, addEventListener() {}, querySelector: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.navigator = {};

let total = 0;
let problems = [];
for (const synth of SYNTHS) {
  const captured = [];
  globalThis.__captureDriver = (d, label) => captured.push([label || d?.meta?.synthName || synth, d]);
  await import(`${shadow}/${synth}/app.js`);
  if (captured.length === 0) problems.push(`${synth}: no driver was captured`);
  for (const [label, driver] of captured) {
    total++;
    for (const e of checkDriverContract(driver, `${synth}:${label}`)) problems.push(e);
  }
}

if (problems.length) {
  print(problems.join('\n'));
  throw new Error(`driver contract violations: ${problems.length}`);
}
print(`OK: ${total} drivers (${SYNTHS.length} editors) satisfy the driver contract.`);
