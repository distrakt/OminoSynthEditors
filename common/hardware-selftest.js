/**
 * Shared Synth-Agnostic Live Hardware Self-Test (pure logic, zero DOM).
 *
 * Checks our protocol against real hardware using only the existing driver hooks:
 *   [1] Param round-trip   — write min/mid/max (batched where params do not interact),
 *                            read back from the synth, compare. Scratch patch + user slot.
 *   [2] Whole patch vs params — one full-patch send vs the same values sent param by param.
 *   [3] Audible sequence   — 25 notes with a live filter sweep (optional).
 * Two user slots are backed up first and restored at the end (best effort).
 *
 * All hardware I/O goes through an injected `env` adapter (see createSelfTestRunner), so the
 * whole thing runs headless against a simulated synth in tests/.
 *
 * env = {
 *   synthName, params: { list, getId, getValue, setValue, getBadgeText? },
 *   patch: { createDefault, clone, setName?, encodePreviewSyx? },
 *   midi: { encodeParamMessages }, encodeCtx,   // encodeCtx is handed to encodeParamMessages
 *   memory,                                     // createMemoryMap result (or null)
 *   canReadScratch, canStoreSlots,
 *   send(messages, description) -> bool,
 *   writeScratch(patch) -> Promise<bool>,
 *   readScratch() -> Promise<patch|null>,
 *   readSlot(addr) -> Promise<patch|null>,
 *   storeSlot(addr, patch) -> Promise<bool>,
 *   sleep(ms) -> Promise, channel() -> 1..16, show?(patch),
 *   timing: { paramDelayMs, settleMs, storeSettleMs, fetchGapMs, estFetchMs, estStoreMs },
 *   info: { portOut, portIn, channel },
 * }
 */

export const NOTE_LOW = 48;
export const NOTE_COUNT = 25;
export const NOTE_MS = 1000 / 3;
export const GROUP_GAP_MS = 500;
export const PROGRESS_NOTE_INTERVAL_MS = 2200;
export const PROGRESS_NOTE_MS = 95;
export const SLOT_BATCH_SIZE = 48;
export const SLOT_RETEST_BUDGET = 24;
export const MAX_PROBE_POINTS = 4;

// 5 groups x 5 notes: staggered cutoff contours strictly in [0.30..0.96] (avoids the silent bottom 20%).
export const AUDIBLE_CONTOURS = [
  { res: 0.0, cut: [0.30, 0.46, 0.62, 0.78, 0.96] },
  { res: 0.45, cut: [0.88, 0.34, 0.72, 0.40, 0.95] },
  { res: 0.72, cut: [0.32, 0.48, 0.66, 0.82, 0.95] },
  { res: 0.62, cut: [0.94, 0.76, 0.58, 0.44, 0.30] },
  { res: 0.25, cut: [0.42, 0.92, 0.54, 0.36, 0.96] },
];

export class SelfTestAbort extends Error {
  constructor() {
    super('Self-test stopped');
    this.name = 'SelfTestAbort';
  }
}

// ---------------------------------------------------------------- pure helpers

const lower = (s) => String(s ?? '').toLowerCase();

export function sameValue(a, b) {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return false;
}

export function unwrapMessages(encoded) {
  if (!encoded) return { messages: null, description: '' };
  if (encoded instanceof Uint8Array || Array.isArray(encoded)) {
    return { messages: encoded, description: '' };
  }
  return { messages: encoded.messages || null, description: encoded.description || '' };
}

export function paramDomain(p) {
  if (Number.isFinite(p.min) && Number.isFinite(p.max)) return [p.min, p.max];
  if (Array.isArray(p.options) && p.options.length > 1) return [0, p.options.length - 1];
  return null;
}

export function paramTransport(p) {
  return p.transport || 'param';
}

/** Has a live message we can send AND a numeric range we can sweep. */
export function isLiveParam(p) {
  const t = paramTransport(p);
  if (t === 'dump-only' || t === 'none') return false;
  const d = paramDomain(p);
  return Boolean(d && d[1] > d[0]);
}

function fitPattern(pattern, limit) {
  if (limit <= 1) return 0;
  const bits = Math.floor(Math.log2(limit)) + 1;
  const mask = bits >= 31 ? 0x7fffffff : (1 << bits) - 1;
  let v = (pattern >>> 0) & mask;
  while (v >= limit) v &= ~(1 << (31 - Math.clz32(v)));
  return v;
}

/** Distinct checkerboard probe values: [min, evenBits, oddBits, max] (all values when span <= 3). */
export function testValues(p) {
  const d = paramDomain(p);
  if (!d) return [];
  const [lo, hi] = d;
  const span = hi - lo;
  if (span <= 0) return [lo];
  if (span <= 3) {
    const out = [];
    for (let v = lo; v <= hi; v++) out.push(v);
    return out;
  }
  let a;
  let b;
  if (lo < 0 && hi > 0) {
    a = -fitPattern(0x55555555, -lo);
    b = fitPattern(0xaaaaaaaa, hi);
  } else if (lo >= 0) {
    a = fitPattern(0x55555555, hi);
    b = fitPattern(0xaaaaaaaa, hi);
    if (a <= lo) a = lo + fitPattern(0x55555555, span);
    if (b <= lo) b = lo + fitPattern(0xaaaaaaaa, span);
  } else {
    a = lo + fitPattern(0x55555555, span);
    b = lo + fitPattern(0xaaaaaaaa, span);
  }
  return [...new Set([lo, a, b, hi].filter((v) => v >= lo && v <= hi))].sort((x, y) => x - y);
}

/**
 * Greedy batching of params that do not obviously interact: distinct wire keys, distinct
 * hardware bytes, distinct section/group. Conditional (`isActive`) and custom-UI params stay solo.
 * Batching is only an optimisation: the runner re-tests a failing batch one param at a time.
 */
export function planBatches(
  units,
  batchSize = 8,
  { allowCustomUi = false, groupBySection = true } = {}
) {
  const batches = [];
  const open = [];
  for (const u of units) {
    const p = u.param;
    const solo =
      batchSize <= 1 ||
      typeof p.isActive === 'function' ||
      (!allowCustomUi && p.customUi);
    if (solo) {
      batches.push([u]);
      continue;
    }
    const grp =
      p.section !== undefined || p.group !== undefined
        ? `${p.section ?? ''}:${p.group ?? ''}`
        : (p.container || '');
    let placed = false;
    for (const b of open) {
      if (b.units.length >= batchSize) continue;
      if (b.wire.has(u.wireKey)) continue;
      if (groupBySection && grp && b.groups.has(grp)) continue;
      if (p.byte !== undefined && b.bytes.has(p.byte)) continue;
      b.units.push(u);
      b.wire.add(u.wireKey);
      if (groupBySection && grp) b.groups.add(grp);
      if (p.byte !== undefined) b.bytes.add(p.byte);
      placed = true;
      break;
    }
    if (!placed) {
      const b = {
        units: [u],
        wire: new Set([u.wireKey]),
        groups: new Set(groupBySection && grp ? [grp] : []),
        bytes: new Set(p.byte !== undefined ? [p.byte] : []),
      };
      open.push(b);
      batches.push(b.units);
    }
  }
  return batches;
}

/** Detect the wire transport kind ('SysEx' | 'NRPN' | 'CC' | 'MIDI') from transmitted frames. */
export function classifyWireTransport(messages) {
  if (!messages) return null;
  const list = Array.isArray(messages) ? messages : [messages];
  const frames = list.filter((m) => m && m.length > 0);
  if (frames.length === 0) return null;
  if (frames.some((m) => m[0] === 0xf0)) return 'SysEx';
  const ccs = frames
    .filter((m) => (m[0] & 0xf0) === 0xb0 && m.length >= 3)
    .map((m) => m[1] & 0x7f);
  if (ccs.length >= 3 && ccs.includes(99) && ccs.includes(98)) return 'NRPN';
  if (ccs.length > 0) return 'CC';
  return 'MIDI';
}

/** PASS / LOST / QUANT / FAIL for one written value. */
export function classifyResult({ wrote, read, before, min, max }) {
  if (sameValue(read, wrote)) return 'PASS';
  if (sameValue(read, before)) return 'LOST';
  if (typeof read === 'number' && typeof wrote === 'number') {
    const span = Math.max(1, (max ?? 0) - (min ?? 0));
    if (Math.abs(read - wrote) <= Math.max(2, Math.round(span * 0.03))) return 'QUANT';
  }
  return 'FAIL';
}

const CLASS_RANK = { PASS: 0, COUPLED: 1, QUANT: 1, KNOWN: 1, LOST: 2, NOLIVE: 0, FAIL: 3, NOREPLY: 3 };

/**
 * Name-matching for the audible sweep (no driver hint): first continuous, live-sendable
 * filter cutoff, and a resonance param for the combined pass. See planning doc 3.3a.
 */
export function findSweepParams(list, getId = (p) => p.key) {
  const REJECT = /mod|env|key|track|lfo|\bvel|velocity/;
  const fields = (p) => [lower(p.name), lower(p.shortName), lower(p.key)];
  const ctxText = (p) => `${fields(p).join(' ')} ${lower(p.group)} ${lower(p.section)}`;
  const eligible = (p) => {
    if (!isLiveParam(p)) return false;
    const d = paramDomain(p);
    if (d[1] - d[0] < 15) return false;
    if (p.control && !['slider', 'inline', 'inlineSlider'].includes(p.control)) return false;
    return !fields(p).some((f) => REJECT.test(f));
  };
  const cutoff = list.find((p) => {
    if (!eligible(p)) return false;
    const f = fields(p);
    return f.some((x) => /cutoff/.test(x)) || (f.some((x) => /freq/.test(x)) && /filter|vcf/.test(ctxText(p)));
  });
  const resonance = list.find((p) => {
    if (!eligible(p) || p === cutoff) return false;
    return fields(p).some((x) => /resonance|emphasis|\bres\b|\bq\b|res$/.test(x));
  });
  return {
    cutoff: cutoff ? { param: cutoff, id: getId(cutoff) } : null,
    resonance: resonance ? { param: resonance, id: getId(resonance) } : null,
  };
}

