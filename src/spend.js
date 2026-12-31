// Cross-run spend accounting.
//
// "What have I spent today, across every run" is not answerable from
// run_status, which reports one run, or from the per-run cap, which governs
// one run. This answers it.
//
// It is DERIVED, not recorded. There is no ledger file and nothing to append
// to: every figure here is read back out of runs/<id>/ on disk, the same
// disk-is-the-source-of-truth convention the rest of the project uses. That
// choice buys four things a separate ledger cannot:
//
//   - It cannot drift. A ledger is a second copy of the truth, and a second
//     copy that is written on a path that can fail is a copy that will
//     eventually disagree with the run folders.
//   - It has no failure mode to degrade from. Nothing is written, so a run
//     can never fail, stall or warn because bookkeeping failed.
//   - It is retroactive. Runs that completed before this file existed are
//     already accounted for.
//   - It respects deletion. Delete a run folder because the work was
//     sensitive and its cost goes with it. An append-only ledger outside the
//     project would keep a record of work the user deliberately destroyed.
//
// Privacy: chain name, cost and state only. Never the task path or any run
// content - what a run was about is not spend data.

import { providerReportedOf } from './provider-reported.js';
import { readRoute } from './route-store.js';
import { stageUsageFiles } from './stage-view.js';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { supersededStagesOf } from './superseded.js';
import { observePayments, extrasFrom, countedRecordsOf, summariseCounted, reservationRecordsOf } from './counted-spend.js';
import { usdFigure } from './usd-figure.js';
import { unreplayedFrom } from './unreplayed.js';
import { deriveRunStatus, stoppedShortFile, waitingStages } from './run-status.js';
import { readStoppedMarker, waitsForPerson, ROUND_STOPPED_STATE } from './stop-files.js';
import { ordinaryHistory, runFolderKind } from './run-files.js';
import { readTreeRecord, stateOf as treeStateOf } from './tree-record.js';

const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

// Run ids are ISO timestamps with : and . replaced, e.g.
// 2026-09-11T10-06-06-899Z. Anything else in runs/ is not ours; skip it.
// Pre-release audit, metrics #3 (Review/PreRelease_Audit_metrics_2026-09-23.md): the whole id is
// matched now. `new Date()` alone accepted "2026-09-23", "old-2026-09-23" and "2026", so a renamed or
// copied run folder was counted twice by --spend, --stats and --metrics.
const RUN_ID = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/;
export function runIdToDate(runId) {
  const m = RUN_ID.exec(String(runId));
  if (!m) return null;
  const d = new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

// Bug-audit fix, 2026-09-23 (Review/BugAudit_MoneyPath_2026-09-23.md #3): --rematch and --replay
// write sibling folders named `<run-id>.rematch-<seed>` and `<run-id>.replay-<YYYY-MM-DD>`. Those
// failed runIdToDate, so --spend never counted what they paid. runIdToDate itself stays strict -
// metrics, verdict-stats and cost-forecast read it and must not start treating a rematch as a
// separate run - so spend has its own reader. The timestamp in the name is the ORIGINAL run's, not
// when the rematch/replay ran and paid, so the date comes from the folder's own files instead.
const SIDE_RUN = /^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z)\.(rematch-\d+|replay-\d{4}-\d{2}-\d{2})$/;
/** A name the spend readers treat as a run folder's: a run id or a --rematch / --replay side folder. Asked before anything is read (the kind check comes first, then the date). */
const looksLikeRunName = id => runIdToDate(id) !== null || SIDE_RUN.test(id);
export function spendDateOf(runsDir, id) {
  const strict = runIdToDate(id);
  if (strict) return strict;
  if (!SIDE_RUN.test(id)) return null;
  const dir = join(runsDir, id);
  for (const f of ['report.json', 'STOPPED-budget.json', 'run.json']) {
    try { return statSync(join(dir, f)).mtime; } catch { /* try the next */ }
  }
  try { return statSync(dir).mtime; } catch { return null; }
}

