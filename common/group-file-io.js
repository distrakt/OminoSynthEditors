/**
 * Shared Patch Group File I/O Controller (.json / .syx Open, Save, Save As, Export .syx)
 * Used across all WebMidiEditors synths.
 */

import {
  sanitizeFilename,
  supportsFileSystemAccess,
  writeBytesToHandle,
  writeTextToHandle,
  readFileFromHandle,
  pickOpenBankFile,
  pickSaveBankFile,
  pickSaveSyxFile,
  triggerDownload,
} from './file-io.js';

export function createGroupFileIO(config) {
  const {
    elements,
    state,
    fileSuffix,
    getSuggestedFilename = null,
    syxInvalidMessage,
    getWorkingBank,
    serializeBankJson,
    parseBankJson,
    decodeMultiSysEx,
    bankFromSysExPatches,
    encodeBankSysEx,
    getSyxExportInfo,
    saveRememberedFileHandle,
    loadRememberedFileHandle,
    guardUnsavedChanges,
    guardUnsavedGroup = null,
    confirmRevertFile = null,
    isScratchDirty = () => false,
    countUnsyncedSlots = () => 0,
    beforeSave = null,
    onAfterSave = null,
    onBankLoaded,
    isActive = () => true,
    setActionStatus,
  } = config;

  function updateStatus() {
    if (elements.btnBankRevert) {
      const canRevert =
        Boolean(state.activeFileHandle) && Boolean(state.fileDirty || isScratchDirty());
      elements.btnBankRevert.disabled = !canRevert;
    }
    const pill = elements.bankFileStatus;
    const dot = elements.docDot;
    const nameInput = elements.docNameInput;
    if (dot && nameInput) {
      const linked = Boolean(state.activeFileName);
      const savedInSync = linked && !state.fileDirty;
      const unlinkedVolatile = !linked && Boolean(state.fileDirty) && countUnsyncedSlots() > 0;
      const dotState = savedInSync
        ? 'saved'
        : linked
          ? 'dirty'
          : unlinkedVolatile
            ? 'unlinked-dirty'
            : 'unlinked';
      dot.className = `doc-dot ${dotState}`;
      if (dot.tagName === 'BUTTON') dot.disabled = savedInSync;
      elements.btnBankSave?.classList.toggle('needs-save', linked ? Boolean(state.fileDirty) : unlinkedVolatile);
      nameInput.classList.toggle('unlinked', !linked);
      if (document.activeElement !== nameInput) {
        const bank = getWorkingBank();
        nameInput.value = linked
          ? state.activeFileName
          : (bank?.name || (getSuggestedFilename ? getSuggestedFilename(bank) : ''));
      }
      const tip = savedInSync
        ? `Saved in sync with ${state.activeFileName} (use Save As… to inspect folder)`
        : linked
          ? `Unsaved changes — click red dot or use file menu to update ${state.activeFileName}`
          : unlinkedVolatile
            ? 'Not saved to disk or synth — edit filename and click grey dot to Save or use file menu.'
            : 'Not yet saved to disk — edit filename and click grey dot to Save or use file menu.';
      nameInput.title = tip;
      dot.title = tip;
      return;
    }
    if (!pill) return;
    if (dot) {
      const savedInSync = Boolean(state.activeFileName) && !state.fileDirty;
      dot.className = `doc-dot ${savedInSync ? 'saved' : 'dirty'}`;
      if (dot.tagName === 'BUTTON') dot.disabled = savedInSync;
      if (state.activeFileName) {
        pill.textContent = state.activeFileName;
        pill.className = `bank-file-pill ${savedInSync ? 'linked' : 'dirty'}`;
        const tip = savedInSync
          ? `Saved in sync with ${state.activeFileName} (use Save As… to inspect folder)`
          : `Unsaved group changes — click red dot or use file menu to update ${state.activeFileName}`;
        pill.title = tip;
        dot.title = tip;
      } else {
        pill.textContent = state.fileDirty ? 'Unsaved Group' : 'Unsaved Group (not on disk)';
        pill.className = 'bank-file-pill dirty';
        const tip = 'Group is not yet saved to disk — click red dot or use file menu to create a .json file';
        pill.title = tip;
        dot.title = tip;
      }
      return;
    }
    if (state.activeFileName) {
      pill.textContent = state.fileDirty
        ? `● ${state.activeFileName}`
        : `✓ ${state.activeFileName}`;
      pill.className = `bank-file-pill ${state.fileDirty ? 'dirty' : 'linked'}`;
      pill.title = state.fileDirty
        ? `Modified locally — click Save in the file menu to write to ${state.activeFileName}`
        : `Saved in sync with ${state.activeFileName}`;
    } else {
      pill.textContent = state.fileDirty ? '● Local auto-save (unsaved to disk)' : 'Local auto-save';
      pill.className = `bank-file-pill ${state.fileDirty ? 'dirty' : ''}`;
      pill.title = 'Stored in browser localStorage';
    }
  }

  function markDirty() {
    state.fileDirty = true;
    updateStatus();
  }

  function markClean() {
    state.fileDirty = false;
    updateStatus();
  }

  function unlink(dirty = false) {
    state.activeFileHandle = null;
    state.activeFileName = '';
    state.fileDirty = dirty;
    saveRememberedFileHandle?.(null);
    updateStatus();
  }

  async function restoreHandle() {
    const savedHandle = await loadRememberedFileHandle?.();
    if (savedHandle && savedHandle.name) {
      state.activeFileHandle = savedHandle;
      state.activeFileName = savedHandle.name;
    }
    updateStatus();
  }

  let pendingOpenKeepRange = false;

  async function openFromFile(file, handle = null, { skipGuard = false, keepCurrentRange = false } = {}) {
    if (!file) return false;
    if (!skipGuard && guardUnsavedChanges && !(await guardUnsavedChanges('open another group'))) {
      return false;
    }
    if (!skipGuard && guardUnsavedGroup && !(await guardUnsavedGroup('open another group'))) {
      return false;
    }
    try {
      const isSyx = /\.(syx|bin)$/i.test(file.name);
      let bank;
      if (isSyx) {
        const patches = decodeMultiSysEx(new Uint8Array(await file.arrayBuffer()));
        if (patches.length === 0) {
          setActionStatus(syxInvalidMessage, 'error');
          return false;
        }
        bank = bankFromSysExPatches(patches, file.name.replace(/\.(syx|bin)$/i, ''));
      } else {
        bank = parseBankJson(await file.text());
      }

      if (keepCurrentRange) {
        const curGroupId = getWorkingBank()?.groupId;
        if (curGroupId !== undefined) bank.groupId = curGroupId;
      }

      const linkedHandle = isSyx ? null : handle;
      if (handle) state.lastDirHandle = handle;
      state.activeFileHandle = linkedHandle;
      state.activeFileName = linkedHandle ? file.name : '';
      state.fileDirty = false;
      await saveRememberedFileHandle?.(linkedHandle);
      onBankLoaded?.(bank, { isSyx, fileName: file.name, handle: linkedHandle, keepCurrentRange });
      updateStatus();
      return true;
    } catch (err) {
      setActionStatus(`Could not open ${file.name}: ${err.message}`, 'error');
      return false;
    }
  }

  async function openFromDisk({ keepCurrentRange = false } = {}) {
    if (guardUnsavedChanges && !(await guardUnsavedChanges('open another group'))) return;
    if (guardUnsavedGroup && !(await guardUnsavedGroup('open another group'))) return;
    if (supportsFileSystemAccess()) {
      try {
        const { handle, file } = await pickOpenBankFile(
          undefined,
          state.activeFileHandle || state.lastDirHandle || null
        );
        if (handle) state.lastDirHandle = handle;
        await openFromFile(file, /\.(syx|bin)$/i.test(file.name) ? null : handle, {
          skipGuard: true,
          keepCurrentRange,
        });
      } catch (err) {
        if (err.name !== 'AbortError') setActionStatus(`Open failed: ${err.message}`, 'error');
      }
    } else {
      pendingOpenKeepRange = keepCurrentRange;
      elements.fileOpenBank?.click();
    }
  }

  async function save(forceSaveAs = false) {
    if (beforeSave && !(await beforeSave({ forceSaveAs }))) return false;
    const bank = getWorkingBank();
    const jsonText = serializeBankJson(bank);
    const suggestedName = getSuggestedFilename
      ? getSuggestedFilename(bank)
      : `${sanitizeFilename(bank.name)}${fileSuffix}`;

    if (supportsFileSystemAccess()) {
      try {
        let handle = forceSaveAs ? null : state.activeFileHandle;
        if (!handle) {
          handle = await pickSaveBankFile(
            suggestedName,
            undefined,
            state.activeFileHandle || state.lastDirHandle || null
          );
        }
        await writeTextToHandle(handle, jsonText);
        state.activeFileHandle = handle;
        state.lastDirHandle = handle;
        state.activeFileName = handle.name;
        state.fileDirty = false;
        await saveRememberedFileHandle?.(handle);
        onAfterSave?.({ fileName: handle.name, handle });
        updateStatus();
        setActionStatus(`Saved group to ${handle.name}`, 'ok');
        return true;
      } catch (err) {
        if (err.name === 'AbortError') return false;
        setActionStatus(`Save failed: ${err.message}`, 'error');
        return false;
      }
    }

    triggerDownload(suggestedName, jsonText, 'application/json');
    state.fileDirty = false;
    onAfterSave?.({ fileName: suggestedName, handle: null });
    updateStatus();
    setActionStatus(`Downloaded ${suggestedName}`, 'ok');
    return true;
  }

  async function exportSysEx() {
    const bank = getWorkingBank();
    const bytes = encodeBankSysEx(bank);
    const { filename, statusMessage } = getSyxExportInfo(bank, bytes);

    if (supportsFileSystemAccess()) {
      try {
        const handle = await pickSaveSyxFile(
          filename,
          undefined,
          state.activeFileHandle || state.lastDirHandle || null
        );
        await writeBytesToHandle(handle, bytes);
        state.lastDirHandle = handle;
        const msg = statusMessage
          ? statusMessage.replace(/^Exported\b/, 'Saved').replace(filename, handle.name)
          : `Saved ${handle.name} (${bytes.length} bytes)`;
        setActionStatus(msg, 'ok');
        return true;
      } catch (err) {
        if (err.name === 'AbortError') return false;
        setActionStatus(`Save .syx failed: ${err.message}`, 'error');
        return false;
      }
    }

    triggerDownload(filename, bytes, 'application/octet-stream');
    setActionStatus(statusMessage, 'ok');
    return true;
  }

  async function revertToSaved() {
    const handle = state.activeFileHandle;
    if (!handle || (!state.fileDirty && !isScratchDirty())) return false;
    const label = state.activeFileName || handle.name || 'this file';
    if (confirmRevertFile && !(await confirmRevertFile(label))) return false;
    try {
      const file = await readFileFromHandle(handle);
      const bank = parseBankJson(await file.text());
      const fileName = file.name || handle.name;
      state.activeFileHandle = handle;
      state.lastDirHandle = handle;
      state.activeFileName = fileName;
      state.fileDirty = false;
      onBankLoaded?.(bank, { isSyx: false, fileName, handle, isRevert: true });
      updateStatus();
      return true;
    } catch (err) {
      setActionStatus(`Revert failed: ${err.message}`, 'error');
      return false;
    }
  }

  function bind() {
    elements.btnBankOpen?.addEventListener('click', () => openFromDisk({ keepCurrentRange: false }));
    elements.btnBankOpenInRange?.addEventListener('click', () =>
      openFromDisk({ keepCurrentRange: true })
    );
    elements.fileOpenBank?.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      const keep = pendingOpenKeepRange;
      pendingOpenKeepRange = false;
      if (f) openFromFile(f, null, { skipGuard: true, keepCurrentRange: keep });
    });
    elements.btnBankSave?.addEventListener('click', () => save(false));
    elements.btnBankSaveAs?.addEventListener('click', () => save(true));
    elements.btnBankRevert?.addEventListener('click', revertToSaved);
    elements.btnBankExportSyx?.addEventListener('click', exportSysEx);
    elements.docDot?.addEventListener('click', () => {
      if (state.fileDirty || !state.activeFileName) save(false);
    });
  }

  return {
    updateStatus,
    markDirty,
    markClean,
    unlink,
    restoreHandle,
    openFromFile,
    openFromDisk,
    save,
    revertToSaved,
    exportSysEx,
    bind,
  };
}
