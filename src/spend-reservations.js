// The reservation record (0.8.2 item 8b; ChatGPT review 1 #4c; owner, 7 Oct 2026: "build it tonight"; C&C: yes, one narrow recorded figure).
//
// The problem. invoke() reserves a call's worst case in memory before it sends (src/chain.js `budget.reserved`) and replaces it with the real cost when the call returns. If the process is killed while a paid call is
// in flight, the reservation vanishes with it: the provider may bill the call, no usage file exists, and a resume starts counting from zero, so a run could lap its own cap.
//
// The record. `runs/<id>/spend-reservations.jsonl`, append-only, one JSON line per event, written with ONE write and fsynced:
//     {"schema":"spend-reservations/1","event":"reserved","id":"r1","label":"panel-1-x","seat":"provider/model","usd":<worst case>,"at":<ISO>}   BEFORE the call is sent
//     {"schema":"spend-reservations/1","event":"settled","id":"r1","outcome":"recorded"|"failed"|"billed_unreadable","usd":<what it cost, or null>,["reachedProvider":true,]"at":<ISO>}   when invoke() returns or throws
//     `reachedProvider: true` (0.8.4 unit 0b) marks a settlement of an attempt whose request reached the provider (an HTTP 5xx answered): its usd is THC's count, the bill is unknown. Absent on every other line.
// An UNSETTLED reservation (a `reserved` line with no `settled` line) is a call that was in flight when the process ended. It stays charged at its worst case: a resume counts it toward the cap, and `--spend`,
// `run_status` and the spend report add it to the run's cost, until the run folder is gone. There is no command to reconcile one (0.8.2): the cap errs high, never low. A call that settles normally
// leaves two lines and costs nothing extra anywhere. Mock runs and every call projected at $0 write nothing, so their run folders are unchanged.
//
// What it carries: an id, the stage label, the seat (provider/model), amounts and times, and (0.8.4 DUALCAP, src/caps.js) on a `reserved` line the cap the call counts against when per-provider spend caps are
// on: `capName`, a provider id, absent otherwise, so a line written with the switch OFF is byte for byte today's. Never task text, prompts or run content (test/spend.test.js pins this). It is the ONE recorded figure in a spend
// derivation that is otherwise read back from the run folder (CLAUDE.md "Cross-run spend"): it records a moment nothing else can reconstruct (a call sent, not yet answered), it lives and dies with the run
// folder, and a missing, torn or corrupt file reads as "no unsettled reservations", which is today's behaviour. Writing is the opposite: if a reservation cannot be written, the call is NOT sent.
// Tamper-evident? No, and it does not claim to be: whoever can write the run folder can edit it.
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { syncDirectory, writeAndSync } from './atomic-publication.js';
import { join } from 'node:path';
import { BILLING_CAP_IDS } from './caps.js';
import { resumesUsedIn } from './superseded.js';
import { basisField } from './counted-bases.js';
import { hasRoute, readRoute } from './route-store.js';
import { UNIT, units, heldAmount } from './route-cost.js';

export const RESERVATIONS_FILE = 'spend-reservations.jsonl';
export const RESERVATIONS_SCHEMA = 'spend-reservations/1';
const clip = (v, n = 200) => String(v ?? '').slice(0, n);

/** Ordinary torn lines still read as before. A damaged private
 * journal cannot be interpreted as a zero-cost run. */
// An interrupted append may leave even one byte of a line. The next
// append separates the unfinished writer fragment with ! and a newline.
// An arbitrary malformed committed line ending in ! is still damage.
const starts = ['reserved', 'settled'].map(event => JSON.stringify({ schema: RESERVATIONS_SCHEMA, event }).slice(0, -1) + ',"id":"');
function separatedFragment(line) {
  if (!line.endsWith('!') || line.length < 2) return false;
  const part = line.slice(0, -1);
  return starts.some(prefix => prefix.startsWith(part) || part.startsWith(prefix));
}

// Tree validation and the member amount must see the same append.
export function readReservationJournal(runDir) {
  try { return { raw: readFileSync(join(runDir, RESERVATIONS_FILE), 'utf8') }; }
  catch (error) { return { error }; }
}

