/**
 * Shared Promise-based Unsaved Changes Modal Controller
 * Presents the standard choices when leaving a dirty scratch buffer:
 *   - 'store-origin' (when scratch came from a user-writable slot)
 *   - 'store-as'     (open Store To… picker, then continue)
 *   - 'discard'      (discard scratch changes and continue)
 *   - 'cancel'       (stay on current scratch buffer)
 */

import { hasUnsavedGroupWork } from './group-sidebar.js';

export function b(text) {
  return { strong: String(text ?? '') };
}

export function rich(strings, ...values) {
  const parts = [];
  for (let i = 0; i < strings.length; i++) {
    if (strings[i]) parts.push(strings[i]);
    if (i < values.length) {
      const v = values[i];
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== null && item !== undefined && item !== '') parts.push(item);
        }
      } else if (v !== null && v !== undefined && v !== '') {
        parts.push(v);
      }
    }
  }
  return parts;
}

export function richTextToPlain(content) {
  if (!content) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') return String(part.strong ?? part.code ?? part.text ?? '');
        return '';
      })
      .join('');
  }
  return String(content);
}

function renderRichText(el, content) {
  if (!el) return;
  if (!content) {
    el.textContent = '';
    return;
  }
  if (typeof content === 'string' || !Array.isArray(content) || typeof document === 'undefined' || !document.createElement) {
    el.textContent = richTextToPlain(content);
    return;
  }
  el.textContent = '';
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) el.appendChild(document.createTextNode(part));
    } else if (part && typeof part === 'object' && part.strong !== undefined) {
      const strongEl = document.createElement('strong');
      strongEl.textContent = String(part.strong);
      el.appendChild(strongEl);
    } else if (part && typeof part === 'object' && part.code !== undefined) {
      const codeEl = document.createElement('code');
      codeEl.textContent = String(part.code);
      el.appendChild(codeEl);
    } else if (part && typeof part === 'object' && part.text !== undefined) {
      el.appendChild(document.createTextNode(String(part.text)));
    }
  }
}

export function createUnsavedDialog(dialogEl) {
  const titleEl = dialogEl.querySelector('.modal-header h2');
  const msgEl = dialogEl.querySelector('[data-role="unsaved-msg"]');
  const detailEl = dialogEl.querySelector('[data-role="unsaved-detail"]');
  const noteEl = dialogEl.querySelector('[data-role="unsaved-note"]');
  const hintEl = dialogEl.querySelector('[data-role="unsaved-hint"]');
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
    detail = null,
    note = null,
    hint = null,
    originLabel = '',
    writableOriginLabel = null,
    nextActionLabel = 'switch patches',
    primaryLabel = null,
    secondaryLabel = 'Store To…',
    discardLabel = 'Discard Changes',
    cancelLabel = 'Cancel',
    checkbox = null,
  }) {
    return new Promise((resolve) => {
      if (titleEl) titleEl.textContent = title;
      renderRichText(
        msgEl,
        message ||
          rich`Scratch patch (${b(originLabel)}) has unsaved edits. What would you like to do before you ${nextActionLabel}?`
      );
      if (detailEl) {
        renderRichText(detailEl, detail);
        detailEl.classList.toggle('hidden', !detail);
      }
      if (noteEl) {
        renderRichText(noteEl, note);
        noteEl.classList.toggle('hidden', !note);
      }
      if (hintEl) {
        renderRichText(hintEl, hint);
        hintEl.classList.toggle('hidden', !hint);
      }

      if (discardLabel) {
        btnDiscard.textContent = discardLabel;
        btnDiscard.classList.remove('hidden');
      } else {
        btnDiscard.classList.add('hidden');
      }

      if (cancelLabel) {
        btnCancel.textContent = cancelLabel;
        btnCancel.classList.remove('hidden');
      } else {
        btnCancel.classList.add('hidden');
      }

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

    const docLabel = getGroupDocLabel();
    const message = linked
      ? rich`Group ${b(docLabel)} has unsaved changes. Save to disk before you ${nextActionLabel}?`
      : rich`Group ${b(docLabel)} has not been saved to disk. Save before you ${nextActionLabel}?`;

    const note =
      unsyncedCount > 0
        ? rich`${b(unsyncedCount === 1 ? '1 slot' : `${unsyncedCount} slots`)} ${unsyncedCount === 1 ? 'is' : 'are'} not stored on ${synthName} — click ${b('Cancel')} to store first.`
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
      message: rich`Scratch patch (${b(getOriginLabel())}) has unsaved edits. Include them in the group before saving to disk?`,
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
    const choice = await promptUnsaved({
      title: 'Clear Group Slot',
      message: slotName
        ? rich`Replace Group slot ${b(code)} (${b(slotName)}) with ${b('/silent')}?`
        : rich`Replace Group slot ${b(code)} with ${b('/silent')}?`,
      hint: rich`${synthName} slot ${b(code)} is unchanged until you Store.`,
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
        ? rich`Replace Group slot ${b(groupCode)} (${b(patchName)}) with ${b(targetLabel)}?`
        : rich`Replace ${b(patchName)} in your scratch patch with ${b(targetLabel)}?`,
      hint: groupCode
        ? rich`${synthName} slot ${b(groupCode)} is unchanged until you Store.`
        : `${synthName} slots are unchanged until you Store.`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: `Load ${targetLabel}`,
    });
    return choice === 'discard';
  }

  async function confirmReplaceSlotFromFetch(code, slotName = '') {
    const choice = await promptUnsaved({
      title: 'Replace Group Slot?',
      message: slotName
        ? rich`Group slot ${b(code)} (${b(slotName)}) is not stored on ${synthName}. Replace it by fetching ${b(code)} from ${synthName}?`
        : rich`Group slot ${b(code)} is not stored on ${synthName}. Replace it by fetching ${b(code)} from ${synthName}?`,
      hint: rich`Leaves ${synthName} slot ${b(code)} unchanged.`,
      primaryLabel: null,
      secondaryLabel: null,
      discardLabel: `Fetch ← ${code}`,
    });
    return choice === 'discard';
  }

  async function confirmRevertFile(fileName) {
    const choice = await promptUnsaved({
      title: 'Revert to Saved File?',
      message: rich`Revert ${b(fileName)} to the last saved copy on disk?`,
      note: 'All unsaved Group and scratch patch changes will be lost.',
      hint: `${synthName} slots are unchanged.`,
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
