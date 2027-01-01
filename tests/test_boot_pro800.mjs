// Full DOM-mocked boot() + Follow Knobs test for Pro800/app.js
const root = '.';
const elementsById = new Map();
const containers = new Map();

function makeEl(tag, id = '') {
  const listeners = {};
  const attrs = {};
  const classes = new Set();
  const children = [];
  const styleProps = {};
  const node = {
    tagName: tag.toUpperCase(),
    id,
    value: '',
    checked: false,
    disabled: false,
    textContent: '',
    _innerHTML: '',
    get innerHTML() { return node._innerHTML; },
    set innerHTML(v) {
      node._innerHTML = String(v);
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
      children.push(child);
      if (child.id) elementsById.set(child.id, child);
      return child;
    },
    append(...items) { items.forEach((c) => node.appendChild(c)); },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
    },
    get lastElementChild() { return children[children.length - 1] || makeEl('span'); },
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    addEventListener(ev, fn) {
      (listeners[ev] ||= []).push(fn);
    },
    removeEventListener(ev, fn) {
      if (listeners[ev]) listeners[ev] = listeners[ev].filter((f) => f !== fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners[ev.type] || []) fn(ev);
    },
    querySelector(sel) {
      if (sel === '.status-text') return makeEl('span');
      if (sel.startsWith('[data-role=') || sel.startsWith('[data-action=')) return makeEl('button');
      return null;
    },
    querySelectorAll() { return []; },
    showModal() { node.open = true; },
    close() { node.open = false; },
    focus() {},
    blur() {},
    select() {},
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
  for (const m of srcHtml.matchAll(/data-section="([^"]+)"\s+data-group="([^"]+)"/g)) {
    const key = `${m[1]}::${m[2]}`;
    containers.set(key, makeEl('div'));
  }
}

const html = read(`${root}/Pro800/index.html`);
registerHtml(html);

const storage = new Map();
globalThis.localStorage = {
  getItem: (k) => (storage.has(k) ? storage.get(k) : null),
  setItem: (k, v) => storage.set(k, String(v)),
  removeItem: (k) => storage.delete(k),
};
globalThis.performance = { now: () => Date.now() };
const rafQueue = [];
globalThis.requestAnimationFrame = (fn) => {
  rafQueue.push(fn);
  return rafQueue.length;
};
globalThis.setTimeout = () => 1;
globalThis.clearTimeout = () => {};

const sentMidi = [];
let midiInPort = { id: 'in-1', name: 'PRO-800', onmidimessage: null };
let midiOutPort = {
  id: 'out-1',
  name: 'PRO-800',
  send(bytes) { sentMidi.push(Array.from(bytes)); },
};

globalThis.window = {
  name: '',
  addEventListener() {},
};
globalThis.document = {
  body: makeEl('body'),
  activeElement: null,
  hidden: false,
  getElementById(id) { return elementsById.get(id) || null; },
  createElement(tag) { return makeEl(tag); },
  querySelector(sel) {
    const m = sel.match(/\[data-section="([^"]+)"\]\[data-group="([^"]+)"\]/);
    if (m) return containers.get(`${m[1]}::${m[2]}`) || null;
    if (sel === 'label[for="chk-kbd-play"]') return makeEl('label');
    return null;
  },
  querySelectorAll() { return []; },
  addEventListener() {},
};
globalThis.navigator = {
  requestMIDIAccess: async () => ({
    inputs: new Map([[midiInPort.id, midiInPort]]),
    outputs: new Map([[midiOutPort.id, midiOutPort]]),
    onstatechange: null,
  }),
};

await import('../Pro800/app.js');

await Promise.resolve();
await Promise.resolve();
await Promise.resolve();

let totalControls = 0;
for (const [, c] of containers) totalControls += c.children.length;

const slotList = elementsById.get('bank-slot-list');
const ramSelect = elementsById.get('ram-group-select');
const chSelect = elementsById.get('midi-channel');
const sysexPreview = elementsById.get('sysex-hex-preview');

