// 0.8.4 unit 6 (D11; plan A T6.2 and T6.6; Mini-C&C R393/R394): the ONE reader of a run folder's COUNTED records, with the basis of each (src/counted-bases.js). The spend report, `--spend`, run_status, the floor a new typed
// limit must exceed and the report's `totals.counted` read it, so one paid call is counted once whatever else is on disk. Like src/provider-reported.js it is DERIVED from the files at the moment it is asked, never recorded.
//
// What it reads (each file once; report.json is never read):
//   top-level `<label>.usage.json` ......... a stage's record (also `handoff-from-run.usage.json`, `<stage>.late.usage.json`)
//   superseded/`<label>.<n>.usage.json` .... a stage set aside (stale or orphaned)
//   superseded/`<label>.call-<n>.usage.json` ... the one paid call of handoff --from-run, contract draft or digest
//   superseded/`<label>.charge-<n>.usage.json` ... a failed attempt's charge (kind `billed`), or a discarded thinking attempt's waste (kind `waste`)
//   spend-reservations.jsonl ............... for the two records that have NO file: an unsettled reservation (the call was in flight when the process ended: its worst case, basis `reserved_unsettled`) and a settled call whose
//                                            usage file was never written and whose reserved line is in the folder (settle runs before the file is written; a kill in between loses the payment from every disk sum): its SETTLED figure, never a waste part.
// The dedupe key is the reservation id and it is used for two things only. (1) A SETTLED line is not counted as a call with no file when a usage or charge file carries its id. (2) A call with an UNSETTLED reservation and a file that carries
// its id counts ONCE, at the WORST CASE (the larger of the reservation and the file), as `reserved_unsettled`: an unsettled reservation is never reconciled (CLAUDE.md "The one recorded figure"; C&C's ruling, Mini-C&C R398).
// Files are never merged against files by id: a discarded thinking attempt's `waste` charge and the call's `billed` charge SHARE one id and are different amounts, so a `waste` file does not mark an id as carried. A line that a fallback
// reservation names in `standsFor` (src/cli.js recordCallOrCharge, written when a call's record could not be written) is carried too: the fallback counts the call, once, at its worst case.
//
// The counted amount of every record is THC's OWN figure (`usd`). OpenRouter's reported figure is recorded beside it and counted nowhere (his 03 and 04 Nov 2026 pick; plan A F3 (c) is superseded): `countedAmountOf` is the one place
// that rule lives.
import { stageUsageFiles } from './stage-view.js';
import { movingUsage } from './stage-archive.js';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { usdFigure } from './usd-figure.js';
import { RESERVATIONS_FILE, reservationHistory, reservationLinesOf, unsettledFrom } from './spend-reservations.js';
import { ESTIMATED_BASES, isBasis } from './counted-bases.js';

const SUPERSEDED = 'superseded';
const STANDALONE = new Set(['digest', 'handoff-from-run', 'contract-draft']);
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const readRecord = path => { try { const o = JSON.parse(readFileSync(path, 'utf8')); return isRecord(o) ? o : null; } catch { return null; } };

/** The amount a record counts for: THC's own `usd` (a figure that does not read is `null`, unknown). The provider-reported figure is never the counted amount (units 1-2). The ONE place this rule lives. */
export function countedAmountOf(rec) {
  // Old unpriced files may omit the amount. A link to a reservation
  // is different. Treat an absent figure as missing evidence.
  if (!isRecord(rec) || (rec.usd === undefined && rec.reservationId)) return null;
  return usdFigure(rec.usd);
}

