// An internal proposal cannot authorize itself. The controller supplies the
// approved graph, current grants and exact packet separately from the request.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute, updateRoute, readRoute, omitted } from './route-store.js';
import { candidateRun } from './run-revision.js';
import { checkFunding } from './route-cost.js';
import { deliveryIssue, usableAnswer, received, breachOf } from './route-readiness.js';
export { deliveryIssue, usableAnswer, breachOf };
import { checkEnrolled, checkHistory } from './pilot-control.js';
import { completedSession } from './handling.js';
import { controlled } from './pilot-terms.js';

const named = s => typeof s === 'string' && s.trim() !== '';
const list = a => Array.isArray(a) && a.length > 0 && a.every(named) && new Set(a).size === a.length;
const stages = /^(?!.*\.\.)[a-z0-9][a-z0-9._-]{0,127}$/;
export const stepOf = (record, id) => record?.steps.find(s => s.request.id === id);
export const byStage = (record, stage) => record?.steps.find(s => s.request.choice.stage === stage);

export function checkRoute(route) {
  if (route?.funding) checkFunding(route);
  requireRoute(route && [route.run, route.scope, route.grant, route.seed, route.method?.id, route.method?.version].every(named)
    && list(route.roster) && route.decisions?.length && Array.isArray(route.decisions), 'Invalid route');
  const ids = new Set(), labels = new Set();
  for (const { id, after, choices } of route.decisions) {
    requireRoute(named(id) && !ids.has(id) && Array.isArray(after) && after.every(k => ids.has(k))
      && Array.isArray(choices) && list(choices.map(c => c.branch)), 'Invalid decision');
    for (const c of choices) {
      requireRoute(named(c.stage) && stages.test(c.stage) && !labels.has(c.stage)
        && list(c.recipients) && c.recipients.includes(c.actor) && c.recipients.every(a => route.roster.includes(a))
        && list(c.channels) && c.channels.every(x => ['file', 'mcp', 'internal'].includes(x))
        && named(c.purpose) && named(c.stop) && Number.isSafeInteger(c.bound) && c.bound >= 0 && (route.funding || c.bound === 0)
        && Array.isArray(c.inputs) && c.inputs.every(r => named(r.id) && named(r.version)), 'Invalid choice');
    }
    ids.add(id);
    for (const c of choices) labels.add(c.stage);
  }
  return route;
}

export function checkPin(route, context) {
  requireRoute(candidateRun(context?.runRevision) && same(context.supported, route.method), 'Unsupported pinned method');
  const a = route.funding ? context.refresh?.() : context.authority;
  if (route.funding) requireRoute(a?.approvedRoute === digest(route), 'Unapproved route or terms');
  const compact = route.creative?.flash ?? route.solo;
  if (compact) requireRoute(a?.approvedCommon === compact.common,
    'Unconfirmed compact inputs');
  requireRoute(a?.run === route.run && a.scope === route.scope && a.grant === route.grant && !a.revoked, 'Changed authority');
  if (controlled(route)) requireRoute(!context.signal?.aborted, 'Aborted pilot');
  checkEnrolled(route, a);
  return a;
}

export function checkAuthority(route, context, choice, channel) {
  const a = checkPin(route, context);
  verifyAccess(a, choice, channel);
}

export function verifyAccess(a, choice, channel) {
  requireRoute(choice.channels.includes(channel) && a.channels.includes(channel), 'Denied channel');
  requireRoute(choice.recipients.every(who => a.recipients.includes(who) &&
    choice.inputs.every(ref => a.sources.some(s => s.id === ref.id && s.version === ref.version
      && s.to.includes(who) && s.purposes.includes(choice.purpose)))), 'Denied evidence or recipient');
}

// Reading an integrated draft depends on the evidence already used. A
// matching route hash alone does not establish that the current grant still
// covers the sources, purposes, recipients and actual channels in that draft.
export function checkRecordAccess(record, context) {
  const grant = checkPin(record.route, context);
  if (controlled(record.route)) checkHistory([record]);
  if (!record.route.creative) return;
  for (const { request, execution } of record.steps) verifyAccess(grant, request.choice, execution.channel);
  if (generatedCore(record)?.execution.confirmation) checkCoreApproval(record, context);
}

// A handler's generated criteria are a proposal until confirmed for this
// run, brief and sealed set of readings. Never send those readings to the
// criteria writer. The controller checks a reference, not a participant vote.
function generatedCore(record) {
  return record.route.creative && record.steps.find(s => {
    const { frame, answer } = s.execution;
    return answer && frame?.role === 'core' && !frame.rule.fixed.length;
  });
}

export function coreReference(record) {
  const step = generatedCore(record);
  if (!step) return null;
  const { execution: e, request: { id } } = step;
  const earlier = record.route.decisions.find(d => d.id === id).after.map(k => {
    const answer = stepOf(record, k)?.execution.answer;
    requireRoute(answer && answer.hash === digest(answer.text), 'Missing reading');
    return [k, answer.hash];
  });
  requireRoute(!e.conflict && e.answer.hash === digest(e.answer.text) && !deliveryIssue(e)
    && (completedSession(step) || e.attempts.at(-1)?.settlement?.exposure === 'delivered'), 'Unconfirmed delivery');
  return digest([digest(record.route), id, earlier, e.answer.hash]);
}

