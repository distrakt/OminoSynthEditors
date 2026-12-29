/**
 * Shared Synth-Agnostic Hardware Memory & Slot Map Primitive
 *
 * Models a synthesizer's slot memory as a flat 1D or banked 2D table of slots
 * tagged by kind ('user' | 'rom' | 'scratch') and derives:
 *   - Hardware slot lookup (by id or bank+patchNum)
 *   - Working group range slicing (or wrapping prebuilt ranges from bank-store)
 *   - All 11 editor-engine `addressing` callbacks
 *   - All Store/Fetch `dialogs` picker callbacks (automatically restricting
 *     Store pickers to 'user' slots and showing all slots in Fetch pickers)
 *   - Origin helpers (makeSlotOrigin, makeNonSlotOrigin, isWritableOrigin)
 */

function appendOption(parent, value, text) {
  const opt = document.createElement('option');
  opt.value = String(value);
  opt.textContent = text;
  parent.appendChild(opt);
}

export function createMemoryMap(spec) {
  const is2D = typeof spec.banks === 'number' && typeof spec.patchesPerBank === 'number';
  const totalSlots = is2D ? spec.banks * spec.patchesPerBank : spec.totalSlots;
  if (!Number.isInteger(totalSlots) || totalSlots <= 0) {
    throw new Error('createMemoryMap: specify valid (banks, patchesPerBank) or totalSlots');
  }

  const bankNames = is2D
    ? spec.bankNames || Array.from({ length: spec.banks }, (_, i) => String(i))
    : null;
  const slotKindFn = spec.slotKind || (() => 'user');

  const slots = [];
  for (let id = 0; id < totalSlots; id++) {
    const bank = is2D ? Math.floor(id / spec.patchesPerBank) : null;
    const patchNum = is2D ? id % spec.patchesPerBank : null;
    const kind = slotKindFn({ id, bank, patchNum });
    const code = spec.formatCode({ id, bank, patchNum, kind });
    const numText = spec.formatNumText ? spec.formatNumText({ id, bank, patchNum, kind, code }) : code;
    const ledDigits = spec.formatLedDigits
      ? spec.formatLedDigits({ id, bank, patchNum, kind, code, numText })
      : numText;
    slots.push(Object.freeze({ id, bank, patchNum, kind, code, numText, ledDigits }));
  }

  const userSlots = slots.filter((s) => s.kind === 'user');
  const romSlots = slots.filter((s) => s.kind === 'rom');
  const hasAnyRom = romSlots.length > 0;

  // Per-bank metadata for 2D synths
  const bankMeta = is2D
    ? Array.from({ length: spec.banks }, (_, b) => {
        const start = b * spec.patchesPerBank;
        const all = slots.slice(start, start + spec.patchesPerBank);
        const writable = all.filter((s) => s.kind === 'user');
        const rom = all.filter((s) => s.kind === 'rom');
        const scratch = all.filter((s) => s.kind === 'scratch');
        return {
          bank: b,
          name: bankNames[b] ?? String(b),
          allSlots: all,
          userSlots: writable,
          romSlots: rom,
          hasWritable: writable.length > 0,
          hasScratch: scratch.length > 0,
          isAllRom: writable.length === 0 && rom.length > 0,
        };
      })
    : [];

  const writableBanks = bankMeta.filter((bm) => bm.hasWritable);
  const needsDynamic2DPatchRefresh =
    is2D &&
    (Boolean(spec.dynamicPatchOptions) ||
      writableBanks.some((bm) => bm.userSlots.length !== spec.patchesPerBank) ||
      bankMeta.some((bm) => bm.hasScratch));

  function slotById(id) {
    return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < totalSlots
      ? slots[id]
      : null;
  }

  function slotByBankPatch(bank, patchNum) {
    if (!is2D) return null;
    if (
      typeof bank !== 'number' ||
      typeof patchNum !== 'number' ||
      bank < 0 ||
      bank >= spec.banks ||
      patchNum < 0 ||
      patchNum >= spec.patchesPerBank
    ) {
      return null;
    }
    return slots[bank * spec.patchesPerBank + patchNum] || null;
  }

  function resolveSlot(ref) {
    if (typeof ref === 'number') return slotById(ref);
    if (!ref || typeof ref !== 'object') return null;
    if (typeof ref.id === 'number') return slotById(ref.id);
    if (is2D && typeof ref.bank === 'number' && typeof ref.patchNum === 'number') {
      return slotByBankPatch(ref.bank, ref.patchNum);
    }
    return null;
  }

  function toAddr(slot) {
    return is2D
      ? { id: slot.id, bank: slot.bank, patchNum: slot.patchNum, code: slot.code }
      : { id: slot.id, code: slot.code };
  }

  // Build working group ranges & slot-id index maps
  let rangeEntries = [];
  if (Array.isArray(spec.ranges) && spec.ranges.length > 0) {
    rangeEntries = spec.ranges.map((r) => {
      const startId =
        r.baseSlot !== undefined
          ? r.baseSlot
          : is2D && typeof r.bank === 'number'
            ? r.bank * spec.patchesPerBank + (r.start ?? 0)
            : (r.start ?? 0);
      const count = r.count ?? spec.groupSize ?? userSlots.length;
      const slice = slots.slice(startId, startId + count);
      const indexById = new Map(slice.map((s, idx) => [s.id, idx]));
      return {
        info: { ...r, count: slice.length },
        slots: slice,
        indexById,
      };
    });
  } else if (spec.groupSize && spec.groupSize < userSlots.length) {
    for (let g = 0, off = 0; off < userSlots.length; g++, off += spec.groupSize) {
      const slice = userSlots.slice(off, off + spec.groupSize);
      const first = slice[0];
      const last = slice[slice.length - 1];
      const info = {
        id: g,
        bank: first.bank,
        start: is2D ? first.patchNum : first.id,
        baseSlot: first.id,
        count: slice.length,
        label: `${first.code}–${last.code}`,
        shortLabel: `${first.code}-${last.code}`,
      };
      rangeEntries.push({
        info,
        slots: slice,
        indexById: new Map(slice.map((s, idx) => [s.id, idx])),
      });
    }
  } else {
    const first = userSlots[0];
    const last = userSlots[userSlots.length - 1];
    const info = spec.rangeInfo
      ? { count: userSlots.length, ...spec.rangeInfo }
      : {
          id: 0,
          count: userSlots.length,
          label: first && last ? `${first.code}–${last.code}` : 'Group',
          shortLabel: first && last ? `${first.numText}-${last.numText}` : 'group',
        };
    rangeEntries = [
      {
        info,
        slots: userSlots,
        indexById: new Map(userSlots.map((s, idx) => [s.id, idx])),
      },
    ];
  }

  const rangeById = new Map(rangeEntries.map((e, idx) => [e.info.id ?? idx, e]));
  const getRangeEntry = (groupId = 0) => rangeById.get(groupId) || rangeEntries[0];
  const exposedRanges =
    spec.supportsRanges === false || (!spec.ranges && !spec.groupSize)
      ? null
      : rangeEntries.map((e) => e.info);

  // Origin helpers
  function isWritableOrigin(origin) {
    return Boolean(origin?.kind === 'ram' && resolveSlot(origin)?.kind === 'user');
  }

  function makeNonSlotOrigin(kind, label) {
    return is2D
      ? { kind, id: null, bank: null, patchNum: null, label }
      : { kind, id: null, label };
  }

  function makeSlotOrigin(slotOrRef, name = '', { isEmpty = false } = {}) {
    const slot = resolveSlot(slotOrRef);
    if (!slot) return makeNonSlotOrigin('scratch', name || 'Scratch');
    const kind = slot.kind === 'user' ? 'ram' : slot.kind;
    let label;
    if (spec.formatOriginLabel) {
      label = spec.formatOriginLabel(slot, name, { isEmpty, kind });
    } else if (kind === 'rom') {
      label = `ROM ${slot.code}${name ? ' · ' + name : ''}`;
    } else if (kind === 'ram' && isEmpty && spec.emptyOriginLabel) {
      label = spec.emptyOriginLabel(slot);
    } else {
      label = name ? `${slot.code} · ${name}` : slot.code;
    }
    return is2D
      ? { kind, id: slot.id, bank: slot.bank, patchNum: slot.patchNum, label }
      : { kind, id: slot.id, label };
  }

  const userBadge = spec.userBadge || 'USR';
  const romBadge = spec.romBadge || 'ROM';
  const nonSlotLed = {
    digits: 'EDT',
    editBufBadge: 'BUF',
    scratchBadge: 'SCR',
    badgeClass: 'rom',
    ...(spec.nonSlotLed || {}),
  };

  // ==================== ADDRESSING CONTRACT ====================
  const addressing = {
    ranges: exposedRanges,

    getRangeInfo: (bank) => getRangeEntry(bank?.groupId ?? 0).info,

    getSlotMeta: (bank, i) => {
      const entry = getRangeEntry(bank?.groupId ?? 0);
      const slot = entry.slots[i] || entry.slots[0];
      const archiveNumText = spec.formatArchiveNum ? spec.formatArchiveNum(slot, i) : slot.code;
      return {
        numText: slot.numText,
        archiveNumText,
        code: slot.code,
        addr: toAddr(slot),
      };
    },

    isWritableOrigin,

    formatOriginCode: (origin) => resolveSlot(origin)?.code || '',

    formatOriginLed: (origin) => {
      const slot = resolveSlot(origin);
      if (origin?.kind === 'ram' && slot?.kind === 'user') {
        return { digits: slot.ledDigits, badge: userBadge, badgeClass: 'ram' };
      }
      if (origin?.kind === 'rom' && slot?.kind === 'rom') {
        return { digits: slot.ledDigits, badge: romBadge, badgeClass: 'rom' };
      }
      if (spec.formatNonSlotLed) {
        return spec.formatNonSlotLed(origin);
      }
      return {
        digits: nonSlotLed.digits,
        badge: origin?.kind === 'editbuf' ? nonSlotLed.editBufBadge : nonSlotLed.scratchBadge,
        badgeClass: nonSlotLed.badgeClass,
      };
    },

    originToAddress: (origin) => {
      const slot = resolveSlot(origin);
      return slot ? toAddr(slot) : null;
    },

    originToGroupSlotKey: (bank, origin) => {
      if (!isWritableOrigin(origin)) return null;
      const slot = resolveSlot(origin);
      if (!slot) return null;
      const idx = getRangeEntry(bank?.groupId ?? 0).indexById.get(slot.id);
      return idx !== undefined ? idx : null;
    },

    addressToGroupSlotKey: (bank, addr) => {
      const slot = resolveSlot(addr);
      if (!slot) return null;
      const idx = getRangeEntry(bank?.groupId ?? 0).indexById.get(slot.id);
      return idx !== undefined ? idx : null;
    },

    addressToOrigin: (addr, name, opts) => makeSlotOrigin(addr, name, opts),

    makeNonRamOrigin: makeNonSlotOrigin,

    getDefaultInitialOrigin: (bank) => {
      const entry = getRangeEntry(bank?.groupId ?? 0);
      const slot = entry.slots[0];
      const s0 = bank.slots[0];
      const name0 = s0.name || s0.patch?.name || '';
      return {
        patch: s0.patch,
        origin: makeSlotOrigin(slot, name0),
      };
    },
  };

  // ==================== DIALOG PICKER CONTRACT ====================
  function formatBankLabel(bm, mode) {
    if (spec.formatBankOption) return spec.formatBankOption(bm, { mode });
    const list = mode === 'store' ? bm.userSlots : bm.allSlots;
    const rangeText = `${list[0].code}–${list[list.length - 1].code}`;
    if (mode === 'fetch' && bm.isAllRom) return `Bank ${bm.name} (ROM ${rangeText})`;
    if (mode === 'fetch' && hasAnyRom) return `Bank ${bm.name} (User ${rangeText})`;
    return `Bank ${bm.name} (${rangeText})`;
  }

  function formatOptionLabel(slot, mode) {
    if (spec.formatPatchOption) return spec.formatPatchOption(slot, { mode });
    if (slot.kind === 'scratch' && mode === 'fetch') return `${slot.code} (Live Scratch)`;
    return slot.code;
  }

  function pickDefaultStoreSlot(ctx) {
    if (isWritableOrigin(ctx.state.origin)) {
      return resolveSlot(ctx.state.origin);
    }
    const bank = ctx.state.workingBank;
    const entry = getRangeEntry(bank?.groupId ?? 0);
    if (bank?.slots) {
      const dispIdx = bank.slots.findIndex(
        (s) => s?.empty || /^\//.test(String(s?.name || s?.patch?.name || '').trim())
      );
      if (dispIdx >= 0 && entry.slots[dispIdx]) return entry.slots[dispIdx];
    }
    return entry.slots[0] || userSlots[0];
  }

  function pickDefaultFetchSlot(ctx) {
    const cur = resolveSlot(ctx.state.origin);
    if (cur) return cur;
    const entry = getRangeEntry(ctx.state.workingBank?.groupId ?? 0);
    return entry.slots[0] || slots[0];
  }

  const dlgRefs = {};

  function populate2DPatchSelect(selectEl, bankIdx, mode, selectedPatchNum = 0) {
    if (!selectEl) return;
    const bm = bankMeta[bankIdx] || (mode === 'store' ? writableBanks[0] : bankMeta[0]);
    if (!bm) return;
    const list = mode === 'store' ? bm.userSlots : bm.allSlots;
    selectEl.innerHTML = '';
    for (const s of list) {
      appendOption(selectEl, s.patchNum, formatOptionLabel(s, mode));
    }
    const valid = list.some((s) => s.patchNum === selectedPatchNum)
      ? selectedPatchNum
      : list.length > 0 && selectedPatchNum > list[list.length - 1].patchNum
        ? list[list.length - 1].patchNum
        : list[0]?.patchNum ?? 0;
    selectEl.value = String(valid);
  }

  const dialogs = is2D
    ? {
        populateStaticSelects: (ctx) => {
          dlgRefs.storeBank = ctx.byId('store-bank-select');
          dlgRefs.storePatch = ctx.byId('store-patch-select');
          dlgRefs.fetchBank = ctx.byId('fetch-bank-select');
          dlgRefs.fetchPatch = ctx.byId('fetch-patch-select');

          if (dlgRefs.storeBank) {
            dlgRefs.storeBank.innerHTML = '';
            for (const bm of writableBanks) {
              appendOption(dlgRefs.storeBank, bm.bank, formatBankLabel(bm, 'store'));
            }
            if (writableBanks.length > 0) dlgRefs.storeBank.value = String(writableBanks[0].bank);
          }
          if (dlgRefs.fetchBank) {
            dlgRefs.fetchBank.innerHTML = '';
            for (const bm of bankMeta) {
              appendOption(dlgRefs.fetchBank, bm.bank, formatBankLabel(bm, 'fetch'));
            }
            if (bankMeta.length > 0) dlgRefs.fetchBank.value = String(bankMeta[0].bank);
          }
          populate2DPatchSelect(dlgRefs.storePatch, writableBanks[0]?.bank ?? 0, 'store', 0);
          populate2DPatchSelect(dlgRefs.fetchPatch, 0, 'fetch', 0);
        },

        bindDialogEvents: () => {
          if (!needsDynamic2DPatchRefresh) return;
          dlgRefs.storeBank?.addEventListener('change', () => {
            populate2DPatchSelect(
              dlgRefs.storePatch,
              Number(dlgRefs.storeBank.value) || 0,
              'store',
              Number(dlgRefs.storePatch?.value) || 0
            );
          });
          dlgRefs.fetchBank?.addEventListener('change', () => {
            populate2DPatchSelect(
              dlgRefs.fetchPatch,
              Number(dlgRefs.fetchBank.value) || 0,
              'fetch',
              Number(dlgRefs.fetchPatch?.value) || 0
            );
          });
        },

        prepareStoreDialog: (ctx) => {
          const target = pickDefaultStoreSlot(ctx);
          if (dlgRefs.storeBank) dlgRefs.storeBank.value = String(target.bank);
          if (needsDynamic2DPatchRefresh) {
            populate2DPatchSelect(dlgRefs.storePatch, target.bank, 'store', target.patchNum);
          } else if (dlgRefs.storePatch) {
            dlgRefs.storePatch.value = String(target.patchNum);
          }
        },

        readStoreDialogTarget: () => {
          const bank = Number(dlgRefs.storeBank?.value) || 0;
          const patchNum = Number(dlgRefs.storePatch?.value) || 0;
          const bm = bankMeta[bank] || writableBanks[0];
          const chosen =
            bm.userSlots.find((s) => s.patchNum === patchNum) ||
            bm.userSlots[bm.userSlots.length - 1] ||
            userSlots[0];
          return { addr: toAddr(chosen) };
        },

        prepareFetchDialog: (ctx) => {
          const target = pickDefaultFetchSlot(ctx);
          if (dlgRefs.fetchBank) dlgRefs.fetchBank.value = String(target.bank);
          if (needsDynamic2DPatchRefresh) {
            populate2DPatchSelect(dlgRefs.fetchPatch, target.bank, 'fetch', target.patchNum);
          } else if (dlgRefs.fetchPatch) {
            dlgRefs.fetchPatch.value = String(target.patchNum);
          }
        },

        readFetchDialogTarget: () => {
          const bank = Number(dlgRefs.fetchBank?.value) || 0;
          const patchNum = Number(dlgRefs.fetchPatch?.value) || 0;
          const chosen = slotByBankPatch(bank, patchNum) || slots[0];
          const label = spec.formatFetchLabel ? spec.formatFetchLabel(chosen) : chosen.code;
          return { ...toAddr(chosen), label };
        },
      }
    : {
        populateStaticSelects: (ctx) => {
          dlgRefs.storeSlot = ctx.byId('store-slot-select');
          dlgRefs.fetchPreset = ctx.byId('fetch-preset-select');

          if (dlgRefs.storeSlot) {
            dlgRefs.storeSlot.innerHTML = '';
            for (const s of userSlots) {
              appendOption(dlgRefs.storeSlot, s.id, formatOptionLabel(s, 'store'));
            }
            if (userSlots.length > 0) dlgRefs.storeSlot.value = String(userSlots[0].id);
          }

          if (dlgRefs.fetchPreset) {
            dlgRefs.fetchPreset.innerHTML = '';
            const nonRom = slots.filter((s) => s.kind !== 'rom');
            if (hasAnyRom && nonRom.length > 0) {
              const userGroup = document.createElement('optgroup');
              userGroup.label = `User (${nonRom[0].numText}–${nonRom[nonRom.length - 1].numText})`;
              for (const s of nonRom) {
                appendOption(userGroup, s.id, formatOptionLabel(s, 'fetch'));
              }
              dlgRefs.fetchPreset.appendChild(userGroup);

              const romGroup = document.createElement('optgroup');
              romGroup.label = `Factory ROM (${romSlots[0].numText}–${romSlots[romSlots.length - 1].numText})`;
              for (const s of romSlots) {
                appendOption(romGroup, s.id, formatOptionLabel(s, 'fetch'));
              }
              dlgRefs.fetchPreset.appendChild(romGroup);
              dlgRefs.fetchPreset.value = String(nonRom[0].id);
            } else {
              for (const s of slots) {
                appendOption(dlgRefs.fetchPreset, s.id, formatOptionLabel(s, 'fetch'));
              }
              if (slots.length > 0) dlgRefs.fetchPreset.value = String(slots[0].id);
            }
          }
        },

        prepareStoreDialog: (ctx) => {
          const target = pickDefaultStoreSlot(ctx);
          if (dlgRefs.storeSlot) {
            if (!exposedRanges && ctx.state.workingBank?.slots) {
              const bankSlots = ctx.state.workingBank.slots;
              const entry = rangeEntries[0];
              for (const opt of dlgRefs.storeSlot.options) {
                const slot = slotById(Number(opt.value));
                const idx = slot ? entry.indexById.get(slot.id) : undefined;
                const bs = idx !== undefined ? bankSlots[idx] : null;
                if (slot && bs) {
                  opt.textContent = bs.name
                    ? `${slot.code} · ${bs.name}`
                    : `${slot.code}${bs.empty ? ' (empty)' : ''}`;
                }
              }
            }
            dlgRefs.storeSlot.value = String(target.id);
          }
        },

        readStoreDialogTarget: () => {
          const id = Number(dlgRefs.storeSlot?.value);
          const candidate = slotById(id);
          const chosen = candidate?.kind === 'user' ? candidate : userSlots[0];
          return { addr: toAddr(chosen) };
        },

        prepareFetchDialog: (ctx) => {
          const target = pickDefaultFetchSlot(ctx);
          if (dlgRefs.fetchPreset) dlgRefs.fetchPreset.value = String(target.id);
        },

        readFetchDialogTarget: () => {
          const id = Number(dlgRefs.fetchPreset?.value);
          const chosen = slotById(id) || slots[0];
          const label = spec.formatFetchLabel ? spec.formatFetchLabel(chosen) : chosen.code;
          return { ...toAddr(chosen), label };
        },
      };

  return {
    is2D,
    totalSlots,
    slots,
    userSlots,
    romSlots,
    bankMeta,
    ranges: exposedRanges,
    slotById,
    slotByBankPatch,
    resolveSlot,
    toAddr,
    isWritableOrigin,
    makeSlotOrigin,
    makeNonSlotOrigin,
    addressing,
    dialogs,
  };
}