/** 25 distinct pitches 48..72: pitch(i) = 48 + ((7 * i) mod 25). */
export function noteSequence() {
  return Array.from({ length: NOTE_COUNT }, (_, i) => NOTE_LOW + ((7 * i) % NOTE_COUNT));
}

/** Last `count` user slots (never 'scratch' / 'rom' kinds), as { slot, addr, code }. */
export function pickTestSlots(memory, count = 2) {
  const users = (memory?.userSlots || []).filter((s) => s.kind === 'user');
  return users.slice(-count).map((slot) => ({ slot, addr: memory.toAddr(slot), code: slot.code }));
}

/** Pick the first read-only ROM slot (if this synth has ROM) for a safe read check. */
export function pickRomTestSlot(memory) {
  const roms = (memory?.romSlots || []).filter((s) => s.kind === 'rom');
  if (roms.length === 0) return null;
  const slot = roms[0];
  return { slot, addr: memory.toAddr(slot), code: slot.code };
}

/** Deterministic PRNG (mulberry32) so a failing run is reproducible. */
export function makeRng(seed = 0x5eed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (s, n) => String(s).padEnd(n, ' ');

function fmtDuration(sec) {
  if (sec < 90) return `about ${Math.max(5, Math.round(sec / 5) * 5)} s`;
  return `about ${Math.round(sec / 60)} min`;
}

export function msStats(samples) {
  if (!samples || samples.length === 0) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return {
    count: sorted.length,
    min: Math.round(sorted[0]),
    avg: Math.round(sum / sorted.length),
    p95: Math.round(sorted[p95Idx]),
    max: Math.round(sorted[sorted.length - 1]),
  };
}

// ---------------------------------------------------------------- the runner

export function createSelfTestRunner(env) {
  const { params, patch: patchApi } = env;
  const list = params.list;
  const getId = params.getId || ((p) => p.key);
  const timing = {
    paramDelayMs: 20,
    settleMs: 60,
    storeSettleMs: 150,
    fetchGapMs: 40,
    estFetchMs: 400,
    estStoreMs: 400,
    progressNoteIntervalMs: PROGRESS_NOTE_INTERVAL_MS,
    progressNoteMs: PROGRESS_NOTE_MS,
    ...(env.timing || {}),
  };

  function label(p) {
    let badge = '';
    try {
      badge = params.getBadgeText?.(p) ?? '';
    } catch {
      badge = '';
    }
    const name = p.name || p.shortName || String(getId(p));
    return `${badge ? `${badge} ` : ''}${name}`.trim();
  }

  function groupParams() {
    const live = [];
    const dumpOnly = [];
    const other = [];
    for (const p of list) {
      const id = getId(p);
      const t = paramTransport(p);
      if (t === 'none') continue;
      if (t === 'dump-only') dumpOnly.push(p);
      else if (isLiveParam(p)) live.push({ param: p, id, wireKey: p.wireKey ?? String(id) });
      else other.push(p);
    }
    return { live, dumpOnly, other };
  }

  /** Scope numbers for the options modal. */
  function plan(options = {}) {
    const { live, dumpOnly, other } = groupParams();
    const batchSize = options.batchSize ?? 8;
    const scratchBatches = planBatches(live, batchSize, {
      allowCustomUi: true,
      groupBySection: false,
    });
    const slotBatches = planBatches(live, SLOT_BATCH_SIZE, {
      allowCustomUi: true,
      groupBySection: false,
    });
    const countBatchPoints = (batches) => {
      let pts = 0;
      for (let vi = 0; vi < MAX_PROBE_POINTS; vi++) {
        for (const b of batches) {
          if (b.some((u) => vi < testValues(u.param).length)) pts++;
        }
      }
      return pts;
    };
    const scratchPoints = countBatchPoints(scratchBatches);
    const slotPoints = countBatchPoints(slotBatches);
    const liveWrites = live.reduce((n, u) => n + testValues(u.param).length * 2, 0);
    const slots = env.canStoreSlots ? pickTestSlots(env.memory) : [];
    const romSlot = pickRomTestSlot(env.memory);
    const doSlots = Boolean(options.roundTrip) && slots.length > 0;

    let scratchWrites = 0;
    let scratchFetches = 0;
    let slotStores = 0;
    let slotFetches = 0;
    let seconds = 0;
    if (options.roundTrip && env.canReadScratch) {
      scratchWrites += liveWrites + MAX_PROBE_POINTS;
      scratchFetches += scratchPoints + 2 + MAX_PROBE_POINTS; // +2 initial stability reads + 4 staggered SysEx passes
    }
    if (doSlots) {
      const hasSecond = slots.length > 1 ? 1 : 0;
      // baseline Init + batch points + optional random patch on slot 2 + restore writes
      slotStores += 1 + slotPoints + hasSecond + slots.length;
      // backup reads + baseline Init read + batch reads + optional slot 2 read + restore verify reads
      slotFetches += slots.length + 1 + slotPoints + hasSecond + slots.length;
    }
    if (options.roundTrip && romSlot) {
      slotFetches += 1;
    }
    if (options.wholePatch && env.canReadScratch) {
      scratchWrites += live.length + 2;
      scratchFetches += 2;
    }
    seconds += scratchWrites * (timing.paramDelayMs / 1000);
    seconds += (scratchFetches + slotFetches) * ((timing.estFetchMs + timing.fetchGapMs) / 1000);
    seconds += slotStores * ((timing.estStoreMs + timing.storeSettleMs) / 1000);
    seconds += scratchPoints * (timing.settleMs / 1000);
    if (options.audible) seconds += (NOTE_COUNT * NOTE_MS + 4 * GROUP_GAP_MS) / 1000 + 1;
    seconds *= 2; // generous headroom for synth pacing, retries, and solo retests

    return {
      liveCount: live.length,
      dumpOnlyCount: dumpOnly.length,
      otherCount: other.length,
      scratchWrites,
      scratchFetches,
      slotStores,
      slotFetches,
      slots,
      seconds,
      durationText: fmtDuration(seconds),
      totalSteps: scratchFetches + slotFetches + slotStores + (options.audible ? NOTE_COUNT : 0),
    };
  }

  async function run(options = {}, hooks = {}) {
    const opts = { batchSize: 8, ...options };
    const isAborted = hooks.isAborted || (() => false);
    const lines = [];
    const emit = () => hooks.onReport?.(lines.join('\n'));
    const add = (t = '') => {
      lines.push(t);
      emit();
      return lines.length - 1;
    };
    const set = (i, t) => {
      lines[i] = t;
      emit();
    };

    const planInfo = plan(opts);
    const S = {
      done: 0,
      total: Math.max(1, planInfo.totalSteps),
      maxFraction: 0,
      failures: 0,
      knownCount: 0,
      hasFailure: false,
      noReply: 0,
      fetchRetries: 0,
      runStartedAt: Date.now(),
      fetchMs: [],
      postStoreFetchMs: [],
      storeMs: [],
      volatile: new Set(),
      progressNoteIdx: 0,
      lastProgressNoteAt: 0,
    };

    const V = {
      live: [],
      dumpOnly: [],
      liveTransports: new Set(),
      scratchResults: null,
      scratchEarlyFail: false,
      scratchSysex: null,
      slotCode: null,
      slotResults: null,
      slotReadFailedCode: null,
      slotRandom: null,
      patchName: null,
      romRead: null,
      whole: null,
      audible: null,
      restoreText: '',
    };

    const knownQuirks = Array.isArray(env.knownQuirks) ? env.knownQuirks : [];

    function quirkAppliesToParam(q, section, u) {
      const sec = q.section || 'any';
      if (sec !== 'any' && sec !== section) return false;
      if (typeof q.match === 'function') return Boolean(q.match(u.param, u.id));
      if (q.key instanceof RegExp) return q.key.test(String(u.param.key ?? u.id));
      if (q.key !== undefined) return u.param.key === q.key || String(u.id) === String(q.key);
      return false;
    }

    function findKnownQuirk(section, u, wrote, read) {
      for (const q of knownQuirks) {
        if (!quirkAppliesToParam(q, section, u)) continue;
        if (typeof q.matches === 'function') {
          if (q.matches({ wrote, read, param: u.param, id: u.id, section })) return q;
          continue;
        }
        if (q.wrote !== undefined && !sameValue(wrote, q.wrote)) continue;
        if (q.read !== undefined && !sameValue(read, q.read)) continue;
        return q;
      }
      return null;
    }

    function findXpassQuirk(section, u, wrote, read) {
      for (const q of knownQuirks) {
        if (!quirkAppliesToParam(q, section, u)) continue;
        if (typeof q.matches === 'function') {
          const expects =
            typeof q.expected === 'function'
              ? q.expected({ wrote, param: u.param, id: u.id, section })
              : false;
          if (expects && !q.matches({ wrote, read, param: u.param, id: u.id, section })) return q;
          continue;
        }
        if (q.wrote !== undefined && !sameValue(wrote, q.wrote)) continue;
        if (q.read !== undefined && sameValue(read, q.read)) continue;
        return q;
      }
      return null;
    }
    const say = (text) => {
      const frac = Math.max(S.maxFraction, Math.min(0.99, S.done / S.total));
      S.maxFraction = frac;
      hooks.onProgress?.({
        fraction: frac,
        text,
        hasFailure: S.hasFailure || S.failures > 0,
      });
    };
    const tick = (text) => {
      S.done++;
      say(text);
    };
    const checkAbort = () => {
      if (isAborted()) throw new SelfTestAbort();
    };
    const sleep = async (ms) => {
      checkAbort();
      await env.sleep(ms);
      checkAbort();
    };

    // Play one crisp note climbing a rising chromatic scale periodically while tests run.
    async function maybePlayProgressNote() {
      if (!opts.audible) return;
      const nowMs = Date.now();
      if (S.lastProgressNoteAt > 0 && nowMs - S.lastProgressNoteAt < timing.progressNoteIntervalMs) {
        return;
      }
      S.lastProgressNoteAt = nowMs;
      const ch = Math.max(0, (env.channel() - 1) & 0x0f);
      const pitch = NOTE_LOW + (S.progressNoteIdx % NOTE_COUNT);
      S.progressNoteIdx++;
      env.send(Uint8Array.from([0x90 | ch, pitch, 84]), `Self-test progress note ${pitch}`);
      await sleep(timing.progressNoteMs);
      env.send(Uint8Array.from([0x80 | ch, pitch, 0]), `Self-test progress note off ${pitch}`);
    }

    // ---------- I/O wrappers
    async function storeSlotTimed(addr, patchObj) {
      const t0 = Date.now();
      const ok = await env.storeSlot(addr, patchObj);
      S.storeMs.push(Date.now() - t0);
      return ok;
    }

    async function readScratchRetry(what = 'scratch patch') {
      for (let t = 0; t < 3; t++) {
        checkAbort();
        if (t > 0) S.fetchRetries++;
        const t0 = Date.now();
        const res = await env.readScratch();
        if (res) {
          S.fetchMs.push(Date.now() - t0);
          tick(`Reading ${what} back from the synth`);
          await sleep(timing.fetchGapMs);
          return res;
        }
        await sleep(timing.fetchGapMs * 2);
      }
      S.noReply++;
      return null;
    }

    async function readSlotRetry(addr, code, { postStore = false } = {}) {
      for (let t = 0; t < 3; t++) {
        checkAbort();
        if (t > 0) S.fetchRetries++;
        const t0 = Date.now();
        const res = await env.readSlot(addr);
        if (res) {
          const dt = Date.now() - t0;
          S.fetchMs.push(dt);
          if (postStore) S.postStoreFetchMs.push(dt);
          tick(`Reading slot ${code} back from the synth`);
          await sleep(timing.fetchGapMs);
          return res;
        }
        await sleep(timing.fetchGapMs * 2);
      }
      S.noReply++;
      return null;
    }

    function sendParam(patchObj, p, desc) {
      const { messages, description } = unwrapMessages(
        env.midi.encodeParamMessages(env.encodeCtx, patchObj, p)
      );
      if (!messages) return false;
      const kind = classifyWireTransport(messages);
      if (kind) V.liveTransports.add(kind);
      if (!env.send(messages, description || desc || label(p))) {
        throw new Error('MIDI output lost (To Synth port is not available)');
      }
      return true;
    }

    const valueOf = (patchObj, id) => params.getValue(patchObj, id);

    function setSafe(patchObj, id, v) {
      try {
        params.setValue(patchObj, id, v);
      } catch {
        // driver refused this value; caller compares via getValue afterwards
      }
    }

    function volatileFilter(a, b) {
      for (const p of list) {
        const id = getId(p);
        if (!sameValue(valueOf(a, id), valueOf(b, id))) S.volatile.add(String(id));
      }
    }

    function diffParams(a, b, { skip = new Set(), skipWire = new Set() } = {}) {
      const out = [];
      for (const p of list) {
        const id = getId(p);
        if (skip.has(String(id)) || S.volatile.has(String(id))) continue;
        if (skipWire.has(p.wireKey ?? String(id))) continue;
        const va = valueOf(a, id);
        const vb = valueOf(b, id);
        if (!sameValue(va, vb)) out.push({ p, id, a: va, b: vb });
      }
      return out;
    }

    // ---------- results bookkeeping (per param, worst class wins)
    function makeResults() {
      return new Map();
    }
    function record(results, u, row) {
      const key = String(u.id);
      let r = results.get(key);
      if (!r) {
        r = { u, cls: 'PASS', rank: 0, everMoved: false, rows: [] };
        results.set(key, r);
      }
      r.rows.push(row);
      if (
        row.before !== undefined &&
        !sameValue(row.wrote, row.before) &&
        row.cls !== 'LOST' &&
        row.cls !== 'KNOWN' &&
        row.cls !== 'NOREPLY' &&
        row.cls !== 'NOLIVE'
      ) {
        r.everMoved = true;
      }
      if (row.cls === 'FAIL' || row.cls === 'NOREPLY') S.hasFailure = true;
      const rank = CLASS_RANK[row.cls] ?? 0;
      if (rank > r.rank || (rank === r.rank && r.cls === 'PASS' && row.cls !== 'PASS')) {
        r.cls = row.cls;
        r.rank = rank;
      }
      // If the param responded to at least one value, a later value collapsing back to
      // `before` (e.g. bit-width wrap 32 -> 0) is a real FAIL, not a lost param.
      if (r.cls === 'LOST' && r.everMoved) {
        r.cls = 'FAIL';
        r.rank = CLASS_RANK.FAIL;
        S.hasFailure = true;
      }
    }

    function sectionSummary(title, results, nolive, extraFail = 0, notes = [], { commitFailures = true } = {}) {
      const c = { PASS: 0, COUPLED: 0, QUANT: 0, KNOWN: 0, LOST: 0, FAIL: 0 };
      for (const r of results.values()) {
        const k = r.cls === 'NOREPLY' ? 'FAIL' : r.cls;
        c[k] = (c[k] || 0) + 1;
      }
      c.FAIL += extraFail;
      if (commitFailures) {
        S.failures += c.FAIL;
        S.knownCount += c.KNOWN;
      }
      const coupledPart = c.COUPLED ? `  COUPLED ${c.COUPLED}` : '';
      const knownPart = c.KNOWN ? `  KNOWN ${c.KNOWN}` : '';
      const head =
        `${pad(title, 38)}PASS ${c.PASS}${coupledPart}${knownPart}  QUANT ${c.QUANT}  LOST ${c.LOST}  NOLIVE ${nolive}  FAIL ${c.FAIL}`;
      const detail = [];
      const lost = [];
      const knownGroups = new Map();
      for (const r of results.values()) {
        if (r.cls === 'PASS') continue;
        if (r.cls === 'LOST') {
          lost.push(r);
          continue;
        }
        if (r.cls === 'KNOWN') {
          const knownRows = r.rows.filter((x) => x.cls === 'KNOWN');
          const row = knownRows[knownRows.length - 1] || r.rows[0];
          const gKey = `${row.wrote}|${row.read}|${row.reason || ''}`;
          let g = knownGroups.get(gKey);
          if (!g) {
            g = { items: [], wrote: row.wrote, read: row.read, reason: row.reason || '' };
            knownGroups.set(gKey, g);
          }
          g.items.push(label(r.u.param));
          continue;
        }
        const row =
          r.rows.find((x) => x.cls === r.cls) ||
          (r.cls === 'FAIL' ? r.rows.find((x) => x.cls === 'LOST') : null) ||
          r.rows[0];
        const lab = pad(label(r.u.param), 24);
        if (r.cls === 'NOREPLY') {
          detail.push(`    FAIL    ${lab} no reply from the synth`);
        } else {
          const cross = row.cross?.length
            ? `  also changed: ${row.cross.slice(0, 3).map((x) => `${label(x.p)} ${x.a}→${x.b}`).join(', ')}${row.cross.length > 3 ? ' …' : ''}`
            : '';
          detail.push(`    ${pad(r.cls, 7)} ${lab} wrote ${row.wrote}  read ${row.read}${cross}`);
        }
      }
      for (const g of knownGroups.values()) {
        const noteSuffix = g.reason ? `   (${g.reason})` : '';
        if (g.items.length === 1) {
          detail.push(`    KNOWN   ${pad(g.items[0], 24)} wrote ${g.wrote}  read ${g.read}${noteSuffix}`);
        } else {
          detail.push(
            `    KNOWN   (${g.items.length}) ${g.items[0]} .. ${g.items[g.items.length - 1]}  wrote ${g.wrote}  read ${g.read}${noteSuffix}`
          );
        }
      }
      if (lost.length) {
        const names = lost.map((r) => label(r.u.param));
        const prefix = `    LOST (${lost.length}): `;
        const shown = [];
        for (const nm of names) {
          const next = shown.length ? `${prefix}${shown.join(', ')}, ${nm}` : `${prefix}${nm}`;
          if (shown.length > 0 && next.length > 74) break;
          shown.push(nm);
        }
        const rest = names.length - shown.length;
        detail.push(`${prefix}${shown.join(', ')}${rest > 0 ? ` (+${rest} more)` : ''}`);
      }
      for (const n of notes) detail.push(`    ${n}`);
      return { head, detail, counts: c };
    }

    function renderSection(
      idx,
      title,
      results,
      nolive,
      { extraFail = 0, notes = [], pass = 0, totalPasses = MAX_PROBE_POINTS, live = false, partial = false, cap = 60 } = {}
    ) {
      const s = sectionSummary(title, results, nolive, extraFail, notes, { commitFailures: !live });
      let head;
      if (live) {
        const parts = [`pass ${pass}/${totalPasses}`, `PASS ${s.counts.PASS}`];
        if (s.counts.COUPLED) parts.push(`COUPLED ${s.counts.COUPLED}`);
        if (s.counts.KNOWN) parts.push(`KNOWN ${s.counts.KNOWN}`);
        if (s.counts.QUANT) parts.push(`QUANT ${s.counts.QUANT}`);
        if (s.counts.LOST) parts.push(`LOST ${s.counts.LOST}`);
        if (s.counts.FAIL) parts.push(`FAIL ${s.counts.FAIL}`);
        if (S.noReply) parts.push(`no-reply ${S.noReply}`);
        head = `${pad(title, 38)}running… (${parts.join(' · ')})`;
      } else {
        head = partial ? `${s.head}  [partial]` : s.head;
      }
      const shown = s.detail.slice(0, cap);
      if (s.detail.length > cap) shown.push(`    … ${s.detail.length - cap} more not shown`);
      lines.splice(idx, lines.length - idx, head, ...shown);
      emit();
    }

    function flushDetail(detail, cap = 60) {
      const shown = detail.slice(0, cap);
      for (const d of shown) add(d);
      if (detail.length > cap) add(`    … ${detail.length - cap} more not shown`);
    }

    // ---------- [1a] scratch round-trip
    async function pointScratch(entries, ref) {
      const work = patchApi.clone(ref);
      const before = new Map();
      for (const e of entries) {
        const id = e.u.id;
        before.set(id, valueOf(ref, id));
        setSafe(work, id, e.val);
        e.wrote = valueOf(work, id);
        e.before = before.get(id);
        e.skip = sameValue(e.wrote, e.before);
      }
      const active = entries.filter((e) => !e.skip);
      if (active.length === 0) return { ref, rows: [] };
      env.show?.(work);
      say(`${active.map((e) => label(e.u.param)).slice(0, 2).join(', ')}${active.length > 2 ? ` +${active.length - 2}` : ''} → ${active[0].wrote}`);
      const live = [];
      const rows = [];
      for (const e of active) {
        if (sendParam(work, e.u.param)) {
          live.push(e);
          await sleep(timing.paramDelayMs);
        } else {
          rows.push({ u: e.u, cls: 'NOLIVE', wrote: e.wrote, read: '-' });
        }
      }
      if (live.length === 0) return { ref, rows };
      await sleep(timing.settleMs);
      const read = await readScratchRetry();
      if (!read) {
        for (const e of live) rows.push({ u: e.u, cls: 'NOREPLY', wrote: e.wrote, read: '-' });
        return { ref, rows };
      }
      const ids = new Set(live.map((e) => String(e.u.id)));
      const wires = new Set(live.map((e) => e.u.wireKey));
      const cross = diffParams(ref, read, { skip: ids, skipWire: wires }).map((d) => ({
        p: d.p,
        a: d.a,
        b: d.b,
      }));
      for (const e of live) {
        const p = e.u.param;
        const d = paramDomain(p);
        const rv = valueOf(read, e.u.id);
        let cls = classifyResult({ wrote: e.wrote, read: rv, before: e.before, min: d[0], max: d[1] });
        let reason = '';
        if (cls !== 'PASS') {
          const q = findKnownQuirk('scratch', e.u, e.wrote, rv);
          if (q) {
            cls = 'KNOWN';
            reason = q.reason || '';
          }
        }
        if (entries.length === 1 && cross.length && cls === 'PASS') cls = 'COUPLED';
        rows.push({
          u: e.u,
          cls,
          wrote: e.wrote,
          read: rv,
          before: e.before,
          reason,
          cross: entries.length === 1 ? cross : [],
        });
      }
      // restore the touched params so the next batch starts from the same synth state
      const restore = patchApi.clone(read);
      for (const e of live) setSafe(restore, e.u.id, e.before);
      for (const e of live) {
        sendParam(restore, e.u.param);
        await sleep(timing.paramDelayMs);
      }
      const nextRef = patchApi.clone(read);
      for (const e of live) setSafe(nextRef, e.u.id, e.before);
      const dirty = cross.length > 0 || rows.some((r) => r.cls !== 'PASS' && r.cls !== 'NOLIVE' && r.cls !== 'KNOWN');
      return { ref: nextRef, rows, crossBatch: entries.length > 1 && cross.length > 0, dirty };
    }

    async function resetScratchToInit(init) {
      S.total++;
      await env.writeScratch(init);
      await sleep(timing.settleMs * 2);
      return readScratchRetry('scratch patch (reset)');
    }

    async function sectionScratch(live, nolive) {
      const title = '[1] PARAM ROUND-TRIP (scratch)';
      const idx = add(`${pad(title, 38)}running…`);
      const results = makeResults();
      V.scratchResults = results;
      const xpassNotes = new Map();
      const trackXpass = (row) => {
        if (row.cls !== 'PASS') return;
        const q = findXpassQuirk('scratch', row.u, row.wrote, row.read);
        if (q) {
          const k = `${row.u.id}|${row.wrote}`;
          if (!xpassNotes.has(k)) {
            xpassNotes.set(k, `NOTE    ${pad(label(row.u.param), 24)} passed ${row.wrote}→${row.read} (known quirk did not occur)`);
          }
        }
      };
      let completed = false;
      let earlyFail = false;
      try {
        const init = patchApi.createDefault();
        env.show?.(init);
        say('Sending the Init patch to the scratch patch');
        await env.writeScratch(init);
        await sleep(timing.settleMs * 2);
        let ref = await readScratchRetry();
        const ref2 = ref ? await readScratchRetry('scratch patch (stability check)') : null;
        if (!ref || !ref2) {
          earlyFail = true;
          V.scratchEarlyFail = true;
          S.failures++;
          S.hasFailure = true;
          set(idx, pad(title, 38) + 'FAIL  SysEx read failed (no reply reading Edit Buffer)');
          return;
        }
        volatileFilter(ref, ref2);
        const batches = planBatches(live, opts.batchSize, {
          allowCustomUi: true,
          groupBySection: false,
        });
        for (let vi = 0; vi < MAX_PROBE_POINTS; vi++) {
          for (const batch of batches) {
            const entries = [];
            for (let bi = 0; bi < batch.length; bi++) {
              const u = batch[bi];
              const vals = testValues(u.param);
              if (vi >= vals.length) continue;
              entries.push({ u, val: vals[(vi + bi) % vals.length] });
            }
            if (entries.length === 0) continue;
            const out = await pointScratch(entries, ref);
            ref = out.ref;
            if (
              out.crossBatch ||
              (entries.length > 1 && out.rows.some((r) => r.cls !== 'PASS' && r.cls !== 'NOLIVE' && r.cls !== 'KNOWN'))
            ) {
              renderSection(idx, title, results, nolive, {
                notes: [...xpassNotes.values()],
                live: true,
                pass: vi + 1,
                totalPasses: MAX_PROBE_POINTS,
              });
              // Re-sync hardware to Init before isolating each param of the suspicious batch
              S.total += entries.length;
              const clean = await resetScratchToInit(init);
              if (clean) ref = clean;
              // isolate: re-test each param of the suspicious batch on its own
              for (const e of entries) {
                const solo = await pointScratch([{ u: e.u, val: e.val }], ref);
                ref = solo.ref;
                for (const r of solo.rows) {
                  record(results, r.u, r);
                  trackXpass(r);
                }
                renderSection(idx, title, results, nolive, {
                  notes: [...xpassNotes.values()],
                  live: true,
                  pass: vi + 1,
                  totalPasses: MAX_PROBE_POINTS,
                });
                if (solo.dirty) {
                  const reclean = await resetScratchToInit(init);
                  if (reclean) ref = reclean;
                }
              }
            } else {
              for (const r of out.rows) {
                record(results, r.u, r);
                trackXpass(r);
              }
              renderSection(idx, title, results, nolive, {
                notes: [...xpassNotes.values()],
                live: true,
                pass: vi + 1,
                totalPasses: MAX_PROBE_POINTS,
              });
              if (out.dirty) {
                const reclean = await resetScratchToInit(init);
                if (reclean) ref = reclean;
              }
            }
            await maybePlayProgressNote();
          }
        }
        completed = true;
      } finally {
        if (!earlyFail) {
          renderSection(idx, title, results, nolive, {
            notes: [...xpassNotes.values()],
            live: false,
            partial: !completed,
          });
        }
      }
    }

    // ---------- [1b] 4-pass staggered full-patch SysEx round-trip on scratch
    async function sectionScratchSysEx() {
      const title = '[1b] SYSEX FULL PATCH (scratch)';
      const idx = add(`${pad(title, 38)}running…`);
      const init = patchApi.createDefault();
      const failsById = new Map();
      let passesDone = 0;
      let noReply = false;
      for (let pass = 0; pass < MAX_PROBE_POINTS; pass++) {
        const work = patchApi.clone(init);
        const tested = [];
        for (let pi = 0; pi < list.length; pi++) {
          const def = list[pi];
          const id = getId(def);
          const d = paramDomain(def);
          if (!d || paramTransport(def) === 'none' || S.volatile.has(String(id))) continue;
          if (typeof def.isActive === 'function' && !def.isActive(work)) continue;
          const vals = testValues(def);
          const v = vals[(pass + pi) % vals.length];
          setSafe(work, id, v);
          tested.push({ def, id, wireKey: def.wireKey ?? String(id) });
        }
        env.show?.(work);
        say(`Sending staggered full-patch SysEx pass ${pass + 1}/${MAX_PROBE_POINTS} to scratch`);
        await env.writeScratch(work);
        await sleep(timing.settleMs * 2);
        const read = await readScratchRetry(`scratch SysEx pass ${pass + 1}/${MAX_PROBE_POINTS}`);
        if (!read) {
          noReply = true;
          break;
        }
        passesDone++;
        for (const t of tested) {
          if (typeof t.def.isActive === 'function' && !t.def.isActive(work)) continue;
          const wrote = valueOf(work, t.id);
          const got = valueOf(read, t.id);
          if (!sameValue(wrote, got)) {
            const q = findKnownQuirk('scratch', { param: t.def, id: t.id, wireKey: t.wireKey }, wrote, got);
            if (!q && !failsById.has(String(t.id))) {
              failsById.set(String(t.id), { p: t.def, wrote, read: got });
            }
          }
        }
        await maybePlayProgressNote();
      }
      if (noReply) {
        S.failures++;
        V.scratchSysex = { passes: passesDone, total: MAX_PROBE_POINTS, passed: false, noReply: true, failCount: 1 };
        set(idx, `${pad(title, 38)}FAIL  no reply reading back (pass ${passesDone + 1}/${MAX_PROBE_POINTS})`);
        return;
      }
      const failList = [...failsById.values()];
      S.failures += failList.length;
      V.scratchSysex = {
        passes: passesDone,
        total: MAX_PROBE_POINTS,
        passed: failList.length === 0,
        noReply: false,
        failCount: failList.length,
      };
      set(
        idx,
        pad(title, 38) +
          (failList.length
            ? `FAIL ${failList.length} params differ across ${passesDone} passes`
            : `PASS ${passesDone}/${MAX_PROBE_POINTS} staggered passes (all params match)`)
      );
      flushDetail(
        failList.map((d) => `    FAIL    ${pad(label(d.p), 24)} wrote ${d.wrote}  read ${d.read}`),
        30
      );
    }

    // ---------- [2] user-slot round-trip
    async function pointSlot(entries, slot, init, baselineRef) {
      const work = patchApi.clone(init);
      for (const e of entries) {
        setSafe(work, e.u.id, e.val);
        e.wrote = valueOf(work, e.u.id);
        e.before = valueOf(baselineRef, e.u.id);
      }
      env.show?.(work);
      say(`Storing ${entries.length} test value${entries.length === 1 ? '' : 's'} to slot ${slot.code}`);
      const ok = await storeSlotTimed(slot.addr, work);
      tick(`Stored test patch to slot ${slot.code}`);
      await sleep(timing.storeSettleMs);
      const read = ok ? await readSlotRetry(slot.addr, slot.code, { postStore: true }) : null;
      if (!read) return { rows: entries.map((e) => ({ u: e.u, cls: 'NOREPLY', wrote: e.wrote, read: '-' })), cross: [] };
      const ids = new Set(entries.map((e) => String(e.u.id)));
      const wires = new Set(entries.map((e) => e.u.wireKey));
      const cross = diffParams(baselineRef, read, { skip: ids, skipWire: wires });
      const rows = entries.map((e) => {
        const d = paramDomain(e.u.param);
        const rv = valueOf(read, e.u.id);
        let cls = sameValue(e.wrote, e.before)
          ? 'PASS'
          : classifyResult({ wrote: e.wrote, read: rv, before: e.before, min: d[0], max: d[1] });
        let reason = '';
        if (cls !== 'PASS') {
          const q = findKnownQuirk('slot', e.u, e.wrote, rv);
          if (q) {
            cls = 'KNOWN';
            reason = q.reason || '';
          }
        }
        return { u: e.u, cls, wrote: e.wrote, read: rv, before: e.before, reason };
      });
      return { rows, cross };
    }

    async function sectionSlot(live, nolive, slot) {
      const title = `[2] PARAM ROUND-TRIP (slot ${slot.code})`;
      const idx = add(`${title}             running…`);
      const init = patchApi.createDefault();
      try {
        patchApi.setName?.(init, 'SELFTEST');
      } catch {
        // name is cosmetic
      }
      // Establish a hardware baseline for untouched Init in this slot so normalizations
      // (unused bits, padded names) do not masquerade as cross-talk.
      say(`Storing Init baseline to slot ${slot.code}`);
      const baseOk = await storeSlotTimed(slot.addr, init);
      tick(`Stored Init baseline to slot ${slot.code}`);
      await sleep(timing.storeSettleMs);
      const baselineRef =
        (baseOk && (await readSlotRetry(slot.addr, slot.code, { postStore: true }))) || init;

      const results = makeResults();
      V.slotCode = slot.code;
      V.slotResults = results;
      const notes = [];
      const xpassNotes = new Map();
      const trackXpass = (row) => {
        if (row.cls !== 'PASS') return;
        const q = findXpassQuirk('slot', row.u, row.wrote, row.read);
        if (q) {
          const k = `${row.u.id}|${row.wrote}`;
          if (!xpassNotes.has(k)) {
            xpassNotes.set(k, `NOTE    ${pad(label(row.u.param), 24)} passed ${row.wrote}→${row.read} (known quirk did not occur)`);
          }
        }
      };
      let extraFail = 0;
      let budget = SLOT_RETEST_BUDGET;
      const batches = planBatches(live, SLOT_BATCH_SIZE, {
        allowCustomUi: true,
        groupBySection: false,
      });
      let completed = false;
      try {
        for (let vi = 0; vi < MAX_PROBE_POINTS; vi++) {
          for (const batch of batches) {
            const entries = [];
            for (let bi = 0; bi < batch.length; bi++) {
              const u = batch[bi];
              const vals = testValues(u.param);
              if (vi >= vals.length) continue;
              entries.push({ u, val: vals[(vi + bi) % vals.length] });
            }
            if (entries.length === 0) continue;
            const out = await pointSlot(entries, slot, init, baselineRef);
            for (const c of out.cross.slice(0, 5)) {
              notes.push(`CROSS   ${label(c.p)} changed ${c.a}→${c.b} while writing a batch of ${entries.length}`);
            }
            if (out.cross.length) {
              extraFail += 1;
              S.hasFailure = true;
            }
            const bad = out.rows.filter((r) => r.cls !== 'PASS' && r.cls !== 'KNOWN');
            if (entries.length > 1 && bad.length) {
              for (const r of out.rows) {
                if (r.cls === 'PASS' || r.cls === 'KNOWN') {
                  record(results, r.u, r);
                  trackXpass(r);
                } else if (budget > 0) {
                  budget--;
                  S.total += 2;
                  const e = entries.find((x) => x.u === r.u);
                  const solo = await pointSlot([{ u: e.u, val: e.val }], slot, init, baselineRef);
                  for (const sr of solo.rows) {
                    record(results, sr.u, sr);
                    trackXpass(sr);
                  }
                } else {
                  record(results, r.u, { ...r, cls: r.cls === 'NOREPLY' ? 'NOREPLY' : 'FAIL', note: 'not isolated' });
                }
              }
            } else {
              for (const r of out.rows) {
                record(results, r.u, r);
                trackXpass(r);
              }
            }
            renderSection(idx, title, results, nolive, {
              extraFail,
              notes: [...notes.slice(0, 10), ...xpassNotes.values()],
              live: true,
              pass: vi + 1,
              totalPasses: MAX_PROBE_POINTS,
            });
            await maybePlayProgressNote();
          }
        }
        completed = true;
      } finally {
        renderSection(idx, title, results, nolive, {
          extraFail,
          notes: [...notes.slice(0, 10), ...xpassNotes.values()],
          live: false,
          partial: !completed,
        });
      }
    }

    // ---------- random full patch (used by [2] slot B and [3])
    function makeRandomPatch(seed, { liveOnly = false } = {}) {
      const rnd = makeRng(seed);
      const p = patchApi.createDefault();
      for (const def of list) {
        const d = paramDomain(def);
        if (!d || paramTransport(def) === 'none') continue;
        if (liveOnly && !isLiveParam(def)) continue;
        if (typeof def.isActive === 'function' && !def.isActive(p)) continue;
        const v = d[0] + Math.floor(rnd() * (d[1] - d[0] + 1));
        setSafe(p, getId(def), v);
      }
      return p;
    }

    const getPatchName = (p) =>
      String((typeof patchApi.getName === 'function' ? patchApi.getName(p) : p?.name) || '').trim();

    async function sectionSlotRandom(slot) {
      const title = `[2b] RANDOM FULL PATCH (slot ${slot.code})`;
      const idx = add(`${title}              running…`);
      const rand = makeRandomPatch(0x2b2b);
      const hasHwName =
        patchApi.hasHardwareName !== false && typeof patchApi.setName === 'function';
      let expectedName = '';
      if (hasHwName) {
        const candidate = patchApi.normalizeHardwareName
          ? patchApi.normalizeHardwareName('SelfTest 09')
          : 'SelfTest 09';
        try {
          patchApi.setName(rand, candidate);
          expectedName = getPatchName(rand);
        } catch {
          expectedName = '';
        }
      }
      env.show?.(rand);
      const ok = await storeSlotTimed(slot.addr, rand);
      tick(`Stored a random patch to slot ${slot.code}`);
      await sleep(timing.storeSettleMs);
      const read = ok ? await readSlotRetry(slot.addr, slot.code, { postStore: true }) : null;
      if (!read) {
        S.failures++;
        V.slotRandom = { code: slot.code, passed: false, noReply: true, failCount: 1 };
        set(idx, pad(title, 38) + 'FAIL  no reply reading the slot');
        return;
      }
      const diffs = diffParams(rand, read);
      const gotName = getPatchName(read);
      let nameFailed = false;
      if (hasHwName && expectedName) {
        nameFailed = gotName !== expectedName;
        V.patchName = { supported: true, ok: !nameFailed, wrote: expectedName, read: gotName };
      } else {
        V.patchName = { supported: false, ok: true, wrote: '', read: gotName };
      }
      const totalFails = diffs.length + (nameFailed ? 1 : 0);
      S.failures += totalFails;
      V.slotRandom = { code: slot.code, passed: totalFails === 0, noReply: false, failCount: totalFails };
      const statusText =
        totalFails === 0
          ? hasHwName && expectedName
            ? 'PASS all params + name match'
            : 'PASS all params match'
          : diffs.length && nameFailed
            ? `FAIL ${diffs.length} params + name differ`
            : nameFailed
              ? 'FAIL patch name differs'
              : `FAIL ${diffs.length} params differ`;
      set(idx, pad(title, 38) + statusText);
      const detailLines = diffs.map((d) => `    FAIL    ${pad(label(d.p), 24)} wrote ${d.a}  read ${d.b}`);
      if (nameFailed) {
        detailLines.unshift(`    FAIL    ${pad('Patch Name', 24)} wrote "${expectedName}"  read "${gotName}"`);
      }
      flushDetail(detailLines, 30);
    }

    async function sectionRomRead(romSlot) {
      const title = `[2c] ROM SLOT READ (${romSlot.code})`;
      const idx = add(`${pad(title, 38)}running…`);
      const read = await readSlotRetry(romSlot.addr, romSlot.code);
      if (!read) {
        S.failures++;
        V.romRead = { code: romSlot.code, ok: false, name: '' };
        set(idx, `${pad(title, 38)}FAIL  no reply reading ROM slot`);
        return;
      }
      const gotName = getPatchName(read);
      V.romRead = { code: romSlot.code, ok: true, name: gotName };
      set(idx, `${pad(title, 38)}PASS read cleanly${gotName ? ` ("${gotName}")` : ''}`);
    }

    // ---------- [3] whole patch vs individual params
    function previewBytes(patchObj) {
      try {
        const origin = env.memory?.makeNonSlotOrigin
          ? env.memory.makeNonSlotOrigin('scratch', 'Scratch')
          : { kind: 'scratch', id: null, label: 'Scratch' };
        const r = patchApi.encodePreviewSyx?.(patchObj, origin);
        const bytes = r?.bytes ?? r;
        return bytes && bytes.length ? Array.from(bytes) : null;
      } catch {
        return null;
      }
    }

    function nameMask(patchObj) {
      if (!patchApi.setName) return new Set();
      const a = patchApi.clone(patchObj);
      const b = patchApi.clone(patchObj);
      try {
        patchApi.setName(a, 'AAAAAAAA');
        patchApi.setName(b, 'ZZZZZZZZ');
      } catch {
        return new Set();
      }
      const ba = previewBytes(a);
      const bb = previewBytes(b);
      const mask = new Set();
      if (ba && bb) for (let i = 0; i < Math.max(ba.length, bb.length); i++) if (ba[i] !== bb[i]) mask.add(i);
      return mask;
    }

    async function sectionWhole(live, dumpOnly) {
      const title = '[3] WHOLE PATCH vs PARAMS';
      const idx = add(`${pad(title, 38)}running…`);
      const A = makeRandomPatch(0x3a3a, { liveOnly: true });
      env.show?.(A);
      say('Sending a whole random patch');
      await env.writeScratch(A);
      await sleep(timing.settleMs * 2);
      const RA = await readScratchRetry('scratch patch (whole-patch send)');

      const init = patchApi.createDefault();
      env.show?.(init);
      say('Sending the Init patch, then every param on its own');
      await env.writeScratch(init);
      await sleep(timing.settleMs * 2);
      const B = patchApi.clone(init);
      // Apply all active live params from A onto B first so bit-packed companions sharing
      // a single wireKey (e.g. step + glide + accent) are all populated before sending.
      const activeLive = live.filter(
        (u) => typeof u.param.isActive !== 'function' || u.param.isActive(A)
      );
      for (const u of activeLive) {
        setSafe(B, u.id, valueOf(A, u.id));
      }
      const sentWire = new Set();
      let n = 0;
      for (const u of activeLive) {
        if (sentWire.has(u.wireKey)) continue;
        sentWire.add(u.wireKey);
        if (sendParam(B, u.param)) {
          n++;
          if (n % 8 === 0) {
            env.show?.(B);
            say(`Sending param ${n} of ${activeLive.length}: ${label(u.param)}`);
          }
          await sleep(timing.paramDelayMs);
        }
      }
      env.show?.(B);
      await sleep(timing.settleMs * 2);
      const RB = await readScratchRetry('scratch patch (param by param)');
      if (!RA || !RB) {
        S.failures++;
        V.whole = { ok: false, noReply: true };
        set(idx, pad(title, 38) + 'FAIL  no reply reading back');
        return;
      }
      const dumpIds = new Set(dumpOnly.map((p) => String(getId(p))));
      const aVsExpected = diffParams(A, RA, { skip: dumpIds }).length;
      const diffs = diffParams(RA, RB, { skip: dumpIds });
      const mask = nameMask(RA);
      const bytesA = previewBytes(RA);
      const bytesB = previewBytes(RB);
      const byteDiffs = [];
      if (bytesA && bytesB) {
        for (let i = 0; i < Math.max(bytesA.length, bytesB.length); i++) {
          if (bytesA[i] !== bytesB[i] && !mask.has(i)) byteDiffs.push(i);
        }
      }
      const failCount = diffs.length + (aVsExpected ? 1 : 0);
      S.failures += failCount;
      V.whole = {
        ok: failCount === 0 && byteDiffs.length === 0,
        noReply: false,
        paramDiffs: diffs.length,
        byteDiffs: byteDiffs.length,
        maskedBytes: mask.size,
        bytesCompared: Boolean(bytesA && bytesB),
        aVsExpected,
      };
      set(
        idx,
        pad(title, 38) +
          `${diffs.length} differing params, ${bytesA && bytesB ? `${byteDiffs.length} differing bytes (${mask.size} masked)` : 'bytes not compared'}`
      );
      if (aVsExpected) add(`    FAIL    whole-patch send read back with ${aVsExpected} param(s) different from what was sent`);
      flushDetail(
        diffs.map((d) => `    FAIL    ${pad(label(d.p), 24)} whole patch ${d.a}  by param ${d.b}`),
        40
      );
      if (byteDiffs.length) add(`    byte offsets: ${byteDiffs.slice(0, 24).join(', ')}${byteDiffs.length > 24 ? ' …' : ''}`);
      if (dumpOnly.length) add(`    excluded (dump-only, whole-patch path only): ${dumpOnly.length}`);
    }

    // ---------- [4] audible sequence
    async function sectionAudible(sweep) {
      const title = '[4] AUDIBLE SEQUENCE';
      const idx = add(`${pad(title, 38)}playing…`);
      const init = patchApi.createDefault();
      env.show?.(init);
      await env.writeScratch(init);
      await sleep(timing.settleMs * 3);
      const work = patchApi.clone(init);
      const ch = Math.max(0, (env.channel() - 1) & 0x0f);
      const notes = noteSequence();
      const cut = sweep.cutoff;
      const res = sweep.resonance;
      const setNorm = (target, frac) => {
        if (!target) return;
        const d = paramDomain(target.param);
        setSafe(work, target.id, Math.round(d[0] + (d[1] - d[0]) * frac));
        sendParam(work, target.param);
      };
      let played = 0;
      try {
        for (let g = 0; g < AUDIBLE_CONTOURS.length; g++) {
          const group = AUDIBLE_CONTOURS[g];
          for (let k = 0; k < group.cut.length; k++) {
            checkAbort();
            const i = g * 5 + k;
            const frac = group.cut[k];
            setNorm(res, group.res);
            setNorm(cut, frac);
            if (cut) env.show?.(work);
            await sleep(15);
            env.send(Uint8Array.from([0x90 | ch, notes[i], 100]), `Self-test note ${notes[i]}`);
            tick(`Note ${i + 1} of ${NOTE_COUNT}: ${notes[i]}${cut ? `   cutoff ${Math.round(frac * 100)}%` : ''}`);
            await sleep(NOTE_MS);
            env.send(Uint8Array.from([0x80 | ch, notes[i], 0]), `Self-test note off ${notes[i]}`);
            played++;
            if (k === group.cut.length - 1 && g < AUDIBLE_CONTOURS.length - 1) await sleep(GROUP_GAP_MS);
          }
        }
      } finally {
        allNotesOff();
      }
      const sweepNote = cut
        ? `sweep: ${label(cut.param)}${res ? ` + ${label(res.param)}` : ''}`
        : 'no cutoff-like param found; sweep skipped';
      V.audible = { played, sweepNote };
      set(idx, `${pad(title, 38)}${played} notes played   (user to confirm by ear)`);
      add(`    ${sweepNote}`);
    }

    function allNotesOff() {
      try {
        const ch = Math.max(0, (env.channel() - 1) & 0x0f);
        env.send([[0xb0 | ch, 123, 0], [0xb0 | ch, 120, 0]].map((m) => Uint8Array.from(m)), 'All Notes Off');
      } catch {
        // port gone; nothing more we can do
      }
    }

    // ---------- main
    const now = new Date();
    const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    add('OMINO SYNTH EDITORS HARDWARE SELF-TEST');
    add(`Synth: ${env.synthName}   Date: ${stamp}   Channel: ${env.info?.channel ?? env.channel()}`);
    if (env.info?.build) add(`Loaded: ${env.info.build}`);
    add(`Port out: ${env.info?.portOut || '-'}  Port in: ${env.info?.portIn || '-'}`);

    const { live, dumpOnly, other } = groupParams();
    V.live = live;
    V.dumpOnly = dumpOnly;
    const nolive = dumpOnly.length + other.length;
    const slots = opts.roundTrip && env.canStoreSlots ? pickTestSlots(env.memory) : [];
    const romSlot = opts.roundTrip ? pickRomTestSlot(env.memory) : null;
    const backups = new Map();
    let aborted = false;
    let fatal = null;
    let restoreLine = -1;
    let restoreFailed = false;

    try {
      if ((opts.roundTrip || opts.wholePatch) && !env.canReadScratch) {
        add('NOTE: this synth has no readable edit buffer or scratch slot; scratch tests skipped.');
      }

      // 1. back up the test slots before touching anything
      if (slots.length) {
        say('Backing up the test slots');
        for (const s of slots) {
          const orig = await readSlotRetry(s.addr, s.code);
          if (orig) {
            backups.set(s.code, { slot: s, patch: orig });
          } else {
            V.slotReadFailedCode = s.code;
            break;
          }
        }
        if (V.slotReadFailedCode) {
          S.failures++;
          S.hasFailure = true;
          backups.clear();
          add(
            `Slots used: ${slots.map((s) => s.code).join(', ')}   Backup: FAIL (SysEx read failed on ${V.slotReadFailedCode} — nothing overwritten)`
          );
        } else {
          add(`Slots used: ${slots.map((s) => s.code).join(', ')}   Backup: ${backups.size}/${slots.length} read`);
          restoreLine = add('Restore: pending');
        }
      } else if (opts.roundTrip) {
        add('NOTE: no storable user slots; slot round-trip skipped.');
      }
      add('');

      if (opts.roundTrip && env.canReadScratch) {
        await sectionScratch(live, nolive);
        if (!V.scratchEarlyFail) {
          await sectionScratchSysEx();
        }
      }
      if (opts.roundTrip && slots.length) {
        if (V.slotReadFailedCode) {
          add(
            pad(`[2] PARAM ROUND-TRIP (slot ${slots[0].code})`, 38) +
              `FAIL  SysEx read failed on backup (${V.slotReadFailedCode}) — slot tests skipped`
          );
        } else {
          await sectionSlot(live, nolive, slots[0]);
          if (slots[1]) await sectionSlotRandom(slots[1]);
          if (romSlot) await sectionRomRead(romSlot);
        }
      } else if (opts.roundTrip && romSlot) {
        await sectionRomRead(romSlot);
      }
      if (opts.wholePatch && env.canReadScratch) {
        if (V.scratchEarlyFail) {
          add(pad('[3] WHOLE PATCH vs PARAMS', 38) + 'SKIP  SysEx read failed on Edit Buffer');
        } else {
          await sectionWhole(live, dumpOnly);
        }
      }
      if (opts.audible) {
        await sectionAudible(findSweepParams(list, getId));
      }
    } catch (e) {
      if (e instanceof SelfTestAbort) {
        aborted = true;
        add('');
        add('STOPPED by user.');
      } else {
        fatal = e;
        S.failures++;
        add('');
        add(`STOPPED: ${e.message}`);
      }
    } finally {
      allNotesOff();
      // 2. restore (also after abort / error)
      if (backups.size) {
        const results = [];
        for (const { slot, patch: orig } of backups.values()) {
          if (!orig) {
            results.push(`SKIPPED (slot ${slot.code} was unreadable; left holding test data)`);
            continue;
          }
          try {
            const ok = await storeSlotTimed(slot.addr, orig);
            tick(`Restoring slot ${slot.code}`);
            await env.sleep(timing.storeSettleMs);
            let back = null;
            if (ok) {
              for (let t = 0; t < 3 && !back; t++) {
                if (t > 0) {
                  S.fetchRetries++;
                  await env.sleep(timing.storeSettleMs);
                }
                const t0 = Date.now();
                back = await env.readSlot(slot.addr);
                if (back) {
                  const dt = Date.now() - t0;
                  S.fetchMs.push(dt);
                  S.postStoreFetchMs.push(dt);
                }
              }
            }
            tick(`Verified restore of slot ${slot.code}`);
            const diffs = back ? diffParams(orig, back) : null;
            if (back && diffs.length === 0) {
              results.push(`OK (${slot.code})`);
            } else if (!back) {
              results.push(`RESTORE FAILED (slot ${slot.code}: no reply)`);
              restoreFailed = true;
            } else {
              const sample = diffs.slice(0, 3).map((d) => `${label(d.p)} ${d.a}→${d.b}`).join(', ');
              results.push(`RESTORE FAILED (slot ${slot.code}: ${diffs.length} differ: ${sample}${diffs.length > 3 ? ' …' : ''})`);
              restoreFailed = true;
            }
          } catch (err) {
            results.push(`RESTORE FAILED (slot ${slot.code}: ${err.message})`);
            restoreFailed = true;
          }
        }
        if (restoreFailed) S.failures++;
        V.restoreText = results.join('  ');
        if (restoreLine >= 0) set(restoreLine, `Restore: ${V.restoreText}`);
      }
    }

    add('');
    const elapsedSec = ((Date.now() - S.runStartedAt) / 1000).toFixed(1);
    const fStats = msStats(S.fetchMs);
    const psStats = msStats(S.postStoreFetchMs);
    const stStats = msStats(S.storeMs);
    if (fStats || stStats) {
      add(`Timing (elapsed ${elapsedSec} s):`);
      if (fStats) {
        add(
          `  Fetch:      min ${fStats.min} ms  avg ${fStats.avg} ms  p95 ${fStats.p95} ms  max ${fStats.max} ms  (${fStats.count} ok, ${S.fetchRetries} retries, ${S.noReply} no-reply)`
        );
      }
      if (psStats || stStats) {
        const parts = [];
        if (psStats) {
          parts.push(
            `Post-store read: min ${psStats.min} ms  avg ${psStats.avg} ms  max ${psStats.max} ms (${psStats.count})`
          );
        }
        if (stStats) {
          parts.push(`Store call: avg ${stStats.avg} ms (${stStats.count})`);
        }
        add(`  ${parts.join('   ')}`);
      }
    }
    const knownNote = S.knownCount
      ? ` (${S.knownCount} known hardware quirk${S.knownCount === 1 ? '' : 's'})`
      : '';
    const summary = aborted
      ? `SUMMARY: stopped, ${S.failures} failure${S.failures === 1 ? '' : 's'} so far${knownNote}`
      : `SUMMARY: ${S.failures} failure${S.failures === 1 ? '' : 's'}${knownNote}${restoreFailed ? '  (RESTORE FAILED: back up and check the slots!)' : ''}`;
    add(summary);
    const compactText = lines.join('\n');

    function buildVerboseAppendix() {
      const out = [''];
      const wireUnits = new Set(V.live.map((u) => u.wireKey)).size;
      const countStatus = (resMap) => {
        if (!resMap) return null;
        const c = { PASS: 0, KNOWN: 0, QUANT: 0, COUPLED: 0, LOST: 0, FAIL: 0 };
        for (const r of resMap.values()) {
          const k = r.cls === 'NOREPLY' ? 'FAIL' : r.cls;
          c[k] = (c[k] || 0) + 1;
        }
        return c;
      };
      const sc = countStatus(V.scratchResults);
      const sl = countStatus(V.slotResults);

      out.push('VERIFIED CAPABILITIES');
      if (!env.canReadScratch) {
        out.push('  Edit buffer read/write:  not supported by this synth (skipped)');
      } else if (V.scratchEarlyFail) {
        out.push('  Edit buffer read/write:  FAIL (SysEx read failed)');
      } else if (sc) {
        const syxOk = !V.scratchSysex || V.scratchSysex.passed;
        const okTag =
          sc.FAIL === 0 && sc.LOST === 0 && syxOk
            ? 'OK'
            : `ISSUES (${sc.FAIL + (V.scratchSysex?.failCount || 0)} fail, ${sc.LOST} lost)`;
        const syxNote = V.scratchSysex
          ? `${V.scratchSysex.passes}/${V.scratchSysex.total} staggered full-patch SysEx passes + read-back`
          : 'whole-patch write + read-back';
        out.push(`  Edit buffer read/write:  ${okTag} (${syxNote})`);
      } else {
        out.push('  Edit buffer read/write:  not run');
      }

      if (sc) {
        const extra = [];
        if (sc.KNOWN) extra.push(`${sc.KNOWN} known`);
        if (sc.QUANT) extra.push(`${sc.QUANT} quant`);
        if (sc.COUPLED) extra.push(`${sc.COUPLED} coupled`);
        if (sc.LOST) extra.push(`${sc.LOST} lost`);
        if (sc.FAIL) extra.push(`${sc.FAIL} fail`);
        const suffix = extra.length ? ` · ${extra.join(', ')}` : '';
        out.push(
          `  Live param edits:        ${sc.FAIL === 0 && sc.LOST === 0 ? 'OK' : 'ISSUES'} (${V.live.length} params across ${wireUnits} wire units · 4-pt bit probes${suffix})`
        );
      }

      if (V.slotReadFailedCode) {
        out.push(
          `  User slot store/read:    FAIL (SysEx read failed on backup ${V.slotReadFailedCode} — nothing overwritten)`
        );
      } else if (sl) {
        const slotCodes = slots.map((s) => s.code).join(', ');
        const extra = [];
        if (sl.KNOWN) extra.push(`${sl.KNOWN} known`);
        if (sl.QUANT) extra.push(`${sl.QUANT} quant`);
        if (sl.LOST) extra.push(`${sl.LOST} lost`);
        if (sl.FAIL) extra.push(`${sl.FAIL} fail`);
        if (V.slotRandom && !V.slotRandom.passed) extra.push('random-patch fail');
        const okTag = sl.FAIL === 0 && sl.LOST === 0 && (!V.slotRandom || V.slotRandom.passed) ? 'OK' : 'ISSUES';
        const suffix = extra.length ? ` (${extra.join(', ')})` : '';
        out.push(
          `  User slot store/read:    ${okTag} (${slotCodes}${suffix}${V.restoreText ? ` · restore: ${V.restoreText}` : ''})`
        );
      } else if (slots.length === 0 && opts.roundTrip) {
        out.push('  User slot store/read:    not supported / skipped');
      }

      if (V.romRead) {
        out.push(
          `  ROM slot read:           ${V.romRead.ok ? 'OK' : 'FAIL'} (${V.romRead.code}${V.romRead.name ? ` "${V.romRead.name}"` : ''})`
        );
      }

      if (V.patchName) {
        if (V.patchName.supported) {
          out.push(
            `  Hardware patch names:    ${V.patchName.ok ? `OK ("${V.patchName.wrote}" round-trip exact)` : `FAIL (wrote "${V.patchName.wrote}", read "${V.patchName.read}")`}`
          );
        } else {
          out.push(
            `  Hardware patch names:    none on hardware${V.patchName.read ? ` (synth returned "${V.patchName.read}")` : ' (skipped)'}`
          );
        }
      }

      if (V.whole) {
        if (V.whole.noReply) {
          out.push('  Whole-patch vs params:   FAIL (no reply)');
        } else {
          const byteNote = V.whole.bytesCompared
            ? `, ${V.whole.byteDiffs} unmasked byte diffs (${V.whole.maskedBytes} masked)`
            : '';
          out.push(
            `  Whole-patch vs params:   ${V.whole.ok ? 'OK' : 'FAIL'} (${V.whole.paramDiffs} param diffs${byteNote})`
          );
        }
      }

      if (V.dumpOnly.length === 0) {
        out.push('  Dump-only params:        none');
      } else {
        const names = V.dumpOnly.slice(0, 6).map((p) => label(p)).join(', ');
        const more = V.dumpOnly.length > 6 ? ` (+${V.dumpOnly.length - 6} more)` : '';
        out.push(`  Dump-only params:        ${V.dumpOnly.length} (${names}${more} — whole-patch only)`);
      }

      if (V.audible) {
        out.push(`  Audible test sequence:   ${V.audible.played} notes played (${V.audible.sweepNote})`);
      }

      out.push(
        `  Pacing used:             param ${timing.paramDelayMs} ms · settle ${timing.settleMs} ms · store ${timing.storeSettleMs} ms · fetch gap ${timing.fetchGapMs} ms · ${S.fetchRetries} retries`
      );

      if (V.scratchResults || V.slotResults || V.scratchEarlyFail || V.slotReadFailedCode) {
        const hasScData = Boolean(V.scratchResults && V.scratchResults.size > 0);
        const hasSlData = Boolean(V.slotResults && V.slotResults.size > 0);
        const hasSc = hasScData || V.scratchEarlyFail;
        const hasSl = hasSlData || Boolean(V.slotReadFailedCode);
        const txLabel = V.liveTransports.size ? [...V.liveTransports].join(' + ') : 'live param';
        out.push('');
        out.push(`TESTED PARAMETERS (${V.live.length} live, ${V.dumpOnly.length} dump-only)`);
        if (hasSc) {
          out.push(
            V.scratchEarlyFail
              ? '  SCRATCH: SysEx read failed (skipped)'
              : `  SCRATCH: set via individual live ${txLabel}, retrieved via Edit Buffer SysEx`
          );
        }
        if (hasSl) {
          out.push(
            V.slotReadFailedCode
              ? `  SLOT:    SysEx read failed on backup (${V.slotReadFailedCode}) — skipped`
              : `  SLOT:    set via full-patch SysEx to ${V.slotCode}, retrieved via slot SysEx request`
          );
        }
        out.push('');
        const colHdr =
          (hasSc ? `${pad('SCRATCH', 8)} ` : '') +
          (hasSl ? `${pad('SLOT', 8)} ` : '') +
          `${pad('PARAM', 28)} ${pad('RANGE', 10)} PROBES`;
        out.push(`  ${colHdr}`);

        const formatRowProbes = (u, rSc, rSl) => {
          if (!rSc && !rSl) return '-';
          const vals = testValues(u.param);
          const byVal = (rec) => {
            const m = new Map();
            if (!rec) return m;
            for (const row of rec.rows) m.set(row.wrote, row);
            return m;
          };
          const mSc = byVal(rSc);
          const mSl = byVal(rSl);
          const notes = [];
          const tokens = vals.map((v) => {
            const a = mSc.get(v);
            const b = mSl.get(v);
            const aDiff = a && !sameValue(a.read, a.wrote);
            const bDiff = b && !sameValue(b.read, b.wrote);
            if (!a && !b) return `${v}?`;
            if (!aDiff && !bDiff) return String(v);
            if (aDiff && !bDiff) return `${v}→${a.read}`;
            if (!aDiff && bDiff) return `${v}→${b.read}`;
            if (sameValue(a.read, b.read)) return `${v}→${a.read}`;
            return `${v}→${a.read}/${b.read}`;
          });
          const addReason = (prefix, rec) => {
            if (!rec) return;
            for (const row of rec.rows) {
              if (row.cls === 'KNOWN' && row.reason) {
                const tag = `${prefix}${row.reason}`;
                if (!notes.includes(tag)) notes.push(tag);
              } else if (row.cross?.length) {
                const tag = `${prefix}also changed: ${row.cross.slice(0, 2).map((x) => `${label(x.p)} ${x.a}→${x.b}`).join(', ')}`;
                if (!notes.includes(tag)) notes.push(tag);
              }
            }
          };
          const bothData = hasScData && hasSlData;
          const scOk = rSc?.cls === 'PASS';
          const slOk = rSl?.cls === 'PASS';
          if (bothData && scOk && rSl && !slOk) notes.push('scratch: ok');
          addReason(bothData ? 'scratch: ' : '', rSc);
          addReason(bothData ? 'slot: ' : '', rSl);
          if (bothData && slOk && rSc && !scOk) notes.push('slot: ok');
          return tokens.join(', ') + (notes.length ? `  [${notes.join('; ')}]` : '');
        };

        for (const u of V.live) {
          const idKey = String(u.id);
          const rSc = V.scratchResults?.get(idKey) || null;
          const rSl = V.slotResults?.get(idKey) || null;
          const d = paramDomain(u.param);
          const rangeStr = d ? `${d[0]}..${d[1]}` : '-';
          const scTxt = V.scratchEarlyFail ? 'X' : rSc ? (rSc.cls === 'NOREPLY' ? 'FAIL' : rSc.cls) : '-';
          const slTxt = V.slotReadFailedCode ? 'X' : rSl ? (rSl.cls === 'NOREPLY' ? 'FAIL' : rSl.cls) : '-';
          const probes = formatRowProbes(u, rSc, rSl);
          const line =
            (hasSc ? `${pad(scTxt, 8)} ` : '') +
            (hasSl ? `${pad(slTxt, 8)} ` : '') +
            `${pad(label(u.param), 28)} ${pad(rangeStr, 10)} ${probes}`;
          out.push(`  ${line}`);
        }

        for (const p of V.dumpOnly) {
          const d = paramDomain(p);
          const rangeStr = d ? `${d[0]}..${d[1]}` : '-';
          const line =
            (hasSc ? `${pad(V.scratchEarlyFail ? 'X' : 'DUMP', 8)} ` : '') +
            (hasSl ? `${pad(V.slotReadFailedCode ? 'X' : 'DUMP', 8)} ` : '') +
            `${pad(label(p), 28)} ${pad(rangeStr, 10)} whole-patch only`;
          out.push(`  ${line}`);
        }
      }

      const testedAny = Boolean(V.scratchResults?.size || V.slotResults?.size);
      let passParams = 0;
      if (testedAny) {
        for (const u of V.live) {
          const idKey = String(u.id);
          const rSc = V.scratchResults?.get(idKey);
          const rSl = V.slotResults?.get(idKey);
          if ((rSc || rSl) && (!rSc || rSc.cls === 'PASS') && (!rSl || rSl.cls === 'PASS')) {
            passParams++;
          }
        }
      }
      const footerParts = [stamp, env.synthName, `${elapsedSec}s`];
      if (testedAny) footerParts.push(`${passParams} PASS`);
      if (S.knownCount > 0) footerParts.push(`${S.knownCount} KNOWN`);
      footerParts.push(`${S.failures} FAIL`);
      if (aborted) footerParts.push('STOPPED');
      out.push('-----');
      out.push(footerParts.join(' '));

      return out.join('\n');
    }

    let cachedVerboseAppendix = null;
    function formatReport({ verbose = true } = {}) {
      if (!verbose) return compactText;
      if (cachedVerboseAppendix === null) cachedVerboseAppendix = buildVerboseAppendix();
      return `${compactText}\n${cachedVerboseAppendix}`;
    }

    const finalText = formatReport({ verbose: opts.verbose !== false });
    hooks.onReport?.(finalText);
    hooks.onProgress?.({
      fraction: 1,
      text: aborted || fatal ? 'Stopped' : 'Done',
      hasFailure: S.hasFailure || S.failures > 0,
    });
    return {
      text: finalText,
      formatReport,
      failures: S.failures,
      knownCount: S.knownCount,
      aborted,
      fatal: fatal ? fatal.message : null,
      restoreFailed,
    };
  }

  return { plan, run };
}
