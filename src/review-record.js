import { CANDIDATE_RUN } from './run-revision.js';
import { standingLateOf } from './ending-matrix.js';

// A new map for each pass. The verdict itself survives an unchanged draft,
// the list of things this exchange contributed must not survive it.
export function passContributions() {
  const minted = new Map();
  return {
    add(seat, failures = [], own = []) {
      const current = rows => rows.filter(f => f.from_exchange);
      minted.set(seat, { failures: current(failures), own: current(own) });
    },
    of(v) {
      if (v.abstained) return { failures: [], own: [] };
      if (!v.carried) return { failures: v.critique?.failures ?? [], own: v.openOwn ?? [] };
      return minted.get(v.seat) ?? { failures: [], own: [] };
    },
  };
}

// Preserve the last critique as historical testimony. Project the actual
// standing rows only once, after withdrawals and the final read have settled.
export function closingReview(rows, labOf, ratingOf) {
  return {
    version: CANDIDATE_RUN.version,
    open: rows.map(f => {
      const lab = f.lab ? labOf(f.lab) : null;
      const severity = ratingOf(f);
      return {
        lab, ...(lab !== f.lab && f.lab ? { seat: f.lab } : {}),
        ...(f.id ? { id: f.id } : {}), criterion: f.criterion, problem: f.problem ?? null,
        ...(severity == null ? {} : { severity }), ...(f.cut_off ? { cut_off: true } : {}),
        ...(f.holding ? { holding: true, revision_layer: f.revision_layer } : {}),
      };
    }),
  };
}

export function reviewRows(record) {
  const signed = record?.signed_text ?? record?.signedText;
  const review = signed?.review;
  if (!review) return null;
  if (review.version !== CANDIDATE_RUN.version || !Array.isArray(review.open) ||
      review.open.length !== signed.open_objections) throw new Error('Unsupported or incomplete closing review');
  return review.open;
}

// The same still-open issues feed a choice and the owner's proceedings.
// Never count a repeated hold twice or merge two different known owners.
export function reviewIssues(report) {
  const evidence = [...(reviewRows(report) ?? []), ...(report.dispute?.open_objections ?? []).filter(o => !o.closed_by),
    ...(report.severity?.sustains ?? []).filter(o => o.holding),
    ...(report.severity?.open_at_end ?? []).filter(o => o.holding),
    ...(report.handoff_text?.open_objections ?? []), ...standingLateOf(report.late_findings)];
  const open = [];
  for (const row of evidence) {
    const seat = row.seat ?? row.lab;
    const known = row.id && open.find(o => o.id === row.id
      && (!seat || !(o.seat ?? o.lab) || (o.seat ?? o.lab) === seat));
    if (known) Object.assign(known, { ...row, ...known, holding: !!(known.holding || row.holding) });
    else open.push({ ...row });
  }
  return open;
}

export function openForHumanReview(result) {
  const rows = reviewRows(result);
  if (rows) return rows;
  const closed = new Set((Array.isArray(result.dispute?.open_objections) ? result.dispute.open_objections : [])
    .filter(o => o.closed_by === 'final_read').map(o => o.id));
  return (result.lastCritique?.failures || []).filter(f => !(f.id && closed.has(f.id)));
}