function fileRecords(runDir, lines, seats, unknown) {
  const managed = new Map();
  for (const row of lines) if (row.candidate === true && /^a-[a-f0-9]{32}$/.test(row.id)) managed.set(row.id, row.usd);
  const out = [];
  const add = (source, file, path, rec = readRecord(path)) => {
    const usd = countedAmountOf(rec);
    if (rec?.kind !== 'waste' && managed.has(rec?.reservationId)) {
      // A stale mirror cannot replace a receipt or clear a reservation.
      // Keep any excess as an unresolved figure until reconciled.
      const amount = managed.get(rec.reservationId);
      if (usd === null || usd > amount) out.push({ source, file, label: file,
        usd: usd === null ? 0 : usd - amount, unknown: true, basis: null, capName: rec.capName });
      return;
    }
    if (!rec?.reservationId && usd > 0 && typeof rec?.provider === 'string' && typeof rec?.model === 'string') {
      // The writer limits the reserved seat to 200 characters. Keep this
      // comparison local to the reader, outside the reported money rows.
      seats.set(file, (rec.provider + '/' + rec.model).slice(0, 200));
    }
    out.push({
      source, file, label: file.replace(/\.usage\.json$/, ''), usd: usd ?? 0, unknown: usd === null,
      basis: isBasis(rec?.basis) ? rec.basis : null,
      reservationId: typeof rec?.reservationId === 'string' && rec.reservationId ? rec.reservationId : null,
      ...(typeof rec?.capName === 'string' && rec.capName ? { capName: rec.capName } : {}),
      ...(rec?.kind === 'waste' ? { kind: 'waste' } : {}),
    });
  };
  for (const [file, rec] of stageUsageFiles(runDir, { optional: true, unknown })) add('stage', file, null, rec);
  const sup = join(runDir, SUPERSEDED);
  try {
    for (const f of readdirSync(sup)) {
      if (!f.endsWith('.usage.json') || movingUsage(runDir, f)) continue;
      add(/\.charge-\d+\.usage\.json$/.test(f) ? 'charge' : /\.call-\d+\.usage\.json$/.test(f) ? 'call' : 'superseded', `${SUPERSEDED}/${f}`, join(sup, f));
    }
  } catch (error) {
    if (error.code !== 'ENOENT') unknown?.add(SUPERSEDED);
  }
  return out;
}

