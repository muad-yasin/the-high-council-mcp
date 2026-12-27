// Candidate-only accounting. The route snapshot is the reservation journal.
// A shared grant names a closed set of sibling runs. Take its lock first,
// then the ordinary run lock, and commit only one file per operation.
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { acquireRunLock, ownsRunLock } from './run-lock.js';
import { breachOf, reconcileDelivery, checkAuthority, checkCoreApproval, checkPin, remainingWork, stepOf } from './route-decision.js';
import { checkPublication } from './atomic-publication.js';
import { ROUTE_DIR, digest, requireRoute as need, readRoute, readRegular, updateRoute } from './route-store.js';
import { applies, balances, checkFunding, attemptTotals, quotation, routeQuote, units, UNIT } from './route-cost.js';
import { promptSha256Of } from './cache-integrity.js';
import { verifyAllowance } from './flash-allowance.js';
import { wouldBreach } from './cost.js';
import { controlled } from './pilot-terms.js';
import { sessionStep, sessionSummary, SESSION } from './handling.js';
import { invoiceStatus, pilotAccounts } from './pilot-invoice.js';
import { claimPilot, recallPilot, billProof, checkPilotFolder, checkSessionAccess, sessionStamp } from './pilot-control.js';

const groupFile = '.council-grant.lock';
const clock = ctx => {
  const now = ctx.now ? ctx.now() : Date.now();
  need(units(now) && now <= 8.64e15, 'Invalid clock');
  return now;
};

function members(dir, record) {
  const { route } = record;
  const funding = checkFunding(route);
  const records = [record];
  need(realpathSync(dir) === resolve(dir), 'Unsafe member');
  for (const run of funding.members) {
    if (run === route.run) continue;
    const path = join(dirname(resolve(dir)), run);
    need(realpathSync(path) === path, 'Unsafe member');
    const other = readRoute(path);
    need(other?.route?.grant === route.grant && same(other.route.funding, funding), 'Incompatible member');
    checkFunding(other.route);
    records.push(other);
  }
  return records;
}

function transact(dir, context, change) {
  const initial = readRoute(dir)?.route;
  need(initial?.funding, 'No experimental grant');
  const parent = dirname(resolve(dir));
  const unlock = initial.funding.members.length > 1 ? acquireRunLock(parent, { file: groupFile }) : null;
  try {
    return updateRoute(dir, context, record => {
      need(same(record.route, initial), 'Changed route');
      checkPilotFolder(record.route, dir);
      const result = change(record);
      need(!unlock || ownsRunLock(parent, unlock, groupFile), 'Lost grant lock');
      return result;
    });
  } finally { unlock?.(); }
}

function evidence(record, context, id) {
  const { authority } = context;
  const step = stepOf(record, id);
  need(step && authority?.run === record.route.run && authority.scope === record.route.scope
    && authority.grant === record.route.grant, 'Wrong attempt context');
  return step;
}

const ongoing = records => records.some(breachOf);

// The group lock is held by the caller. Check before accepting the text
// as well as when posting the charge. One generation pays for one turn.
export function verifyInvoice(dir, record, details, attempt, paid, text) {
  const step = record.steps.find(s => s.execution.attempts.includes(attempt));
  need(step, 'Unknown pilot attempt');
  billProof(details, attempt, paid, text, { run: record.route.run, route: record.route, choice: step.request.choice });
  for (const other of members(dir, record)) for (const s of other.steps) for (const a of s.execution.attempts)
    need((other.route.run === record.route.run && a.id === attempt.id)
      || a.settlement?.details?.id !== details.id, 'Duplicate pilot receipt');
}

// The second fact (charge or answer) can stop the group. Serialize both
// writers with a sibling's last admission check, in the same lock order.
export function updateReceipt(dir, context, change) {
  return readRoute(dir)?.route.funding ? transact(dir, context, change) : updateRoute(dir, context, change);
}

function activeWindow(route, cost, now) {
  const { funding } = route;
  need(now >= funding.from && now + cost.duration <= funding.until, 'Grant expired or insufficient time');
  need(now >= cost.tariff.asOf && now + cost.duration <= cost.tariff.until, 'Price expired');
  need(cost.depth <= funding.depth, 'Depth limit');
}

