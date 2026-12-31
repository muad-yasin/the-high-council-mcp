// Both handoffs use the same factual sections. The second pass reads
// recorded dispositions, never prose in the old handoff or a new vote.
import { readSeverity, holdsSignOff } from './severity.js';
import { claimText, sweptObjectionsSection } from './roles.js';
import { keyOfRecord, labFromKey, shownKey } from './seat-key.js';
import { topLayerOf } from './top-layer.js';
import { openFinalReadRows, splitOfFinalRead } from './final-read.js';
import { SORT_KINDS, closingPartsOf, closedRowsOf } from './sorting.js';
import { withRatingsInForce, withFinalReadObjections, withOpenMayLeave, withLateFindings,
  withConcerns, withClosedBelowFour } from './late-finding.js';

const one = t => String(t ?? '').replace(/\s+/g, ' ').trim();
const rows = list => Array.isArray(list) ? list.filter(x => x && typeof x === 'object' && !Array.isArray(x)) : [];
const below = value => readSeverity(value).ok && !holdsSignOff(value);
const bySeat = (a, b) => a.id === b.id && keyOfRecord(a) === keyOfRecord(b);
const uniqueBySeat = list => list.filter((r, i) => list.findIndex(other => bySeat(r, other)) === i);

/** The harness-written builder-task section of an early finish (A-DRAFT words). One line per open objection, the judge's own text collapsed to one line. */
export function withBuilderTasks(handoff, tasks) {
  const lines = tasks.map((t, n) => `- BT-${n + 1} (${t.id}, raised by ${t.lab ? shownKey(t.lab) : 'an unnamed lab'}${readSeverity(t.severity).ok ? `; severity ${t.severity}` : ''}; ${t.handled === 'declined' ? `the reviser declined it${t.declined_reason ? `: ${one(t.declined_reason)}` : ''}` : t.handled === 'changed' ? 'the reviser changed the plan, not re-reviewed' : t.handled === 'unchanged' ? 'the plan was not changed for it' : 'still open'}): ${one(t.criterion)} - ${one(t.problem)}${t.sortingNote ?? ''}`);
  return `${String(handoff).replace(/\s+$/, '')}\n\n## Builder tasks left open at the early finish\n\nThis run finished early at the session's proposal and the overseer layer's yes; the lower layers did not review the last revision. This is NOT agreement. ${tasks.length ? `Each objection below is still open and is a task for the builder.\n\n${lines.join('\n')}` : 'No objection was open at the early finish, so there is no task for the builder here.'}\n`;   // R3 (held fix, A-DRAFT): with no task the section does not speak of objections below it
}

// Keep one task when the closing read also classified it. The sorting
// and each reason still travel with the task.
function groupedTasks(tasks, open) {
  if (!tasks) return null;
  return tasks.map(t => {
    const row = open.find(r => bySeat(t, r));
    if (!row) return t;
    const reasons = row.reasons.map(x => shownKey(x.seat) + ': ' + claimText(one(x.reason)));
    return { ...t, sortingNote: ' May-leave, still open. ' + reasons.join(' / ') };
  });
}

