/**
 * Shared Promise-based Unsaved Changes Modal Controller
 * Presents the standard choices when leaving a dirty scratch buffer:
 *   - 'store-origin' (when scratch came from a user-writable slot)
 *   - 'store-as'     (open Store To… picker, then continue)
 *   - 'discard'      (discard scratch changes and continue)
 *   - 'cancel'       (stay on current scratch buffer)
 */

import { hasUnsavedGroupWork } from './group-sidebar.js';

export function createUnsavedDialog(dialogEl) {
  const titleEl = dialogEl.querySelector('.modal-header h2');
  const msgEl = dialogEl.querySelector('[data-role="unsaved-msg"]');
  const noteEl = dialogEl.querySelector('[data-role="unsaved-note"]');
  const btnStoreOrigin = dialogEl.querySelector('[data-action="store-origin"]');
  const btnStoreAs = dialogEl.querySelector('[data-action="store-as"]');
  const btnDiscard = dialogEl.querySelector('[data-action="discard"]');
  const btnCancel = dialogEl.querySelector('[data-action="cancel"]');
  const checkRowEl = dialogEl.querySelector('[data-role="unsaved-check-row"]');
  const checkInputEl = dialogEl.querySelector('[data-role="unsaved-check"]');
  const checkLabelEl = dialogEl.querySelector('[data-role="unsaved-check-label"]');

  return function promptUnsaved({
    title = 'Unsaved Scratch Changes',
    message = null,
    note = null,
    originLabel = '',
    writableOriginLabel = null,
    nextActionLabel = 'switch patches',
    primaryLabel = null,
    secondaryLabel = 'Store To…',
    discardLabel = 'Discard Changes',
    checkbox = null,
  }) {
    return new Promise((resolve) => {
      if (titleEl) titleEl.textContent = title;
      msgEl.textContent =
        message ||
        `Scratch patch (${originLabel}) has unsaved edits. What would you like to do before you ${nextActionLabel}?`;
      if (noteEl) {
        noteEl.textContent = note || '';
        noteEl.classList.toggle('hidden', !note);
      }

      btnDiscard.textContent = discardLabel;

      const resolvedPrimary = primaryLabel ?? (writableOriginLabel ? `Store to ${writableOriginLabel}` : null);
      if (resolvedPrimary) {
        btnStoreOrigin.textContent = resolvedPrimary;
        btnStoreOrigin.classList.remove('hidden');
      } else {
        btnStoreOrigin.classList.add('hidden');
      }

      if (secondaryLabel) {
        btnStoreAs.textContent = secondaryLabel;
        btnStoreAs.classList.remove('hidden');
      } else {
        btnStoreAs.classList.add('hidden');
      }

      let onCheckChange = null;
      if (checkRowEl && checkInputEl && checkLabelEl) {
        if (checkbox) {
          checkLabelEl.textContent = checkbox.label || '';
          checkInputEl.checked = Boolean(checkbox.checked);
          checkInputEl.disabled = Boolean(checkbox.disabled);
          checkRowEl.classList.remove('hidden');
          onCheckChange = () => {
            checkbox.onChange?.(checkInputEl.checked, {
              setPrimaryLabel: (lbl) => {
                if (lbl) btnStoreOrigin.textContent = lbl;
              },
            });
          };
          checkInputEl.addEventListener('change', onCheckChange);
        } else {
          checkRowEl.classList.add('hidden');
        }
      }

      let settled = false;
      const finish = (choice) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (dialogEl.open) dialogEl.close();
        resolve(choice);
      };

      const onOrigin = () => finish('store-origin');
      const onAs = () => finish('store-as');
      const onDiscard = () => finish('discard');
      const onCancel = () => finish('cancel');
      const onNativeCancel = (e) => {
        e.preventDefault();
        finish('cancel');
      };

      function cleanup() {
        btnStoreOrigin.removeEventListener('click', onOrigin);
        btnStoreAs.removeEventListener('click', onAs);
        btnDiscard.removeEventListener('click', onDiscard);
        btnCancel.removeEventListener('click', onCancel);
        dialogEl.removeEventListener('cancel', onNativeCancel);
        if (checkInputEl && onCheckChange) {
          checkInputEl.removeEventListener('change', onCheckChange);
        }
      }

      btnStoreOrigin.addEventListener('click', onOrigin);
      btnStoreAs.addEventListener('click', onAs);
      btnDiscard.addEventListener('click', onDiscard);
      btnCancel.addEventListener('click', onCancel);
      dialogEl.addEventListener('cancel', onNativeCancel);

      dialogEl.showModal();
      (resolvedPrimary ? btnStoreOrigin : secondaryLabel ? btnStoreAs : btnCancel).focus();
    });
  };
}

/**
 * Shared Unsaved Scratch, Unsaved Group, and Before-Save Guard Factory
 * Standardizes the Save / Store / Also-store-to-synth checkbox behavior across editors.
 */