// Repeat the live checks at the disclosure boundary, including the parent.
// Reading a receipt after expiry confers no permission to ask again.
function conditional(record, context, step, now) {
  if (step.request.choice.cost.kind !== 'optional' || !record.route.creative) return;
  const w = record.window;
  need(w && !w.reason && w.terms.stages.includes(step.request.id)
    && now + step.request.choice.cost.duration <= Math.min(w.terms.until, w.opened + w.terms.duration)
    && context.permitWindow?.(w.ref) === true, 'Window closed');
}

// A non-billable client action still needs the entire pair to be
// authorized, funded and within its protected time allowance.
export function handleSession(dir, record, context, step, action) {
  const { route } = record;
  const e = step.execution;
  const h = e.handling;
  need(sessionStep(route, step) && !record.paused && !record.cancelled && !e.attempts.length
    && !e.issued && !e.repair && e.channel === 'mcp' && !e.conflict, 'Unavailable session stage');
  checkAuthority(route, context, step.request.choice, 'mcp');
  checkCoreApproval(record, context);
  checkSessionAccess(route);
  const group = members(dir, record);
  // A retry or late copy can arrive while a different session stage is
  // open. Revalidate that outstanding stage without issuing a new one.
  const active = action === 'submit' && e.answer
    ? record.steps.find(s => sessionStep(route,s) && !s.execution.answer && s.execution.handling)
    : step;
  const window = verifyAllowance(group,context,clock(context),active?.execution.handling?.id ?? null,dir);
  if (action === 'submit') {
    need(h && !context.invoice && !context.switchFromFile, 'Read the assigned session stage first');
    return window;
  }
  need(!e.answer && remainingWork(record).ready.includes(step.request.id), 'Session stage unavailable');
  const problem = checkPublication(dir, join(dir, ROUTE_DIR));
  need(!problem, problem);
  if (!h) {
    const opened = sessionStamp(record, step, 'session-open', {}, window);
    e.handling = { id: opened.body.challenge.id, packet: step.decision.packet.hash,
      inputBytes: Buffer.byteLength(e.prompt.system) + Buffer.byteLength(e.prompt.user),
      opened, resumptions: [] };
  } else if (action === 'resume') {
    h.resumptions.push(sessionStamp(record, step, 'session-resume',
      { prior: digest(h.resumptions.at(-1) ?? h.opened) }, window));
  } else {
    need(window.now <= h.opened.body.now + step.request.choice.cost.duration, 'Session time exhausted');
  }
}

export function fundedRequest(dir, context, inspect) {
  return transact(dir, context, record => {
    const group = members(dir, record);
    need(!ongoing(group), 'Reconciliation required');
    const { step, request } = inspect(record);
    if (sessionStep(record.route, step)) {
      handleSession(dir,record,context,step,context.resuming ? 'resume' : 'view');
      return request;
    }
    checkCoreApproval(record, context);
    const now = clock(context);
    activeWindow(record.route, step.request.choice.cost, now);
    if (controlled(record.route)) need(!step.execution.issued, 'Pilot request already issued');
    verifyAllowance(group,context,now,step.execution.attempts.at(-1)?.id,dir);
    conditional(record, context, step, now);
    // A prior issued ticket may still bring evidence after a provider
    // reports failure. Record the attempt and exact channel before return.
    step.execution.issued = { id: step.execution.attempts.at(-1).id, ticket: digest(request.ticket),
      ...(request.answerWith.file && { file: request.answerWith.file }) };
    return request;
  });
}

// The solo control has no public ticket. Persist the exact local issue
// under the same grant lock as the Council, so a later receipt can be
// matched after a restart without constructing or disclosing a new prompt.
export function issueSoloFixture(dir, context, id, attemptId, sent) {
  transact(dir, context, record => {
    const group = members(dir, record);
    const step = evidence(record, context, id);
    const { request: { choice }, execution } = step;
    const attempt = execution.attempts.at(-1);
    need(record.route.solo && (record.route.solo.rehearsal === 'local-only-1' || controlled(record.route)) && execution.channel === 'internal'
      && !execution.issued && !execution.answer && !execution.conflict && attempt && !attempt.settlement
      && attempt.id === attemptId && sent.label === choice.stage
      && promptSha256Of(sent.system, sent.user) === attempt.packet, 'Invalid solo issue');
    checkAuthority(record.route, context, choice, execution.channel);
    const now = clock(context);
    activeWindow(record.route, choice.cost, now);
    verifyAllowance(group, context, now, attemptId, dir);
    execution.issued = { id: attemptId, label: sent.label, system: sent.system, user: sent.user };
  });
}

