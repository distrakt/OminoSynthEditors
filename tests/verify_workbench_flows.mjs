/**
 * Executable User Stories: Workbench Provenance, Sync & Session Flows
 *
 * Each story pairs plain-English intent ("what were we thinking?") with live
 * assertions against deriveSlotView(), summarizeWorkbench(), and bank storage.
 *
 * Run normally:      jsc -m tests/verify_workbench_flows.mjs
 * Print index card:  jsc -m tests/verify_workbench_flows.mjs -- --stories
 *                    (or: bash tests/run_all.sh --stories)
 */

import { deriveSlotView, summarizeWorkbench } from '../common/group-sidebar.js';
import { isDisposablePatchName } from '../common/bank-store-factory.js';
import { createStorySuite } from './story-harness.mjs';

const suite = createStorySuite(
  'Workbench Provenance, Sync & Session',
  typeof arguments !== 'undefined' ? arguments : []
);
const { story } = suite;

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

function assertEq(actual, expected, msg) {
  if (actual !== expected) {
    throw new Error(`${msg} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
    clear: () => m.clear(),
  };
}

globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();

const maxBankStore = await import('../Max/bank-store.js');
const maxMidi = await import('../Max/max-midi.js');

const makeEntries = (count, overrides = () => ({})) =>
  Array.from({ length: count }, (_, i) => ({
    key: i,
    disposable: true,
    virgin: true,
    synced: false,
    diskSynced: false,
    ...overrides(i),
  }));

story(
  'Fresh tab or New Group — calm blank slate',
  'Opening a new tab (or choosing New) should feel calm rather than splattered with red/green dots from last week. Starter patches are playable right away, all slots start grey/grey, Store → Synth stays calm and disabled, and closing the tab is quiet.',
  () => {
    const entries = makeEntries(20);
    const summary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: false,
      scratchDirty: false,
    });
    assertEq(summary.live, 0, 'fresh tab has 0 live slots');
    assertEq(summary.virgin, 20, 'fresh tab has 20 virgin slots');
    assertEq(summary.canStoreGroup, false, 'Store → Synth disabled on fresh tab');
    assertEq(summary.storeNeedsSync, false, 'Store → Synth calm on fresh tab');
    assertEq(summary.hasUnsavedWork, false, 'fresh tab closes quietly');

    const v0 = deriveSlotView(entries[0], { isActiveDirty: false, linkedFile: false });
    assertEq(v0.left, 'virgin', 'fresh slot left dot is grey (virgin)');
    assertEq(v0.right, 'virgin', 'fresh slot right dot is grey (virgin)');
  }
);

story(
  'Tinker in Scratch, or change your mind',
  'Moving a slider on a group slot wakes that row to red/red and lights up Store → Synth (which saves your Scratch edits into that slot first). Reverting returns a fresh row to calm grey/grey. Editing a patch outside the group (e.g. ROM) still warns on tab close, but does not light up Store → Synth.',
  () => {
    const entries = makeEntries(20);
    const dirtyView = deriveSlotView(entries[0], { isActiveDirty: true, linkedFile: false });
    assertEq(dirtyView.left, 'needs-action', 'active dirty scratch wakes left dot to red');
    assertEq(dirtyView.right, 'needs-action', 'active dirty scratch wakes right dot to red');

    const dirtyInGroup = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: false,
      scratchDirty: true,
      activeKey: 0,
    });
    assertEq(dirtyInGroup.live, 1, 'dirty in-group scratch counts as 1 live slot');
    assertEq(dirtyInGroup.liveUnsynced, 1, 'dirty in-group scratch counts as 1 unsynced slot');
    assertEq(dirtyInGroup.canStoreGroup, true, 'dirty in-group scratch enables Store → Synth');
    assertEq(dirtyInGroup.storeNeedsSync, true, 'dirty in-group scratch lights up Store → Synth');
    assertEq(dirtyInGroup.hasUnsavedWork, true, 'dirty scratch warns on tab close');

    const dirtyOutOfGroup = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: false,
      scratchDirty: true,
      activeKey: null,
    });
    assertEq(dirtyOutOfGroup.live, 0, 'dirty ROM/out-of-group scratch adds 0 group live slots');
    assertEq(dirtyOutOfGroup.canStoreGroup, false, 'out-of-group scratch does not enable Store → Synth');
    assertEq(dirtyOutOfGroup.hasUnsavedWork, true, 'out-of-group scratch still warns on tab close');

    const revertedView = deriveSlotView(entries[0], { isActiveDirty: false, linkedFile: false });
    assertEq(revertedView.left, 'virgin', 'reverting scratch returns virgin left dot to grey');
    assertEq(revertedView.right, 'virgin', 'reverting scratch returns virgin right dot to grey');
    const revertedSummary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: false,
      scratchDirty: false,
      activeKey: 0,
    });
    assertEq(revertedSummary.canStoreGroup, false, 'reverting returns Store → Synth to disabled');
  }
);

story(
  'Create or drop in a single patch',
  'Touching one slot (Init, Randomize, Save Scratch, Pull from File, Rename, or Clear) wakes just that row to live (green+dot / red) while untouched neighbors stay grey/grey. Even 1 live slot enables Store → Synth, and bulk Store skips the untouched grey slots.',
  () => {
    const entries = makeEntries(20, (i) =>
      i === 0 ? { virgin: false, synced: false, diskSynced: false, disposable: false } : {}
    );
    const v0 = deriveSlotView(entries[0], { isActiveDirty: false, linkedFile: false });
    const v1 = deriveSlotView(entries[1], { isActiveDirty: false, linkedFile: false });
    assertEq(v0.left, 'disk-unsaved', 'live unsaved slot left dot is green+black');
    assertEq(v0.right, 'needs-action', 'live unsynced slot right dot is red');
    assertEq(v1.left, 'virgin', 'untouched neighbor stays grey on left');
    assertEq(v1.right, 'virgin', 'untouched neighbor stays grey on right');

    const summary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(summary.live, 1, '1 live slot');
    assertEq(summary.liveUnsynced, 1, '1 live slot unsynced');
    assertEq(summary.canStoreGroup, true, 'even 1 live slot enables Store → Synth');
    assertEq(summary.storeNeedsSync, true, 'even 1 live slot lights up Store → Synth');
    assertEq(summary.hasUnsavedWork, true, 'unsynced live slot warns on tab close');
  }
);

story(
  'Synth-only session (no disk file)',
  'You should be able to edit, store back to hardware, and close the tab quietly without ever creating a .json file if the synth itself is your destination.',
  () => {
    const entries = makeEntries(20, (i) =>
      i === 0 ? { virgin: false, synced: true, diskSynced: false, disposable: false } : {}
    );
    const v0 = deriveSlotView(entries[0], { isActiveDirty: false, linkedFile: false });
    assertEq(v0.left, 'disk-unsaved', 'stored unlinked slot stays green+black on left');
    assertEq(v0.right, 'synced', 'stored slot turns green on right');

    const summary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(summary.live, 1, '1 live slot');
    assertEq(summary.liveUnsynced, 0, '0 unsynced live slots');
    assertEq(summary.canStoreGroup, true, 'Store → Synth remains enabled for live slot');
    assertEq(summary.storeNeedsSync, false, 'Store → Synth calms down once synced');
    assertEq(summary.hasUnsavedWork, false, 'unlinked + synced to synth closes quietly');
  }
);

story(
  'Fetch a range from the synth',
  'Fetching gives every slot real hardware provenance (even empty /silent slots): every row is live and green on the synth side, the strip confirms sync, and closing the tab stays quiet.',
  () => {
    const entries = makeEntries(20, (i) => ({
      virgin: false,
      synced: true,
      diskSynced: false,
      disposable: i >= 12,
    }));
    const summary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: false,
      scratchDirty: false,
    });
    assertEq(summary.live, 20, 'all 20 fetched slots are live (including /silent)');
    assertEq(summary.virgin, 0, '0 virgin slots after Fetch');
    assertEq(summary.populated, 12, 'populated count still excludes /silent');
    assertEq(summary.storeNeedsSync, false, 'fetched group is calm');
    assertEq(summary.hasUnsavedWork, false, 'fetched group closes quietly');
  }
);

story(
  'Clear a fetched slot',
  'Explicitly clearing a slot writes /silent and keeps that slot live (red on the synth side), so Store → Synth actually erases that hardware slot instead of skipping it like an untouched grey slot.',
  () => {
    const entries = makeEntries(20, (i) => ({
      virgin: false,
      synced: i !== 3,
      diskSynced: false,
      disposable: i === 3,
    }));
    const v3 = deriveSlotView(entries[3], { isActiveDirty: false, linkedFile: false });
    assertEq(v3.left, 'disk-unsaved', 'cleared slot is live (not virgin)');
    assertEq(v3.right, 'needs-action', 'cleared slot shows red synth dot until stored');

    const summary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(summary.liveUnsynced, 1, 'cleared slot counts as 1 unsynced live slot');
    assertEq(summary.storeNeedsSync, true, 'Store → Synth lights up for cleared slot');
    assertEq(summary.hasUnsavedWork, true, 'cleared slot not yet stored warns on close');
  }
);

story(
  'Save to / Open a .json file',
  'Saving writes a complete cartridge to disk and turns every slot live and green on the disk side. Once linked to a file, any later edit warns before closing — even if you already stored to the synth.',
  () => {
    const entries = makeEntries(20, () => ({
      virgin: false,
      synced: true,
      diskSynced: true,
      disposable: false,
    }));
    const v0 = deriveSlotView(entries[0], { isActiveDirty: false, linkedFile: true });
    assertEq(v0.left, 'synced', 'linked clean slot left dot is solid green');
    assertEq(v0.right, 'synced', 'linked clean slot right dot is solid green');

    const cleanSummary = summarizeWorkbench(entries, {
      fileLinked: true,
      fileDirty: false,
      scratchDirty: false,
    });
    assertEq(cleanSummary.hasUnsavedWork, false, 'linked clean file closes quietly');

    const linkedDirtySummary = summarizeWorkbench(entries, {
      fileLinked: true,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(
      linkedDirtySummary.hasUnsavedWork,
      true,
      'linked dirty file still warns even when synth is synced'
    );
  }
);

story(
  'Reload vs. next week, and files on disk',
  'Reloading (Cmd-R) preserves which slots are live vs. untouched grey in sessionStorage, while a fresh tab next week starts clean. Disk .json files never store temporary grey state (opening .json loads every slot live), and importing a short .syx only wakes the imported slots.',
  () => {
    globalThis.sessionStorage.clear();
    const freshBank = maxBankStore.loadWorkingBank();
    assert(
      freshBank.slots.every((s) => s.virgin === true),
      'fresh loadWorkingBank() marks all slots (seeded + /silent) virgin: true'
    );

    freshBank.slots[0].virgin = false;
    freshBank.slots[0].name = 'Warm Brass';
    maxBankStore.saveWorkingBank(freshBank);

    const reloaded = maxBankStore.loadWorkingBank();
    assertEq(reloaded.slots[0].virgin, false, 'sessionStorage reload preserves live slot 0');
    assertEq(reloaded.slots[1].virgin, true, 'sessionStorage reload preserves virgin slot 1');

    const jsonText = maxBankStore.serializeBankJson(reloaded);
    assert(!jsonText.includes('"virgin"'), 'serializeBankJson() never writes virgin to disk .json');
    const parsed = maxBankStore.parseBankJson(jsonText);
    assert(
      parsed.slots.every((s) => s.virgin === false),
      'parseBankJson() marks every slot live (virgin: false)'
    );

    const p = maxMidi.createInitPatch('brass');
    const syxBank = maxBankStore.bankFromSysExPatches([p], 'Single Import');
    assertEq(syxBank.slots[0].virgin, false, 'imported .syx slot 0 is live');
    assertEq(syxBank.slots[1].virgin, true, 'unimported .syx slot 1 stays virgin');
  }
);

story(
  'Disposable /<name> placeholders instead of an intrinsic "empty" state',
  'Every slot always holds a complete hardware patch. Names starting with "/" (like /saw, /silent, /random) visually signal low-value placeholders that you can freely replace via Init or Randomize without stomp warnings and keep excluded from the sidebar N / M count until edited.',
  () => {
    assert(isDisposablePatchName('/silent'), '/silent is disposable');
    assert(isDisposablePatchName('/saw'), '/saw is disposable');
    assert(isDisposablePatchName('/random'), '/random is disposable');
    assert(!isDisposablePatchName('Warm Brass'), 'regular patch name is not disposable');

    const fresh = maxBankStore.createEmptyBank();
    assertEq(maxBankStore.countPopulatedSlots(fresh), 0, 'fresh starter/silent bank counts as 0 populated');
    fresh.slots[0].name = 'saw';
    assertEq(maxBankStore.countPopulatedSlots(fresh), 1, 'stripping "/" promotes slot into populated count');
  }
);

story(
  'Option-click Fetch ← <slot> (single-slot fetch into Group)',
  'Holding Option turns Fetch ← Synth into Fetch ← <slot> so you can pull just the highlighted hardware slot into the Group without clobbering neighboring slots or unlinking your .json file. That slot wakes up live (green+dot left, solid green right) while guarding against overwriting an unsynced real patch.',
  () => {
    // Unlinked fresh group: fetching just slot 2 wakes slot 2 as green+dot / green while neighbors stay grey, and stays quiet on close
    const entries = makeEntries(20, (i) =>
      i === 2 ? { virgin: false, synced: true, diskSynced: false, disposable: false } : {}
    );
    const v2 = deriveSlotView(entries[2], { isActiveDirty: false, linkedFile: false });
    const v3 = deriveSlotView(entries[3], { isActiveDirty: false, linkedFile: false });
    assertEq(v2.left, 'disk-unsaved', 'single-fetched slot left dot is green+black');
    assertEq(v2.right, 'synced', 'single-fetched slot right dot is solid green');
    assertEq(v3.left, 'virgin', 'neighboring untouched slot stays grey on left');
    assertEq(v3.right, 'virgin', 'neighboring untouched slot stays grey on right');

    const unlinkedSummary = summarizeWorkbench(entries, {
      fileLinked: false,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(unlinkedSummary.live, 1, '1 live slot after single fetch');
    assertEq(unlinkedSummary.liveUnsynced, 0, 'single-fetched slot is synced with synth');
    assertEq(unlinkedSummary.hasUnsavedWork, false, 'unlinked single-fetch stays quiet on close');

    // Linked .json group: fetching slot 2 keeps the file linked and marks it dirty (disk differs)
    const linkedSummary = summarizeWorkbench(entries, {
      fileLinked: true,
      fileDirty: true,
      scratchDirty: false,
    });
    assertEq(linkedSummary.hasUnsavedWork, true, 'linked .json warns after single-slot fetch until saved');
  }
);

story(
  'Right-column dot click confirms every slot (Option-click bypasses)',
  'A green synth dot is only our best guess from the last sync, and clicking any right dot writes directly to hardware. Every right dot runs the pre-flight check, compare, and confirm flow, while Option-click highlights all right dots in red and stores immediately.',
  async () => {
    const { createGroupSidebar } = await import('../common/group-sidebar.js');

    const makeEl = (tag = 'div') => {
      const classes = new Set();
      const listeners = new Map();
      const children = [];
      let _className = '';
      return {
        tagName: tag.toUpperCase(),
        get className() {
          return _className;
        },
        set className(v) {
          _className = String(v || '');
          classes.clear();
          for (const c of _className.split(/\s+/).filter(Boolean)) classes.add(c);
        },
        set innerHTML(v) {
          if (v === '') children.length = 0;
        },
        textContent: '',
        title: '',
        disabled: false,
        draggable: false,
        scrollTop: 0,
        children,
        classList: {
          add: (...cs) => {
            cs.forEach((c) => classes.add(c));
            _className = [...classes].join(' ');
          },
          remove: (...cs) => {
            cs.forEach((c) => classes.delete(c));
            _className = [...classes].join(' ');
          },
          toggle: (c, force) => {
            const next = force === undefined ? !classes.has(c) : Boolean(force);
            if (next) classes.add(c);
            else classes.delete(c);
            _className = [...classes].join(' ');
            return next;
          },
          contains: (c) => classes.has(c),
        },
        setAttribute() {},
        appendChild(ch) {
          children.push(ch);
          return ch;
        },
        append(...chs) {
          children.push(...chs);
        },
        querySelectorAll() {
          return [];
        },
        addEventListener(type, fn) {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(fn);
        },
        dispatchEvent(evt) {
          for (const fn of listeners.get(evt.type) || []) fn(evt);
        },
      };
    };

    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const winListeners = new Map();
    globalThis.document = { createElement: (t) => makeEl(t) };
    globalThis.window = {
      addEventListener(type, fn) {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      },
    };

    try {
      const calls = [];
      const bankSlotList = makeEl('div');
      const sidebarState = {
        activeFileName: 'test.json',
        fileDirty: false,
        scratchDirty: false,
        bankTransferActive: false,
        checkingSlotKey: null,
      };
      const entries = [
        { key: 0, numText: '00', code: '00', nameText: 'Synced', disposable: false, virgin: false, synced: true, diskSynced: true, slot: {} },
        { key: 1, numText: '01', code: '01', nameText: 'Unsynced', disposable: false, virgin: false, synced: false, diskSynced: false, slot: {} },
        { key: 2, numText: '02', code: '02', nameText: '/saw', disposable: true, virgin: true, synced: false, diskSynced: false, slot: {} },
      ];
      const sidebar = createGroupSidebar({
        synthName: 'TestSynth',
        elements: { bankSlotList },
        state: sidebarState,
        getWorkingBank: () => ({ name: 'test', groupId: 0 }),
        getRangeInfo: () => ({ shortLabel: '00-02', label: '00-02' }),
        getSlotEntries: () => entries,
        getActiveSlotKey: () => 0,
        onSelectSlot: () => {},
        onSaveScratchToSlot: () => {},
        onStoreSlotToSynth: (key, opts) => calls.push({ key, opts }),
        onCommitRename: () => {},
        onSwapSlots: () => {},
      });

      sidebar.bind();
      sidebar.render();

      assertEq(bankSlotList.children.length, 3, 'renders 3 slot rows');
      const rightButtons = bankSlotList.children.map((row) => row.children[2].children[1].children[1]);
      for (let i = 0; i < rightButtons.length; i++) {
        assert(rightButtons[i].classList.contains('actionable'), `slot ${i} right dot is clickable`);
        assert(rightButtons[i].classList.contains('slot-dot-synth'), `slot ${i} right dot has slot-dot-synth`);
        rightButtons[i].dispatchEvent({ type: 'click', altKey: false, stopPropagation() {} });
      }
      assertEq(calls.length, 3, 'all 3 right dots (including green synced) invoke store handler');
      assertEq(calls[0].opts?.skipConfirm, false, 'normal click does not skip confirm');

      sidebarState.checkingSlotKey = 1;
      sidebar.render();
      const dot0 = bankSlotList.children[0].children[2].children[1].children[1].children[0];
      const dot1 = bankSlotList.children[1].children[2].children[1].children[1].children[0];
      assert(!dot0.classList.contains('checking'), 'non-checking slot keeps normal dot state');
      assert(dot1.classList.contains('checking'), 'slot being checked renders amber checking dot');
      sidebarState.checkingSlotKey = null;
      sidebar.render();
      const rightButtonsAfter = bankSlotList.children.map((row) => row.children[2].children[1].children[1]);

      for (const fn of winListeners.get('keydown') || []) fn({ key: 'Alt' });
      assert(bankSlotList.classList.contains('alt-force-store'), 'holding Option adds alt-force-store class');
      rightButtonsAfter[0].dispatchEvent({ type: 'click', altKey: true, stopPropagation() {} });
      assertEq(calls[3].opts?.skipConfirm, true, 'Option-click skips confirm');

      for (const fn of winListeners.get('keyup') || []) fn({ key: 'Alt' });
      assert(!bankSlotList.classList.contains('alt-force-store'), 'releasing Option removes alt-force-store class');
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  }
);

story(
  'Pre-flight store confirm shows Already Matches OK dialog, detects drift, and cancels atomically',
  'When the synth slot already matches what would be stored (including live Scratch when active), showing a simple dismissable Already Matches OK dialog reassures the user that nothing unexpected was written. When hardware differs, a green dot flips red, the modal shows the existing hardware name plus "Fetch ← Instead", and Cancel leaves both Group and Synth untouched.',
  async () => {
    const { createStoreSlotFlow, createFetchSlotFlow, bytesEqual, formatSlotDiffSummary } = await import(
      '../common/group-sidebar.js'
    );
    const { richTextToPlain } = await import('../common/dialogs.js');

    assertEq(formatSlotDiffSummary(1, false), '1 param differs', 'singular param diff');
    assertEq(formatSlotDiffSummary(7, false), '7 params differ', 'plural param diff');
    assertEq(formatSlotDiffSummary(0, true), 'name differs', 'name only diff');
    assertEq(formatSlotDiffSummary(3, true), '3 params and name differ', 'params + name diff');
    assertEq(formatSlotDiffSummary(1, true), '1 param and name differ', 'singular param + name diff');
    assertEq(formatSlotDiffSummary(0, false), 'patch data differs', 'fallback raw diff');
    assertEq(formatSlotDiffSummary(['Filter Cutoff'], false), 'Filter Cutoff differs', 'names 1 param');
    assertEq(
      formatSlotDiffSummary(['Filter Cutoff', 'Resonance'], false),
      'Filter Cutoff, Resonance differ',
      'names 2 params'
    );
    assertEq(
      formatSlotDiffSummary(['Cutoff', 'Res', 'Attack'], true),
      'Cutoff, Res, Attack and name differ',
      'names 3 params + name'
    );
    assertEq(
      formatSlotDiffSummary(['A', 'B', 'C', 'D'], false),
      '4 params differ',
      'switches to count at 4+ params'
    );

    assertEq(
      bytesEqual({ bytes: new Uint8Array([1]) }, { bytes: new Uint8Array([2]) }),
      false,
      'bytesEqual rejects non-arraylike objects instead of treating undefined lengths as equal'
    );

    function makeHarness({
      hwBytesVal,
      hwName = 'HW Patch',
      localBytesVal = 1,
      changedParamNames = ['Filter Cutoff', 'Resonance'],
      scratchDirty = false,
      slotSynced = true,
      promptChoice = 'cancel',
    }) {
      const slot = { name: 'Local', synced: slotSynced, virgin: false, patch: { byte: localBytesVal, name: 'Local' } };
      const state = {
        bankTransferActive: false,
        midiIn: {},
        origin: { kind: 'slot', slot: 0 },
        workingBank: { slots: [slot] },
        scratchDirty,
        patch: { byte: localBytesVal, name: 'ScratchEdit' },
      };
      const prompts = [];
      const stores = [];
      const scratchStores = [];
      const loaded = [];
      const flow = createStoreSlotFlow({
        synthName: 'TestSynth',
        state,
        midiApi: {
          requestPatch: () => {},
          extractFetchedSlot: () => ({ patch: { byte: hwBytesVal, name: hwName }, name: hwName }),
          storeSlotToHardware: () => {
            stores.push(true);
            return true;
          },
        },
        patchApi: {
          clone: (p) => ({ ...p }),
          getName: (p) => p.name || '',
          setName: (p, n) => { p.name = n; },
          encodeSingleSyx: (p) => ({ bytes: new Uint8Array([p.byte]), filename: 'slot.syx' }),
        },
        bankStore: {
          getSlot: (b, k) => b.slots[k],
          getSlotPatch: (s) => s.patch,
          setSlotPatch: (s, p) => { s.patch = p; },
        },
        addressing: {
          isWritableOrigin: () => true,
          originToGroupSlotKey: () => 0,
          getSlotMeta: () => ({ addr: { id: 0 }, code: '00' }),
          addressToOrigin: () => ({ kind: 'slot', slot: 0 }),
        },
        storeMod: { saveWorkingBank: () => {} },
        promptUnsaved: async (opts) => {
          prompts.push(opts);
          return promptChoice;
        },
        waitForGroupSlotReply: async () => ({ ok: true }),
        storeScratchToAddress: () => {
          scratchStores.push(true);
          return true;
        },
        loadIntoScratch: (p, o, opts) => loaded.push({ p, o, opts }),
        markBankModified: () => {},
        renderBankSidebar: () => {},
        setActionStatus: () => {},
        ensureMidiOut: () => true,
        currentPatchName: () => state.patch.name,
        isDisposablePatchName: (n) => String(n || '').startsWith('/'),
        resolveFetchedSlotName: (_s, _p, n) => n,
        getChangedParamNames: () => changedParamNames,
        blinkMidiLed: () => {},
        getCtx: () => ({}),
      });
      const fetchFlow = createFetchSlotFlow({
        synthName: 'TestSynth',
        state,
        patchApi: {
          clone: (p) => ({ ...p }),
          getName: (p) => p.name || '',
          setName: (p, n) => { p.name = n; },
          encodeSingleSyx: (p) => ({ bytes: new Uint8Array([p.byte]), filename: 'slot.syx' }),
        },
        bankStore: {
          getSlot: (b, k) => b.slots[k],
          getSlotPatch: (s) => s.patch,
          setSlotPatch: (s, p) => { s.patch = p; },
        },
        addressing: {
          getSlotMeta: () => ({ addr: { id: 0 }, code: '00' }),
          addressToOrigin: () => ({ kind: 'slot', slot: 0 }),
        },
        storeMod: { saveWorkingBank: () => {} },
        promptUnsaved: async (opts) => {
          prompts.push(opts);
          return promptChoice;
        },
        guardUnsavedChanges: async () => true,
        requestSingleSlot: async () => ({
          patch: { byte: hwBytesVal, name: hwName },
          patchName: hwName,
          isLiveSlot: false,
        }),
        loadIntoScratch: (p, o, opts) => loaded.push({ p, o, opts }),
        markBankModified: () => {},
        renderBankSidebar: () => {},
        setActionStatus: () => {},
        ensureMidiOut: () => true,
        isDisposablePatchName: (n) => String(n || '').startsWith('/'),
        resolveFetchedSlotName: (_s, _p, n) => n,
        getChangedParamNames: () => changedParamNames,
      });
      return { flow, fetchFlow, slot, state, prompts, stores, scratchStores, loaded };
    }

    // 1. Identical bytes: shows simple Already Matches OK dialog, does not write synth
    const same = makeHarness({ hwBytesVal: 7, localBytesVal: 7, slotSynced: false, promptChoice: 'store-origin' });
    await same.flow(0);
    assertEq(same.prompts.length, 1, 'identical slot shows Already Matches info dialog');
    assert(same.prompts[0].title.includes('Already Matches'), 'info dialog title states Already Matches');
    assertEq(same.prompts[0].primaryLabel, 'OK', 'info dialog has single OK button');
    assertEq(same.prompts[0].cancelLabel, null, 'info dialog hides redundant Cancel button (Esc still dismisses)');
    assertEq(same.stores.length, 0, 'identical slot does not write to synth');
    assertEq(same.slot.synced, true, 'identical slot flips dot green');

    // 2. Differing bytes + active dirty Scratch + Cancel: atomic, flips green->red, shows hw name & Fetch <- Instead
    const diff = makeHarness({
      hwBytesVal: 9,
      hwName: 'Warm Pad',
      localBytesVal: 3,
      scratchDirty: true,
      slotSynced: true,
      promptChoice: 'cancel',
    });
    await diff.flow(0);
    assertEq(diff.prompts.length, 1, 'differing slot opens confirm dialog once');
    assert(richTextToPlain(diff.prompts[0].message).includes('Warm Pad'), 'dialog names existing hardware patch');
    assertEq(
      richTextToPlain(diff.prompts[0].detail),
      'Filter Cutoff, Resonance and name differ',
      'dialog detail line names <=3 changed params + name'
    );
    assert(
      richTextToPlain(diff.prompts[0].hint).includes('Cancel leaves both unchanged'),
      'dialog hint explains atomic Cancel for dirty Scratch'
    );
    assert(
      richTextToPlain(diff.prompts[0].hint).includes('replace Group slot 00 and your scratch patch'),
      'Fetch <- Instead hint uses canonical Group slot + scratch patch terminology'
    );
    assertEq(diff.prompts[0].note, null, 'non-placeholder patch has no amber warning callout');
    assertEq(diff.prompts[0].secondaryLabel, 'Fetch ← Instead', 'dialog offers Fetch <- Instead');
    assertEq(diff.slot.synced, false, 'previously green dot flips red when synth differs');
    assertEq(diff.stores.length, 0, 'Cancel does not write synth');
    assertEq(diff.scratchStores.length, 0, 'Cancel does not write Group slot');

    // 3. Fetch <- Instead loads synth patch into Group & Scratch without writing synth
    const fetchInstead = makeHarness({
      hwBytesVal: 9,
      hwName: 'Warm Pad',
      localBytesVal: 3,
      slotSynced: false,
      promptChoice: 'store-as',
    });
    await fetchInstead.flow(0);
    assertEq(fetchInstead.stores.length, 0, 'Fetch <- Instead leaves synth unchanged');
    assertEq(fetchInstead.slot.name, 'Warm Pad', 'Fetch <- Instead updates Group slot name');
    assertEq(fetchInstead.slot.synced, true, 'Fetch <- Instead marks slot synced');
    assertEq(fetchInstead.loaded.length, 1, 'Fetch <- Instead loads fetched patch into Scratch');

    // 4. Option-click skips pre-flight and dialog
    const force = makeHarness({ hwBytesVal: 9, localBytesVal: 3 });
    await force.flow(0, { skipConfirm: true });
    assertEq(force.prompts.length, 0, 'Option-click skips dialog');
    assertEq(force.stores.length, 1, 'Option-click stores immediately');

    // 5. Symmetric single-slot Fetch: identical bytes shows Already Matches OK dialog, does not overwrite Group
    const fetchSame = makeHarness({ hwBytesVal: 7, localBytesVal: 7, slotSynced: false, promptChoice: 'store-origin' });
    await fetchSame.fetchFlow(0);
    assertEq(fetchSame.prompts.length, 1, 'single fetch shows Already Matches when identical');
    assert(fetchSame.prompts[0].title.includes('Already Matches'), 'single fetch title states Already Matches');
    assertEq(fetchSame.slot.synced, true, 'single fetch marks identical slot green');
    assertEq(fetchSame.loaded.length, 0, 'single fetch does not overwrite Group/Scratch when identical');

    // 6. Symmetric single-slot Fetch: differing unsynced Group slot asks with param/name diff; Cancel leaves Group untouched
    const fetchCancel = makeHarness({
      hwBytesVal: 9,
      hwName: 'Synth Brass',
      localBytesVal: 3,
      slotSynced: false,
      promptChoice: 'cancel',
    });
    await fetchCancel.fetchFlow(0);
    assertEq(fetchCancel.prompts.length, 1, 'single fetch warns before replacing unsynced real Group slot');
    assert(richTextToPlain(fetchCancel.prompts[0].message).includes('Synth Brass'), 'single fetch dialog names synth patch');
    assertEq(
      richTextToPlain(fetchCancel.prompts[0].detail),
      'Filter Cutoff, Resonance and name differ',
      'single fetch dialog detail includes param + name diff'
    );
    assertEq(fetchCancel.slot.name, 'Local', 'single fetch Cancel leaves Group slot unchanged');
    assertEq(fetchCancel.loaded.length, 0, 'single fetch Cancel leaves Scratch unchanged');

    // 7. Symmetric single-slot Fetch: confirming applies already-fetched patch immediately
    const fetchConfirm = makeHarness({
      hwBytesVal: 9,
      hwName: 'Synth Brass',
      localBytesVal: 3,
      slotSynced: false,
      promptChoice: 'store-origin',
    });
    await fetchConfirm.fetchFlow(0);
    assertEq(fetchConfirm.slot.name, 'Synth Brass', 'confirming single fetch replaces Group slot');
    assertEq(fetchConfirm.slot.synced, true, 'confirming single fetch marks slot synced');
    assertEq(fetchConfirm.loaded.length, 1, 'confirming single fetch loads into Scratch');
  }
);

await suite.run({ printSummary: true });
