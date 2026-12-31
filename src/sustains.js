// An accepted sustain is a ruling on an existing objection. Its blocking
// effect survives later ratings. Rebuild from confirmed acts on replay.
// Private draft copies never enter the report or a different judge's view.
import { holdsSignOff } from './severity.js';
import { draftIdOf } from './verdict-envelope.js';
import { CANDIDATE_RUN } from './run-revision.js';

const key = (seat, id) => `${seat}\u0000${id}`;

export function createSustains({ runId, layerOf, rating, firstRound, drafts }) {
  const issues = new Map(), seen = new Map();
  const active = row => !!row?.hold && !row.resolution;
  const blocks = (seat, id) => active(issues.get(key(seat, id)));
  const atRating = row => rating(row.seat, row.id) ?? row.rated;
  function sustain(f, ruling, pass, revisionLayer, trigger, rated) {
    const k = key(f.lab, f.id);
    let issue = issues.get(k);
    if (!issue) {
      const first = firstRound(f.lab, f.id) ?? pass;
      issue = { run: runId, seat: f.lab, id: f.id, layer: layerOf[f.lab], created: { pass: first, draft: drafts[first] },
        failure: { ...f }, rated, hold: false, rulings: [], revisions: [], resolution: null };
      issues.set(k, issue);
    }
    issue.revision_layer = revisionLayer;
    issue.hold ||= holdsSignOff(rated);
    for (const r of ruling) {
      issue.rulings.push({ seat: r.seat, layer: revisionLayer, pass, draft: drafts[pass], trigger,
        reason: r.reason ?? null, rated, holding: issue.hold, order: issue.rulings.length + 1 });
    }
  }

  function close(seat, id, pass, how, evidence, reference) {
    const issue = issues.get(key(seat, id));
    if (!issue || issue.resolution || !evidence || pass < issue.rulings.at(-1).pass) return;
    issue.resolution = { seat, pass, draft: drafts[pass], how, evidence, ...(reference ? { reference } : {}) };
  }

  // This is a union of obligations, never a new raise. A skipped owner
  // doesn't get credited with a second verdict or a second contribution.
  function include(failures, pass = null) {
    const result = [], used = new Set();
    function add(f, issue) {
      const k = key(f.lab, f.id);
      if (used.has(k)) return;
      used.add(k);
      result.push({ ...f, severity: atRating(issue), revision_layer: issue.revision_layer,
        ...(active(issue) ? { holding: true } : {}) });
    }
    for (const f of failures) {
      const issue = issues.get(key(f.lab, f.id));
      if (!issue) result.push(f);
      else if (!issue.resolution) add(f, issue);
    }
    for (const row of issues.values()) {
      if (!row.resolution && (active(row) || row.rulings.at(-1).pass === pass)) add(row.failure, row);
    }
    return result;
  }

  function record() {
    return [...issues.values()].map(({ failure, ...row }) => ({
      ...row, version: CANDIDATE_RUN.version, problem: failure.problem,
      severity: atRating(row), holding: active(row), last_seen: seen.get(row.seat)?.draft ?? null,
    }));
  }

  return {
    blocks, sustain, include, record,
    wasHeld: (seat, id) => !!issues.get(key(seat, id))?.hold,
    any: () => [...issues.values()].some(active),
    onPass: pass => [...issues.values()].filter(i => i.rulings.at(-1).pass === pass),
    onSeat: seat => [...issues.values()].filter(i => i.seat === seat && active(i)),
    saw: (seat, draft, shown, pass) => seen.set(seat, { draft, shown, pass }),
    lastPass: seat => seen.get(seat)?.pass,
    lastShown: seat => seen.get(seat)?.shown,
    revise(pass, next, layer) {
      for (const issue of issues.values()) if (active(issue)) {
        issue.revisions.push({ pass, layer: layer ?? issue.revision_layer, from: drafts[pass], to: draftIdOf(next) });
      }
    },
    answer(seat, reply) {
      if (reply.effect === 'withdrawn' && reply.quoted === true) {
        close(seat, reply.id, reply.round, 'answer_back', reply.evidence, reply.quoted_ref);
      }
    },
    exchange: (seat, id, pass, reason) => close(seat, id, pass, 'exchange', reason),
  };
}