if (totalControls !== 64) throw new Error(`Expected 64 rendered controls, got ${totalControls}`);
if (slotList.children.length !== 20) throw new Error(`Expected 20 sidebar slots, got ${slotList.children.length}`);
if (ramSelect.children.length !== 20) throw new Error(`Expected 20 RAM groups, got ${ramSelect.children.length}`);
if (chSelect.children.length !== 16) throw new Error(`Expected 16 MIDI channels, got ${chSelect.children.length}`);
if (!sysexPreview.textContent.startsWith('F0 00 20 32 00 01 24 00 78 0F 03')) {
  throw new Error(`Unexpected SysEx preview header: ${sysexPreview.textContent.slice(0, 40)}`);
}

// Fresh boot starts calm before any edits
if (elementsById.get('bank-synth-strip-text').textContent !== 'Fetch ← Synth or Open…') {
  throw new Error(`Expected fresh calm strip "Fetch ← Synth or Open…", got "${elementsById.get('bank-synth-strip-text').textContent}"`);
}

// Smoke-test Hardware Self-Test modal open, scope planning, defaults, and close
const selftestDlg = elementsById.get('selftest-dialog');
const btnOpenSelftest = elementsById.get('btn-open-selftest');
if (!selftestDlg || !btnOpenSelftest) {
  throw new Error('Missing #selftest-dialog or #btn-open-selftest in chrome');
}
btnOpenSelftest.dispatchEvent({ type: 'click' });
await Promise.resolve();
await Promise.resolve();
await Promise.resolve();
if (!selftestDlg.open) throw new Error('Expected #selftest-dialog to open on click');
if (elementsById.get('selftest-title').textContent !== 'Pro-800 — Hardware Self-Test') {
  throw new Error(`Unexpected selftest title: "${elementsById.get('selftest-title').textContent}"`);
}
if (!elementsById.get('chk-selftest-roundtrip').checked || !elementsById.get('chk-selftest-audible').checked) {
  throw new Error('Expected round-trip and audible self-test checkboxes checked by default');
}
if (elementsById.get('chk-selftest-whole').checked || !elementsById.get('chk-selftest-whole').disabled) {
  throw new Error('Expected whole-patch checkbox unchecked & disabled on Pro-800 (no Edit Buffer read)');
}
const stScope = elementsById.get('selftest-scope').textContent;
if (!stScope.includes('64 live parameters')) {
  throw new Error(`Unexpected selftest scope text: "${stScope}"`);
}
const stSlotsNote = elementsById.get('selftest-slots-note').textContent;
if (!stSlotsNote.includes('D97, D98')) {
  throw new Error(`Unexpected selftest slots note: "${stSlotsNote}"`);
}
if (elementsById.get('btn-selftest-run').disabled) {
  throw new Error('Expected Run Self-Test button enabled with MIDI In/Out connected');
}
elementsById.get('btn-selftest-close').dispatchEvent({ type: 'click' });
if (selftestDlg.open) throw new Error('Expected #selftest-dialog to close on Cancel click');

// Verify Follow Knobs: incoming CC 15 (VCF Cutoff MSB=64) scales 7-bit cleanly & never echoes back!
const sentBefore = sentMidi.length;
midiInPort.onmidimessage({ data: new Uint8Array([0xB0, 15, 64]) });
while (rafQueue.length) rafQueue.shift()();
const cutoffInput = elementsById.get('param-vcfCutoff');
const expectedMsbOnly = Math.round((64 * 16383) / 127);
if (Number(cutoffInput.value) !== expectedMsbOnly) {
  throw new Error(`Follow Knobs 7-bit MSB expected ${expectedMsbOnly}, got ${cutoffInput.value}`);
}
// Incoming Pro-800 11-bit LSB (CC 87=32) applies (u16 & 0xF000) | (32 << 5) -> 0x8400 -> 8448
midiInPort.onmidimessage({ data: new Uint8Array([0xB0, 87, 32]) });
while (rafQueue.length) rafQueue.shift()();