export function reservationLinesOf(runDir, unknown, journal) { return readLines(runDir, unknown, journal); }
function readLines(runDir, unknown, journal) {
  const record = readRoute(runDir);
  const out = [];
  const managed = new Set();
  if (record?.route.funding) for (const { request: { choice }, execution } of record.steps) {
    for (const a of execution.attempts) {
      if (!a.id || managed.has(a.id) || !units(a.held) || (a.settlement && !units(a.settlement.units))) {
        throw new Error('Invalid attempt cost');
      }
      managed.add(a.id);
      const { provider, model } = choice.cost.seat;
      const base = { schema: RESERVATIONS_SCHEMA, id: a.id, candidate: true };
      out.push({ ...base, event: 'reserved', label: choice.stage, seat: provider + '/' + model,
        at: new Date(a.at).toISOString(), capName: provider, usd: a.held / UNIT });
      if (a.settlement) out.push({ ...base, event: 'settled', at: new Date(a.closed).toISOString(),
        outcome: a.settlement.units ? 'recorded' : 'failed', usd: a.settlement.units / UNIT });
      if (a.dispute) {
        const id = a.id + '-hold';
        if (!a.settlement || managed.has(id)) throw new Error('Invalid attempt cost');
        managed.add(id);
        unknown?.add('.thc-route');
        // This dollar view is a floor for an unresolved account.
        // Admission uses the exact integer totals in the route.
        const remaining = heldAmount(a);
        const usd = remaining > BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(remaining / BigInt(UNIT)) : Number(remaining) / UNIT;
        if (usd) out.push({ ...base, id, event: 'reserved', label: choice.stage,
          seat: provider + '/' + model, at: new Date(a.closed).toISOString(), capName: provider, usd });
      }
    }
  }
  const { raw, error } = journal ?? readReservationJournal(runDir);
  if (error) {
    if (error.code !== 'ENOENT') unknown?.add(RESERVATIONS_FILE);
    return out;
  }
  // A line is complete only when it ends in a newline: a last segment without one is a write a crash cut short, and is ignored.
  const parts = raw.split('\n');
  parts.pop();
  for (const line of parts) {
    let o;
    try { o = JSON.parse(line); } catch {
      // The writer separates a torn suffix with ! and a newline.
      // Other committed lines with no readable amount or identity
      // cannot establish new room to spend.
      if (!separatedFragment(line)) unknown?.add(RESERVATIONS_FILE);
      continue;
    }
    if (!o || typeof o !== 'object' || o.schema !== RESERVATIONS_SCHEMA || typeof o.id !== 'string'
      || !o.id || (o.event !== 'reserved' && o.event !== 'settled')) {
      unknown?.add(RESERVATIONS_FILE);
      continue;
    }
    // The projected attempt is its only reservation and settlement.
    if (managed.has(o.id)) continue;
    if (managed.has(o.standsFor)) delete o.standsFor;
    if (record) delete o.candidate;
    out.push(o);
  }
  return out;
}

const isCapName = v => typeof v === 'string' && BILLING_CAP_IDS.includes(v);

/** The reservations no `settled` line closed: [{ id, label, seat, usd, capName? }] (capName only on a line that carries a valid one). Never throws; a missing, torn or corrupt file reads as none. */
export function unsettledReservations(runDir) {
  return unsettledFrom(readLines(runDir));
}

// Read in append order. In older folders a failed read while choosing
// the next number could reuse an id. A later close must never settle
// every reservation with that number or erase the earlier payment.
export function reservationHistory(lines) {
  const calls = [];
  const last = new Map(), repeated = new Set();
  let damaged = false;
  for (const row of lines) {
    const { id, usd, event } = row;
    const prior = last.get(id);
    if (event === 'reserved') {
      if (!Number.isFinite(usd) || usd < 0) { damaged = true; continue; }
      const call = { open: row, close: null };
      if (prior) {
        damaged = true;
        repeated.add(id);
        // If both were open, no close can prove which one paid.
        if (!prior.close) call.ambiguous = prior.ambiguous = true;
      }
      calls.push(call);
      last.set(id, call);
      continue;
    }
    if (event !== 'settled') continue;
    if (!prior) { damaged = true; continue; }
    const known = Number.isFinite(usd) && usd >= 0 && (row.outcome === 'recorded' ||
      row.outcome === 'billed_unreadable' || (row.outcome === 'failed' && usd === 0));
    if (prior.ambiguous || !known) {
      // Neither a null amount nor an unsupported outcome releases the
      // hold. Keep any larger amount known for that same attempt.
      damaged = prior.ambiguous = true;
      const floor = Math.max(prior.open.usd, prior.close?.usd ?? 0, Number.isFinite(usd) ? usd : 0);
      if (floor > prior.open.usd) prior.open = { ...prior.open, usd: floor };
      prior.close = null;
    } else {
      if (prior.close) damaged = prior.revised = true;
      if (!prior.close || usd > prior.close.usd) prior.close = row;
    }
  }
  const { substitutes, invalid } = fallbackHolds(lines, calls, last, repeated);
  return { calls, repeated, damaged: damaged || invalid, substitutes };
}

