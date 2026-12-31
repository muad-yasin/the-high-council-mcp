// Cross-run verdict/quality accounting: how the debate mechanism itself is
// behaving, per chain and per lab. Same convention as spend.js - DERIVED
// from runs/*/report.json and the per-stage *.usage.json files on disk,
// no ledger, nothing transmitted, nothing that survives a deleted run
// folder. Never changes a chain or the debate mechanism; it only reads.
//
// Privacy: chain/lab names, counts, cost and timing only. Never task
// content, proposal text or prompt bodies.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { ordinaryHistory, runFolderKind } from './run-files.js';
import { join } from 'node:path';
import { runIdToDate } from './spend.js';
import { shapeRounds } from './shape-rounds.js';
import { isQuestionStage } from './stage-contract.js';
import { realDebate } from './canary.js';

const readJson = p => { try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; } };

// Wall time covers the whole run, including pauses. Summing call durations
// counts concurrent work twice. Older runs without both stamps are unknown.
function reportTime(stamp) {
  if (typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(stamp)) return null;
  const ms = Date.parse(stamp);
  // Date.parse can roll an invalid day or hour into the following month or day.
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === stamp.slice(0, 19) ? ms : null;
}

function emptyChainAgg() {
  return {
    runs: 0,
    signedOff: 0,
    roundsToSignoff: [],   // per run that signed off
    objections: 0,
    withdrawals: 0,
    accepted: 0,
    dropouts: 0,
    unparseable: 0,
    costs: [],
    wallMs: [],
    shapeOnlyRounds: 0,
  };
}

function emptyLabAgg() {
  return {
    proposed: 0,
    accepted: 0,
    withdrawn: 0,
    cut: 0,
    dropouts: 0,
    unparseable: 0,
    objections: 0,
    novelObjections: 0,
    signoffs: 0,
    soloSignoffs: 0,
    verdictOpportunities: 0,
    droppedVerdicts: 0,
    unusableVerdicts: 0,
    legacyVerdicts: false,
  };
}

// v7 item 2: a critic/panel invocation is a "verdict opportunity" for its lab, whether or not
// it came back usable.
//
// Bug-audit fix, 2026-09-23 (Review/BugAudit_Metrics_2026-09-23.md #3): this was reconstructed
// from stage labels (counting retry/reask/answered/question stages as extra opportunities, and
// crediting question stages to the builder's lab) against a numerator that only saw the LAST
// round's abstentions and never saw a thrown call - so a run that lost a vote read 1.0, and a
// synthetic run read -1. A report written since then carries `panelVerdicts` (one row per seat per
// round, unheard included), which is the fact itself; older reports fall back to base labels only.
function accumulateVerdictOpportunities(report, byLab) {
  const add = (labName, opportunities, unusable, dropped = 0) => {
    const lab = byLab.get(labName) || emptyLabAgg();
    lab.verdictOpportunities += opportunities;
    lab.unusableVerdicts += unusable;
    lab.droppedVerdicts += dropped; // provider failures only - a subset of unusable
    byLab.set(labName, lab);
  };
  if (Array.isArray(report.panelVerdicts)) {
    for (const v of report.panelVerdicts) if (v?.lab && !v.cut) add(v.lab, 1, v.verdict === 'unheard' ? 1 : 0, v.reason_code === 'SEAT_UNREACHABLE' ? 1 : 0);
    return;
  }
  // Legacy report: one opportunity per base critique/panel stage, never a retry, re-ask,
  // answered or question stage; unusable = dropouts plus final-round abstentions. Still blind to
  // a thrown call and to earlier rounds, which is why the rate is clamped and flagged `legacy`.
  for (const s of report.stages || []) {
    if (!/^(critique-\d+|panel-\d+-.+)$/.test(s.label || '') || /-(retry|reask\d*|solo|answered|question)$/.test(s.label)) continue;
    if (s.lab) add(s.lab, 1, 0);
  }
  for (const d of report.dropouts || []) {
    if (/^(critique|panel)-/.test(d.stage || '') && d.lab) add(d.lab, 0, 1, 1);
  }
  for (const s of (Array.isArray(report.signoff) ? report.signoff : []).filter(r => !r?.cut)) {
    if (s.signedOff === null && !s.passed && s.provider) add(s.provider, 0, 1);
  }
  for (const labName of new Set((report.stages || []).map(s => s.lab).filter(Boolean))) {
    const lab = byLab.get(labName); if (lab) lab.legacyVerdicts = true;
  }
}

