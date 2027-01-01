/**
 * Shared Patch Group Sidebar Controller
 *
 * Renders the Option C two-column dot matrix (Group/Disk vs. Synth slot),
 * in-place fixed-height Synth sync & transfer progress strip, drag-to-swap,
 * inline slot renaming, unified filename bar wiring, and Option/Alt-key force Store preview.
 */

import { compactDateString } from './file-io.js';
import { rich, b } from './dialogs.js';

export function buildGroupFilename(prefix, rangeInfo, sanitizeFilename, { isNew = false, date = new Date() } = {}) {
  const tag = rangeInfo?.shortLabel ? sanitizeFilename(rangeInfo.shortLabel) : '';
  const parts = [prefix, tag, isNew ? 'new' : '', compactDateString(date)].filter(Boolean);
  return `${parts.join('-')}.json`;
}

export function suggestGroupFilename(prefix, bank, rangeInfo, sanitizeFilename) {
  const trimmed = (bank?.name || '').trim();
  if (!trimmed || (rangeInfo?.label && trimmed === rangeInfo.label)) {
    return buildGroupFilename(prefix, rangeInfo, sanitizeFilename);
  }
  const base = trimmed.replace(/\.json$/i, '');
  return `${sanitizeFilename(base)}.json`;
}

/**
 * Index-Card Workbench State Derivation (pure, zero-DOM).
 * Every slot is either:
 *   - virgin (no provenance yet — freshly minted placeholder in a new session)
 *   - live   (has provenance: fetched from synth, opened/saved on disk, or edited/filled)
 */
export function deriveSlotView(entry, { isActiveDirty = false, linkedFile = false } = {}) {
  const virgin = Boolean(entry.virgin);
  const left = isActiveDirty
    ? 'needs-action'
    : virgin
      ? 'virgin'
      : entry.diskSynced && linkedFile
        ? 'synced'
        : 'disk-unsaved';
  const right = isActiveDirty
    ? 'needs-action'
    : virgin
      ? 'virgin'
      : entry.synced
        ? 'synced'
        : 'needs-action';
  return { left, right, virgin };
}

/**
 * Single source of truth for whether a Group has changes at risk of being lost
 * if the user leaves or closes the tab:
 *   - Linked to a .json file: any fileDirty edit counts (even if synced to synth).
 *   - Unlinked (Fetch / New): only volatile while live slots are unsynced on synth.
 */
export function hasUnsavedGroupWork({ fileLinked = false, fileDirty = false, unsyncedSlots = 0 } = {}) {
  return Boolean(fileDirty) && (Boolean(fileLinked) || Number(unsyncedSlots) > 0);
}

export function summarizeWorkbench(
  entries,
  { fileLinked = false, fileDirty = false, scratchDirty = false, activeKey = null } = {}
) {
  let populated = 0;
  let live = 0;
  let liveUnsynced = 0;
  let virgin = 0;
  for (const e of entries) {
    if (!e.disposable) populated++;
    const isActiveDirty = Boolean(scratchDirty) && activeKey !== null && e.key === activeKey;
    if (isActiveDirty) {
      live++;
      liveUnsynced++;
    } else if (e.virgin) {
      virgin++;
    } else {
      live++;
      if (!e.synced) liveUnsynced++;
    }
  }
  const canStoreGroup = live > 0;
  const storeNeedsSync = liveUnsynced > 0;
  const hasUnsavedWork =
    Boolean(scratchDirty) ||
    hasUnsavedGroupWork({ fileLinked, fileDirty, unsyncedSlots: liveUnsynced });
  return {
    total: entries.length,
    populated,
    live,
    liveUnsynced,
    virgin,
    canStoreGroup,
    storeNeedsSync,
    hasUnsavedWork,
  };
}