if (sentMidi.length !== sentBefore) {
  throw new Error('Follow Knobs echoed MIDI back out!');
}
if (Number(cutoffInput.value) !== 8448) {
  throw new Error(`Follow Knobs 11-bit LSB expected 8448, got ${cutoffInput.value}`);
}

// Verify CC 80 Subdivision guard: standalone CC 80 without recent CC 8 must NOT alter Osc A Freq
const freqABefore = elementsById.get('param-freqA').value;
midiInPort.onmidimessage({ data: new Uint8Array([0xB0, 80, 0x06]) });
while (rafQueue.length) rafQueue.shift()();
if (elementsById.get('param-freqA').value !== freqABefore) {
  throw new Error('Standalone CC 80 altered Osc A Freq!');
}

// Verify Firmware 1.4.6 version response handling
midiInPort.onmidimessage({ data: new Uint8Array([0xF0, 0x00, 0x20, 0x32, 0x00, 0x01, 0x24, 0x00, 0x09, 0x00, 0x01, 0x04, 0x06, 0xF7]) });
if (elementsById.get('fw-label').textContent !== 'FW 1.4.6') {
  throw new Error(`Expected FW 1.4.6 label, got ${elementsById.get('fw-label').textContent}`);
}

// Verify Follow Knobs toggle persists in localStorage
const chkFollow = elementsById.get('chk-follow-knobs');
chkFollow.checked = false;
chkFollow.dispatchEvent({ type: 'change' });
const savedPrefs = JSON.parse(storage.get('behringer-pro800-editor-prefs-v1'));
if (savedPrefs.followKnobs !== false) {
  throw new Error('followKnobs pref was not persisted!');
}

// Verify unified filename bar & two-column Option C dot matrix
const docDot = elementsById.get('bank-doc-dot');
const nameInput = elementsById.get('bank-name-input');
const synthStrip = elementsById.get('bank-synth-strip-text');
if (!docDot || !docDot.classList.contains('unlinked')) {
  throw new Error(`Expected unlinked grey doc-dot on unlinked group, got ${docDot?.className}`);
}
if (!nameInput || nameInput.value !== 'pro800-a00-a19.json' || !nameInput.classList.contains('unlinked')) {
  throw new Error(`Expected unlinked pro800-a00-a19.json filename, got "${nameInput?.value}" (${nameInput?.className})`);
}
if (synthStrip.textContent !== '1 not in synth') {
  throw new Error(`Expected "1 not in synth" after Follow Knobs edit on slot 0, got "${synthStrip.textContent}"`);
}

// Verify Option-click on Synth dot stores single slot immediately to Pro-800 and wakes that row up
const row0 = slotList.children[0];
const meta0 = row0.children[2];
const dotsWrap0 = meta0.children[1];
const synthDotBtn0 = dotsWrap0.children[1];
const sentBeforeSingle = sentMidi.length;
synthDotBtn0.dispatchEvent({ type: 'click', altKey: true, stopPropagation() {} });
if (sentMidi.length !== sentBeforeSingle + 1 || sentMidi[sentMidi.length - 1].length !== 210) {
  throw new Error(`Expected 1 single-slot 210B SysEx store, got ${sentMidi.length - sentBeforeSingle} messages`);
}
if (elementsById.get('bank-synth-strip-text').textContent !== '✓ 1 slot synced') {
  throw new Error(`Expected "✓ 1 slot synced" after single store, got "${elementsById.get('bank-synth-strip-text').textContent}"`);
}