// Independence skew: does a lab mostly echo objections other labs already
// raised, and does it sign off even when another lab is still objecting?
// Descriptive only - this never reweights a panel or changes a verdict, it
// only makes a pattern visible that was previously invisible without
// reading every debate post by hand.
function accumulateIndependence(report, byLab) {
  const posts = realDebate(report.debate)?.posts; // canary posts are not a lab's objection
  if (Array.isArray(posts)) {
    const objectorsByTarget = new Map(); // target ("on") -> Set(lab)
    const objectionsByLab = new Map();   // lab -> [target, ...]
    for (const p of posts) {
      if (p.stance !== 'object' || !p.by || !p.on) continue;
      if (!objectorsByTarget.has(p.on)) objectorsByTarget.set(p.on, new Set());
      objectorsByTarget.get(p.on).add(p.by);
      if (!objectionsByLab.has(p.by)) objectionsByLab.set(p.by, []);
      objectionsByLab.get(p.by).push(p.on);
    }
    for (const [labName, targets] of objectionsByLab) {
      const lab = byLab.get(labName) || emptyLabAgg();
      for (const target of targets) {
        lab.objections += 1;
        if (objectorsByTarget.get(target).size === 1) lab.novelObjections += 1;
      }
      byLab.set(labName, lab);
    }
  }

  const signoff = (Array.isArray(report.signoff) ? report.signoff : []).filter(r => !r?.cut);   // 0.8.4 --finish: a row marked `cut` counts for nothing
  for (const s of signoff) {
    if (s.signedOff !== true || !s.provider) continue;
    const lab = byLab.get(s.provider) || emptyLabAgg();
    lab.signoffs += 1;
    // 0.8.4 (C&C's ruling on the stats reader, 12 Nov 2026): another seat "still objects" only when it OBJECTED (signedOff false). A row that SIGNED OFF lists, since 0.8.4, the objections it holds below the bar (rated under 4: the seat counts as clear), so its list no longer means "objecting"; a row that did not sign off and did not object (signedOff null, an abstention) counts as it did before: by its list.
    const anotherStillObjects = signoff.some(o => o.provider !== s.provider && (o.signedOff === false || (o.signedOff !== true && Array.isArray(o.objections) && o.objections.length > 0)));
    if (anotherStillObjects) lab.soloSignoffs += 1;
    byLab.set(s.provider, lab);
  }
}

// Round number a stage label belongs to, e.g. "panel-2-glm" -> 2,
// "revise-1" -> 1. Stages with no round (criteria, skeleton, build, ...)
// return null and don't count toward round totals.
function roundOf(label) {
  const m = label.match(/^(?:panel|critique|revise)-(\d+)/);
  return m ? Number(m[1]) : null;
}

// Pre-release audit, metrics #1 (Review/PreRelease_Audit_metrics_2026-09-23.md): the kind used to be
// found by stripping a `-[a-z0-9]+` suffix, which never matches a real lab name (glm5.3,
// gpt5.6-luna, fable5.1), so every lab became its own "stage type" (~170 instead of ~20). The kind
// now comes from the label prefixes chain.js actually writes; anything else is its whole name minus
// a trailing round number.
const LAB_SUFFIXED_KINDS = ['return-alt', 'return-post', 'return-answer', 'alt-debate', 'alt-reply', 'alternative', 'canary-reply', 'dispute-review', 'preflight', 'propose', 'debate', 'reply', 'ambiguity', 'allocator', 'judge', 'descending'];
export function stageKindOfFile(f) {
  const label = f.replace(/^NEEDS-/, '').replace(/\.md$/, '');
  if (isQuestionStage(label)) return 'question';   // 0.8.4 q-warn2: the builder's prose answer to a critic's blocking question is its own type, not a panel or critique stage
  const round = label.match(/^(panel|critique|revise)-\d+(?:-|$)/);
  if (round) return round[1];
  const kind = LAB_SUFFIXED_KINDS.find(k => label.startsWith(`${k}-`));
  return kind || label.replace(/-\d+$/, '');
}

function largestPromptByStageType(dir, files, out) {
  for (const f of files) {
    if (!f.endsWith('.md')) continue;
    const type = stageKindOfFile(f);
    let size = 0;
    try { size = statSync(join(dir, f)).size; } catch { continue; }
    const cur = out.get(type);
    if (!cur || size > cur.bytes) out.set(type, { bytes: size, file: f });
  }
}