// Recheck a previous approval at every use. In particular a revoked
// decision cannot be restored by reopening an approved-looking file.
export function checkCoreApproval(record, context) {
  const step = generatedCore(record);
  if (!step) return;
  const saved = step.execution.confirmation;
  requireRoute(saved && saved === coreReference(record) && context.approvedCore?.(saved) === true,
    'Unconfirmed criteria');
}

export function confirmCore(dir, context) {
  updateRoute(dir, context, record => {
    requireRoute(!record.cancelled && !record.paused && !breachOf(record), 'Stopped route');
    checkRecordAccess(record, context);
    const step = generatedCore(record);
    requireRoute(step, 'Missing generated criteria');
    if (!step.execution.confirmation) {
      const key = coreReference(record);
      requireRoute(context.approvedCore?.(key) === true, 'Unconfirmed criteria');
      step.execution.confirmation = key;
    }
  });
}

export function pinRoute(dir, context, route) {
  checkRoute(route);
  const rights = checkPin(route, context);
  checkEnrolled(route, rights, dir);
  updateRoute(dir, context, record => { record.route = route; }, { create: true });
}

export function reconcileDelivery(record, execution) {
  const issue = deliveryIssue(execution);
  if (issue) record.breach ??= issue;
}

// A selected branch replaces all its alternatives. A possible send and a
// missing response are independent obligations. No receipt proves settlement.
export function remainingWork(record) {
  const { route } = record;
  const pending = [], ready = [], unresolved = [];
  const completed = id => {
    if (omitted(record, id)) return true;
    const e = stepOf(record, id)?.execution;
    return usableAnswer(record, e);
  };
  const core = generatedCore(record);
  const awaiting = core && !core.execution.confirmation;
  const stopped = !!(record.cancelled || record.paused || breachOf(record) || awaiting);
  for (const { id, after } of route.decisions) {
    if (omitted(record, id)) continue;
    const execution = stepOf(record, id)?.execution;
    const uncertain = execution?.attempts.filter(a => a.settlement == null || a.dispute) ?? [];
    unresolved.push(...uncertain.map(a => ({ id, attempt: a.id, exposure: a.exposure,
      held: a.dispute ? a.dispute.remaining : a.held,
      ...(a.dispute?.exactRemaining && { exactHeld: a.dispute.exactRemaining }) })));
    if (received(record, execution)) continue; // An unsettled charge is in unresolved, never request the answer twice.
    pending.push(id);
    const last = execution?.attempts.at(-1);
    const due = !last || (last.settlement?.exposure !== 'unknown'
      && ['failed', 'unusable', 'absent'].includes(last.settlement?.outcome)
      && last.index < stepOf(record, id).request.choice.cost.attempts);
    if (!stopped && !execution?.conflict && !uncertain.length && due && after.every(completed)) ready.push(id);
  }
  return { pending, ready, unresolved, ...(awaiting && { confirmation: core.request.id }),
    complete: !stopped && !pending.length && !unresolved.length };
}

export function decideStep(dir, context, request, channel, packet, prepare = null) {
  return updateRoute(dir, context, record => {
    const { route } = record;
    const spec = route.decisions.find(d => d.id === request.id);
    const prior = stepOf(record, request.id);
    const work = remainingWork(record);
    let choice;
    try {
      requireRoute(!record.cancelled, 'Cancelled route');
      requireRoute(!record.paused && !breachOf(record), 'Stopped route');
      choice = spec?.choices.find(c => same(c, request.choice));
      requireRoute(choice && same(request, { id: spec.id, choice }), 'Unapproved request');
      checkAuthority(route, context, choice, channel);
      if (!prior) checkCoreApproval(record, context);
      requireRoute(packet && named(packet.fingerprint) && /^[a-f0-9]{64}$/.test(packet.hash), 'Invalid packet');
      if (route.creative) requireRoute(prepare && context.verifyPacket?.(record, request, packet) === true,
        'Unverified proposal packet');
      if (prior) {
        requireRoute(same(prior.request, request) && same(prior.decision.packet, packet), 'Decision already pinned');
        return prior.decision;
      }
      requireRoute(work.ready.includes(request.id), 'Missing predecessor');
    } catch (e) {
      if (!e.reason) throw e;
      // Preserve the refusal without copying a forbidden source into the record.
      const refused = { accepted: false, id: spec?.id ?? null, requestHash: digest(request), reason: e.reason };
      if (!record.refusals.some(r => same(r, refused))) record.refusals.push(refused);
      return refused;
    }
    const decision = { accepted: true, id: spec.id, branch: choice.branch, packet, pending: work.pending,
      grant: route.grant, scope: route.scope, bound: choice.bound };
    const execution = { attempts: [], channel, answer: null };
    if (prepare) prepare(execution, decision);
    record.steps.push({ request, decision, execution });
    return decision;
  });
}

// Resuming can never reselect a branch or fall back to today's method.
export function recoverStep(dir, context, id) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  requireRoute(step && !record.cancelled && !step.execution.conflict, 'Unavailable step');
  checkAuthority(record.route, context, step.request.choice, step.execution.channel);
  return { step, work: remainingWork(record) };
}

export function cancelRoute(dir, context) {
  const changed = updateRoute(dir, context, record => {
    requireRoute(context.authority?.run === record.route.run && context.authority.scope === record.route.scope
      && context.authority.grant === record.route.grant, 'Wrong run');
    if (record.cancelled) return false;
    record.cancelled = true;
    return true;
  });
  if (changed) context.abort?.();
}
