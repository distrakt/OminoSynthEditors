/**
 * Hardware Self-Test Modal Controller
 *
 * Bridges the pure zero-DOM runner (common/hardware-selftest.js) to the editor
 * shell modal UI, tab-title progress glyphs, and live slider animation with clean
 * scratch snapshot/restore.
 */

import { createSelfTestRunner } from './hardware-selftest.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function optById(id) {
  try {
    return document.getElementById(id);
  } catch {
    return null;
  }
}

export function createSelfTestController({
  driver,
  patchApi,
  paramsApi,
  ctx,
  getLoadedBuildStamp,
}) {
  const {
    meta,
    memory = null,
    midi: midiApi,
    selfTest: selfTestConfig = null,
    ui: uiApi = {},
  } = driver;
  const hasEditBufFetch = Boolean(midiApi.requestEditBufferFetch || midiApi.requestEditBuffer);

  // Destructure every engine verb/ref used directly by the modal; `ctx` itself is
  // forwarded opaquely only to driver.midi / driver.ui callbacks per the driver contract.
  const {
    state,
    el,
    paramControls,
    kbdController,
    guardUnsavedChanges,
    guardUnsavedGroup,
    refreshAllControls,
    refreshEnvelopes,
    renderBankSidebar,
    sendRawMidi,
    clearEditThrottle,
    sendScratchLive,
    cancelParamPush,
    setActionStatus,
  } = ctx;

  for (const [key, val] of Object.entries({
    state,
    el,
    paramControls,
    kbdController,
    guardUnsavedChanges,
    guardUnsavedGroup,
    refreshAllControls,
    refreshEnvelopes,
    renderBankSidebar,
    sendRawMidi,
    clearEditThrottle,
    sendScratchLive,
    cancelParamPush,
    setActionStatus,
  })) {
    if (val === undefined) {
      throw new Error(`selftest-modal: missing required ctx.${key}`);
    }
  }

  function waitForSelfTestReply(triggerFn, timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (state.selftestFetchResolver === onReply) state.selftestFetchResolver = null;
        resolve(null);
      }, timeoutMs);
      const onReply = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (state.selftestFetchResolver === onReply) state.selftestFetchResolver = null;
        resolve(res?.patch || null);
      };
      state.selftestFetchResolver = onReply;
      Promise.resolve()
        .then(() => triggerFn())
        .catch(() => onReply(null));
    });
  }

  function buildSelfTestEnv({ show } = {}) {
    // Only synths with a true Edit Buffer read opcode reflect live param edits on read-back;
    // borrowed RAM/flash scratch slots hold the last dumped patch, not live CC/param changes.
    const canReadScratch = Boolean(hasEditBufFetch);
    const canStoreSlots = Boolean(
      midiApi.storeSlotToHardware && midiApi.requestPatch && memory?.userSlots?.length
    );
    const fetchTimeoutMs = Math.max(
      1500,
      midiApi.singleFetchTimeoutMs ?? midiApi.groupFetchTimeoutMs ?? 2000
    );
    const fetchGapMs = Math.max(40, midiApi.groupFetchDelayMs ?? 40);
    const storeSettleMs = Math.max(220, (midiApi.groupStoreDelayMs ?? 150) + 100);

    return {
      synthName: meta.synthName,
      params: paramsApi,
      patch: patchApi,
      midi: midiApi,
      encodeCtx: ctx,
      memory,
      knownQuirks: selfTestConfig?.knownQuirks || [],
      canReadScratch,
      canStoreSlots,
      send: (messages, description) => sendRawMidi(messages, description),
      writeScratch: async (patchObj) => {
        const ok = Boolean(sendScratchLive(patchObj, { label: 'Self-Test', quiet: true }));
        if (ok) await sleep(Math.max(80, midiApi.scratchSettleMs ?? 80));
        return ok;
      },
      readScratch: () => {
        if (!state.midiOut || !state.midiIn || !hasEditBufFetch) return Promise.resolve(null);
        return waitForSelfTestReply(
          () =>
            midiApi.requestEditBufferFetch
              ? midiApi.requestEditBufferFetch(ctx)
              : midiApi.requestEditBuffer(ctx),
          fetchTimeoutMs
        );
      },
      readSlot: (addr) => {
        if (!state.midiOut || !state.midiIn || !midiApi.requestPatch) return Promise.resolve(null);
        return waitForSelfTestReply(
          () => midiApi.requestPatch(ctx, addr, { isGroupFetch: false }),
          fetchTimeoutMs
        );
      },
      storeSlot: async (addr, patchObj) => {
        if (!state.midiOut || !midiApi.storeSlotToHardware) return false;
        const raw = patchApi.clone(patchObj);
        const name = patchApi.getName(raw) || 'SELFTEST';
        const hwPatch = patchApi.prepareHardwarePatch
          ? patchApi.prepareHardwarePatch(raw, { isEmpty: false, name })
          : raw;
        const res = await midiApi.storeSlotToHardware(ctx, addr, hwPatch, {
          name,
          isEmpty: false,
          isScratchStore: false,
          isGroupStore: false,
        });
        return Boolean(res);
      },
      sleep,
      channel: () => state.channel,
      show,
      timing: {
        paramDelayMs: Math.max(12, midiApi.paramPushDelayMs ?? 0, midiApi.editThrottleMs ?? 20),
        settleMs: 70,
        storeSettleMs,
        fetchGapMs,
        estFetchMs: Math.max(220, fetchGapMs),
        estStoreMs: Math.max(250, storeSettleMs),
        ...(midiApi.selfTestTiming || {}),
      },
      info: {
        portOut: state.midiOut?.name || '-',
        portIn: state.midiIn?.name || '-',
        channel: state.channel,
        build: getLoadedBuildStamp?.() || '',
      },
    };
  }

  async function openSelfTestDialog() {
    const dlg = el.selftestDialog;
    if (!dlg || dlg.open) return;
    if (state.bankTransferActive || state.selftestActive) {
      setActionStatus('Wait for the active transfer to finish first', 'error');
      return;
    }
    if (!(await guardUnsavedChanges('run the hardware self-test'))) return;
    if (!(await guardUnsavedGroup('run the hardware self-test'))) return;

    const titleEl = optById('selftest-title');
    const slotsNoteEl = optById('selftest-slots-note');
    const scopeEl = optById('selftest-scope');
    const blockedEl = optById('selftest-blocked');
    const optionsPanel = optById('selftest-options-panel');
    const progressWrap = optById('selftest-progress-wrap');
    const statusTextEl = optById('selftest-status-text');
    const progressPctEl = optById('selftest-progress-pct');
    const progressBarEl = optById('selftest-progress-bar');
    const reportEl = optById('selftest-report');
    const chkRoundTrip = optById('chk-selftest-roundtrip');
    const chkWhole = optById('chk-selftest-whole');
    const chkAudible = optById('chk-selftest-audible');
    const btnCopy = optById('btn-selftest-copy');
    const btnClose = optById('btn-selftest-close');
    const btnAbort = optById('btn-selftest-abort');
    const btnRun = optById('btn-selftest-run');

    if (titleEl) titleEl.textContent = `${meta.synthName} — Hardware Self-Test`;
    if (chkRoundTrip) chkRoundTrip.checked = true;
    if (chkWhole) chkWhole.checked = hasEditBufFetch;
    if (chkAudible) chkAudible.checked = true;

    const readOpts = () => ({
      roundTrip: Boolean(chkRoundTrip?.checked),
      wholePatch: Boolean(hasEditBufFetch && chkWhole?.checked),
      audible: Boolean(chkAudible?.checked),
    });

    const previewRunner = createSelfTestRunner(buildSelfTestEnv());

    const baseTitle = typeof document?.title === 'string' ? document.title : null;
    const setTabTitle = (nextTitle) => {
      if (baseTitle !== null) document.title = nextTitle;
    };

    let running = false;
    let aborted = false;
    let lastReport = '';

    const setCheckboxesDisabled = (disabled) => {
      if (chkRoundTrip) chkRoundTrip.disabled = disabled;
      if (chkWhole) chkWhole.disabled = disabled || !hasEditBufFetch;
      if (chkAudible) chkAudible.disabled = disabled;
    };

    const refreshScope = () => {
      const opts = readOpts();
      const info = previewRunner.plan(opts);
      const anySelected = opts.roundTrip || opts.wholePatch || opts.audible;
      const needsIn = opts.roundTrip || opts.wholePatch;

      if (slotsNoteEl) {
        slotsNoteEl.textContent = info.slots.length
          ? `User slots touched: ${info.slots.map((s) => s.code).join(', ')} (last ${info.slots.length} user slot${info.slots.length === 1 ? '' : 's'}, excluding any scratch slot).`
          : 'No user slots will be written with these options (only the live scratch patch).';
      }

      if (scopeEl) {
        if (!anySelected) {
          scopeEl.textContent = 'Select at least one test above.';
        } else {
          const parts = [];
          if (info.scratchWrites > 0) parts.push(`${info.scratchWrites} scratch writes`);
          if (info.slotStores > 0 && info.slots.length) {
            parts.push(`${info.slotStores} stores across ${info.slots.map((s) => s.code).join(', ')}`);
          }
          if (opts.audible) parts.push('25 audible notes');
          parts.push(info.durationText);
          const notes = [];
          if (info.dumpOnlyCount > 0) notes.push(`${info.dumpOnlyCount} dump-only, whole-patch path only`);
          if (!hasEditBufFetch) notes.push('no Edit Buffer read-back on this synth — user slots + audible only');
          const suffix = notes.length ? ` (${notes.join('; ')})` : '';
          scopeEl.textContent = `Will test ${info.liveCount} live parameters — ${parts.join(', ')}.${suffix}`;
        }
      }

      let blockReason = '';
      if (!state.midiOut) {
        blockReason = `Connect a To Synth port (${meta.synthName} MIDI IN) before running the self-test.`;
      } else if (needsIn && !state.midiIn) {
        blockReason = `Connect a From Synth port (${meta.synthName} MIDI OUT) to verify hardware read-back.`;
      } else if (!anySelected) {
        blockReason = 'Select at least one test to run.';
      }

      if (blockedEl) {
        blockedEl.textContent = blockReason;
        blockedEl.classList.toggle('hidden', !blockReason);
      }
      if (btnRun) btnRun.disabled = running || Boolean(blockReason);
    };

    // Reset UI to pre-run state
    dlg.classList.remove('selftest-running');
    optionsPanel?.classList.remove('hidden');
    progressWrap?.classList.add('hidden');
    progressWrap?.classList.remove('is-done', 'is-error');
    if (progressBarEl) progressBarEl.style.width = '0%';
    if (progressPctEl) progressPctEl.textContent = '0%';
    if (statusTextEl) statusTextEl.textContent = 'Preparing…';
    reportEl?.classList.add('hidden');
    if (reportEl) reportEl.textContent = '';
    btnCopy?.classList.add('hidden');
    btnAbort?.classList.add('hidden');
    if (btnClose) {
      btnClose.textContent = 'Cancel';
      btnClose.disabled = false;
    }
    if (btnRun) {
      btnRun.textContent = 'Run Self-Test';
      btnRun.classList.remove('hidden');
    }
    setCheckboxesDisabled(false);
    refreshScope();

    const onOptChange = () => refreshScope();

    const onRun = async () => {
      if (running) return;
      const opts = readOpts();

      running = true;
      aborted = false;
      lastReport = '';
      state.selftestActive = true;
      cancelParamPush();
      clearEditThrottle();
      kbdController.releaseAll(false);

      dlg.classList.add('selftest-running');
      setTabTitle(`🧪 0% ${meta.synthName}`);
      setCheckboxesDisabled(true);
      progressWrap?.classList.remove('hidden', 'is-done', 'is-error');
      if (progressBarEl) progressBarEl.style.width = '2%';
      if (progressPctEl) progressPctEl.textContent = '0%';
      if (statusTextEl) statusTextEl.textContent = 'Starting hardware self-test…';
      reportEl?.classList.remove('hidden');
      if (reportEl) reportEl.textContent = '';
      btnRun?.classList.add('hidden');
      btnAbort?.classList.remove('hidden');
      if (btnAbort) btnAbort.disabled = false;
      btnCopy?.classList.remove('hidden');
      if (btnClose) btnClose.disabled = true;

      // Snapshot user's current scratch patch & UI state so live sliders can animate
      // without clobbering storage, then restore cleanly in finally.
      const savedScratch = {
        patch: patchApi.clone(state.patch),
        cleanPatch: patchApi.clone(state.cleanPatch),
        origin: { ...state.origin },
        scratchDirty: state.scratchDirty,
        comparingOriginal: state.comparingOriginal,
      };

      const showLivePatch = (workPatch) => {
        if (!workPatch) return;
        state.patch = patchApi.clone(workPatch);
        state.cleanPatch = state.patch;
        state.comparingOriginal = false;
        paramControls.syncAll();
        refreshEnvelopes();
        uiApi.syncCustomControls?.(ctx, state.patch);
      };

      const runner = createSelfTestRunner(buildSelfTestEnv({ show: showLivePatch }));
      let result = null;
      try {
        result = await runner.run(opts, {
          isAborted: () => aborted,
          onProgress: ({ fraction, text, hasFailure }) => {
            const pct = Math.max(0, Math.min(100, Math.round((fraction || 0) * 100)));
            if (progressBarEl) progressBarEl.style.width = `${pct}%`;
            if (progressPctEl) progressPctEl.textContent = `${pct}%`;
            if (statusTextEl && text) statusTextEl.textContent = text;
            if (running) {
              setTabTitle(`${hasFailure ? '⚠️' : '🧪'} ${pct}% ${meta.synthName}`);
            }
          },
          onReport: (text) => {
            lastReport = text;
            if (reportEl) {
              const nearBottom =
                reportEl.scrollHeight - reportEl.scrollTop - reportEl.clientHeight < 36;
              reportEl.textContent = text;
              if (nearBottom) reportEl.scrollTop = reportEl.scrollHeight;
            }
          },
        });
      } finally {
        running = false;
        state.selftestActive = false;
        state.selftestFetchResolver = null;

        state.patch = savedScratch.patch;
        state.cleanPatch = savedScratch.cleanPatch;
        state.origin = savedScratch.origin;
        state.scratchDirty = savedScratch.scratchDirty;
        state.comparingOriginal = savedScratch.comparingOriginal;
        refreshAllControls();
        renderBankSidebar();
        if (state.midiOut) {
          sendScratchLive(
            state.comparingOriginal ? state.cleanPatch : state.patch,
            { label: state.origin.label, quiet: true }
          );
        }

        dlg.classList.remove('selftest-running');
        setCheckboxesDisabled(false);
        btnAbort?.classList.add('hidden');
        if (btnClose) {
          btnClose.textContent = 'Close';
          btnClose.disabled = false;
        }
        if (btnRun) {
          btnRun.textContent = 'Run Again';
          btnRun.classList.remove('hidden');
        }
        if (lastReport) btnCopy?.classList.remove('hidden');
        if (reportEl) reportEl.scrollTop = 0;

        const ok = Boolean(result && !result.aborted && !result.fatal && result.failures === 0);
        setTabTitle(`${ok ? '✅' : '⚠️'} ${meta.synthName}`);
        progressWrap?.classList.toggle('is-done', ok);
        progressWrap?.classList.toggle('is-error', !ok);
        if (progressBarEl) progressBarEl.style.width = '100%';
        if (progressPctEl) progressPctEl.textContent = '100%';
        if (statusTextEl) {
          const knownSuffix = result?.knownCount
            ? ` (${result.knownCount} known quirk${result.knownCount === 1 ? '' : 's'})`
            : '';
          statusTextEl.textContent = result?.aborted
            ? 'Self-test stopped — slots restored where possible'
            : result?.fatal
              ? `❌ Stopped: ${result.fatal}`
              : ok
                ? `✅ Self-test complete — 0 failures${knownSuffix}`
                : `❌ Self-test complete — ${result?.failures ?? 0} failure${result?.failures === 1 ? '' : 's'}${knownSuffix}`;
        }
        refreshScope();
      }
    };

    const onAbort = () => {
      if (!running) return;
      aborted = true;
      if (btnAbort) btnAbort.disabled = true;
      if (statusTextEl) statusTextEl.textContent = 'Stopping and restoring slots…';
      if (state.selftestFetchResolver) {
        const fn = state.selftestFetchResolver;
        state.selftestFetchResolver = null;
        fn(null);
      }
    };

    const onCopy = async () => {
      if (!lastReport) return;
      try {
        await navigator.clipboard.writeText(lastReport);
        if (btnCopy) {
          const orig = btnCopy.textContent;
          btnCopy.textContent = 'Copied!';
          setTimeout(() => {
            if (btnCopy) btnCopy.textContent = orig;
          }, 1400);
        }
      } catch {
        setActionStatus('Clipboard copy unavailable', 'error');
      }
    };

    const cleanup = () => {
      chkRoundTrip?.removeEventListener('change', onOptChange);
      chkWhole?.removeEventListener('change', onOptChange);
      chkAudible?.removeEventListener('change', onOptChange);
      btnRun?.removeEventListener('click', onRun);
      btnAbort?.removeEventListener('click', onAbort);
      btnCopy?.removeEventListener('click', onCopy);
      btnClose?.removeEventListener('click', onClose);
      dlg.removeEventListener('cancel', onNativeCancel);
    };

    const onClose = () => {
      if (running) return;
      if (baseTitle !== null) document.title = baseTitle;
      cleanup();
      if (dlg.open) dlg.close();
    };

    const onNativeCancel = (e) => {
      e.preventDefault();
      if (!running) onClose();
    };

    chkRoundTrip?.addEventListener('change', onOptChange);
    chkWhole?.addEventListener('change', onOptChange);
    chkAudible?.addEventListener('change', onOptChange);
    btnRun?.addEventListener('click', onRun);
    btnAbort?.addEventListener('click', onAbort);
    btnCopy?.addEventListener('click', onCopy);
    btnClose?.addEventListener('click', onClose);
    dlg.addEventListener('cancel', onNativeCancel);

    dlg.showModal();
  }

  return { openSelfTestDialog };
}
