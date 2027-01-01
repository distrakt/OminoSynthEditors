// Full DOM-mocked boot(), live Table 2 SysEx (incl. split-byte KLS), live SVG Algorithm Diagram,
// Operator Carrier/Modulator role styling, Inst #1-#8 cycle, Config #17 select, Single RAM/ROM & Edit Buffer Fetch,
// Bulk 48-voice Group Fetch, Read-Modify-Write Group/Single Store + Handshake ACK/Cancel, and Compare A/B test for FB01/app.js
import {
  SINGLE_VOICE_SYSEX_LEN,
  BANK_SYSEX_LEN,
  createInitPatch,
  createBankHeader,
  encodeSingleVoiceSysEx,
  encodeVoiceBankSysEx,
  decodeVoiceBankSysEx,
} from '../FB01/fb01-midi.js';

const root = '.';
const elementsById = new Map();

function makeEl(tag, id = '') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const children = [];
  const styleProps = {};
  let _innerHTML = '';
  const node = {
    tagName: tag.toUpperCase(),
    id,
    parentNode: null,
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) {
      _innerHTML = String(v);
      if (v === '') children.length = 0;
      else if (node.id === 'editor-root' && typeof v === 'string' && v.includes('<')) {
        registerHtml(v);
      }
    },
    title: '',
    type: '',
    min: '',
    max: '',
    step: '',
    role: '',
    draggable: false,
    open: false,
    dataset: {},
    children,
    style: {
      setProperty(k, v) { styleProps[k] = v; },
      width: '',
    },
    classList: {
      add(...c) { c.forEach((x) => classes.add(x)); },
      remove(...c) { c.forEach((x) => classes.delete(x)); },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c); else classes.add(c);
        } else if (force) classes.add(c); else classes.delete(c);
      },
      contains(c) { return classes.has(c); },
    },
    set className(v) {
      classes.clear();
      String(v).split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
    },
    get className() { return Array.from(classes).join(' '); },
    appendChild(child) {
      child.parentNode = node;
      children.push(child);
      if (child.id) elementsById.set(child.id, child);
      return child;
    },
    append(...items) { items.forEach((c) => node.appendChild(c)); },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
    },
    get firstElementChild() { return children[0] || null; },
    get lastElementChild() { return children[children.length - 1] || makeEl('span'); },
    closest(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : '';
      let cur = node;
      while (cur) {
        if (cls && cur.classList.contains(cls)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    removeEventListener(ev, fn) {
      if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
    },
    dispatchEvent(ev) { for (const fn of listeners[ev.type] || []) fn(ev); },
    querySelector(sel) {
      if (sel === '.status-text') return makeEl('span');
      if (sel === '.param-num') return makeEl('span');
      if (sel === '.subpanel-title') {
        if (!node._titleEl) node._titleEl = makeEl('h3');
        return node._titleEl;
      }
      if (sel === '.subpanel-toggle-label') return makeEl('span');
      if (sel.startsWith('[data-role=') || sel.startsWith('[data-action=')) return makeEl('button');
      return null;
    },
    querySelectorAll() { return []; },
    showModal() { node.open = true; },
    close() { node.open = false; },
    focus() {},
    blur() {},
    select() {},
    scrollIntoView() {},
    click() {},
    replaceWith() {},
    _listeners: listeners,
  };
  if (id) elementsById.set(id, node);
  return node;
}

function registerHtml(srcHtml) {
  for (const m of srcHtml.matchAll(/<([a-zA-Z0-9-]+)[^>]*\bid="([^"]+)"/g)) {
    makeEl(m[1], m[2]);
  }
}

const html = read(`${root}/FB01/index.html`);
registerHtml(html);

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.performance = { now: () => Date.now() };
const timers = [];
globalThis.setTimeout = (fn) => { timers.push(fn); return timers.length; };
globalThis.clearTimeout = () => {};

const sentMidi = [];
let midiInPort = { id: 'in-fb01', name: 'Yamaha FB-01', onmidimessage: null };
let midiOutPort = {
  id: 'out-fb01',
  name: 'Yamaha FB-01',
  send(bytes) { sentMidi.push(Array.from(bytes)); },
};

const winListeners = {};
const docListeners = {};