export function bytesEqual(a, b) {
  if (
    !a ||
    !b ||
    typeof a.length !== 'number' ||
    typeof b.length !== 'number' ||
    a.length === 0 ||
    a.length !== b.length
  ) {
    return false;
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Single-slot Store confirmation with pre-flight hardware read & byte compare.
 * - Option-click (`skipConfirm: true`) bypasses pre-flight and confirmation.
 * - Reads hardware BEFORE opening any modal so there is zero flash/swap.
 * - When bytes already match, shows an easily dismissable "Already Matches" OK
 *   dialog without writing to hardware.
 * - Compares against live Scratch when the active slot is dirty; Cancel is
 *   atomic and leaves both Group and Synth untouched.
 */
export function formatSlotDiffSummary(changedParams, nameDiffers) {
  const names = Array.isArray(changedParams)
    ? changedParams.map((s) => String(s || '').trim()).filter(Boolean)
    : null;
  const n = names ? names.length : Math.max(0, Number(changedParams) || 0);
  if (names && n >= 1 && n <= 3) {
    const list = names.join(', ');
    if (nameDiffers) return `${list} and name differ`;
    return n === 1 ? `${list} differs` : `${list} differ`;
  }
  if (n > 0 && nameDiffers) {
    return `${n} ${n === 1 ? 'param' : 'params'} and name differ`;
  }
  if (n > 0) {
    return `${n} ${n === 1 ? 'param differs' : 'params differ'}`;
  }
  if (nameDiffers) {
    return 'name differs';
  }
  return 'patch data differs';
}

function encodeHardwareCompareBytes(patchApi, addressing, patchObj, addr, name) {
  const cloned = patchApi.clone(patchObj);
  if (name !== undefined && patchApi.setName) {
    patchApi.setName(cloned, name);
  }
  const hw = patchApi.prepareHardwarePatch
    ? patchApi.prepareHardwarePatch(cloned, { isEmpty: false, name: name || '' })
    : cloned;
  const origin = addressing.addressToOrigin(addr, name || '', { isEmpty: false });
  let encoded = null;
  if (patchApi.encodeSingleSyx) {
    encoded = patchApi.encodeSingleSyx(hw, origin, name || '');
  } else if (patchApi.encodePreviewSyx) {
    encoded = patchApi.encodePreviewSyx(hw, origin);
  }
  if (!encoded) return null;
  return encoded.bytes ?? encoded;
}

function describePatchDiff(patchApi, localPatch, hwPatch, localName, hwName, hasRealHwName, { getChangedParamNames, countChangedParams }) {
  const normName = (s) => {
    const t = String(s || '').trim();
    return patchApi.normalizeHardwareName ? patchApi.normalizeHardwareName(t).trim() : t.toUpperCase();
  };
  const changed = getChangedParamNames
    ? getChangedParamNames(localPatch, hwPatch)
    : countChangedParams
      ? countChangedParams(localPatch, hwPatch)
      : 0;
  const nameDiffers = Boolean(hasRealHwName) && normName(localName) !== normName(hwName);
  return {
    nameDiffers,
    diffSummary: formatSlotDiffSummary(changed, nameDiffers),
  };
}

export function createStoreSlotFlow(deps) {
  const {
    synthName,
    state,
    midiApi,
    patchApi,
    bankStore,
    addressing,
    storeMod,
    promptUnsaved,
    waitForGroupSlotReply,
    storeScratchToAddress,
    loadIntoScratch,
    markBankModified,
    renderBankSidebar,
    setActionStatus,
    ensureMidiOut,
    currentPatchName,
    isDisposablePatchName,
    resolveFetchedSlotName,
    getChangedParamNames,
    countChangedParams,
    blinkMidiLed,
    getCtx,
  } = deps;

  const toHardwareCompareBytes = (patchObj, addr, name) =>
    encodeHardwareCompareBytes(patchApi, addressing, patchObj, addr, name);

  let checkInFlight = false;

  return async function storeSingleSlotToSynth(slotKey, { skipConfirm = false } = {}) {
    if (state.bankTransferActive || checkInFlight) return;
    const activeKey = addressing.isWritableOrigin(state.origin)
      ? addressing.originToGroupSlotKey(state.workingBank, state.origin)
      : null;
    const isActiveDirty = slotKey === activeKey && Boolean(state.scratchDirty);
    const slotMeta = addressing.getSlotMeta(state.workingBank, slotKey);
    const slot = bankStore.getSlot(state.workingBank, slotKey);
    if (!slot) return;
    if (!ensureMidiOut()) return;

    const localName = isActiveDirty
      ? currentPatchName() || slot.name || slotMeta.code
      : slot.name || bankStore.getSlotPatch(slot)?.name || slotMeta.code;
    const localPatch = isActiveDirty
      ? patchApi.clone(state.patch)
      : patchApi.clone(bankStore.getSlotPatch(slot));

    const performStore = () => {
      if (isActiveDirty) {
        return storeScratchToAddress(slotMeta.addr, currentPatchName(), { writeToSynth: true });
      }
      const rawPatch = patchApi.clone(bankStore.getSlotPatch(slot));
      const hwPatch = patchApi.prepareHardwarePatch
        ? patchApi.prepareHardwarePatch(rawPatch, {
            isEmpty: false,
            name: slot.name || '',
          })
        : rawPatch;

      const finalizeSingleStore = (sent) => {
        if (!sent) return;
        slot.virgin = false;
        slot.synced = true;
        storeMod.saveWorkingBank(state.workingBank);
        renderBankSidebar();
        setActionStatus(`Stored "${slot.name || slotMeta.code}" to ${synthName} slot ${slotMeta.code}`, 'ok');
      };

      const res = midiApi.storeSlotToHardware(getCtx(), slotMeta.addr, hwPatch, {
        name: slot.name || '',
        isEmpty: false,
        isScratchStore: false,
        isGroupStore: false,
      });
      if (res && typeof res.then === 'function') {
        return res.then((v) => finalizeSingleStore(Boolean(v)));
      }
      finalizeSingleStore(Boolean(res));
    };

    if (skipConfirm) {
      return performStore();
    }

    const canPreflight = Boolean(state.midiIn && midiApi.requestPatch && midiApi.extractFetchedSlot);
    const isDisposable = isDisposablePatchName(localName);
    const scratchHint = isActiveDirty
      ? rich`Unsaved scratch patch edits will also be saved to Group slot ${b(slotMeta.code)}; Cancel leaves both unchanged.`
      : null;

    let message = rich`Store ${b(localName)} into ${synthName} slot ${b(slotMeta.code)}?`;
    let detail = null;
    let note = isDisposable ? rich`${b(localName)} looks like a placeholder patch.` : null;
    let hint = scratchHint
      ? rich`${scratchHint} Connect MIDI In (From Synth) to check what is currently in slot ${b(slotMeta.code)}.`
      : rich`Connect MIDI In (From Synth) to check what is currently in slot ${b(slotMeta.code)}.`;
    let secondaryLabel = null;
    let fetchedInfo = null;

    if (canPreflight) {
      checkInFlight = true;
      state.checkingSlotKey = slotKey;
      renderBankSidebar();
      setActionStatus(`Checking ${synthName} slot ${slotMeta.code}…`);
      let decoded = null;
      try {
        const timeoutMs = Math.max(1500, midiApi.singleFetchTimeoutMs ?? midiApi.groupFetchTimeoutMs ?? 2000);
        const replyPromise = waitForGroupSlotReply(slotMeta.addr, timeoutMs);
        blinkMidiLed('out');
        Promise.resolve(midiApi.requestPatch(getCtx(), slotMeta.addr, { isGroupFetch: false })).catch(() => {});
        decoded = await replyPromise;
      } finally {
        checkInFlight = false;
        state.checkingSlotKey = null;
        renderBankSidebar();
      }

      if (!decoded) {
        hint = scratchHint
          ? rich`${scratchHint} Could not read ${synthName} slot ${b(slotMeta.code)} (no response). You can still Store or Cancel.`
          : rich`Could not read ${synthName} slot ${b(slotMeta.code)} (no response). You can still Store or Cancel.`;
      } else {
        const extracted = midiApi.extractFetchedSlot(decoded, slotMeta.addr, slot);
        if (!extracted?.patch) {
          hint = rich`Could not decode ${synthName} slot ${b(slotMeta.code)}.`;
        } else {
          const decodedHwName = (patchApi.getName?.(extracted.patch) || '').trim();
          const hasRealHwName = Boolean(decodedHwName) || patchApi.hasHardwareName !== false;
          const hwName = decodedHwName || (patchApi.hasHardwareName === false ? '' : (extracted.name || '').trim());
          const localBytes = toHardwareCompareBytes(localPatch, slotMeta.addr, localName);
          const hwBytes = toHardwareCompareBytes(extracted.patch, slotMeta.addr, hwName);
          if (bytesEqual(localBytes, hwBytes)) {
            if (!isActiveDirty) {
              slot.virgin = false;
              slot.synced = true;
              storeMod.saveWorkingBank(state.workingBank);
              renderBankSidebar();
            }
            const statusText = isActiveDirty
              ? `Scratch already matches ${synthName} slot ${slotMeta.code}`
              : `Slot ${slotMeta.code} already matches ${synthName}`;
            setActionStatus(statusText, 'ok');
            await promptUnsaved({
              title: `${synthName} Slot ${slotMeta.code} Already Matches`,
              message: isActiveDirty
                ? rich`Your scratch patch (${b(localName)}) already matches ${synthName} slot ${b(slotMeta.code)} — nothing was written to ${synthName}.`
                : rich`${b(localName)} already matches ${synthName} slot ${b(slotMeta.code)} — nothing was written to ${synthName}.`,
              hint: isActiveDirty
                ? rich`Your scratch patch edits are still unsaved in Group slot ${b(slotMeta.code)} (click the left dot to save to Group).`
                : null,
              note: null,
              primaryLabel: 'OK',
              secondaryLabel: null,
              discardLabel: null,
              cancelLabel: null,
            });
            return;
          }

          fetchedInfo = { patch: extracted.patch, name: hwName || extracted.name || '' };
          if (slot.synced) {
            slot.synced = false;
            storeMod.saveWorkingBank(state.workingBank);
            renderBankSidebar();
          }

          const { nameDiffers, diffSummary } = describePatchDiff(
            patchApi,
            localPatch,
            extracted.patch,
            localName,
            hwName,
            hasRealHwName,
            { getChangedParamNames, countChangedParams }
          );

          const target = hwName ? b(hwName) : 'the existing patch';
          const local = hwName && !nameDiffers ? rich`your edited ${b(localName)}` : b(localName);
          const replaceTarget = isActiveDirty
            ? rich`Group slot ${b(slotMeta.code)} and your scratch patch`
            : rich`Group slot ${b(slotMeta.code)}`;
          const withSynth = hwName ? b(hwName) : `the ${synthName} patch`;

          message = rich`Overwrite ${target} in ${synthName} slot ${b(slotMeta.code)} with ${local}?`;
          detail = diffSummary;
          hint = scratchHint
            ? rich`${scratchHint} Or click ${b('Fetch ← Instead')} to replace ${replaceTarget} with ${withSynth} (leaves ${synthName} unchanged).`
            : rich`Or click ${b('Fetch ← Instead')} to replace ${replaceTarget} with ${withSynth} (leaves ${synthName} unchanged).`;
          secondaryLabel = 'Fetch ← Instead';
        }
      }
    }

    const choice = await promptUnsaved({
      title: `Store to ${synthName} Slot ${slotMeta.code}?`,
      message,
      detail,
      note,
      hint,
      primaryLabel: isActiveDirty ? `Save & Store to ${slotMeta.code}` : `Store to ${slotMeta.code}`,
      secondaryLabel,
      discardLabel: null,
    });

    if (choice === 'store-origin') {
      return performStore();
    }
    if (choice === 'store-as' && fetchedInfo) {
      const now = new Date().toISOString();
      const finalName = resolveFetchedSlotName(slot, fetchedInfo.patch, fetchedInfo.name) || `Patch ${slotMeta.code}`;
      const nextPatch = patchApi.clone(fetchedInfo.patch);
      patchApi.setName(nextPatch, finalName);
      bankStore.setSlotPatch(slot, nextPatch);
      slot.name = finalName;
      if (!slot.created) slot.created = now;
      slot.updated = now;
      slot.empty = false;
      slot.virgin = false;
      slot.synced = true;
      slot.diskSynced = false;
      markBankModified(true);
      const slotOrigin = addressing.addressToOrigin(slotMeta.addr, finalName, { isEmpty: false });
      loadIntoScratch(nextPatch, slotOrigin, {
        sendToSynth: true,
        patchName: finalName,
        statusMsg: `Fetched ${slotMeta.code} ("${finalName}") into Group & Scratch (${synthName} unchanged)`,
      });
    }
  };
}

/**
 * Single-slot Fetch (Option-click Fetch ← <slot>) with pre-flight hardware read & compare.
 * - Fetches hardware first (marking the slot dot amber while waiting) so confirming is instant.
 * - If hardware already matches the Group slot, shows an easily dismissable "Already Matches" OK dialog.
 * - If overwriting an unsynced real Group slot, shows the synth patch name and param/name diff summary.
 */
export function createFetchSlotFlow(deps) {
  const {
    synthName,
    state,
    patchApi,
    bankStore,
    addressing,
    storeMod,
    promptUnsaved,
    guardUnsavedChanges,
    requestSingleSlot,
    loadIntoScratch,
    markBankModified,
    renderBankSidebar,
    setActionStatus,
    ensureMidiOut,
    isDisposablePatchName,
    resolveFetchedSlotName,
    getChangedParamNames,
    countChangedParams,
  } = deps;

  let fetchInFlight = false;

  return async function fetchSingleSlotFromHardware(slotKey) {
    if (state.bankTransferActive || fetchInFlight) return;
    if (!ensureMidiOut()) return;
    if (!state.midiIn) {
      setActionStatus(`Select a From Synth port (${synthName} MIDI OUT) to Fetch slot`, 'error');
      return;
    }
    const sm = addressing.getSlotMeta(state.workingBank, slotKey);
    if (!(await guardUnsavedChanges(`fetch ${sm.code} from ${synthName}`))) return;

    const currentSlot = bankStore.getSlot(state.workingBank, slotKey);
    if (!currentSlot) return;

    fetchInFlight = true;
    state.checkingSlotKey = slotKey;
    renderBankSidebar();
    setActionStatus(`Fetching ${sm.code} from ${synthName}…`);
    let res = null;
    try {
      res = await requestSingleSlot(slotKey, sm);
    } finally {
      fetchInFlight = false;
      state.checkingSlotKey = null;
      renderBankSidebar();
    }

    if (!res?.patch) {
      setActionStatus(
        `No SysEx response fetching ${sm.code} — check ${synthName} MIDI OUT → From Synth`,
        'error'
      );
      return;
    }

    const prevSlot = bankStore.getSlot(state.workingBank, slotKey);
    if (!prevSlot) return;
    const currentName = prevSlot.name || bankStore.getSlotPatch(prevSlot)?.name || sm.code;
    const currentPatch = bankStore.getSlotPatch(prevSlot);

    const decodedHwName = (patchApi.getName?.(res.patch) || '').trim();
    const hasRealHwName = Boolean(decodedHwName) || patchApi.hasHardwareName !== false;
    const rawName =
      res.patchName !== null && res.patchName !== undefined
        ? res.patchName
        : patchApi.getName(res.patch);
    const hwName = decodedHwName || (patchApi.hasHardwareName === false ? '' : String(rawName || '').trim());

    if (!prevSlot.virgin && currentPatch) {
      const localBytes = encodeHardwareCompareBytes(patchApi, addressing, currentPatch, sm.addr, currentName);
      const hwBytes = encodeHardwareCompareBytes(patchApi, addressing, res.patch, sm.addr, hwName);
      if (bytesEqual(localBytes, hwBytes)) {
        prevSlot.synced = true;
        storeMod.saveWorkingBank(state.workingBank);
        renderBankSidebar();
        setActionStatus(`Slot ${sm.code} already matches ${synthName}`, 'ok');
        await promptUnsaved({
          title: `${synthName} Slot ${sm.code} Already Matches`,
          message: rich`Group slot ${b(sm.code)} (${b(currentName)}) already matches ${synthName} — nothing was changed.`,
          note: null,
          hint: null,
          primaryLabel: 'OK',
          secondaryLabel: null,
          discardLabel: null,
          cancelLabel: null,
        });
        return;
      }
    }

    if (!prevSlot.virgin && !prevSlot.synced && !isDisposablePatchName(currentName)) {
      const { nameDiffers, diffSummary } = describePatchDiff(
        patchApi,
        currentPatch,
        res.patch,
        currentName,
        hwName,
        hasRealHwName,
        { getChangedParamNames, countChangedParams }
      );
      const hwTarget = hwName
        ? !nameDiffers
          ? rich`${synthName}'s ${b(hwName)}`
          : rich`${b(hwName)} from ${synthName}`
        : `the ${synthName} patch`;
      const choice = await promptUnsaved({
        title: `Replace Group Slot ${sm.code}?`,
        message: rich`Replace unsynced Group slot ${b(sm.code)} (${b(currentName)}) with ${hwTarget}?`,
        detail: diffSummary,
        note: null,
        hint: rich`Leaves ${synthName} slot ${b(sm.code)} unchanged.`,
        primaryLabel: `Fetch ← ${sm.code}`,
        secondaryLabel: null,
        discardLabel: null,
      });
      if (choice !== 'store-origin') return;
    }

    const now = new Date().toISOString();
    const finalName = resolveFetchedSlotName(prevSlot, res.patch, rawName) || `Patch ${sm.code}`;
    const nextPatch = patchApi.clone(res.patch);
    patchApi.setName(nextPatch, finalName);

    bankStore.setSlotPatch(prevSlot, nextPatch);
    prevSlot.name = finalName;
    if (!prevSlot.created) prevSlot.created = now;
    prevSlot.updated = now;
    prevSlot.empty = false;
    prevSlot.virgin = false;
    prevSlot.synced = true;
    prevSlot.diskSynced = false;
    markBankModified(true);

    const slotOrigin = addressing.addressToOrigin(sm.addr, finalName, { isEmpty: false });
    loadIntoScratch(nextPatch, slotOrigin, {
      sendToSynth: !res.isLiveSlot,
      patchName: finalName,
      statusMsg: `Fetched ${sm.code} ("${finalName}") into Group & Scratch`,
    });
  };
}

export function createGroupSidebar(config) {
  const {
    synthName,
    elements,
    state,
    getWorkingBank,
    getRangeInfo,
    getSlotEntries,
    getActiveSlotKey,
    onUpdateFileStatus,
    onPopulateBrowserDest = null,
    onSelectSlot,
    onSaveScratchToSlot,
    onStoreSlotToSynth,
    onCommitRename,
    onSwapSlots,
    onClearSlot = null,
    confirmClearSlot = null,
    onFilenameInput,
    onFilenameEnter,
    supportsStoreToRange = true,
  } = config;

  let transferSlotKey = null;
  let altHeld = false;
  let lastActiveCode = null;

  function syncAltButtons() {
    if (elements.btnSendBank && !state.bankTransferActive) {
      const activeForce = altHeld && !elements.btnSendBank.disabled;
      elements.btnSendBank.textContent = activeForce ? 'Store Now →' : 'Store → Synth';
      elements.btnSendBank.classList.toggle('force-store', activeForce);
    }
    if (elements.btnFetchBank && !state.bankTransferActive) {
      const activeSingle = altHeld && !elements.btnFetchBank.disabled && Boolean(lastActiveCode);
      elements.btnFetchBank.textContent = activeSingle ? `Fetch ← ${lastActiveCode}` : 'Fetch ← Synth';
      elements.btnFetchBank.classList.toggle('btn-fetch-single', activeSingle);
    }
    if (elements.bankSlotList) {
      elements.bankSlotList.classList.toggle('alt-force-store', altHeld && !state.bankTransferActive);
    }
  }

  function beginInlineRename(entry, nameSpan) {
    if (state.bankTransferActive) return;
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'slot-name-input';
    input.maxLength = 40;
    input.value = entry.slot?.name || entry.slot?.patch?.name || '';
    input.placeholder = 'Patch name…';
    nameSpan.replaceWith(input);
    input.focus();
    input.select();

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      if (commit) {
        onCommitRename(entry.key, input.value.trim().slice(0, 40));
      }
      render();
    };

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
    input.addEventListener('click', (e) => e.stopPropagation());
  }

  function render() {
    const bank = getWorkingBank();
    if (!bank) return;

    const entries = getSlotEntries(bank);
    const rangeInfo = getRangeInfo(bank);
    const activeKey = getActiveSlotKey(bank);
    const summary = summarizeWorkbench(entries, {
      fileLinked: Boolean(state.activeFileName),
      fileDirty: Boolean(state.fileDirty),
      scratchDirty: Boolean(state.scratchDirty),
      activeKey,
    });

    if (elements.ramGroupSelect && bank.groupId !== undefined) {
      elements.ramGroupSelect.value = String(bank.groupId);
    }
    if (elements.bankSlotCount) {
      elements.bankSlotCount.textContent = `${summary.populated} / ${summary.total}`;
    }
    onUpdateFileStatus?.();
    if (elements.btnSendBank) {
      if (!state.bankTransferActive) {
        elements.btnSendBank.disabled = !summary.canStoreGroup;
        if (!summary.canStoreGroup) {
          elements.btnSendBank.classList.remove('force-store');
          elements.btnSendBank.textContent = 'Store → Synth';
        }
      }
      elements.btnSendBank.classList.toggle('needs-sync', summary.storeNeedsSync);
    }

    // Permanent 1-line Synth sync status strip (zero layout jump)
    if (elements.bankSynthStrip && elements.bankSynthStripText) {
      const shortLbl = rangeInfo?.shortLabel || '';
      const baseClass =
        summary.liveUnsynced > 0
          ? 'bank-synth-strip differs'
          : summary.live > 0
            ? 'bank-synth-strip synced'
            : 'bank-synth-strip';
      elements.bankSynthStrip.className = state.bankTransferActive ? `${baseClass} transferring` : baseClass;
      if (summary.liveUnsynced > 0) {
        elements.bankSynthStripText.textContent =
          summary.liveUnsynced < summary.live
            ? `${summary.liveUnsynced} of ${summary.live} not in synth`
            : `${summary.liveUnsynced} not in synth`;
        elements.bankSynthStrip.title = `${summary.liveUnsynced} live Group slot(s) out of sync with ${synthName} slots ${shortLbl}`.trim();
      } else if (summary.live > 0) {
        elements.bankSynthStripText.textContent =
          summary.virgin > 0
            ? `✓ ${summary.live} slot${summary.live === 1 ? '' : 's'} synced`
            : shortLbl
              ? `✓ Synth ${shortLbl} synced`
              : '✓ Synth synced';
        elements.bankSynthStrip.title =
          summary.virgin > 0
            ? `${summary.live} live slot(s) synced to ${synthName} (${summary.virgin} untouched)`
            : `All ${summary.total} slots match ${synthName} slots ${shortLbl}`.trim();
      } else {
        elements.bankSynthStripText.textContent = 'Fetch ← Synth or Open…';
        elements.bankSynthStrip.title = 'Fresh group — click Fetch ← Synth, Open a file, or edit a slot';
      }
    }

    onPopulateBrowserDest?.(entries);

    const activeEntry = activeKey !== null ? entries.find((e) => e.key === activeKey) || null : null;
    lastActiveCode = activeEntry ? activeEntry.code : null;
    syncAltButtons();
    const activeIsSilent = Boolean(activeEntry && activeEntry.nameText.trim().toLowerCase() === '/silent');
    if (elements.btnClearSlot) {
      elements.btnClearSlot.disabled = Boolean(state.bankTransferActive) || !activeEntry || activeIsSilent;
    }
    let dragSourceKey = null;
    const prevScrollTop = elements.bankSlotList.scrollTop || 0;
    elements.bankSlotList.innerHTML = '';

    for (const entry of entries) {
      const isActive = activeKey !== null && entry.key === activeKey;
      const isActiveDirty = isActive && Boolean(state.scratchDirty);
      const isTransferringRow =
        Boolean(state.bankTransferActive) && transferSlotKey !== null && entry.key === transferSlotKey;
      const code = entry.code;

      const view = deriveSlotView(entry, {
        isActiveDirty,
        linkedFile: Boolean(state.activeFileName),
      });

      const rowNotes = [];
      if (isActiveDirty) rowNotes.push('Unsaved Scratch edits');
      else if (view.virgin) rowNotes.push('Untouched slot (skipped by Store → Synth)');
      else if (!entry.diskSynced) rowNotes.push('Not saved to disk file');
      if (!view.virgin && !entry.synced) rowNotes.push(`Not stored in ${synthName} slot`);

      const row = document.createElement('div');
      row.className = `bank-slot-row${isActive ? ' active' : ''}${entry.disposable ? ' disposable' : ''}${isTransferringRow ? ' transfer-active' : ''}`;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', isActive ? 'true' : 'false');
      row.draggable = !state.bankTransferActive;
      row.title =
        `${code} — click to load, double-click to rename, drag to swap` +
        (rowNotes.length > 0 ? ` · ${rowNotes.join(' · ')}` : '');

      const numEl = document.createElement('span');
      numEl.className = 'slot-num';
      numEl.textContent = entry.numText;

      const nameEl = document.createElement('span');
      nameEl.className = 'slot-name';
      nameEl.textContent = entry.nameText;

      const metaEl = document.createElement('span');
      metaEl.className = 'slot-meta';

      const renameBtn = document.createElement('button');
      renameBtn.type = 'button';
      renameBtn.className = 'slot-rename-btn';
      renameBtn.title = `Rename ${code}`;
      renameBtn.textContent = '✎';
      renameBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        beginInlineRename(entry, nameEl);
      });

      const dotsWrap = document.createElement('span');
      dotsWrap.className = 'slot-dots';

      // Left column (Group slot & Disk)
      const compBtn = document.createElement('button');
      compBtn.type = 'button';
      compBtn.className = 'slot-dot-btn';
      const compDot = document.createElement('span');
      compDot.className = `slot-dot ${view.left}`;
      if (view.left === 'needs-action') {
        compBtn.classList.add('actionable');
        compBtn.title = `Unsaved Scratch edits — click to save into Group slot ${code} (${synthName} slot unchanged)`;
        compBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onSaveScratchToSlot(entry.key);
        });
      } else if (view.left === 'virgin') {
        compBtn.title = `Untouched placeholder in slot ${code} (not yet edited, fetched, or opened)`;
        compBtn.addEventListener('click', (e) => e.stopPropagation());
      } else if (view.left === 'synced') {
        compBtn.title = `Saved in group file (${state.activeFileName})`;
        compBtn.addEventListener('click', (e) => e.stopPropagation());
      } else {
        compBtn.title = state.activeFileName
          ? `In Group slot ${code}, not yet saved to ${state.activeFileName} — click red dot or use file menu to Save`
          : `In Group slot ${code}, not yet saved to disk — click dot or use file menu to Save`;
        compBtn.addEventListener('click', (e) => e.stopPropagation());
      }
      compBtn.appendChild(compDot);

      // Right column (Synth hardware slot)
      const isCheckingRow =
        state.checkingSlotKey !== null && state.checkingSlotKey !== undefined && entry.key === state.checkingSlotKey;
      const synthBtn = document.createElement('button');
      synthBtn.type = 'button';
      synthBtn.className = 'slot-dot-btn actionable slot-dot-synth';
      const synthDot = document.createElement('span');
      synthDot.className = `slot-dot ${isCheckingRow ? 'checking' : view.right}`;
      const skipHint = '(Option-click to store immediately)';
      if (isActiveDirty) {
        synthBtn.title = `Unsaved Scratch edits — click to check & store to ${synthName} slot ${code} ${skipHint}`;
      } else if (view.right === 'synced') {
        synthBtn.title = `Matches last known ${synthName} slot ${code} — click to verify & re-store ${skipHint}`;
      } else if (view.right === 'virgin') {
        synthBtn.title = `Untouched slot ${code} (skipped by Store → Synth) — click to check & store ${entry.nameText} to ${synthName} ${skipHint}`;
      } else {
        synthBtn.title = `Not stored in ${synthName} slot ${code} — click to check & store ${skipHint}`;
      }
      synthBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onStoreSlotToSynth(entry.key, { skipConfirm: Boolean(e.altKey) });
      });
      synthBtn.appendChild(synthDot);

      dotsWrap.append(compBtn, synthBtn);
      metaEl.append(renameBtn, dotsWrap);
      row.append(numEl, nameEl, metaEl);

      row.addEventListener('click', () => {
        if (state.bankTransferActive) return;
        onSelectSlot(entry.key);
      });
      row.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        beginInlineRename(entry, nameEl);
      });
      row.addEventListener('dragstart', (e) => {
        if (state.bankTransferActive) {
          e.preventDefault();
          return;
        }
        dragSourceKey = entry.key;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(entry.key));
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        dragSourceKey = null;
        elements.bankSlotList.querySelectorAll('.drag-over').forEach((n) => n.classList.remove('drag-over'));
      });
      row.addEventListener('dragover', (e) => {
        if (state.bankTransferActive) return;
        e.preventDefault();
        if (dragSourceKey !== null && dragSourceKey !== entry.key) row.classList.add('drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('drag-over'));
      row.addEventListener('drop', (e) => {
        if (state.bankTransferActive) return;
        e.preventDefault();
        row.classList.remove('drag-over');
        const rawFrom = dragSourceKey ?? Number(e.dataTransfer.getData('text/plain'));
        if (!Number.isNaN(rawFrom) && rawFrom !== entry.key) {
          onSwapSlots(rawFrom, entry.key);
        }
      });

      elements.bankSlotList.appendChild(row);
    }
    if (prevScrollTop) elements.bankSlotList.scrollTop = prevScrollTop;
  }

  function setTransferProgress(active, pct = 0, text = '', { mode = 'store', slotKey = null } = {}) {
    state.bankTransferActive = active;
    transferSlotKey = active ? slotKey : null;
    elements.bankSynthStrip?.classList.toggle('transferring', active);
    elements.bankSlotList?.classList.toggle('transferring', active);
    elements.bankSynthStripText?.classList.toggle('hidden', active);
    elements.bankProgressText?.classList.toggle('hidden', !active);
    if (elements.bankProgressBar) elements.bankProgressBar.style.width = active ? `${pct}%` : '0%';
    if (elements.bankProgressText) elements.bankProgressText.textContent = text;
    if (elements.ramGroupSelect) elements.ramGroupSelect.disabled = active;
    if (elements.btnClearSlot && active) elements.btnClearSlot.disabled = true;

    if (mode === 'fetch') {
      if (elements.btnSendBank) {
        elements.btnSendBank.disabled = active;
        if (active) elements.btnSendBank.classList.remove('force-store');
      }
      if (elements.btnFetchBank) {
        elements.btnFetchBank.textContent = active ? 'Cancel' : 'Fetch ← Synth';
        if (active) elements.btnFetchBank.classList.remove('btn-fetch-single');
      }
    } else {
      if (elements.btnSendBank) {
        elements.btnSendBank.textContent = active ? 'Cancel' : 'Store → Synth';
        if (active) elements.btnSendBank.classList.remove('force-store');
      }
      if (elements.btnFetchBank) {
        elements.btnFetchBank.disabled = active;
        if (active) elements.btnFetchBank.classList.remove('btn-fetch-single');
      }
    }
    if (!active) syncAltButtons();
  }

  function bind() {
    elements.bankNameInput?.addEventListener('input', () => {
      onFilenameInput?.(elements.bankNameInput.value);
    });
    elements.bankNameInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        elements.bankNameInput.blur();
        onFilenameEnter?.();
      }
    });

    if (onClearSlot) {
      elements.btnClearSlot?.addEventListener('click', async () => {
        if (state.bankTransferActive) return;
        const bank = getWorkingBank();
        if (!bank) return;
        const activeKey = getActiveSlotKey(bank);
        if (activeKey === null) return;
        const entry = getSlotEntries(bank).find((e) => e.key === activeKey);
        if (!entry || entry.nameText.trim().toLowerCase() === '/silent') return;
        if (
          confirmClearSlot &&
          !(await confirmClearSlot(entry.code, entry.slot?.name || entry.slot?.patch?.name || ''))
        ) {
          return;
        }
        onClearSlot(entry.key, entry);
      });
    }

    if (elements.btnSendBank || elements.btnFetchBank || elements.bankSlotList) {
      const setAlt = (down) => {
        if (altHeld === down) return;
        altHeld = down;
        syncAltButtons();
      };
      window.addEventListener('keydown', (e) => { if (e.key === 'Alt') setAlt(true); });
      window.addEventListener('keyup', (e) => { if (e.key === 'Alt') setAlt(false); });
      window.addEventListener('blur', () => setAlt(false));
    }
  }

  return {
    render,
    setTransferProgress,
    bind,
  };
}