export function createUnsavedGuards(promptUnsaved, config) {
  const {
    synthName,
    isScratchDirty,
    isFileDirty,
    isFileLinked = () => true,
    getOriginLabel,
    getWritableOrigin,
    getGroupDocLabel,
    countUnsyncedSlots,
    getAlsoStoreToSynth,
    setAlsoStoreToSynth,
    onSaveScratchToOrigin,
    onOpenStoreTo,
    onSaveGroupToDisk,
  } = config;

  async function guardUnsavedChanges(nextActionLabel) {
    if (!isScratchDirty()) return true;

    const writable = getWritableOrigin();
    const code = writable?.code || null;
    const inGroup = Boolean(writable?.inGroup);
    let sendToSynth = getAlsoStoreToSynth();

    const primaryText = (alsoSynth) => {
      if (!code) return null;
      if (!inGroup) return `Store to ${code}`;
      return alsoSynth ? `Save & Store to ${code}` : `Save in Group ${code}`;
    };

    const choice = await promptUnsaved({
      originLabel: getOriginLabel(),
      writableOriginLabel: code,
      primaryLabel: primaryText(sendToSynth),
      secondaryLabel: 'Save To…',
      nextActionLabel,
      checkbox: inGroup
        ? {
            label: `Also store to ${synthName} slot ${code}`,
            checked: sendToSynth,
            onChange: (checked, { setPrimaryLabel }) => {
              sendToSynth = checked;
              setAlsoStoreToSynth(checked);
              setPrimaryLabel(primaryText(checked));
            },
          }
        : null,
    });

    if (choice === 'cancel') return false;
    if (choice === 'discard') return true;
    if (choice === 'store-origin' && writable) {
      return Boolean(await onSaveScratchToOrigin({ writeToSynth: inGroup ? sendToSynth : true }));
    }
    if (choice === 'store-as') {
      return Boolean(await onOpenStoreTo());
    }
    return false;
  }

  async function guardUnsavedGroup(nextActionLabel) {
    const linked = Boolean(isFileLinked());
    const unsyncedCount = countUnsyncedSlots();
    if (
      !hasUnsavedGroupWork({
        fileLinked: linked,
        fileDirty: isFileDirty(),
        unsyncedSlots: unsyncedCount,
      })
    ) {
      return true;
    }

    const message = linked
      ? `Group "${getGroupDocLabel()}" has unsaved changes. Save to disk before you ${nextActionLabel}?`
      : `Group "${getGroupDocLabel()}" has not been saved to disk. Save before you ${nextActionLabel}?`;

    const note =
      unsyncedCount > 0
        ? `Note: ${unsyncedCount === 1 ? '1 slot is' : `${unsyncedCount} slots are`} not stored on ${synthName} (Cancel to store first).`
        : null;

    const choice = await promptUnsaved({
      title: 'Unsaved Group Changes',
      message,
      note,
      primaryLabel: linked ? 'Save Group' : 'Save Group…',
      secondaryLabel: null,
      discardLabel: 'Discard Group Changes',
    });

    if (choice === 'cancel') return false;
    if (choice === 'store-origin') {
      return Boolean(await onSaveGroupToDisk());
    }
    return true;
  }

  async function beforeSave() {
    if (!isScratchDirty()) return true;

    const writable = getWritableOrigin();
    const inGroup = Boolean(writable?.inGroup);
    const code = inGroup ? writable.code : null;
    const choice = await promptUnsaved({
      title: 'Unsaved Scratch Edits',
      message: `Scratch patch (${getOriginLabel()}) has unsaved edits. Include them in the group before saving to disk?`,
      primaryLabel: code ? `Save in Group ${code} & Disk` : null,
      secondaryLabel: null,
      discardLabel: 'Save Without Scratch',
    });

    if (choice === 'cancel') return false;
    if (choice === 'store-origin' && inGroup) {
      await onSaveScratchToOrigin({ writeToSynth: false });
    }
    return true;
  }

  async function confirmClearSlot(code, slotName = '') {
    const label = slotName ? `${code} (${slotName})` : code;
    const choice = await promptUnsaved({
      title: 'Clear Group Slot',
      message: `Replace Group slot ${label} with /silent? (${synthName} slot is unchanged until you Store.)`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: 'Clear to /silent',
    });
    return choice === 'discard';
  }

  async function confirmReplaceScratch(patchName, targetLabel, groupCode = null) {
    const choice = await promptUnsaved({
      title: groupCode ? 'Replace Group Slot?' : 'Replace Scratch Patch?',
      message: groupCode
        ? `Replace Group slot ${groupCode} ("${patchName}") with ${targetLabel}? (${synthName} slot is unchanged until you Store.)`
        : `Replace "${patchName}" in Scratch with ${targetLabel}? (${synthName} slot is unchanged until you Store.)`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: `Load ${targetLabel}`,
    });
    return choice === 'discard';
  }

  async function confirmReplaceSlotFromFetch(code, slotName = '') {
    const label = slotName ? `${code} ("${slotName}")` : code;
    const choice = await promptUnsaved({
      title: 'Replace Group Slot?',
      message: `Group slot ${label} is not stored on ${synthName}. Replace it by fetching ${code} from ${synthName}?`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: `Fetch ← ${code}`,
    });
    return choice === 'discard';
  }

  async function confirmRevertFile(fileName) {
    const choice = await promptUnsaved({
      title: 'Revert to Saved File?',
      message: `Revert "${fileName}" to the last saved copy on disk? All unsaved Group and Scratch changes will be lost. (${synthName} slots are unchanged.)`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: 'Revert to Saved',
    });
    return choice === 'discard';
  }

  return {
    guardUnsavedChanges,
    guardUnsavedGroup,
    beforeSave,
    confirmClearSlot,
    confirmReplaceScratch,
    confirmReplaceSlotFromFetch,
    confirmRevertFile,
  };
}