globalThis.window = {
  name: '',
  addEventListener: (ev, fn) => { (winListeners[ev] ||= []).push(fn); },
  removeEventListener: () => {},
};
globalThis.document = {
  hidden: false,
  hasFocus: () => true,
  activeElement: null,
  getElementById: (id) => elementsById.get(id) || null,
  querySelector: (sel) => {
    if (sel === '.synth-grid') return elementsById.get('synth-grid') || makeEl('main');
    if (sel.startsWith('label[for=')) return makeEl('label');
    return null;
  },
  querySelectorAll: () => [],
  createElement: (tag) => makeEl(tag),
  addEventListener: (ev, fn) => { (docListeners[ev] ||= []).push(fn); },
};
globalThis.navigator = {
  requestMIDIAccess: async () => ({
    inputs: new Map([[midiInPort.id, midiInPort]]),
    outputs: new Map([[midiOutPort.id, midiOutPort]]),
    onstatechange: null,
  }),
};
globalThis.indexedDB = {
  open() {
    const req = {};
    Promise.resolve().then(() => req.onerror?.());
    return req;
  },
};

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}
function flushTimers() {
  while (timers.length) {
    const fn = timers.shift();
    try { fn(); } catch { /* ignore stale timeout */ }
  }
}

await import('../FB01/app.js');
for (let i = 0; i < 12; i++) await Promise.resolve();

// 1. Boot sanity: window.name, algorithm SVG, Carrier/Modulator classes, 7 fetch banks & 2 store banks
assert(window.name === 'omino-synth-editor-fb01', `Expected window.name=omino-synth-editor-fb01, got ${window.name}`);
assert(elementsById.get('svg-fb01-alg').innerHTML.includes('OP4'), 'Algorithm SVG not rendered on boot');
assert(elementsById.get('subpanel-op1').classList.contains('subpanel-amp'), 'Init Alg 5: OP1 must be Carrier (green)');
assert(elementsById.get('subpanel-op3').classList.contains('subpanel-amp'), 'Init Alg 5: OP3 must be Carrier (green)');
assert(elementsById.get('subpanel-op4').classList.contains('subpanel-osc'), 'Init Alg 5: OP4 must be Modulator (red)');
assert(elementsById.get('subpanel-op2').classList.contains('subpanel-osc'), 'Init Alg 5: OP2 must be Modulator (red)');
assert(elementsById.get('store-bank-select').children.length === 2, 'Store dialog must offer only 2 RAM banks');
assert(elementsById.get('fetch-bank-select').children.length === 7, 'Fetch dialog must offer all 7 banks (2 RAM + 5 ROM)');
assert(elementsById.get('ram-group-select').children.length === 6, 'Expected 6 RAM group ranges (3 per bank)');

// Switch Fetch bank to ROM 1 (bank 2) -> verify dynamic ROM voice names appear
const fetchBankSel = elementsById.get('fetch-bank-select');
const fetchPatchSel = elementsById.get('fetch-patch-select');
fetchBankSel.value = '2';
fetchBankSel.dispatchEvent({ type: 'change' });
assert(fetchPatchSel.children[0].textContent.includes('Brass'), `Expected ROM 3-01 Brass, got "${fetchPatchSel.children[0].textContent}"`);

// 2. Live Algorithm edit -> sends 9B Table 2 SysEx for $0C (param 4CH) and updates Carrier/Modulator roles
sentMidi.length = 0;
const algSlider = elementsById.get('param-alg');
algSlider.value = '7'; // Alg 8: all 4 carriers
algSlider.dispatchEvent({ type: 'change' });
assert(sentMidi.length === 1 && sentMidi[0].length === 9 && sentMidi[0][4] === 0x18 && sentMidi[0][5] === 0x4c, 'Alg Table 2 SysEx mismatch');
assert(elementsById.get('subpanel-op4').classList.contains('subpanel-amp'), 'Alg 8: OP4 must switch to Carrier (green)');

// 3. Split-byte KLS Curve edit -> sends TWO 9B Table 2 SysEx frames ($51 and $53)
sentMidi.length = 0;
const ddOp4 = elementsById.get('ctrl-dd-op4');
const klsRow = ddOp4.children.find((r) => r.children?.[1]?.children?.some((b) => b.textContent === '-Exp'));
assert(klsRow, 'Missing KLS Curve segmented row in ctrl-dd-op4');
const klsBtn2 = klsRow.children[1].children.find((b) => b.textContent === '-Exp'); // '-Exp' (value 2)
klsBtn2.dispatchEvent({ type: 'click' });
assert(sentMidi.length === 2 && sentMidi[0][5] === 0x51 && sentMidi[1][5] === 0x53, 'Split-byte KLS Curve must emit 2 Table 2 frames ($51 and $53)');