// Verify Osc A Pitch Mode change updates Freq A readout, Hero pill & immediately re-sends CC 8
const pillsVcoA = elementsById.get('pills-vcoa');
const pillsGlobal = elementsById.get('pills-global');
const pillsLfo = elementsById.get('pills-lfo');
const pillsVcf = elementsById.get('pills-vcf');
const pillsVcfEnv = elementsById.get('pills-vcf-env');
const pillsVca = elementsById.get('pills-vca');
for (const [label, el] of [
  ['vcoa', pillsVcoA], ['global', pillsGlobal], ['lfo', pillsLfo],
  ['vcf', pillsVcf], ['vcf-env', pillsVcfEnv], ['vca', pillsVca],
]) {
  if (!el || el.children.length !== 0) {
    throw new Error(`Expected 0 pills on /saw Init for ${label}, got ${el?.children.length}`);
  }
}
const freqAInput = elementsById.get('param-freqA');
freqAInput.value = '11704';
freqAInput.dispatchEvent({ type: 'change' });
const vcoaContainer = containers.get('osc::vcoa');
const freqAValSpan = vcoaContainer.children[0].children[0].children[1];
if (freqAValSpan.textContent !== '+5.00 (5B7) 714') {
  throw new Error(`Expected Semi Freq A readout "+5.00 (5B7) 714", got "${freqAValSpan.textContent}"`);
}
const voiceContainer = containers.get('deep-env::voice');
const oscAModeRow = voiceContainer.children[3]; // voiceSpread, glideMode, keyTrackRef, oscAMode
const octBtn = oscAModeRow.children[1].children[2]; // 0=Free, 1=Semi, 2=Oct, 3=Fixed
const sentBeforeMode = sentMidi.length;
octBtn.dispatchEvent({ type: 'click' });
if (freqAValSpan.textContent !== '+24.00 (5B7) 714') {
  throw new Error(`Expected Oct Freq A readout "+24.00 (5B7) 714", got "${freqAValSpan.textContent}"`);
}
if (pillsVcoA.children.length !== 1 || pillsVcoA.children[0].textContent !== 'Oct') {
  throw new Error(`Expected VCO A Hero pill "Oct", got ${pillsVcoA.children.map((c) => c.textContent)}`);
}
const modeMsgs = sentMidi.slice(sentBeforeMode);
if (modeMsgs.length < 2 || modeMsgs[0][1] !== 68 || modeMsgs[0][2] !== 0x40 || modeMsgs[1][1] !== 8) {
  throw new Error(`Expected CC 68=0x40 followed by CC 8 re-send on Pitch Mode change, got ${JSON.stringify(modeMsgs)}`);
}

// Verify Deep Dive pills light up on Arp + Voice Spread + Slow Filter Env
const spreadBtn = elementsById.get('param-voiceSpread');
spreadBtn.dispatchEvent({ type: 'click' });
const perfContainer = containers.get('deep-expr::perf');
const arpRow = perfContainer.children[4]; // pbTarget, pbRange, modWheelTarget, modWheelAmt, arpMode
arpRow.children[1].children[1].dispatchEvent({ type: 'click' }); // 1 = Up
const globalLabels = pillsGlobal.children.map((c) => c.textContent);
if (!globalLabels.includes('Spread') || !globalLabels.includes('Arp: Up')) {
  throw new Error(`Expected Global pills Spread & Arp: Up, got ${JSON.stringify(globalLabels)}`);
}
const deepEnvContainer = containers.get('deep-env::env');
const feSpeedRow = deepEnvContainer.children[1]; // feShape, feSpeed
feSpeedRow.children[1].children[1].dispatchEvent({ type: 'click' }); // 1 = Slow
if (pillsVcfEnv.children.length !== 1 || pillsVcfEnv.children[0].textContent !== 'Slow') {
  throw new Error(`Expected Filter Env pill "Slow", got ${pillsVcfEnv.children.map((c) => c.textContent)}`);
}

print(`PRO-800 BOOT & FOLLOW-KNOBS PASSED: totalControls=${totalControls}, sidebarSlots=${slotList.children.length}, ramGroups=${ramSelect.children.length}, chOpts=${chSelect.children.length}`);