// A failed usage write can leave one open reservation expressly for
// a payment that just settled. A label, amount or timestamp alone
// cannot establish the link. Use append order even across a restart.
function fallbackHolds(lines, calls, last, repeated) {
  const claimed = new Map(), substitutes = new Map();
  for (const call of calls) {
    const { open } = call;
    if (!Object.hasOwn(open, 'standsFor')) continue;
    const id = open.standsFor;
    // Multiple claims invalidate the association, including the first.
    claimed.set(id, claimed.has(id) ? null : call);
  }
  if (!claimed.size) return { substitutes, invalid: false };
  const order = new Map(lines.map((line, i) => [line, i]));
  for (const [id, hold] of claimed) {
    const prior = last.get(id);
    if (!hold || hold.close || hold.ambiguous || repeated.has(hold.open.id) ||
        repeated.has(id) || prior?.close?.outcome !== 'recorded' || prior.revised ||
        Object.hasOwn(prior.open, 'standsFor') || order.get(prior.close) >= order.get(hold.open)) continue;
    const { open } = hold;
    const { label, seat, capName } = prior.open;
    if (!/^r[1-9][0-9]*$/.test(id) || !/^r[1-9][0-9]*$/.test(open.id) ||
        open.usd <= 0 || prior.open.usd <= 0 ||
        typeof label !== 'string' || !label || label !== open.label ||
        typeof seat !== 'string' || !seat || seat !== open.seat ||
        (capName !== undefined && !isCapName(capName)) ||
        (open.capName !== undefined && open.capName !== capName)) continue;
    // The fallback writer can omit the account. Attribute that hold
    // to the same account without changing either source line.
    if (capName && !open.capName) hold.open = { ...open, capName };
    substitutes.set(id, hold.open);
  }
  return { substitutes, invalid: substitutes.size !== claimed.size };
}

const pending = history => history.calls.filter(c => !c.close && c.open.usd > 0).map(c => c.open);

export function unsettledFrom(lines, history = reservationHistory(lines)) {
  return pending(history)
    .map(l => ({ id: clip(l.id, 40), label: clip(l.label), seat: clip(l.seat), usd: l.usd, ...(isCapName(l.capName) ? { capName: l.capName } : {}) }));
}
/**
 * The calls a living run has sent and not yet had settled, for run_status: [{ label, seat, since }] (`since` is the reservation line's own timestamp; no age is computed, so a stored copy never goes stale).
 * A separate function on purpose: unsettledReservations feeds the spend cap, and its shape is pinned. Never throws; nothing on a missing or corrupt file.
 */
export function inFlightReservations(runDir) {
  return pending(reservationHistory(readLines(runDir)))
    .map(l => ({ label: clip(l.label), seat: clip(l.seat), since: clip(l.at, 40) }));
}
/** How many reservations of this label were settled with this outcome, read back from the file (never throws; a missing, torn or corrupt file reads as 0). The network-error resume's guard reads it (0.8.4, S6-12). */
export function settledCountOf(runDir, label, outcome) {
  const { calls } = reservationHistory(readLines(runDir));
  return calls.filter(c => c.close?.outcome === outcome && c.open.label === clip(label)).length;
}
export const unsettledUsd = runDir => unsettledReservations(runDir).reduce((n, r) => n + r.usd, 0);

/**
 * The sink invoke() writes through for one run folder: reserve({ label, seat, usd }) -> id (throws when the line cannot be written), settle(id, { outcome, usd }) (never throws: an unsettled
 * reservation is the safe side). Ids continue after the ones already in the file, so a resume never reuses one.
 */