// 4. Hero status pill appears when Deep Dive param (op4_d2r) is non-default
const d2rSlider = elementsById.get('param-op4_d2r');
d2rSlider.value = '12';
d2rSlider.dispatchEvent({ type: 'change' });
assert(elementsById.get('pills-op4').children.length > 0, 'Expected non-default D2R Hero pill on OP 4');

// 5. Cycle Target Instrument (#1 -> #2) & verify Edit Buffer Resend uses 09H (08+1)
const instBtn = elementsById.get('btn-inst-toggle');
instBtn.dispatchEvent({ type: 'click' });
assert(instBtn.textContent === 'Inst: #2', `Expected Inst: #2, got "${instBtn.textContent}"`);
sentMidi.length = 0;
elementsById.get('btn-resend').dispatchEvent({ type: 'click', altKey: false });
assert(sentMidi.length === 1 && sentMidi[0].length === SINGLE_VOICE_SYSEX_LEN && sentMidi[0][4] === 0x09, 'Inst #2 Resend expected 139B frame with 09H');

// Cycle back to #1
for (let i = 0; i < 7; i++) instBtn.dispatchEvent({ type: 'click' });
assert(instBtn.textContent === 'Inst: #1', 'Expected wrap back to Inst: #1');

// 6. Select Config #17 helper button -> sends Table 3 ($10 $22 $10)
sentMidi.length = 0;
elementsById.get('btn-select-cfg17').dispatchEvent({ type: 'click' });
assert(sentMidi.length === 1 && sentMidi[0].length === 8 && sentMidi[0][4] === 0x10 && sentMidi[0][5] === 0x22 && sentMidi[0][6] === 0x10, 'Config #17 SysEx invalid');

// 7. Compare A/B & Revert + 1-Op Sine shortcut
elementsById.get('btn-compare-scratch').dispatchEvent({ type: 'click' });
assert(elementsById.get('synth-grid').classList.contains('editor-comparing'), 'Compare should lock synth-grid');
elementsById.get('btn-compare-scratch').dispatchEvent({ type: 'click' });
elementsById.get('btn-revert-scratch').dispatchEvent({ type: 'click' });
assert(elementsById.get('origin-dirty').classList.contains('hidden'), 'Revert should clear dirty state');

elementsById.get('btn-one-osc-mode').dispatchEvent({ type: 'click' });
assert(elementsById.get('action-status').textContent.includes('1-Op Sine'), '1-Op Sine status missing');
elementsById.get('btn-revert-scratch').dispatchEvent({ type: 'click' });

// 8. Single ROM Fetch (ROM Bank 3, Voice 07 NewEP) -> sends Bank+Voice Table 1 + 28H request -> handles 139B reply
fetchBankSel.value = '2';
fetchBankSel.dispatchEvent({ type: 'change' });
fetchPatchSel.value = '6'; // 3-07 NewEP
sentMidi.length = 0;
elementsById.get('btn-fetch-confirm').dispatchEvent({ type: 'click' });
for (let i = 0; i < 6; i++) await Promise.resolve();
assert(sentMidi.length === 2 && sentMidi[0][5] === 0x04 && sentMidi[0][6] === 2 && sentMidi[1][5] === 0x05 && sentMidi[1][6] === 6, 'Single Fetch Bank/Voice Table 1 mismatch');
flushTimers(); // triggers 25ms delayed 28H request
assert(sentMidi.length === 3 && sentMidi[2][4] === 0x28, 'Single Fetch 28H Edit Buffer request missing');

const romReplyPatch = createInitPatch('ep');
romReplyPatch.name = 'NewEP  ';
midiInPort.onmidimessage({ data: encodeSingleVoiceSysEx(romReplyPatch, { channel: 1, instrument: 0 }) });
assert(elementsById.get('origin-label').textContent.includes('ROM 3-07'), `Expected ROM 3-07 origin, got "${elementsById.get('origin-label').textContent}"`);
assert(elementsById.get('led-preset-num').textContent === '3-07', `Expected LED 3-07, got "${elementsById.get('led-preset-num').textContent}"`);

