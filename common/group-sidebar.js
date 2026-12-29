/**
 * Shared Patch Group Sidebar Controller
 *
 * Renders the Option C two-column dot matrix (Group/Disk vs. Synth slot),
 * in-place fixed-height Synth sync & transfer progress strip, drag-to-swap,
 * inline slot renaming, unified filename bar wiring, and Option/Alt-key force Store preview.
 */

import { compactDateString } from './file-io.js';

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
      const synthBtn = document.createElement('button');
      synthBtn.type = 'button';
      synthBtn.className = 'slot-dot-btn';
      const synthDot = document.createElement('span');
      synthDot.className = `slot-dot ${view.right}`;
      if (isActiveDirty) {
        synthBtn.classList.add('actionable');
        synthBtn.title = `Unsaved Scratch edits — click to save & store to ${synthName} slot ${code}`;
        synthBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onStoreSlotToSynth(entry.key);
        });
      } else if (view.right === 'synced') {
        synthBtn.title = `Matches ${synthName} slot ${code}`;
        synthBtn.addEventListener('click', (e) => e.stopPropagation());
      } else if (view.right === 'virgin') {
        synthBtn.classList.add('actionable');
        synthBtn.title = `Untouched slot ${code} (skipped by Store → Synth) — click to store ${entry.nameText} to ${synthName}`;
        synthBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onStoreSlotToSynth(entry.key);
        });
      } else {
        synthBtn.classList.add('actionable');
        synthBtn.title = `Not stored in ${synthName} slot ${code} — click to store`;
        synthBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          onStoreSlotToSynth(entry.key);
        });
      }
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

    if (elements.btnSendBank || elements.btnFetchBank) {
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