// A finished run's cost is in report.json. A run that is still going, or that
// the cap stopped, has no report - but every stage it paid for left a
// <label>.usage.json behind, so the spend is still on disk.
// `council handoff --from-run` pays for a call after the run is over. Since 0.8.1 (FX-1) each call is its own file in
// superseded/; a 0.8.0 run folder may still hold the single handoff-from-run.usage.json, read here for old folders only.
// 0.8.3 M6 (Builder D; Batch 1 audit item 10 and Batch 3 entry 14): ONE rule for a dollar figure read out of a run folder (the rule is src/cost.js readUsd's: a finite number of zero or more). An ABSENT
// figure is $0 on purpose (an external stage records 0 itself; a file from before costs were recorded). A figure that is PRESENT and not a number of that kind is UNKNOWN: null (what JSON.stringify writes for a NaN),
// a string (it used to be concatenated: "0.5" + 1 = "0.51"), a negative number (it used to lower the total), NaN, Infinity, an object. Unknown is never read as 0 and never added. The returned `usd` stays a finite
// number - the sum of the figures that DO read, a floor (the tree's unreadable-member acceptance route already treats it so, and nothing here may become null or Infinity in a record or an answer) - and the count
// of unknown figures travels beside it as `unknownFigures` (0 when every figure read), so the places that decide or show money can say "at least". No real writer writes a null (Review/Build_0.8.3/d-scratch/null-usd-writers.md).
export { usdFigure };   // the rule lives in src/usd-figure.js (shared with superseded.js)
const isRecord = v => v !== null && typeof v === 'object' && !Array.isArray(v);
/**
 * The sum of a folder's top-level `<label>.usage.json` figures: { usd (the readable part), stages (files), unknownFigures, unknownFiles }. A file that does not parse is an unknown figure too (its cost
 * cannot be read). `unknownFiles` names them (file names inside the run folder, never content) so a person can find and repair them: the monthly policy check lists them.
 */
export function usageSpendOf(dir) {
  let usd = 0;
  let stages = 0;
  const unknownFiles = [];
  for (const [f, u] of stageUsageFiles(dir)) {
    const n = isRecord(u) ? usdFigure(u.usd) : null;
    if (n === null) unknownFiles.push(f); else usd += n;
    stages += 1;
  }
  return { usd, stages, unknownFigures: unknownFiles.length, unknownFiles };
}

// 0.8.2 item 8b (src/spend-reservations.js): a call that was in flight when its process ended stays charged at its worst case, here and in a resume's cap. The one recorded figure in this derivation.
// A controlled ledger is monetary evidence, not an ordinary run report.
// Even when its details are unavailable we cannot call the amount known.
function protectedCost(dir) {
  let summary, unknownFigures;
  try {
    const { records, unknownFiles } = observePayments(dir);
    summary = summariseCounted(records);
    unknownFigures = unknownFiles.length;
    if (!unknownFiles.includes('.thc-route') && readRoute(dir)?.breach?.reason === 'Conflicting settlement') unknownFigures++;
  } catch { unknownFigures = 1; }
  const usd = summary?.usd ?? 0;
  return { usd, countedUsd: usd, estimatedUsd: summary?.estimatedUsd ?? 0,
    complete: false, chain: null, unknownFigures, unknownFiles: unknownFigures ? ['.thc-route'] : [] };
}

