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

await suite.run({ printSummary: true });