// No section supplies a verdict. Repetition in a handoff model's reply
// cannot suppress a harness finding. Deduplicate only the saved facts.
export function withReview(body, { top, tasks, swept = [], late = [], retags = [], finalRead,
  closed = [], open = [], missing = [] }) {
  const finals = openFinalReadRows(finalRead);
  const restated = new Set(finals.map(r => r.id));
  const pending = open.filter(r => !restated.has(r.id));
  const belowFour = uniqueBySeat(swept).filter(r => below(r.severity) && !restated.has(r.id)
    && !closed.some(c => bySeat(c, r)) && !pending.some(o => bySeat(o, r)));
  const work = groupedTasks(tasks, pending);
  let text = work ? withBuilderTasks(body, work) : body;
  if (belowFour.length) text = text.trimEnd() + sweptObjectionsSection(belowFour);
  text = withLateFindings(text, withRatingsInForce(late, retags), top);
  text = withFinalReadObjections(text, finals, top);
  text = withConcerns(text, rows(finalRead?.seats).filter(e => e.concern)
    .map(e => ({ lab: shownKey(keyOfRecord(e)), text: e.concern })), claimText, top);
  text = withClosedBelowFour(text, closed, claimText, top);
  text = withOpenMayLeave(text, pending.filter(r => !work?.some(t => bySeat(t, r))).map(r => {
    const t = retags.filter(x => x.id === r.id).at(-1);
    const retag = t && readSeverity(t.applied_to ?? t.to).ok
      ? { from: t.from, to: t.applied_to ?? t.to, by: t.by, pass: t.pass } : null;
    return { ...r, lab: labFromKey(r.lab), retag };
  }), claimText, top);
  // A-DRAFT. Missing history never establishes a closure.
  if (missing.length) {
    const fields = [...new Set(missing)].map(x => claimText(one(x))).join(', ');
    text = `${text.trimEnd()}\n\n## Review record incomplete\n\nCheck the original run for ${fields}. An omitted objection may still be open.\n`;
  }
  return text;
}

function savedSweeps(report, missing) {
  if (report.passed !== true || report.stop?.kind === 'early_finish') return [];
  const failures = checked(report.lastCritique?.failures, 'the last objections', missing);
  const ratings = report.severity;
  if (ratings?.computed !== true || !Array.isArray(ratings.swept)) {
    if (failures.length || ratings || report.layers?.length) missing.push('ratings at sign-off');
    return [];
  }
  const swept = [];
  const active = [...checked(ratings.swept, 'the final ratings', missing),
    ...checked(ratings.open_at_end, 'the standing objections', missing)];
  const seen = new Set();
  for (const f of failures) {
    const matches = active.filter(r => bySeat(r, f));
    if (matches.length !== 1 || !f.id || !below(matches[0].severity) || matches[0].holding) {
      missing.push(f.id || 'an objection at sign-off');
      continue;
    }
    const row = matches[0];
    if (seen.has(row)) { missing.push('duplicate ' + f.id); continue; }
    seen.add(row);
    swept.push({ ...f, severity: row.severity });
  }
  for (const row of active) {
    if (!seen.has(row)) missing.push(row.id || 'an objection without its original text');
  }
  return swept;
}

// A damaged historical view is still useful. Keep readable objections and
// concerns, but never let a missing reader or last-write-wins map relax one.
const stated = s => typeof s === 'string' && !!s.trim();
function checked(list, label, missing) {
  const values = rows(list);
  if (list != null && (!Array.isArray(list) || values.length !== list.length)) missing.push(label);
  return values;
}

function savedRead(raw, missing) {
  if (!raw) return null;
  const start = missing.length;
  const seen = new Set();
  function reader(e) {
    const key = keyOfRecord(e);
    if (!stated(key) || seen.has(key)) missing.push('the final readers');
    seen.add(key);
    const sorting = checked(e.sorting, 'the final sorting', missing);
    if (new Set(sorting.map(r => r.id)).size !== sorting.length ||
        sorting.some(r => !stated(r.id) || !SORT_KINDS.includes(r.sort) || !stated(r.reason))) {
      missing.push('the final sorting');
    }
    const failures = checked(e.failures, 'the final objections', missing);
    if (e.read && e.meets === false && !failures.length) missing.push('the final objections');
    return { ...e, sorting, failures };
  }
  const seats = checked(raw.seats, 'the final readers', missing).map(reader);
  const reused = checked(raw.reused, 'the earlier readings', missing).map(reader);
  if (raw.ran && !seats.length) missing.push('the final readers');
  const finalRead = { ...raw, seats, reused, sorting: [] };
  const handlers = checked(raw.sorting, 'the final sorting', missing).filter(s => s.by === 'handler');
  if (handlers.length) {
    const split = splitOfFinalRead(finalRead);
    for (const h of handlers) {
      const by = checked(h.reasons, 'the handling reasons', missing).filter(x => x.seat === 'handler');
      if (split?.ids.includes(h.id) && handlers.filter(r => r.id === h.id).length === 1 &&
          SORT_KINDS.includes(h.sort) && by.length === 1 && by[0].sort === h.sort && stated(by[0].reason)) {
        finalRead.sorting.push(h);
      } else missing.push('the handling decision');
    }
  }
  if (missing.length !== start) {
    finalRead.sorting = [];
    for (const e of [...seats, ...reused]) e.sorting = [];
  }
  return finalRead;
}