// Optional files can be absent, including before the first payment.
// A present record that could not be read cannot establish a zero.
function amountFile(dir, name, unknownFiles) {
  let text;
  try { text = readFileSync(join(dir, name), 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') unknownFiles.push(name);
    return {};
  }
  try {
    const value = JSON.parse(text);
    if (isRecord(value)) return { value };
  } catch { /* retained below as a malformed record */ }
  unknownFiles.push(name);
  return { broken: true };
}

// A budget stop quotes the work counted when that sitting ended.
// It overlaps the other evidence. If it is larger, keep the higher
// figure and refuse to release it until the source records are back.
function unfinishedCost(dir, facts, recorded, active) {
  const { unknownFiles, records } = facts;
  const name = 'STOPPED-budget.json';
  const { value: stopped } = amountFile(dir, name, unknownFiles);
  const meta = readJson(join(dir, 'run.json'));
  let usd = recorded, assumed = 0;
  let supported = facts.hasRecords;
  if (stopped) {
    const total = usdFigure(stopped.spentUsd);
    const own = usdFigure(stopped.capSpentUsd);
    const held = usdFigure(stopped.capAssumedUsd);
    const estimate = stopped.assumedAtWorstCase;
    const named = typeof stopped.capName === 'string' && stopped.capName.length > 0;
    const capPaid = named ? recordedForCap(records, stopped.capName) : 0;
    let broken = !Number.isFinite(stopped.spentUsd) || total === null || own === null || held === null;
    if (estimate !== undefined) {
      if (!Number.isFinite(estimate?.usd) || estimate.usd < 0) broken = true;
      else assumed = estimate.usd;
    }
    if (named ? !Number.isFinite(stopped.capSpentUsd)
      : stopped.capName !== undefined || stopped.capSpentUsd !== undefined || stopped.capAssumedUsd !== undefined) broken = true;

    // A standalone spending summary from an old capped side command
    // has no resumable stage or run record to reconstruct.
    const standalone = !active && !meta && !facts.hasRecords && Object.keys(stopped).length === 1;
    usd = Math.max(usd, total ?? 0, own ?? 0);
    if (!standalone && (aboveSum(usd, recorded, records) || aboveSum(own, capPaid, records))) broken = true;
    if (broken) unknownFiles.push(name);
    else supported = true;
  }
  return { ...facts, supported, usd, stopped, assumed, stopConflict: unknownFiles.includes(name),
    chain: meta?.chain ?? null, complete: false, unknownFigures: unknownFiles.length };
}

// The stage order in a stop and the file order on disk can differ.
// Allow only the accumulation error for this many nonnegative terms.
// This test never reduces the amount or compares an invoice to a price.
function aboveSum(amount, sum, rows) {
  if (!(amount > sum)) return false;
  if (sum === 0 || rows.length < 2) return true;
  return amount - sum > Number.EPSILON * rows.length * amount;
}

// During a sitting, restore the actual files and reservations, without
// adding the same amounts a second time from a report or stop notice.
export function costOfRun(dir, { active = false, journal } = {}) {
  if (!ordinaryHistory(dir)) return protectedCost(dir);
  const prior = observePayments(dir, journal);
  const { records, files, reservations, unknownFiles } = prior;
  const stages = new Map();
  let superseded = 0;
  for (const row of files) {
    if (row.source === 'stage') stages.set(row.file, row);
    else superseded += row.usd;
  }
  const summary = summariseCounted(records);
  const facts = { ...prior, superseded, stages: stages.size, estimatedUsd: summary?.estimatedUsd ?? 0 };
  if (active) return unfinishedCost(dir, facts, summary?.usd ?? 0, true);

  const { value: report, broken: brokenReport } = amountFile(dir, 'report.json', unknownFiles);
  if (report?.totals?.usd !== undefined && report.totals.usd !== null) {
    const total = usdFigure(report.totals.usd);
    if (total !== null) {
      // A file or reservation whose writer already saw this report
      // cannot be included in the old figure. Remaining receipts can
      // have been moved or only the report may have been restored.
      const frozen = usdFigure(report.totals.counted?.usd);
      const included = usdFigure(report.totals.supersededUsd);
      const replay = usdFigure(report.totals.unreplayedUsd);
      if (frozen === null || included === null || replay === null) unknownFiles.push('report.json');
      const counted = frozen !== null && frozen > 0;
      const orphans = Array.isArray(report.stages)
        ? unreplayedFrom(report.stages, stages).reduce((n, o) => n + o.usd, 0) : 0;
      const later = included === null ? 0 : Math.max(0, superseded - included);
      const laterOrphans = replay === null ? 0 : Math.max(0, orphans - replay);
      const handoff = stages.get('handoff-from-run.usage.json')?.usd ?? 0;
      const extra = extrasFrom(reservations, { settledOnly: false, includeLater: true });
      const fromReport = counted ? frozen + prior.afterReportUsd
        : total + Math.max(prior.afterReportUsd, handoff + later + laterOrphans + extra.usd);
      const usd = Math.max(fromReport, summary?.usd ?? 0);
      // Without a stage list or a counted total an older report cannot
      // explain a larger, unlinked stage charge. Preserve the larger
      // figure and surface the conflict before more work can be paid.
      if (!counted && !Array.isArray(report.stages) && aboveSum(usd, fromReport, records) &&
          files.some(r => r.source === 'stage' && !r.reservationId && r.usd > 0) &&
          !unknownFiles.includes('report.json')) unknownFiles.push('report.json');
      return { ...facts, usd, chain: report.chain ?? null, reported: true, complete: true, onlyLater: !counted, unknownFigures: unknownFiles.length };
    }
    unknownFiles.push('report.json');
  }
  return { ...unfinishedCost(dir, facts, summary?.usd ?? 0, false), brokenReport, reported: !!report };
}

/** The tree credits only settlements that also entered this reading. */
export function settledNoFileCountedBy(dir) {
  const r = costOfRun(dir);
  return settlementCredits(r.reservations ?? reservationRecordsOf(dir), r.onlyLater);
}

export function settlementCredits(rows, onlyLater) {
  const out = new Map();
  for (const x of rows) {
    if (x.source === 'settled' && (!onlyLater || x.afterReport)) out.set(x.reservationId, (out.get(x.reservationId) ?? 0) + x.usd);
  }
  return out;
}
/** What one run folder has cost so far, in USD (report.json's total, else its usage files), handoff-from-run included. */
export const runSpentUsd = dir => costOfRun(dir).usd;
/** The same, with the count of figures that did not read and the files they are in: { usd (a floor when unknownFigures > 0), unknownFigures, unknownFiles }. */
export const runSpendOf = dir => { const r = costOfRun(dir); return { usd: r.usd, unknownFigures: r.unknownFigures, unknownFiles: r.unknownFiles }; };
/** Did every figure of this run folder read? false = `runSpentUsd` is a floor (see usdFigure): a caller that enforces a limit must not treat it as the whole spend. */
export const runSpendIsKnown = dir => runSpendOf(dir).unknownFigures === 0;

// v2 plan §8 (~/Projects/relay/runs/2026-09-11T12-19-34-184Z/deliverable.md), narrowed per
// decision in maintainers/DECISIONS.md: §8 proposed a new ledger file to get per-call cost granularity
// and a calendar-day "cost-today" view. Both are already derivable from what's on disk -
// report.json's `stages` array for a finished run, individual `<label>.usage.json` files for
// one still going - so this extends the existing derivation instead of adding a ledger.
//
// Per-call/per-stage cost breakdown for one run: [{ label, provider, model, usd }, ...].
function stagesOfRun(dir) {
  if (!ordinaryHistory(dir)) {
    const { usd, unknownFigures } = protectedCost(dir);
    return [{ usd, unknown: unknownFigures > 0 }];
  }
  const report = readJson(join(dir, 'report.json'));
  if (Array.isArray(report?.stages)) {
    const extra = readJson(join(dir, 'handoff-from-run.usage.json'));
    return [...report.stages.map(s => stageRow(s.label, s.provider, s.model, s.usd)),
      ...(extra ? [stageRow('handoff-from-run', extra.provider, extra.model, extra.usd)] : []), ...supersededStagesOf(dir)];
  }
  const stages = [];
  for (const [f, u] of stageUsageFiles(dir)) {
    if (!u) continue;
    stages.push(stageRow(f.replace(/\.usage\.json$/, ''), u.provider, u.model, u.usd));
  }
  return [...stages, ...supersededStagesOf(dir)];
}
// one stage's row: the figure is the readable part (0 when it does not read) and `unknown` says so
function stageRow(label, provider, model, rawUsd) {
  const n = usdFigure(rawUsd);
  return { label, provider: provider ?? null, model: model ?? null, usd: n ?? 0, ...(n === null ? { unknown: true } : {}) };
}

// Aggregate per-model spend across a list of run directories - the "per-call granularity"
// §8 wanted, without a ledger: sum every stage's cost by provider/model across every run
// given, in one pass over files already being read for their totals anyway.
function perModelBreakdown(dirs) {
  const byModel = new Map();
  for (const dir of dirs) {
    for (const s of stagesOfRun(dir)) {
      const key = `${s.provider ?? '?'}/${s.model ?? '?'}`;
      const row = byModel.get(key) ?? { usd: 0, unknownFigures: 0 };
      row.usd += s.usd;
      if (s.unknown) row.unknownFigures += 1;
      byModel.set(key, row);
    }
  }
  return [...byModel.entries()]
    .map(([model, r]) => ({ model, usd: r.usd, ...(r.unknownFigures ? { unknownFigures: r.unknownFigures } : {}) }))
    .sort((a, b) => b.usd - a.usd);
}

function stateOf(dir) {
  // Pre-release audit, metrics #4: a report.json that exists but does not parse is not a finished run
  // (costOfRun already treats it as absent); it used to read "complete" at $0.
  if (readJson(join(dir, 'report.json'))) return 'complete';
  if (existsSync(join(dir, 'report.json'))) return 'incomplete: report.json unreadable';
  if (existsSync(join(dir, 'STOPPED-error.md'))) return 'stopped: error';
  if (existsSync(join(dir, 'STOPPED-budget.json'))) return 'stopped: spend cap';
  // 0.8.1 M6: an advice call a person, its client or its wall clock stopped (exit 18); what it paid for is counted like any run's.
  const stop = readStoppedMarker(dir);
  if (stop && waitsForPerson(stop.stoppedBy)) return ROUND_STOPPED_STATE;   // a layered run stopped at an overseer limit (exit 23) or a run whose seat was price-refused (exit 24), waiting for the person's choice
  const short = stoppedShortFile(dir);
  if (short) return `stopped: ${({ 'STOPPED-preflight.md': 'task refused before any stage', 'STOPPED-secret.md': 'a key-shaped string in the prompt' })[short] ?? 'a draft did not complete'}`;
  if (waitingStages(dir).length) return 'paused';
  return 'incomplete';
}

// One row of either report. A folder an advice call made before its start names its chain only in advice.meta.json.
function runRow(id, when, dir) {
  if (!ordinaryHistory(dir)) {
    const { usd, chain, complete, unknownFigures, unknownFiles, estimatedUsd } = protectedCost(dir);
    return { id, when, usd, chain, state: 'paused', complete, unknownFigures, unknownFiles,
      ...(estimatedUsd ? { estimatedUsd } : {}) };
  }
  const { usd, chain, complete, unknownFigures, unknownFiles, estimatedUsd } = costOfRun(dir);
  const providerReported = providerReportedOf(dir);   // 0.8.4 unit 2: what the provider reported beside THC's usd (unverified, counted nowhere); absent when the folder holds no paid OpenRouter record
  return { id, when, chain: chain ?? readJson(join(dir, 'advice.meta.json'))?.chain ?? null, usd, state: stateOf(dir), complete, unknownFigures, unknownFiles, ...(providerReported ? { providerReported } : {}), ...(estimatedUsd > 0 ? { estimatedUsd } : {}) };
}

// 0.8.3 M6 S7 (d), PLAN 10.2: the per-tree subtotal of a spend report. ADDITIVE: the rows and `totalUsd` are untouched, and a subtotal is a part of that total, never added to it again. A tree's members are the
// rows of runs that the tree's OWN record lists (a node_registered with their run id): run.json is project-writable text, so its `tree.treeId` only says which record to ask, never what counts. The root folder must be
// a real folder (a symbolic link gives no subtotal). Each figure is the row's usd, i.e. runSpentUsd, the same number tree/report.json sums as memberSpend. `memberRuns` is the number of members INSIDE the report's
// window (a window can cut a tree). Output: a tree id (a run id) and amounts only. Never throws: a tree whose record cannot be read has no subtotal (its runs are still in the rows and the total).
const TREE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
/**
 * ROADMAP 57 (c3): did a person abandon this tree? READ-ONLY and for the CLI's `--spend` line only: the MCP `spend_report` `trees` entry stays as it was (Q11), so the flag is NOT part of treeSubtotals' output.
 * Never throws (a tree whose record cannot be read is not reported as abandoned); a link is not a folder.
 */
export function treeIsAbandoned(runsDir, treeId) {
  try {
    if (typeof treeId !== 'string' || !TREE_ID.test(treeId)) return false;
    const rootDir = join(runsDir, treeId);
    if (!lstatSync(rootDir).isDirectory()) return false;
    const record = readTreeRecord(rootDir);
    return record.exists && !record.corrupt.length && treeStateOf(record).abandoned !== null;
  } catch { return false; }
}
function treeSubtotals(runsDir, rows) {
  const claimed = new Map();
  for (const row of rows) {
    if (!ordinaryHistory(join(runsDir, row.id))) continue;
    const treeId = readJson(join(runsDir, row.id, 'run.json'))?.tree?.treeId;
    if (typeof treeId !== 'string' || !TREE_ID.test(treeId)) continue;
    if (!claimed.has(treeId)) claimed.set(treeId, []);
    claimed.get(treeId).push(row);
  }
  const out = [];
  for (const [treeId, claimants] of [...claimed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    try {
      const rootDir = join(runsDir, treeId);
      if (!lstatSync(rootDir).isDirectory()) continue;                       // lstat: a link is not a folder
      const record = readTreeRecord(rootDir);
      if (!record.exists) continue;
      const listed = new Set(record.events.filter(e => e.event === 'node_registered' && typeof e.runId === 'string').map(e => e.runId));
      const members = claimants.filter(r => listed.has(r.id));
      if (members.length) { const unknown = members.reduce((s, r) => s + r.unknownFigures, 0); out.push({ treeId, memberRuns: members.length, usd: members.reduce((s, r) => s + r.usd, 0), ...(unknown ? { unknownFigures: unknown } : {}) }); }
    } catch { /* an unreadable tree has no subtotal; its runs stay in the rows and the total (this report never throws) */ }
  }
  return out;
}

/**
 * Spend across every run in `runsDir` within the last `days`.
 *
 * Never throws. A missing or unreadable runs/ is not an error - it means no
 * runs, which is a true and useful answer.
 */
export function spendReport(runsDir, { days = 1, now = Date.now() } = {}) {
  const cutoff = now - days * 24 * 3600 * 1000;
  const runs = [];
  let unreadable = 0;
  let symbolicLinksNotCounted = 0;

  let ids = [];
  try {
    ids = existsSync(runsDir) ? readdirSync(runsDir) : [];
  } catch {
    return { runsDir, days, since: new Date(cutoff), runs: [], trees: [], totalUsd: 0, count: 0,
             unreadable: 0, symbolicLinksNotCounted: 0, unknownFigures: 0, note: 'runs directory could not be read' };
  }

  for (const id of ids) {
    if (!looksLikeRunName(id)) continue;
    // a symbolic link in runs/ is never a run (the harness never makes one): asked FIRST (before the date and the window, so a dangling link and a link outside the window are counted too), counted apart, never read as a second run (src/run-files.js runFolderKind, the one predicate every reader of runs/ asks)
    const kind = runFolderKind(join(runsDir, id));
    if (kind === 'link') { symbolicLinksNotCounted += 1; continue; }
    const when = spendDateOf(runsDir, id);
    if (!when || when.getTime() < cutoff) continue;
    const dir = join(runsDir, id);
    if (kind === 'missing') { unreadable += 1; continue; }
    if (kind !== 'folder') continue;
    try {
      runs.push(runRow(id, when, dir));
    } catch {
      unreadable += 1;   // a run folder we cannot read is reported, not fatal
    }
  }

  runs.sort((a, b) => b.when - a.when);
  return {
    runsDir, days,
    since: new Date(cutoff),
    runs,
    trees: treeSubtotals(runsDir, runs),
    totalUsd: runs.reduce((s, r) => s + r.usd, 0),
    ...(runs.some(r => r.estimatedUsd > 0) ? { totalEstimatedUsd: runs.reduce((s, r) => s + (r.estimatedUsd || 0), 0) } : {}),   // 0.8.4 unit 6 (D11): absent when no part is an estimate
    unknownFigures: runs.reduce((s, r) => s + r.unknownFigures, 0),   // 0 when every figure read; otherwise totalUsd is a floor (usdFigure)
    count: runs.length,
    unreadable,
    symbolicLinksNotCounted,
  };
}

/**
 * What has been spent today, by the local calendar day (midnight to midnight), not a
 * rolling 24h window like spendReport's default - the distinction §8 asked for by name.
 * Adds a per-model breakdown across every run counted, which is the per-call granularity
 * §8 wanted a ledger for; both are derived from the same on-disk files spendReport already
 * reads, so no new file is written anywhere.
 *
 * Never throws, same degradation contract as spendReport.
 */
export function costToday(runsDir, { date = new Date(), now = Date.now() } = {}) {
  const day = new Date(date);
  const startOfDay = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  // The next local midnight, not start + 24h: DST change days are 23 or 25 hours long, and
  // the fixed length dropped a late-evening run (autumn) or counted one twice (spring).
  const endOfDay = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  const runs = [];
  const countedDirs = [];
  let unreadable = 0;
  let symbolicLinksNotCounted = 0;

  let ids = [];
  try {
    ids = existsSync(runsDir) ? readdirSync(runsDir) : [];
  } catch {
    return { runsDir, date: new Date(startOfDay), runs: [], totalUsd: 0, count: 0,
             unreadable: 0, symbolicLinksNotCounted: 0, unknownFigures: 0, perModel: [], note: 'runs directory could not be read' };
  }

  for (const id of ids) {
    if (!looksLikeRunName(id)) continue;
    // a symbolic link in runs/ is never a run (the harness never makes one): asked FIRST (before the date and the window, so a dangling link and a link outside the window are counted too), counted apart, never read as a second run (src/run-files.js runFolderKind, the one predicate every reader of runs/ asks)
    const kind = runFolderKind(join(runsDir, id));
    if (kind === 'link') { symbolicLinksNotCounted += 1; continue; }
    const when = spendDateOf(runsDir, id);
    if (!when || when.getTime() < startOfDay || when.getTime() >= endOfDay) continue;
    const dir = join(runsDir, id);
    if (kind === 'missing') { unreadable += 1; continue; }
    if (kind !== 'folder') continue;
    try {
      runs.push(runRow(id, when, dir));
      countedDirs.push(dir);
    } catch {
      unreadable += 1;
    }
  }

  runs.sort((a, b) => b.when - a.when);
  return {
    runsDir,
    date: new Date(startOfDay),
    runs,
    totalUsd: runs.reduce((s, r) => s + r.usd, 0),
    unknownFigures: runs.reduce((s, r) => s + r.unknownFigures, 0),
    count: runs.length,
    perModel: perModelBreakdown(countedDirs),
    unreadable,
    symbolicLinksNotCounted,
  };
}

// DUALCAP (0.8.4 units 4c1, 4c2): what a run folder recorded through ONE per-provider cap: its stage usage files, its superseded and charge files, and its unsettled
// reservations (at their worst case), each by the capName it carries. A record without one counts in no cap (the run total holds it). Derived from the folder, never
// recorded; an unreadable usage file counts nowhere here, as the run total's reader treats it.
export function capSpentOf(dir, capName) {
  return recordedForCap(countedRecordsOf(dir), capName);
}

export function recordedForCap(records, capName) {
  return records.reduce((n, r) => n + (r.capName === capName ? r.usd : 0), 0);
}