// Save the identity while both locks are held. Nobody can cross the
// external boundary until that write, the directory sync, the second
// authorization and the separate confirmation have all succeeded.
function pendingWire(record, context, id, wire) {
  const { route } = record;
  const { request: { choice }, execution } = evidence(record, context, id);
  const attempt = execution.attempts.at(-1);
  need(controlled(route) && attempt && !attempt.issue && !attempt.settlement && !execution.answer
    && execution.issued?.id === attempt.id && wire.attempt === attempt.id
    && wire.grant === digest(route) && wire.run === route.run && wire.label === choice.stage
    && wire.packet === attempt.packet && wire.maximum === attempt.held, 'Unissued or repeated request');
  return { attempt, choice, execution };
}

export function sealIssue(dir, context, id, wire) {
  const identity = digest(wire);
  function checked(record, initial) {
    const { route } = record;
    const { attempt, choice, execution } = pendingWire(record, context, id, wire);
    need((initial ? !attempt.identity : attempt.identity === identity) && digest(wire) === identity,
      'Unissued or repeated request');
    checkAuthority(route, context, choice, execution.channel);
    const group = members(dir, record);
    const { now, duration, latestStart } = verifyAllowance(group, context, clock(context), attempt.id, dir);
    activeWindow(route, choice.cost, now);
    need(digest(wire) === identity, 'Changed request');
    if (initial) {
      attempt.identity = identity;
      return;
    }
    attempt.issue = claimPilot(route, wire, now, latestStart, duration);
    need(digest(wire) === identity && attempt.issue.body.challenge.identity === identity, 'Changed request');
    return structuredClone(attempt.issue.body.challenge);
  }
  transact(dir, context, record => checked(record, true));
  return transact(dir, context, record => checked(record, false));
}

// For an older checkpoint with the same issued ticket, only an
// independently attested issue can supply a missing identity. There
// is no negative proof here and therefore no release or reissue.
export function recoverIssueProof(dir, context, id, wire) {
  return transact(dir, context, record => {
    const { execution } = evidence(record, context, id);
    const a = execution.attempts.at(-1);
    const identity = digest(wire);
    need(controlled(record.route) && a && !a.settlement && !execution.answer
      && execution.issued?.id === a.id && wire.attempt === a.id
      && wire.grant === digest(record.route) && wire.run === record.route.run && wire.packet === a.packet
      && wire.maximum === a.held && (!a.identity || a.identity === identity), 'Unmatched issue');
    const proof = recallPilot(record.route, { ...a, identity });
    if (proof) {
      a.identity = identity;
      a.issue = proof;
    }
    return { identity, consumed: proof ? true : null, held: a.held };
  });
}