function savedLate(data, missing) {
  return checked(data.late_findings, 'late findings', missing).filter(r => !r.dropped_after_check).map(r => {
    let { flags, sorted } = r;
    if (flags != null && (!Array.isArray(flags) || !flags.every(stated))) {
      missing.push('flags on ' + r.id);
      flags = [];
    }
    if (sorted) {
      const reasons = checked(sorted.reasons, 'reasons for ' + r.id, missing);
      if (!SORT_KINDS.includes(sorted.sort) || !reasons.length || reasons.some(x => !stated(x.reason)) ||
          (sorted.sort === 'may_leave' && reasons.some(x => x.sort !== 'may_leave'))) {
        missing.push('sorting of ' + r.id);
        sorted = null;
      } else sorted = { ...sorted, reasons };
    }
    return { ...r, flags, sorted };
  });
}

function savedClosing(report, finalRead, missing, partial) {
  const statedRows = checked(report.dispute?.open_objections, 'the objections at the dispute', missing);
  const ids = new Set(), duplicate = new Set();
  for (const o of statedRows) {
    if (ids.has(o.id)) duplicate.add(o.id);
    ids.add(o.id);
  }
  const known = statedRows.filter(o => {
    if (!stated(o.id) || !stated(keyOfRecord(o)) || duplicate.has(o.id) ||
        (o.closed_by != null && o.closed_by !== 'final_read')) {
      missing.push(o.id || 'an objection at the dispute');
      return false;
    }
    return true;
  });
  // A may-leave sort alone is insufficient to close an objection.
  const closed = [];
  const sorted = closingPartsOf({ open: known.map(o => ({ ...o, lab: keyOfRecord(o) })), finalRead }).openMayLeave;
  const ratings = report.severity;
  const active = [...rows(ratings?.open_at_end), ...rows(ratings?.swept)];
  for (const row of closedRowsOf({ dispute: { open_objections: known }, finalRead })) {
    const original = known.find(o => bySeat(o, row));
    const prior = active.filter(o => bySeat(o, row));
    const changed = rows(ratings?.retags).filter(o => o.id === row.id);
    const held = [original, ...prior, ...rows(ratings?.sustains)].some(o => bySeat(o, row) && o.holding);
    const history = [...prior.map(o => o.original), ...changed.flatMap(t => [t.from, t.applied_to ?? t.to])];
    if (partial || !sorted.some(o => bySeat(o, row)) || held || !below(original?.severity) ||
        prior.some(o => o.severity !== original.severity) || history.some(v => readSeverity(v).ok && v >= 7) ||
        row.reasons.some(x => !stated(x.reason))) {
      missing.push('the recorded closure of ' + row.id);
      continue;
    }
    closed.push({ ...row, effectiveRating: original.severity });
  }
  const open = sorted.filter(r => known.some(o => !o.closed_by && bySeat(o, r)));
  return { closed, open };
}

export function withSavedReview(body, report, { tasks, partial = false } = {}) {
  const missing = [];
  if (!report || partial) missing.push('a complete final report');
  const data = report ?? {};
  const finalRead = savedRead(data.final_read, missing);
  if (data.dispute?.ran && !Array.isArray(data.dispute.open_objections)) missing.push('the objections at the dispute');
  if (data.stop?.kind === 'early_finish' && tasks == null) missing.push('the early finish tasks');
  const late = savedLate(data, missing);
  const swept = partial ? [] : savedSweeps(data, missing);
  const closing = savedClosing(data, finalRead, missing, partial);
  return withReview(body, { tasks, swept, finalRead, late, ...closing, missing,
    top: topLayerOf({ layers: data.layers, finalRead }), retags: rows(data.severity?.retags) });
}