export function openReservations(runDir, { now = () => Date.now(), mirror = null, usageById = false, afterReport = false } = {}) {
  if (hasRoute(runDir)) throw new Error('Unsupported run revision');
  const path = join(runDir, RESERVATIONS_FILE);
  let n = 0;
  let settlementFailed = false;
  const write = obj => {
    // The writer can outlive its check at open. A stale handle must not
    // reserve in another format or discharge an existing obligation.
    if (hasRoute(runDir)) throw new Error('Unsupported run revision');
    // 0.8.3 M2 (PLAN 7.2 item 6): the line is built ONCE, so a tree member's mirror (`mirror(line)`, called right after the run-file write, synchronously) receives exactly the object that was written, `at` included.
    // A mirror that throws makes `reserve()` throw (the call is not sent; the run-file line stays and is charged at its worst case, the safe side) and is swallowed by `settle()` (the mirror then stays unsettled
    // and the gate rejects the settlement). Without a `mirror` nothing changes.
    let line;
    // A --rematch or --replay folder is created when the side run first needs it, which can be this call: the folder is made here rather than the call going out unrecorded.
    let fd;
    try { fd = openSync(path, 'a'); } catch (e) { if (e.code !== 'ENOENT') throw e; mkdirSync(runDir, { recursive: true }); fd = openSync(path, 'a'); }
    try {
      // The run lock serializes writers. Another handle can have
      // appended since open. Refuse an unreadable ledger, preserve torn
      // ids and never let a prior settlement release a new reservation.
      const raw = readFileSync(path, 'utf8');
      if (obj.event === 'reserved') {
        for (const m of raw.matchAll(/"id"\s*:\s*"r(\d+)"/g)) n = Math.max(n, Number(m[1]));
        if (!Number.isSafeInteger(n + 1)) throw new Error('Invalid reservation sequence');
        obj.id = `r${++n}`;
      }
      // Never promote an uncommitted last segment, even when only
      // its newline was lost. Keep all the old bytes for inspection.
      const lead = raw && !raw.endsWith('\n') ? '!\n' : '';
      // A member's ledger must parse in full. An unfinished suffix
      // cannot be separated in place without invalidating the tree.
      // A-DRAFT
      if (lead && mirror) throw new Error('Incomplete tree reservation. Preserve the files and reconcile the member with its tree before continuing.');
      line = { schema: RESERVATIONS_SCHEMA, ...obj, at: new Date(now()).toISOString() };
      writeAndSync(fd, `${lead}${JSON.stringify(line)}\n`);
      syncDirectory(runDir);
    } finally { closeSync(fd); }
    if (mirror) mirror(line);
    return obj.id;
  };
  return {
    reserve({ label, seat, usd, capName, standsFor }) {
      // DUALCAP: `capName` is OMITTED by a caller whose call counts in no cap (never null). One that is not a provider that bills throws BEFORE an id is taken or a line written, so the call is not
      // sent (invoke() reports "the spend reservation could not be written"): a reservation no cap could be given is never on disk.
      if (capName !== undefined && !isCapName(capName)) throw new Error(`spend reservation: capName ${JSON.stringify(capName)} is not a provider that bills (${BILLING_CAP_IDS.join(', ')})`);
      // Other calls in flight can still record their results.
      // A-DRAFT
      if (settlementFailed) throw new Error('An earlier settlement could not be saved. Check the run before spending again.');
      return write({ event: 'reserved', id: null, label: clip(label), seat: clip(seat), usd, ...(capName !== undefined ? { capName } : {}),
        // Current writers always carry this id. An older receipt with just
        // the same label cannot account for this payment. A later digest,
        // handoff or contract call can also follow a finished report.
        ...(usageById ? { usageById: true, ...(afterReport && { afterReport: true }) } : {}),
        // 0.8.4 unit 6 (additive): a worst-case line written to STAND FOR a call whose record could not be written (src/cli.js recordCallOrCharge) names the reservation it stands for, so the one reader (src/counted-spend.js) does not count that call twice.
        ...(typeof standsFor === 'string' && standsFor ? { standsFor: clip(standsFor, 40) } : {}) });
    },
    settledCount: (label, outcome) => settledCountOf(runDir, label, outcome),
    resumesUsed: () => resumesUsedIn(runDir),   // 0.8.4: how many of this run folder's automatic resumes are used (the charge files that name one)
    settle(id, { outcome, usd = null, reachedProvider = false, basis }) {
      // 0.8.4 unit 0b: `reachedProvider: true` marks a settlement of an attempt whose request DID reach the provider (an HTTP 5xx answered) though no usage figure came back: the amount is THC's count (a typical cost for the call, his pick of 04 Nov 2026) and the bill is unknown; a $0 here is a seat that does not bill, not "nothing was sent".
      // Derived from the response's status, never from provider text. Absent on every other line, so those stay byte for byte as before.
      try { write({ event: 'settled', id, outcome, usd, ...(reachedProvider === true ? { reachedProvider: true } : {}), ...basisField({ basis }) }); } catch { settlementFailed = true; }
    },
  };
}