function admit(records, ctx, id, actual, dir) {
  const [record] = records;
  const { route } = record;
  const step = evidence(record, ctx, id);
  const { request: { choice }, execution, decision } = step;
  const { cost } = choice;
  const q = quotation(cost);
  need(cost.mode !== SESSION && q, 'Not a billable attempt');
  need(!record.cancelled && !record.paused, 'Stopped route');
  need(!ongoing(records), 'Reconciliation required');
  checkAuthority(route, ctx, choice, execution.channel);
  checkCoreApproval(record, ctx);
  need(!execution.answer && !execution.conflict, 'Turn already ended');
  need(!execution.attempts.some(a => !a.settlement), 'Reconcile prior work');
  need(execution.attempts.length < q.attempts, 'Attempt limit');
  need(remainingWork(record).ready.includes(id), 'Reconcile prior work');
  need(actual.index === execution.attempts.length + 1, 'Stale attempt');
  need(same(actual.seat, cost.seat) && actual.output === cost.output, 'Changed seat or effort');
  need(actual.fingerprint === decision.packet.fingerprint && typeof actual.system === 'string'
    && typeof actual.user === 'string' && promptSha256Of(actual.system, actual.user) === decision.packet.hash,
    'Changed input');
  const bytes = Buffer.byteLength(actual.system) + Buffer.byteLength(actual.user);
  need(bytes <= cost.input, 'Input too long');
  const now = clock(ctx);
  activeWindow(route, cost, now);
  verifyAllowance(records,ctx,now,null,dir);
  conditional(record, ctx, step, now);
  const before = balances(records, { run: route.run, id });
  for (const b of before.filter(l => applies(l, route.run, choice))) {
    need(!b.overflow, 'Unrepresentable amount');
    need(b.cap > 0, 'Zero grant');
    need(b.active < b.concurrent, 'Concurrency limit');
    need(b.callsUsed + b.finishCalls < b.calls, 'Call limit');
    need(b.available >= q.expected, 'Expected amount not covered');
    // Use the ordinary expected-cost gate in integer microdollars before
    // applying the stricter whole-path and outstanding-request constraints.
    if (controlled(route)) need(!wouldBreach({ spent: b.spent + b.held, cap: b.cap,
      projected: q.expected }).breach, 'Pilot spending limit');
    need(b.available >= q.bound, 'Strict amount not covered');
    need(b.free >= q.bound, 'Completion reserve');
  }
  return { choice, execution, decision, q, now, bytes };
}

export function reserveAttempt(dir, context, id, actual) {
  return transact(dir, context, record => {
    let checked;
    try {
      checked = admit(members(dir, record), context, id, actual, dir);
      if (record.route.creative || record.route.solo) {
        const problem = checkPublication(dir, join(dir, ROUTE_DIR));
        need(!problem, problem);
      }
      const { issued } = checked.execution;
      if (issued?.file) {
        const name = issued.file;
        const label = checked.choice.stage;
        need(name.startsWith(label + '.') && /^[a-f0-9]{64}\.reply$/.test(name.slice(label.length + 1)),
          'Invalid return path');
        const text = readRegular(join(dir, name));
        need(text === null || checked.execution.quarantine.some(q => q.via === name && q.hash === digest(text)),
          'Collect prior answer');
      }
    }
    catch (e) {
      if (!e.reason) throw e;
      const denied = { accepted: false, id: stepOf(record, id)?.request.id ?? null, reason: e.reason };
      if (!record.refusals.some(r => same(r, denied))) record.refusals.push(denied);
      return denied;
    }
    const { choice, execution, decision, q, now, bytes } = checked;
    const index = execution.attempts.length + 1;
    const attempt = { id: 'a-' + digest([record.route.run, id, decision, index]).slice(0, 32),
      index, at: now, expected: q.expected, held: q.bound, inputBytes: bytes,
      packet: decision.packet.hash, channel: execution.channel,
      exposure: 'possible', settlement: null };
    execution.attempts.push(attempt);
    if (execution.prompt) execution.epoch++; // no previous file or ticket can answer this attempt
    return { accepted: true, attempt: structuredClone(attempt), seat: choice.cost.seat };
  });
}

// An incompatible bill cannot replace the original or clear the
// balance. Allow for both invoices until independent reconciliation.
function dispute(record, a, cost, settlement, other) {
  const first = invoiceStatus(cost, a.settlement.details);
  if (!other && first.consistent) return;
  const paid = a.settlement.units;
  const state = a.dispute ??= { expectedUsd: first.expectedUsd, remaining: 0, alternatives: [] };
  if (other) {
    if (state.alternatives.some(item => same(item.details, settlement.details))) return;
    state.alternatives.push(settlement);
  }
  const bills = [first, ...state.alternatives.map(item => invoiceStatus(cost, item.details))];
  if (bills.some(b => b.unknown)) state.unknown = true;
  // Each additional independent debit may stand. A later one cannot
  // consume the part set aside for an earlier contradictory amount.
  const possible = bills.reduce((n, item) => n + BigInt(item.upper), 0n);
  const remaining = (possible > BigInt(a.held) ? possible : BigInt(a.held)) - BigInt(paid);
  if (remaining > BigInt(Number.MAX_SAFE_INTEGER)) {
    state.remaining = null;
    state.exactRemaining = String(remaining);
  } else state.remaining = Number(remaining);
  record.breach = { attempt: a.id, reason: other ? 'Conflicting settlement' : 'Inconsistent pilot charge',
    ...(other && { disputed: settlement }), expectedUsd: state.expectedUsd, remaining: state.remaining,
    ...(state.exactRemaining && { exactRemaining: state.exactRemaining }),
    ...(paid > a.held && { excess: paid - a.held }), ...(state.unknown && { unknown: true }) };
}

