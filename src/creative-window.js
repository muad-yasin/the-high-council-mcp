// A single pre-priced, bounded interaction after the sealed returns.
// Deciding to use it conveys neither authority over a different recipient
// nor permission to pass an earlier private draft to anyone.
import { digest, updateRoute, requireRoute as need } from './route-store.js';
import { stepOf, checkPin, checkAuthority, remainingWork } from './route-decision.js';
import { quotation, units } from './route-cost.js';
import { secretShapesIn } from './outbound-scan.js';

const reasons = ['settled', 'pass', 'insufficient', 'owner', 'declined', 'expired', 'no_authority'];
const named = s => typeof s === 'string' && s.trim().length > 0;
const fields = ['question', 'decision', 'gain', 'rival', 'stop'];

export function withWindow(plan, terms) {
  if (!terms) return plan;
  const { mode, first, calls, until, maximum, duration, source } = terms;
  const pair = mode === 'parallel' || mode === 'successive';
  const single = mode === 'explain' || mode === 'challenge';
  need((pair || single || mode === 'one') && ['x', 'y'].includes(first) && calls === (pair ? 2 : 1)
    && units(maximum) && units(duration) && duration > 0 && units(until)
    && (single ? /^develop-[1-5]$/.test(source) : source === undefined), 'Invalid window');
  const actors = [first, first === 'x' ? 'y' : 'x'];
  const focus = plan.steps.find(s => s.id === source);
  const added = [];
  for (let i = 0; i < calls; i++) {
    const actor = single ? focus.actor : plan.origin[actors[i]];
    const read = single
      ? [source, ...(mode === 'explain' ? [] : ['synthesis-' + first])]
      : actors.map(a => 'synthesis-' + a);
    const follow = i === 1 && mode === 'successive';
    if (follow) read.push(added[0].id);
    added.push({ id: 'focus-' + (i + 1), role: 'collaboration', actor, participant: true,
      after: follow ? [added[0].id] : plan.last, read: ['core', ...read],
      detail: { position: i + 1, mode } });
  }
  return { ...plan, steps: [...plan.steps, ...added], last: added.map(s => s.id),
    window: { mode, first, calls, until, maximum, duration, ...(source && { source }),
      stages: added.map(s => s.id), recipients: added.map(s => s.actor) } };
}

export function checkWindow(route) {
  const grant = route.creative?.window;
  if (!grant) return;
  const all = route.decisions.filter(d => d.optional);
  const q = all.map(d => quotation(d.choices[0].cost));
  need(all.length === grant.calls && q.every(Boolean) && q.reduce((n, c) => n + c.maximum, 0) <= grant.maximum
    && q.reduce((n, c) => n + c.worstDuration, 0) <= grant.duration
    && grant.until <= route.funding.until && grant.until > route.funding.from, 'Unfunded collaboration');
}

function openQuestion(record, context, now) {
  const grant = record.route.creative.window;
  const sources = ['synthesis-x','synthesis-y'].map(id => {
    const { answer } = stepOf(record, id).execution;
    return { id, hash: answer.hash, value: JSON.parse(answer.text) };
  });
  const basis = { terms: grant, sources: sources.map(({ id, hash }) => ({ id, hash })) };
  if (sources.some(s => s.value.pass)) return { ...basis, reason: 'pass' };
  const proposal = context.interaction?.(structuredClone(sources)) ?? { reason: 'declined' };
  if (reasons.includes(proposal.reason)) return { ...basis, reason: proposal.reason };
  need(fields.every(k => named(proposal[k])) && Object.keys(proposal).every(k => fields.includes(k))
    && !secretShapesIn(JSON.stringify(proposal), { exemptReservedHosts: true }).length, 'Unbounded question');
  const ref = digest([record.route.run, basis, proposal]);
  if (context.permitWindow?.(ref) !== true) return { ...basis, reason: 'no_authority' };
  return { ...basis, proposal: structuredClone(proposal), ref, opened: now };
}

// Close a genuinely unused grant without manufacturing a turn, exposure
// or pass. Once a send is possible, only reconciliation may release it.
export function resolveWindow(dir, context, id) {
  return updateRoute(dir, context, record => {
    const { route } = record;
    const terms = route.creative.window;
    const i = terms.stages.indexOf(id);
    need(i >= 0 && !record.paused && !record.cancelled && !record.breach, 'Stopped route');
    checkPin(route, context);
    if (record.omissions?.some(o => o.id === id)) return false;
    if (stepOf(record, id)) return true;
    const c = route.decisions.find(d => d.id === id).choices[0];
    need(remainingWork(record).ready.includes(id), 'Missing predecessor');
    const now = context.now?.() ?? Date.now();
    const expired = !units(now) || now + c.cost.duration > terms.until;
    record.window ??= expired ? { reason: 'expired', terms } : openQuestion(record, context, now);
    const w = record.window;
    let reason = w.reason;
    if (i > 0 && !reason) {
      const earlier = stepOf(record, terms.stages[i - 1])?.execution.answer;
      need(earlier, 'Missing first response');
      const value = JSON.parse(earlier.text);
      if (value.pass || value.settled) reason = value.pass ? 'pass' : 'settled';
    }
    if (!reason && (expired || now + c.cost.duration > w.opened + terms.duration)) reason = 'expired';
    if (!reason && context.permitWindow?.(w.ref) !== true) reason = 'no_authority';
    if (!reason) {
      checkAuthority(route, context, c, 'mcp');
      return true;
    }
    w.reason = reason;
    record.omissions ??= [];
    for (const future of terms.stages.slice(i)) {
      need(!stepOf(record, future), 'Reconcile prior work');
      record.omissions.push({ id: future, reason });
    }
    return false;
  });
}
