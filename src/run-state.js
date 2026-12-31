// v5 item 3: pure helpers behind state.json - interface-agnostic, testable with no CLI or
// process running (backend-developer/SKILL.md rule 1). src/cli.js is a thin wrapper: it owns
// the seat-status Map, installs chain.js's progressHook, and writes the file atomically: this
// module only computes values from data already in hand.
import { digest, omitted } from './route-store.js';
import { completedSession } from './handling.js';
import { deliveryIssue, stepOf } from './route-decision.js';
import { isPass } from './creative-return.js';

export function sealed(step) {
  const e = step?.execution;
  if (e?.handling) return completedSession(step);
  const last = e?.attempts.at(-1);
  return !!(last && e.answer && !e.conflict && !deliveryIssue(e) && ['answered', 'awaiting'].includes(last.settlement?.outcome)
    && last.packet === step.decision.packet.hash && e.answer.hash === digest(e.answer.text));
}

export function creativeState(record) {
  const { route } = record;
  const turns = route.decisions.flatMap(d => {
    const choice = d.choices[0];
    const { frame } = choice;
    if (!frame) return [];
    const step = stepOf(record, d.id);
    const e = step?.execution;
    const done = sealed(step);
    const answer = done && frame.prepared && frame.role !== 'writer' ? JSON.parse(e.answer.text) : null;
    return [{ id: d.id, role: frame.role, participant: frame.participant, complete: done,
      omitted: omitted(record, d.id)?.reason ?? null,
      pass: done && isPass(answer), packet: step?.decision.packet.hash ?? null,
      bytes: e?.handling?.inputBytes ?? e?.attempts.at(-1)?.inputBytes ?? null,
      exposure: e?.handling ? (done ? 'delivered' : 'possible') : e?.attempts.at(-1)?.exposure ?? null,
      hash: done ? e.answer.hash : null, sources: e?.frame?.sources ?? [], omissions: e?.frame?.omissions ?? [] }];
  });
  const participants = turns.filter(t => t.participant);
  const lastOutline = turns.findLast(t => t.role === 'outline');
  return { turns, participants: participants.filter(t => t.complete).length,
    passes: participants.filter(t => t.pass).map(t => t.id), required: participants.filter(t => !t.omitted).length,
    ready: turns.every(t => !t.participant || t.complete || t.omitted) && !record.cancelled && !record.paused
      && !record.breach && !!lastOutline?.complete };
}

// No raw packet, text, actor key or transient ticket in a status read.
export function proposalProgress(record, funding, mismatch) {
  const { route } = record;
  const state = creativeState(record);
  const completed = state.turns.filter(t => t.complete);
  const done = new Set(completed.map(t => t.id));
  const pending = state.turns.filter(t => !t.complete && !t.omitted);
  const identity = t => t.role === 'review' ? 'review' : t.id;
  // A budgeted contingency the engine never requested isn't missing
  // evidence. Keep its explicit omission in the private event history.
  const gaps = state.turns.flatMap(t => t.omissions
    .filter(o => !route.creative.rehearsal || o.reason !== 'not_requested')
    .map(o => ({ turn: identity(t), reason: o.reason })));
  const current = route.creative.rehearsal && funding.limits.find(l => l.kind === 'run' && l.key === route.run);
  const waiting = pending.filter(t => t.exposure && !funding.unresolved.some(s => s.id === t.id));
  const stop = record.crossing?.achieved === 'blocked';
  // A known charge can settle the money while leaving delivery uncertain.
  // Requesting a missing answer makes sense only after confirming exposure.
  const unknown = waiting.some(t => t.exposure === 'unknown');
  // A quoted reserve is not proof of available funds. Surface a refused
  // reservation until that exact turn has actually been admitted.
  const refused = current && pending.some(t => !t.exposure &&
    record.refusals?.some(r => r.id === t.id && !r.requestHash && r.accepted === false));
  const paused = current && record.rehearsalStop === 'oversize' ? 'verify_context'
    : current && record.rehearsalStop === 'unpriced' ? 'unpriced_work' : 'paused';
  const next = funding.breach || funding.unresolved.length || unknown ? 'reconcile'
    : funding.cancelled ? 'cancelled' : mismatch ? mismatch
    : funding.paused ? paused : refused ? 'verify_allowance' : stop ? 'no_faithful_transfer'
    : waiting.length ? 'resolve_missing_return' : funding.confirmation ? 'confirm_criteria'
    : funding.complete ? 'read_result' : 'resume_pinned';
  return { method: route.method, requested: route.creative.requested, funded: route.creative.approved,
    achieved: state.participants, planned: state.required, passes: state.passes.length,
    stage: completed.at(-1)?.role ?? null, ready: state.ready && !mismatch && !funding.breach && !refused,
    privateCandidate: done.has(route.creative.flash?.earlier ?? 's24'), reviewStarted: completed.some(t => t.role === 'review'),
    pending: pending.map(identity), gaps, transfer: record.crossing?.achieved ?? null,
    interaction: record.window ? { used: completed.filter(t => t.role === 'collaboration').length,
      ended: record.window.reason ?? null } : null,
    ...(current && { illustration: { reserve: current.reserve, free: current.free } }),
    ...(funding.handling && { handling: funding.handling }),
    spent: funding.spent, held: funding.held, outstanding: funding.unresolved.length, next,
    complete: funding.complete, cancelled: funding.cancelled, compatibility: mismatch };
}