// The single-model route temporarily saves the reply with the
// settlement. Check authority here too so an expired recovery cannot
// silently become a usable answer after a later restart.
function mayStoreSolo(record, context, step, attempt) {
  if (record.cancelled || record.paused || breachOf(record)
    || (attempt.settlement && attempt.settlement.outcome !== 'answered')) return false;
  try {
    checkAuthority(record.route, context, step.request.choice, step.execution.channel);
    return true;
  } catch {
    // The independently verified debit still needs to be recorded.
    return false;
  }
}

function duplicateDebit(record, prior, next) {
  if (same(prior, next)) return true;
  // Denial of current permission may change disposition on replay.
  // Never downgrade the original or treat its invoice as a second debit.
  return controlled(record.route) && next.outcome === 'unusable' && prior.outcome === 'answered'
    && prior.units === next.units && prior.exposure === next.exposure && same(prior.details, next.details);
}

// A verified receipt can arrive after cancellation or grant expiry. Accounting
// never needs a new dispatch grant. The controller supplies the actual charge
// and evidence, not the method's forecast or the mutable response file.
export function settleAttempt(dir, context, id, attemptId, receipt) {
  return transact(dir, context, record => {
    const { execution } = evidence(record, context, id);
    const attempt = execution.attempts.find(a => a.id === attemptId);
    need(attempt && receipt?.packet === attempt.packet && units(receipt.units)
      && ['delivered', 'none', 'unknown'].includes(receipt.exposure)
      && ['answered', 'failed', 'unusable', 'absent', 'awaiting'].includes(receipt.outcome)
      && (receipt.exposure !== 'none' || (!receipt.units && receipt.outcome === 'failed'))
      && (receipt.outcome !== 'answered' || receipt.exposure === 'delivered'), 'Invalid settlement');
    const { units: paid, exposure, outcome } = receipt;
    const settlement = { units: paid, exposure, outcome };
    let blocked = false;
    if (record.route.creative?.rehearsal || record.route.solo?.rehearsal) {
      const { details } = receipt, seat = stepOf(record,id).request.choice.cost.seat;
      need(details && details.provider===seat.provider && details.host===seat.host && details.model===seat.model
        && /^[a-f0-9]{64}$/.test(details.identity) && /^[A-Za-z0-9_.:-]{1,100}$/.test(details.id)
        && (details.usage===null || ['input','output','thinking','cacheRead','cacheWrite'].every(k=>units(details.usage[k])))
        && (outcome!=='answered' || details.usage), 'Missing fixture billing');
      if (controlled(record.route)) {
        const accepted = execution.answer?.text ?? receipt.result?.text;
        if (outcome === 'answered') need(typeof accepted === 'string', 'Missing pilot text');
        verifyInvoice(dir, record, details, attempt, paid, outcome === 'answered' ? accepted : undefined);
        if (record.route.solo && outcome === 'answered'
          && !mayStoreSolo(record, context, stepOf(record, id), attempt)) {
          blocked = true;
          settlement.outcome = 'unusable';
        }
      }
      settlement.details = structuredClone(details);
    }
    if (receipt.result) {
      need(execution.channel === 'internal' && ['answered', 'unusable'].includes(outcome)
        && typeof receipt.result.text === 'string', 'Invalid delivery');
      if (!blocked) settlement.resultHash = digest(receipt.result);
    }
    if (attempt.settlement) {
      if (duplicateDebit(record, attempt.settlement, settlement)) {
        attempt.duplicates = (attempt.duplicates ?? 0) + 1;
        return blocked ? 'halt' : 'duplicate';
      }
      if (controlled(record.route)) dispute(record, attempt, stepOf(record,id).request.choice.cost, settlement, true);
      else record.breach = { attempt: attemptId, reason: 'Conflicting settlement', disputed: settlement };
      return 'conflict';
    }
    attempt.settlement = settlement;
    if (!blocked && receipt.result) {
      attempt.result = receipt.result;
      attempt.resultHash = settlement.resultHash;
    }
    attempt.exposure = exposure;
    attempt.closed = clock(context);
    reconcileDelivery(record, execution);
    if (paid > attempt.held) {
      record.breach = { attempt: attemptId, reason: 'Charge exceeded bound', excess: paid - attempt.held };
    }
    if (controlled(record.route)) dispute(record, attempt, stepOf(record,id).request.choice.cost, settlement, false);
    return blocked || record.breach ? 'halt' : 'settled';
  });
}