/**
 * Verdict/quality stats across every run in `runsDir` within the last `days`.
 * Never throws - a missing or unreadable runs/ means no data, not an error.
 */
export function verdictStats(runsDir, { days = 30, now = Date.now(), novelObjectionFloor = 0.10, soloSignoffCeiling = 0.60 } = {}) {
  const cutoff = now - days * 24 * 3600 * 1000;
  const byChain = new Map();
  const byLab = new Map();
  const largestPrompt = new Map(); // stage type -> { bytes, file, run }
  let runsSeen = 0;
  // 0.8.1 DR-13 (N5): an advice call (report.json with `advise`) reviewed no draft, so its passed/outcome
  // are not a sign-off. Such runs are skipped and counted here, so the skip is never silent.
  let adviceRunsSkipped = 0;
  let unreadable = 0;
  let symbolicLinksNotCounted = 0;

  let ids = [];
  try {
    ids = existsSync(runsDir) ? readdirSync(runsDir) : [];
  } catch {
    return { runsDir, days, since: new Date(cutoff), chains: [], labs: [], largestPrompts: [],
             runsSeen: 0, unreadable: 0, symbolicLinksNotCounted: 0, note: 'runs directory could not be read' };
  }

  for (const id of ids) {
    if (!runIdToDate(id)) continue;
    // a symbolic link in runs/ is never a run (the harness never makes one): asked FIRST (before the date and the window, so a dangling link and a link outside the window are counted too), counted apart, never read as a second run (src/run-files.js runFolderKind, the one predicate every reader of runs/ asks)
    const kind = runFolderKind(join(runsDir, id));
    if (kind === 'link') { symbolicLinksNotCounted += 1; continue; }
    const when = runIdToDate(id);
    if (when.getTime() < cutoff) continue;
    const dir = join(runsDir, id);
    let files;
    if (kind === 'missing') { unreadable += 1; continue; }
    if (kind !== 'folder' || !ordinaryHistory(dir)) continue;
    try {
      files = readdirSync(dir);
    } catch { unreadable += 1; continue; }

    const runJson = readJson(join(dir, 'run.json'));
    const report = readJson(join(dir, 'report.json'));
    if (report?.advise) { adviceRunsSkipped += 1; continue; }
    const chainName = report?.chain ?? runJson?.chain ?? 'unknown';
    runsSeen += 1;

    for (const [type, entry] of (() => {
      const local = new Map();
      largestPromptByStageType(dir, files, local);
      return local;
    })()) {
      const cur = largestPrompt.get(type);
      if (!cur || entry.bytes > cur.bytes) largestPrompt.set(type, { ...entry, run: id });
    }

    if (!report) continue; // incomplete/paused run: no verdict to score yet

    const chain = byChain.get(chainName) || emptyChainAgg();
    chain.runs += 1;

    const signoff = (Array.isArray(report.signoff) ? report.signoff : []).filter(r => !r?.cut);   // 0.8.4 --finish: a row marked `cut` counts for nothing
    // Bug-audit fix, 2026-09-23 (Review/BugAudit_Metrics_2026-09-23.md #1): an unheard seat
    // (signedOff === null) used to count toward "every seat signed off" - the 2026-09-17 pilot bug,
    // back in the reader: a capped run with one lost vote read signoffRate 1.0 while its own
    // report said passed:false. The run's own verdict is the only sign-off.
    const signedOffRun = report.passed === true;
    if (signedOffRun) chain.signedOff += 1;

    for (const s of signoff) {
      if (s.signedOff === null) chain.unparseable += 1; // abstention
      else if (Array.isArray(s.objections)) chain.objections += s.objections.length;
    }

    const rounds = (report.stages || []).map(s => roundOf(s.label)).filter(n => n !== null);
    if (rounds.length && signedOffRun) {
      chain.roundsToSignoff.push(Math.max(...rounds));
    }

    chain.dropouts += (report.dropouts || []).length;
    chain.shapeOnlyRounds += shapeRounds(dir).shapeOnlyRounds;

    const rows = report.scoreboard?.rows || [];
    for (const row of rows) {
      if (row.withdrawn) chain.withdrawals += 1;
      if (row.status === 'accepted') chain.accepted += 1;
    }

    if (report.totals?.usd !== undefined && report.totals.usd !== null) chain.costs.push(report.totals.usd);
    const start = reportTime(report.started_at);
    const end = reportTime(report.finished_at);
    if (start !== null && end !== null && end >= start) chain.wallMs.push(end - start);

    byChain.set(chainName, chain);
    accumulateIndependence(report, byLab);
    accumulateVerdictOpportunities(report, byLab);

    for (const l of report.scoreboard?.labs || []) {
      const lab = byLab.get(l.lab) || emptyLabAgg();
      lab.proposed += l.proposed || 0;
      lab.accepted += l.accepted || 0;
      lab.withdrawn += l.withdrawn || 0;
      lab.cut += l.cut || 0;
      byLab.set(l.lab, lab);
    }
    for (const d of report.dropouts || []) {
      const lab = byLab.get(d.lab) || emptyLabAgg();
      lab.dropouts += 1;
      byLab.set(d.lab, lab);
    }
    for (const s of signoff) {
      if (s.signedOff === null) {
        const lab = byLab.get(s.provider) || emptyLabAgg();
        lab.unparseable += 1;
        byLab.set(s.provider, lab);
      }
    }
  }

  const mean = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

  const chains = [...byChain.entries()].map(([name, c]) => ({
    chain: name,
    runs: c.runs,
    signoffRate: c.runs ? c.signedOff / c.runs : null,
    meanRoundsToSignoff: mean(c.roundsToSignoff),
    objections: c.objections,
    withdrawals: c.withdrawals,
    accepted: c.accepted,
    dropouts: c.dropouts,
    shapeOnlyRounds: c.shapeOnlyRounds,
    unparseable: c.unparseable,
    meanCostUsd: mean(c.costs),
    meanWallMs: mean(c.wallMs),
  })).sort((a, b) => b.runs - a.runs);

  const labs = [...byLab.entries()].map(([name, l]) => {
    const novelObjectionRate = l.objections ? l.novelObjections / l.objections : null;
    const soloSignoffRate = l.signoffs ? l.soloSignoffs / l.signoffs : null;
    const lowIndependence = novelObjectionRate !== null && soloSignoffRate !== null &&
      novelObjectionRate < novelObjectionFloor && soloSignoffRate > soloSignoffCeiling;
    // v7 item 2: usable-verdict rate - of every critique/panel call this lab was actually
    // invoked for, how many came back usable (not dropped by a provider failure, not
    // unreadable JSON). Distinct from soloSignoffRate/novelObjectionRate, which are about
    // debate posture, not seat reliability.
    const usableVerdictRate = l.verdictOpportunities
      ? Math.min(1, Math.max(0, (l.verdictOpportunities - l.unusableVerdicts) / l.verdictOpportunities))
      : null;
    return {
      lab: name,
      proposed: l.proposed,
      accepted: l.accepted,
      withdrawn: l.withdrawn,
      cut: l.cut,
      dropouts: l.dropouts,
      unparseable: l.unparseable,
      verdictOpportunities: l.verdictOpportunities,
      droppedVerdicts: l.droppedVerdicts,
      usableVerdictRate,
      // true when any of this lab's runs predate panelVerdicts: the rate is then a reconstruction
      // that cannot see a thrown call or an earlier round's lost vote (clamped to 0..1).
      legacyVerdicts: l.legacyVerdicts,
      objections: l.objections,
      novelObjections: l.novelObjections,
      novelObjectionRate,
      signoffs: l.signoffs,
      soloSignoffs: l.soloSignoffs,
      soloSignoffRate,
      lowIndependence,
    };
  }).sort((a, b) => b.proposed - a.proposed);

  const largestPrompts = [...largestPrompt.entries()]
    .map(([type, v]) => ({ stageType: type, bytes: v.bytes, tokensApprox: Math.round(v.bytes / 4), file: v.file, run: v.run }))
    .sort((a, b) => b.bytes - a.bytes);

  return { runsDir, days, since: new Date(cutoff), chains, labs, largestPrompts, runsSeen, unreadable, symbolicLinksNotCounted, adviceRunsSkipped };
}

const csvNum = x => (x === null ? '' : String(x));

/**
 * `labs` from verdictStats() as an independence-skew CSV: one row per lab,
 * numbers only, no interpretation strings.
 */
export function independenceStatsCsv(labs) {
  const header = 'lab,objections,novelObjections,novelObjectionRate,signoffs,soloSignoffs,soloSignoffRate,lowIndependence';
  const rows = labs.map(l =>
    [l.lab, l.objections, l.novelObjections, csvNum(l.novelObjectionRate), l.signoffs, l.soloSignoffs, csvNum(l.soloSignoffRate), l.lowIndependence].join(','));
  return [header, ...rows].join('\n');
}