/** The stage label a record file stands for: 'superseded/x.charge-2.usage.json' -> 'x', 'x.usage.json' -> 'x'. */
export const baseLabelOf = file => file.replace(/^superseded\//, '').replace(/\.usage\.json$/, '').replace(/\.(charge|call)-\d+$/, '').replace(/\.\d+$/, '');

// Waste and a billed retry can share an id. Only the billed receipt
// contributes to the amount already carried for that settlement.
function paidReceipts(files) {
  const receipts = new Map();
  for (const row of files) {
    if (!row.reservationId || row.kind === 'waste') continue;
    const entry = receipts.get(row.reservationId) ?? { usd: 0, files: [] };
    entry.usd += row.usd;
    entry.files.push(row);
    receipts.set(row.reservationId, entry);
  }
  return receipts;
}

/**
 * The reservation-file records and the files they touch. { records, unsettledCarried }:
 *   records ........ [{ source: 'unsettled'|'settled', label, usd, basis, reservationId, capName? }] - what the reservation file holds that the usage files do not
 *   unsettledCarried  the ids of unsettled reservations a usage or charge file also carries
 * An unsettled reservation is never reconciled (CLAUDE.md "The one recorded figure"; C&C's ruling, Mini-C&C R398): a call that has BOTH an unsettled reservation and a file carrying its id counts ONCE, at the WORST CASE (the larger of the
 * reservation and the file), in every reader, and the whole of it is an estimate (`reserved_unsettled`). The file's own amount is in the files' sum; the record here is the rest of the worst case, so the folder holds max(worst, file).
 */
function analyse(runDir, files, lines = reservationLinesOf(runDir), seats = new Map()) {
  const unsettledCarried = new Set();
  const uncertain = new Set();
  const disputed = new Set();
  files = files ?? fileRecords(runDir, lines, seats);
  const history = reservationHistory(lines);
  const receipts = paidReceipts(files);
  const fallbackCredits = new Map();
  let damaged = history.damaged;
  // Before reservation ids, an unnumbered receipt could cover one
  // settlement of that label. Never reuse it, or let a different amount,
  // pricing basis, account or discarded attempt discount another call.
  const legacyKey = (label, amount, basis, cap, seat) => JSON.stringify([label, amount, basis, cap, seat]);
  const legacyReceipts = new Map();
  for (const f of files) {
    if (f.reservationId || f.kind === 'waste' || !(f.usd > 0)) continue;
    const label = baseLabelOf(f.file);
    const key = legacyKey(label, f.usd, f.basis, f.capName, STANDALONE.has(label) ? seats.get(f.file) : null);
    if (!legacyReceipts.has(key)) legacyReceipts.set(key, []);
    legacyReceipts.get(key).push(f.file);
  }
  const records = [];
  for (const { open: r, close: s, revised } of history.calls) {
    const { id } = r;
    const due = s ? s.usd : r.usd;
    const account = typeof r.capName === 'string' && r.capName ? { capName: r.capName } : {};
    const receipt = receipts.get(id);
    let represented = receipt?.usd ?? 0;
    if (history.repeated.has(id)) {
      // A receipt can absorb at most its own amount across the entire
      // group. Ambiguity is reported once, against the journal itself.
      if (receipt) {
        represented = Math.min(due, receipt.usd);
        receipt.usd -= represented;
      }
    } else if (receipt) {
      for (const file of receipt.files) {
        if (account.capName && account.capName !== file.capName) {
          if (file.capName) disputed.add(file.file);
          // Count in the account recorded before dispatch. Preserve
          // the on-disk account separately for an exact cache replay.
          file.receiptCap = file.capName ?? null;
          file.capName = account.capName;
        }
        if (!s) unsettledCarried.add(id);
        if ((s && !revised && due !== represented) || receipt.files.length > 1) disputed.add(file.file);
      }
    }
    if (!s) {
      const rest = due - represented;
      if (rest > 0) records.push({ source: 'unsettled', label: r.label ?? '', usd: rest, basis: 'reserved_unsettled', reservationId: id, ...account });
      continue;
    }
    const substitute = history.substitutes.get(id);
    if (substitute) {
      // Only a missing receipt is covered by the fallback. A conflicting
      // receipt leaves both amounts in the account until resolved.
      if (receipt || receipts.has(substitute.id)) damaged = true;
      else {
        if (substitute.usd < due) damaged = true;
        represented = substitute.usd;
        fallbackCredits.set(id, substitute.usd);
      }
    }
    const balance = due - represented;
    if (!(balance > 0)) continue;
    const legacy = !r.candidate && r.usageById !== true;
    if (!receipt && legacy && legacyReceipts.size && typeof r.label === 'string' && (r.capName == null || typeof r.capName === 'string')) {
      const standalone = STANDALONE.has(r.label);
      const seat = standalone && typeof r.seat === 'string' ? r.seat : null;
      const key = who => legacyKey(r.label, s.usd, isBasis(s.basis) ? s.basis : null, r.capName, who);
      const file = legacyReceipts.get(key(seat))?.pop() ?? legacyReceipts.get(key(null))?.pop();
      if (file) {
        // With no id a receipt for a repeatable extra call may instead
        // predate this payment. Keep the old minimum but never spend on it.
        if (standalone) uncertain.add(file);
        continue;
      }
    }
    // Older reports could include a standalone call only via its file.
    // These are the three runSingleStage labels, never in-chain stages.
    const extra = legacy ? STANDALONE.has(r.label) : r.usageById === true && r.afterReport === true;
    records.push({ source: 'settled', ...(extra && { afterReport: true }), label: r?.label ?? '', usd: balance, basis: isBasis(s.basis) ? s.basis : (s.outcome === 'recorded' ? 'token_priced' : 'worst_case'), reservationId: id, ...(typeof r?.capName === 'string' && r.capName ? { capName: r.capName } : {}) });
  }
  return { records, unsettledCarried, uncertain, disputed, history, damaged, fallbackCredits };
}
/** The reservation-file records (see analyse). */
export const reservationRecordsOf = (runDir, files = null) => analyse(runDir, files).records;

/** Id-less standalone receipts that could cover one payment or two. */
export function uncertainReceiptsOf(runDir) {
  const lines = reservationLinesOf(runDir);
  if (!lines.some(r => r.event === 'reserved' && r.usageById !== true && STANDALONE.has(r.label))) return [];
  return [...analyse(runDir, null, lines).uncertain];
}

// Count the files, holds, and matching receipts from a single set of
// reads. A later successful read cannot fill a gap in an earlier sum.
export function observePayments(runDir, journal) {
  const unknown = new Set();
  const lines = reservationLinesOf(runDir, unknown, journal);
  const seats = new Map();
  const files = fileRecords(runDir, lines, seats, unknown);
  const { records, unsettledCarried, uncertain, disputed, history, damaged, fallbackCredits } = analyse(runDir, files, lines, seats);
  if (damaged) unknown.add(RESERVATIONS_FILE);
  for (const f of files) {
    if (uncertain.has(f.file) || disputed.has(f.file)) f.unknown = true;
    if (f.unknown) unknown.add(f.file);
    if (f.reservationId && f.kind !== 'waste' && unsettledCarried.has(f.reservationId)) f.basis = 'reserved_unsettled';
  }
  // Match by the writer's id, including the part of an unsettled
  // reservation not carried by a file. Count each payment once.
  const later = new Set(lines.filter(r => r.event === 'reserved' && r.usageById === true && r.afterReport === true).map(r => r.id));
  for (const r of lines) if (r.event === 'reserved' && later.has(r.standsFor)) later.add(r.id);
  const all = [...files, ...records];
  const afterReportUsd = all.reduce((n, r) => n + (later.has(r.reservationId) ? r.usd : 0), 0);
  return { records: all, files, reservations: records, fallbackCredits, afterReportUsd, hasRecords: files.length > 0 || lines.length > 0,
    pending: unsettledFrom(lines, history), uncertain: uncertain.size > 0, unknownFiles: [...unknown] };
}

/** Every counted record of the folder, files first. */
export function countedRecordsOf(runDir) {
  return observePayments(runDir).records;
}

/**
 * What the files alone do not count. A completed report without a counted
 * total already includes its own stages. Include the separate payments
 * that never reached a receipt when the caller requests later charges.
 */
export function countedExtrasOf(runDir, options) {
  return extrasFrom(reservationRecordsOf(runDir), options);
}

export function extrasFrom(records, { capName, settledOnly = true, includeLater = false } = {}) {
  let unsettledUsd = 0, settledOnlyUsd = 0;
  for (const r of records) {
    if (capName !== undefined && r.capName !== capName) continue;
    if (r.source === 'settled' && !settledOnly && !(includeLater && r.afterReport)) continue;
    if (r.source === 'unsettled') unsettledUsd += r.usd; else settledOnlyUsd += r.usd;
  }
  return { usd: unsettledUsd + settledOnlyUsd, unsettledUsd, settledOnlyUsd };
}

/**
 * The reservation ids a folder settles without ever reserving (0.8.4 unit 6, D11; C&C via Mini-C&C R424): [id, ...]. A call is reserved, with an fsync, before it is sent, and is not sent when that write fails, so a settled line with no reserved line is
 * damage to the file. It is counted in NO figure; `council --spend` names it (src/cli.js) so it is not silent.
 */
export function orphanSettledIdsOf(runDir) {
  const lines = reservationLinesOf(runDir);
  const reserved = new Set(lines.filter(l => l.event === 'reserved').map(l => l.id));
  return [...new Set(lines.filter(l => l.event === 'settled' && !reserved.has(l.id)).map(l => l.id))];
}

/** The settled calls with no usage file, for a resume's seed (src/cli.js): [{ label, usd, capName? }]. */
export function settledWithoutFileOf(runDir) {
  return reservationRecordsOf(runDir).filter(r => r.source === 'settled').map(({ label, usd, capName }) => ({ label, usd, ...(capName ? { capName } : {}) }));
}

/**
 * The count-once summary of one run folder: { usd, estimatedUsd, bases?, unlabelledUsd?, unknownFigures? } - `usd` is every record counted once, `estimatedUsd` the part whose basis is an estimate (typical_error, expected_retry,
 * reserved_unsettled, worst_case), `bases` the non-zero amount per basis, `unlabelledUsd` what records from before 0.8.4 (no basis) hold. null when the folder holds no paid record.
 */
export function countedSummaryOf(runDir) {
  const { records, unknownFiles } = observePayments(runDir);
  const summary = summariseCounted(records);
  if (summary && unknownFiles.length) summary.unknownFigures = unknownFiles.length;
  return summary;
}

/** The summary of records already read (countedRecordsOf): the one fold, so a caller that also lists the records (the board's money section, src/board-money.js) gets a total that is the sum of its own lines. */
export function summariseCounted(records) {
  let usd = 0, estimatedUsd = 0, unlabelledUsd = 0, unknown = 0, any = false;
  const bases = {};
  for (const r of records) {
    if (r.unknown) unknown += 1;
    if (!(r.usd > 0)) continue;
    any = true; usd += r.usd;
    if (r.basis === null) unlabelledUsd += r.usd;
    else { bases[r.basis] = (bases[r.basis] ?? 0) + r.usd; if (ESTIMATED_BASES.includes(r.basis)) estimatedUsd += r.usd; }
  }
  if (!any) return null;
  return { usd, estimatedUsd, bases, ...(unlabelledUsd > 0 ? { unlabelledUsd } : {}), ...(unknown > 0 ? { unknownFigures: unknown } : {}) };
}

/** Puts the summary into a report's totals as `totals.counted` when the folder holds a paid record; a no-op otherwise. The main run and a side run call it next to foldProviderReportedInto. `totals.usd` keeps its documented meaning. */
export function foldCountedInto(result, dir) {
  const c = countedSummaryOf(dir);
  if (c) result.totals = { ...result.totals, counted: c };
  return result;
}

/** `" (of which $x estimated)"` for a counted figure, or '' when no part of it is an estimate. `format` turns dollars into text (src/cost.js formatUsd). */
export const estimatedPartWords = (estimatedUsd, format) => (Number.isFinite(estimatedUsd) && estimatedUsd > 0 ? ` (of which ${format(estimatedUsd)} estimated)` : '');