// 9. Bulk 16-slot Group Fetch (1 single 48-voice request -> populates 16 slots & caches Bank 1)
const hwVoices = Array.from({ length: 48 }, (_, i) => {
  const p = createInitPatch('saw');
  p.name = `HW${String(i + 1).padStart(2, '0')}   `;
  return p;
});
const hwBank1Syx = encodeVoiceBankSysEx(0, hwVoices, { channel: 1, header: createBankHeader('HWBANK1 ') });

sentMidi.length = 0;
const fetchGroupP = (async () => {
  elementsById.get('btn-fetch-bank').dispatchEvent({ type: 'click' });
})();
for (let i = 0; i < 8; i++) await Promise.resolve();
assert(sentMidi.length === 1 && sentMidi[0][4] === 0x20 && sentMidi[0][5] === 0x00 && sentMidi[0][6] === 0x00, 'Group Fetch must send single Bank 1 request (20 00 00)');
midiInPort.onmidimessage({ data: hwBank1Syx });
for (let i = 0; i < 60; i++) await Promise.resolve();
await fetchGroupP;
assert(elementsById.get('action-status').textContent.includes('Fetched 16/16'), `Group Fetch status mismatch: "${elementsById.get('action-status').textContent}"`);

// 10. Read-Modify-Write Single-Slot Store (preserves untouched slot #48 in Bank 1!) + Cancel (04H) error handling
elementsById.get('hw-name-input').value = 'MyLead';
elementsById.get('hw-name-input').dispatchEvent({ type: 'input' });
sentMidi.length = 0;
elementsById.get('btn-store-origin').dispatchEvent({ type: 'click' });
for (let i = 0; i < 6; i++) await Promise.resolve();
// RMW first requests Bank 1
assert(sentMidi.length === 1 && sentMidi[0][4] === 0x20 && sentMidi[0][6] === 0x00, 'RMW Store must first request Bank 1');
midiInPort.onmidimessage({ data: hwBank1Syx });
for (let i = 0; i < 6; i++) await Promise.resolve();
// Then sends 6,363B Bank 1 dump with slot 0 = "MyLead" and slot 47 STILL "HW48"!
assert(sentMidi.length === 2 && sentMidi[1].length === BANK_SYSEX_LEN, `RMW Store expected 6,363B bank dump, got ${sentMidi[1]?.length}`);
const storedDec = decodeVoiceBankSysEx(new Uint8Array(sentMidi[1]));
assert(storedDec && storedDec.checksumOk, 'RMW Bank dump checksum failed');
assert(storedDec.voices[0].patch.name === 'MyLead', `Expected stored slot 0 = MyLead, got "${storedDec.voices[0].patch.name}"`);
assert(storedDec.voices[47].patch.name === 'HW48', `RMW clobbered untouched slot 48: got "${storedDec.voices[47].patch.name}"`);
assert(storedDec.bankName === 'HWBANK1', `RMW clobbered bank header name: got "${storedDec.bankName}"`);

// Reply with ACK (02H)
midiInPort.onmidimessage({ data: new Uint8Array([0xf0, 0x43, 0x60, 0x02, 0xf7]) });
for (let i = 0; i < 6; i++) await Promise.resolve();
assert(elementsById.get('action-status').textContent.includes('Stored'), `Expected Stored status after ACK, got "${elementsById.get('action-status').textContent}"`);

// Test Cancel (04H Memory Protect ON) handling
elementsById.get('hw-name-input').value = 'ProtTst';
elementsById.get('hw-name-input').dispatchEvent({ type: 'input' });
sentMidi.length = 0;
elementsById.get('btn-store-origin').dispatchEvent({ type: 'click' });
for (let i = 0; i < 6; i++) await Promise.resolve();
midiInPort.onmidimessage({ data: hwBank1Syx });
for (let i = 0; i < 6; i++) await Promise.resolve();
midiInPort.onmidimessage({ data: new Uint8Array([0xf0, 0x43, 0x60, 0x04, 0xf7]) });
for (let i = 0; i < 6; i++) await Promise.resolve();
flushTimers();
assert(elementsById.get('action-status').textContent.includes('Memory Protect'), `Cancel 04H should report Memory Protect ON, got "${elementsById.get('action-status').textContent}"`);

print('ALL FB-01 BOOT & INTERACTION TESTS PASSED (Alg SVG, Carrier/Mod roles, split KLS, Inst #1-#8, Config #17, ROM/Group Fetch, RMW Bank Store & ACK/Cancel)');
