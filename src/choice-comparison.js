// Describe alternatives in an already reviewed index. No parsing of the
// prose, synthesis of work or claim that two examples are equivalent.
// Only the owner projection can supply the checked index from a run.
import { pathOf } from './reviewed-paths.js';
import { requireRoute as need } from './route-store.js';

function details(index, criteria, path) {
  const { id, kind, reason, use, options, proof, standing = [] } = path;
  const parts = use.map(key => index.parts.find(p => p.id === key));
  // Every implemented check appears, even one the author did not cite
  // as proof of coverage. Advice demonstrates no construction obligation.
  const tests = new Map();
  for (const p of parts) for (const key of p.tests) tests.set(key, p.id);
  if (kind === 'advice') for (const key of proof) tests.set(key, null);
  const cited = new Set(proof);
  const covered = new Set(index.examples.filter(t => cited.has(t.id)).map(t => t.criterion));
  const choice = { id, kind, reason, use, options, defaults: path.defaults ?? {},
    uncited: criteria.map((_, i) => 'C' + (i + 1)).filter(key => !covered.has(key)),
    ...(kind === 'advice' && { advice: { steps: path.advice, limits: path.limits,
      reconsider: path.reconsider, incomplete: !!path.missing?.length } }) };
  const links = key => tests.has(key) ? { part: tests.get(key), cited: cited.has(key),
    standing: standing.filter(s => s.test === key).map(s => s.id) } : null;
  return { choice, parts: new Set(use), verify: new Set(parts.flatMap(p => p.verify)), links };
}

function difference(rows, before, after) {
  const removed = [], kept = [], added = [];
  for (const row of rows) {
    if (before(row)) (after(row) ? kept : removed).push(row);
    else if (after(row)) added.push(row);
  }
  return { removed, kept, added };
}

export function comparePaths(index, criteria, from, to) {
  const a = pathOf(index, from), b = pathOf(index, to);
  need(a && b && a !== b, 'Choose two different reviewed paths');
  const first = details(index, criteria, a), next = details(index, criteria, b);
  const parts = index.parts.map(({ id, entry, work, reason, needs, excludes, tests, option }) =>
    ({ id, entry, work, reason, needs, excludes, tests, option: option ?? null }));
  const examples = index.examples.map(({ id, criterion, action, expect }) => ({
    id, criterion, action, expect, before: first.links(id), after: next.links(id),
  }));
  const work = difference(parts, p => first.parts.has(p.id), p => next.parts.has(p.id));
  const checks = difference(examples, t => t.before, t => t.after);
  const verify = difference(new Set([...first.verify, ...next.verify]), v => first.verify.has(v), v => next.verify.has(v));
  // Group by exact criterion only. An alternative check for C2 can
  // exercise a different failure. Never infer that a lost check survives.
  const lost = new Set(checks.removed.map(t => t.criterion));
  const alternatives = criteria.flatMap((_, i) => {
    const criterion = 'C' + (i + 1);
    if (!lost.has(criterion)) return [];
    const others = examples.filter(t => t.criterion === criterion && t.after);
    return others.length ? [{ criterion, checks: others.map(t => t.id) }] : [];
  });
  return { from: first.choice, to: next.choice, work, checks, verify, alternatives };
}

export function compareChoices(index, criteria, ref, selection, pair) {
  const from = pair?.from ?? selection ?? index.recommended;
  const others = pair ? [pair.to] : index.paths.map(p => p.id).filter(id => id !== from);
  return { ref, recommendation: index.recommended, selection, criteria,
    comparisons: others.map(to => comparePaths(index, criteria, from, to)) };
}