const ROUND_LABEL_RE = /^(?:critique|panel|revise|allocator)-(\d+)/;

// A stage label's round number, or null if the label carries none (e.g. "criteria", "build",
// or a descending-mode "descending-<stage>-critic-<lab>" label).
export function parseRoundFromLabel(label) {
  const m = ROUND_LABEL_RE.exec(label || '');
  return m ? Number(m[1]) : null;
}

// The generic completion classification for a finished stage: `posted` for the two prefixes
// that finish with no verdict of their own. `panel-`/`critique-`/`reply-` are deliberately
// absent here - those are classified from chain.js's own 'verdict' progressHook events instead
// (touch point 2), which carry the real parsed outcome this function has no way to know.
export function classifyStageCompletion(label) {
  // alternative-/alt-debate-/alt-reply- (an architecture, a post on one, its author's answer: no
  // verdict event is sent for them) and deep-dive-<lab>-<n> (tiered
  // councils, 0.7.8) are the same kind of work: something written, no verdict.
  return /^(propose|debate|alternative|alt-debate|alt-reply|deep-dive|return-alt|return-post|return-answer)-/.test(label || '') && label !== 'deep-dive-revise' ? 'posted' : null;
}

// A 'verdict' progressHook event -> the wedge status it implies, or null if it implies none
// (there is currently no such case, but a hook payload chain.js hasn't started sending yet
// should not crash the writer - see the persistence-integrity rule against throwing on
// unexpected-but-harmless input).
export function classifyVerdictEvent(event, currentStatus) {
  if (event.dropped) return 'dropped';
  if (event.passStated) return 'posted';
  if (event.earlyAnswer === true) return event.passed ? 'early_yes' : 'objected';   // ROADMAP 83: the overseer's yes to a proposal to finish early is its own status, not 'signed'
  if (event.passed !== undefined) return event.passed ? 'signed' : 'objected';
  if (event.decisions) return event.decisions.keep > 0 ? 'held' : (currentStatus || 'posted');
  return null;
}

// Parses stage-log.jsonl's own line shape ({ stage, seat, lab, tokensIn, tokensOut, usd, ms,
// outcome }, one JSON object per line) into the cost block state.json needs. Tolerant of a
// truncated last line (a run killed mid-write) and of unparseable lines - skipped, not thrown.
// V6-2: a line carrying `kind` (currently only `kind:"round"`) is a derived summary of stage
// lines already counted above it, never a stage of its own - skipped here so a round record
// can never be double-counted into spentUsd.
export function sumCostFromStageLogText(text) {
  const perLab = new Map();
  let spentUsd = 0;
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.kind) continue;
    const usd = entry.usd || 0;
    spentUsd += usd;
    const lab = entry.lab || 'unknown';
    perLab.set(lab, (perLab.get(lab) || 0) + usd);
  }
  return { perLab: [...perLab.entries()].map(([lab, usd]) => ({ lab, usd })), spentUsd };
}