// Claiming delivery and accepting the text are separate recoverable acts.
// A caller must use the stage's own parser to establish usability first.
export function commitTurn(dir, context, id, attemptId, response, validate) {
  return transact(dir, context, record => {
    const { request: { choice }, execution } = evidence(record, context, id);
    const a = execution.attempts.find(t => t.id === attemptId);
    need(a && execution.channel === 'internal' && a.settlement?.outcome === 'answered'
      && a.exposure === 'delivered' && response.packet === a.packet && typeof response.text === 'string',
      'No matching delivery');
    need(!a.result || a.result.text === response.text, 'Changed delivery');
    const hash = digest(response.text);
    if (execution.answer?.hash === hash && execution.answer.attempt === attemptId) return 'duplicate';
    if (record.cancelled || execution.answer || breachOf(record)) {
      (execution.late ??= []).push({ hash, attempt: attemptId });
      return 'late';
    }
    checkAuthority(record.route, context, choice, execution.channel);
    need(validate(response.text, choice) === true, 'Invalid reply');
    execution.answer = { text: response.text, hash, actor: choice.actor, purpose: choice.purpose,
      attempt: attemptId, via: execution.channel };
    return 'accepted';
  });
}

// Private whole-route figures include the proposal turns missing from
// the ordinary stage list. This ledger replaces, never adds to, that sum.
export function routeAccounting(record, quote = routeQuote(record.route, record.steps)) {
  const { currency, unitsPerDollar, maximum, expected, completion, optional, calls } = quote;
  const attempts = record.steps.flatMap(s => s.execution.attempts);
  const totals = attemptTotals(attempts);
  need(!totals.overflow || breachOf(record), 'Unrepresentable amount');
  return { currency, unitsPerDollar, maximum, expected, completion, optional, calls,
    ...(quote.handlingSteps && { handlingSteps: quote.handlingSteps, handling: sessionSummary(record) }),
    attempts: attempts.length, ...totals };
}

export function grantStatus(dir) {
  const record = readRoute(dir);
  if (!record?.route.funding) return null;
  const records = members(dir, record);
  const attempts = record.steps.flatMap(s => s.execution.attempts.map(({ result, ...a }) => ({
    ...a, turn: s.request.id, stage: s.request.choice.stage, kind: s.request.choice.cost.kind,
    provider: s.request.choice.cost.seat.provider,
  })));
  const work = remainingWork(record);
  const limits = balances(records);
  const breach = records.map(breachOf).find(Boolean) ?? null;
  const quote = routeQuote(record.route, record.steps);
  const { spent, held, overflow } = routeAccounting(record, quote);
  return { ...work, complete: work.complete && !breach, ready: breach ? [] : work.ready,
    cancelled: !!record.cancelled, paused: !!record.paused, breach, attempts, limits,
    ...(controlled(record.route) && { account: pilotAccounts(attempts) }),
    ...(quote.handlingSteps && { handling: sessionSummary(record) }),
    spent, held, ...(overflow && { overflow }), countedUsd: overflow ? null : (spent + held) / UNIT, quote };
}

export function pauseGrant(dir, context, pause, reason = null) {
  return transact(dir, context, record => {
    checkPin(record.route, context);
    need(!record.cancelled && typeof pause === 'boolean', 'Stopped route');
    if (reason) {
      need(pause && (controlled(record.route) || (record.route.creative ?? record.route.solo)?.rehearsal==='local-only-1')
        && ['oversize','unpriced'].includes(reason), 'Invalid rehearsal pause');
      record.rehearsalStop = reason;
    } else if (!pause) delete record.rehearsalStop;
    record.paused = pause;
  });
}
