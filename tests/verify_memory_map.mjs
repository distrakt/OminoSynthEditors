import { createMemoryMap } from '../common/memory-map.js';

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
}

// Minimal DOM mock for testing dialog pickers
function makeFakeSelect() {
  const listeners = new Map();
  const el = {
    tagName: 'SELECT',
    children: [],
    value: '',
    textContent: '',
    label: '',
    get options() {
      return this.children;
    },
    set innerHTML(v) {
      if (v === '') this.children = [];
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    emit(type) {
      listeners.get(type)?.({ target: el });
    },
  };
  return el;
}

globalThis.document = {
  createElement(tag) {
    return makeFakeSelect(tag);
  },
};

function makeFakeCtx(ids, { origin, workingBank }) {
  const map = new Map(ids.map((id) => [id, makeFakeSelect()]));
  return {
    map,
    ctx: {
      byId: (id) => map.get(id) || null,
      state: { origin, workingBank },
    },
  };
}

// 1. 1D + ROM + trailing Scratch (e.g., 00..79 ROM, 80..98 User, 99 Scratch)
{
  const mem = createMemoryMap({
    totalSlots: 100,
    slotKind: ({ id }) => (id < 80 ? 'rom' : id === 99 ? 'scratch' : 'user'),
    formatCode: ({ id }) => `#${String(id).padStart(2, '0')}`,
    formatNumText: ({ id }) => String(id).padStart(2, '0'),
    rangeInfo: { shortLabel: '80–98', label: '80–98' },
    nonSlotLed: { digits: '--', scratchBadge: 'SCR', badgeClass: 'scr' },
    formatFetchLabel: (s) => `Preset ${s.code}`,
  });

  assert(!mem.is2D && mem.totalSlots === 100, '1D totalSlots=100');
  assert(mem.userSlots.length === 19 && mem.userSlots[0].id === 80 && mem.userSlots[18].id === 98, '1D userSlots 80..98');
  assert(mem.romSlots.length === 80 && mem.slotById(99).kind === 'scratch', '1D ROM + scratch classification');
  assert(mem.addressing.ranges === null, 'Single-group 1D should expose ranges=null');

  const bank = { groupId: 0, slots: Array.from({ length: 19 }, (_, i) => ({ name: i === 0 ? 'Saw' : '', empty: i > 0, patch: { name: 'Saw' } })) };
  assert(mem.addressing.getSlotMeta(bank, 0).code === '#80', '1D slot 0 -> #80');
  assert(mem.addressing.getSlotMeta(bank, 18).addr.id === 98, '1D slot 18 -> id 98');
  assert(mem.addressing.isWritableOrigin(mem.makeSlotOrigin(80, 'Saw')), '#80 is writable');
  assert(!mem.addressing.isWritableOrigin(mem.makeSlotOrigin(42, 'Brass')), 'ROM #42 is not writable');
  assert(!mem.addressing.isWritableOrigin(mem.makeSlotOrigin(99, 'Scratch')), 'Scratch #99 is not writable');
  assert(mem.addressing.formatOriginLed(mem.makeSlotOrigin(42)).badge === 'ROM', 'ROM LED badge');

  const { map, ctx } = makeFakeCtx(['store-slot-select', 'fetch-preset-select'], {
    origin: mem.makeNonSlotOrigin('init', 'Init'),
    workingBank: bank,
  });
  mem.dialogs.populateStaticSelects(ctx);
  assert(map.get('store-slot-select').children.length === 19, '1D Store picker must have 19 user slots only');
  assert(map.get('fetch-preset-select').children.length === 2, '1D Fetch picker with ROM must create 2 optgroups');
  assert(map.get('fetch-preset-select').children[0].children.length === 20, 'User optgroup has 80..99 (19 user + 1 scratch)');
  assert(map.get('fetch-preset-select').children[1].children.length === 80, 'ROM optgroup has 00..79');

  // Non-writable origin -> prepareStoreDialog picks first empty slot (idx 1 -> #81)
  mem.dialogs.prepareStoreDialog(ctx);
  assert(map.get('store-slot-select').value === '81', `Expected first empty slot 81, got ${map.get('store-slot-select').value}`);
  assert(mem.dialogs.readStoreDialogTarget().addr.id === 81, 'readStoreDialogTarget returns id=81');

  // Guard against reading scratch slot 99 in store dialog
  map.get('store-slot-select').value = '99';
  assert(mem.dialogs.readStoreDialogTarget().addr.id === 80, 'Store dialog must refuse non-user slot 99');

  map.get('fetch-preset-select').value = '12';
  const fetchT = mem.dialogs.readFetchDialogTarget();
  assert(fetchT.id === 12 && fetchT.label === 'Preset #12', `Unexpected fetch target: ${JSON.stringify(fetchT)}`);
}

// 2. 2D + ROM banks (Banks 0-1 user, Banks 2-9 ROM, 20-slot groups)
{
  const mem = createMemoryMap({
    banks: 10,
    patchesPerBank: 100,
    slotKind: ({ bank }) => (bank <= 1 ? 'user' : 'rom'),
    formatCode: ({ bank, patchNum }) => `#${String(bank * 100 + patchNum).padStart(3, '0')}`,
    formatNumText: ({ bank, patchNum }) => String(bank * 100 + patchNum).padStart(3, '0'),
    groupSize: 20,
    nonSlotLed: { digits: '---', scratchBadge: 'SCR', badgeClass: 'scr' },
  });

  assert(mem.is2D && mem.userSlots.length === 200 && mem.romSlots.length === 800, '2D 200 user + 800 ROM');
  assert(mem.ranges.length === 10 && mem.ranges[9].count === 20, '10 auto-sliced 20-slot ranges');

  const bank = { groupId: 5, slots: Array.from({ length: 20 }, () => ({ empty: true, patch: {} })) };
  assert(mem.addressing.getSlotMeta(bank, 0).code === '#100', 'Group 5 slot 0 -> #100');
  assert(mem.addressing.addressToGroupSlotKey(bank, { bank: 1, patchNum: 19 }) === 19, 'Legacy bank+patchNum resolves in group');
  assert(mem.addressing.addressToGroupSlotKey(bank, { bank: 2, patchNum: 0 }) === null, 'ROM bank not in group');

  const { map, ctx } = makeFakeCtx(
    ['store-bank-select', 'store-patch-select', 'fetch-bank-select', 'fetch-patch-select'],
    { origin: mem.makeSlotOrigin({ bank: 4, patchNum: 5 }, 'Strings'), workingBank: bank }
  );
  mem.dialogs.populateStaticSelects(ctx);
  assert(map.get('store-bank-select').children.length === 2, 'Store bank select must only list 2 user banks');
  assert(map.get('fetch-bank-select').children.length === 10, 'Fetch bank select must list all 10 banks');
  assert(map.get('fetch-bank-select').children[2].textContent.includes('ROM'), 'ROM bank label includes ROM');

  mem.dialogs.prepareFetchDialog(ctx);
  assert(map.get('fetch-bank-select').value === '4' && map.get('fetch-patch-select').value === '5', 'Fetch dialog remembers ROM origin 4:05');
}

// 3. 2D + trailing Scratch slot on last bank (4 banks x 100, D99 = scratch)
{
  const letters = ['A', 'B', 'C', 'D'];
  const mem = createMemoryMap({
    banks: 4,
    patchesPerBank: 100,
    bankNames: letters,
    slotKind: ({ id }) => (id === 399 ? 'scratch' : 'user'),
    formatCode: ({ bank, patchNum }) => `${letters[bank]}${String(patchNum).padStart(2, '0')}`,
    groupSize: 20,
  });

  assert(mem.userSlots.length === 399 && mem.ranges.length === 20 && mem.ranges[19].count === 19, 'Last range D80-D98 has 19 slots');

  const bank = { groupId: 19, slots: Array.from({ length: 19 }, () => ({ empty: true, patch: {} })) };
  const { map, ctx } = makeFakeCtx(
    ['store-bank-select', 'store-patch-select', 'fetch-bank-select', 'fetch-patch-select'],
    { origin: mem.makeSlotOrigin(99, 'Lead'), workingBank: bank }
  );
  mem.dialogs.populateStaticSelects(ctx);
  mem.dialogs.bindDialogEvents(ctx);

  assert(map.get('store-bank-select').children[3].textContent === 'Bank D (D00–D98)', `Unexpected Bank D store label: ${map.get('store-bank-select').children[3].textContent}`);
  assert(map.get('fetch-bank-select').children[3].textContent === 'Bank D (D00–D99)', `Unexpected Bank D fetch label: ${map.get('fetch-bank-select').children[3].textContent}`);

  // Switch store bank from A (patch 99) -> D: patch list must drop to 99 items and clamp value to 98!
  map.get('store-patch-select').value = '99';
  map.get('store-bank-select').value = '3';
  map.get('store-bank-select').emit('change');
  assert(map.get('store-patch-select').children.length === 99, 'Bank D store patch list must exclude D99');
  assert(map.get('store-patch-select').value === '98', `Expected Bank D clamp to 98, got ${map.get('store-patch-select').value}`);

  // Fetch bank D includes D99 labeled (Live Scratch)
  map.get('fetch-bank-select').value = '3';
  map.get('fetch-bank-select').emit('change');
  assert(map.get('fetch-patch-select').children.length === 100, 'Bank D fetch patch list includes D99');
  assert(map.get('fetch-patch-select').children[99].textContent.includes('Scratch'), 'D99 labeled Scratch in Fetch');
}

// 4. 1D + trailing Scratch + custom idPrefix (multi-mode pane)
{
  const mem = createMemoryMap({
    totalSlots: 16,
    slotKind: ({ id }) => (id === 15 ? 'scratch' : 'user'),
    formatCode: ({ id }) => `K${String(id + 1).padStart(2, '0')}`,
    userBadge: 'KIT',
    nonSlotLed: { digits: 'K16', scratchBadge: 'SCR', badgeClass: 'scratch' },
  });

  assert(mem.userSlots.length === 15 && mem.slotById(15).kind === 'scratch', '15 user + 1 scratch');
  assert(mem.addressing.formatOriginLed(mem.makeSlotOrigin(0)).badge === 'KIT', 'KIT user badge');
  assert(mem.addressing.formatOriginLed(mem.makeNonSlotOrigin('scratch', 'K16')).digits === 'K16', 'K16 scratch LED');
}

print('OK: common/memory-map.js unit tests passed (1D+ROM+Scratch, 2D+ROM, 2D+TrailingScratch, 1D+Scratch).');
