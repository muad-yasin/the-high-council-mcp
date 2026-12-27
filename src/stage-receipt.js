// Pin a pause once. Both the local inbox and a tool submission end here.
// The route file is the only commit point. Files named by an operator are
// untrusted input even after acceptance and are never replayed as evidence.
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { digest, hasRoute, readRegular, readRoute, requireRoute } from './route-store.js';
import { byStage, checkAuthority, checkPin, decideStep, breachOf, usableAnswer, reconcileDelivery } from './route-decision.js';
import { sessionStep, sessionPin } from './handling.js';
import { sessionStamp } from './pilot-control.js';
import { fundedRequest, handleSession, grantStatus, updateReceipt, verifyInvoice } from './route-budget.js';
import { promptSha256Of } from './cache-integrity.js';
import { secretShapesIn } from './outbound-scan.js';
import { acceptanceFor, REPAIR_KINDS } from './near-json.js';
import { answerShapeKindOf } from './stage-contract.js';
import { validateDeliverable } from './partial-deliverable.js';
import { words } from './ui/parse.js';
import { judgeRetagBatch } from './retag-pick.js';
import { acceptsCreative } from './creative-return.js';
import { sealed } from './run-state.js';
import { controlled } from './pilot-terms.js';

const fileOf = (stage, epoch, key) => epoch ? `${stage}.${key}.reply` : `${stage}.md`;
const ticketOf = (step, route) => {
  const { request, decision, execution: { channel, epoch } } = step;
  return digest([route.run, route.method, request, decision, channel, epoch]);
};

// For reconciling an already issued local request without reissuing it.
export function issuedTicket(record,step) {
  const ticket = ticketOf(step,record.route);
  requireRoute((record.route.creative?.rehearsal==='local-only-1' || controlled(record.route))
    && step.execution.issued?.ticket===digest(ticket),'Changed fixture ticket');
  return ticket;
}

function pinnedRepair(dir, stage, packet) {
  const marker = JSON.parse(readRegular(join(dir, `${stage}.repair.json`)));
  requireRoute(marker && !marker.accepted && REPAIR_KINDS.includes(marker.kind)
    && marker.inputsFingerprint === packet.fingerprint && marker.promptHash === packet.hash.slice(0, 16)
    && marker.repairOf?.startsWith(`originals/${stage}.`) && /^originals\/[a-z0-9_-]+\.\d+\.md$/.test(marker.repairOf)
    && lstatSync(join(dir, 'originals')).isDirectory(), 'Invalid repair source');
  const original = readRegular(join(dir, marker.repairOf));
  const usage = JSON.parse(readRegular(join(dir, `${stage}.usage.json`)));
  requireRoute(original && usage && Number.isFinite(usage.usd) && usage.usd >= 0
    && (!usage.promptHash || usage.promptHash === marker.promptHash)
    && (!usage.inputsFingerprint || usage.inputsFingerprint === marker.inputsFingerprint), 'Incomplete repair source');
  return { marker, original, usage };
}

export function pauseStage(dir, context, request, pause, fingerprint, channel) {
  const { label, system, user } = pause;
  requireRoute(label === request.choice.stage && typeof system === 'string' && typeof user === 'string'
    && ['mcp', 'file'].includes(channel), 'Wrong pause');
  const sustains = pause.partial?.severityRun?.sustains;
  const packet = { hash: promptSha256Of(system, user), fingerprint, repair: !!pause.repair,
    ...(pause.frame && { frame: digest(pause.frame) }),
    ...(pause.exchange && { exchange: digest(pause.exchange) }),
    details: digest([pause.askedFor, pause.textRequests, pause.repair, pause.retagBatch, sustains]) };
  return decideStep(dir, context, request, channel, packet, execution => {
    if (request.choice.frame) {
      const { role, prepared, read } = request.choice.frame;
      const frame = pause.frame;
      const omitted = frame?.omissions?.map(s => s.id) ?? [];
      requireRoute(frame?.role === role && (prepared ? frame.rule?.role === role : frame.rule === null)
        && digest(omitted) === digest(read.filter(k => omitted.includes(k)))
        && digest(frame.sources.map(s => s.id)) === digest(read.filter(k => !omitted.includes(k))), 'Missing exposure record');
      if (pause.exchange) {
        requireRoute(role === 'review' && /^(ldebate|lreply)-/.test(label), 'Invalid exchange evidence');
        execution.exchange = pause.exchange;
      }
      execution.frame = frame;
      execution.promptHash = packet.hash;
    }
    if (sustains?.length) execution.sustains = structuredClone(sustains);
    const repair = pause.repair ? pinnedRepair(dir, label, packet) : null;
    if (/^retag-pick-/.test(label)) {
      requireRoute(pause.retagBatch && !repair, 'Missing rating offer');
      execution.retagBatch = pause.retagBatch;
    }
    requireRoute(repair ? repair.original === pause.repair.original
      : readRegular(join(dir, `${label}.repair.json`)) === null, 'Wrong repair');
    // No ambiguous adoption of answers or payment from an older pause.
    for (const suffix of repair ? ['md', 'md.partial', 'late.md'] : ['md', 'md.partial', 'late.md', 'usage.json']) {
      requireRoute(readRegular(join(dir, `${label}.${suffix}`)) === null, 'Pre-existing stage evidence');
    }
    Object.assign(execution, { epoch: 0, prompt: { system, user, askedFor: pause.askedFor ?? null,
        shownSystem: pause.repair?.shownSystem ?? null, textRequests: pause.textRequests ?? [] },
      repair, quarantine: [], retired: [] });
  });
}

function authorized(record, context, stage, receiving = false) {
  const step = byStage(record, stage);
  requireRoute(step?.execution.prompt && !record.cancelled && !step.execution.conflict, 'Unavailable pause');
  const { prompt, answer } = step.execution;
  requireRoute(promptSha256Of(prompt.system, prompt.user) === step.decision.packet.hash
    && (!answer || (typeof answer.text === 'string' && answer.hash === digest(answer.text))),
    'Changed stage evidence');
  if (sessionStep(record.route, step)) {
    requireRoute(context.sessionPin === sessionPin(step), 'Wrong session assignment');
  } else requireRoute(context.sessionPin === undefined, 'Wrong session assignment');
  if (context.assigned) {
    const { offer, authority } = context.assigned();
    requireRoute(!record.route.creative && !record.route.solo && !record.paused
      && digest(record.route) === authority.approvedRoute && !authority.revoked
      && offer.label === stage && offer.channel === step.execution.channel
      && offer.ticket === ticketOf(step, record.route) && offer.prompt === digest(prompt)
      && !!offer.repair === !!step.execution.repair, 'Stale assignment');
  }
  // A previously issued ticket can bring a late answer into the record.
  // Never publish the packet again or replay an answer on uncertain delivery.
  if (!receiving && record.route.funding) {
    requireRoute((!step.execution.answer || usableAnswer(record, step.execution))
      && step.execution.attempts.at(-1)?.settlement?.exposure !== 'unknown',
      'Unconfirmed delivery');
  }
  if (record.route.funding && !step.execution.answer && !sessionStep(record.route, step)) {
    const attempt = step.execution.attempts.at(-1);
    const issued = step.execution.issued;
    const returning = receiving && issued && issued.id === attempt?.id
      && issued.ticket === digest(ticketOf(step, record.route));
    // A breach forbids new work. The original, still authorized ticket
    // can nevertheless return evidence of an attempt already made.
    const active = !breachOf(record) && (!attempt?.settlement
      || ['answered', 'awaiting'].includes(attempt.settlement.outcome));
    requireRoute(!record.paused && attempt && (returning || active), 'No funded pause');
  }

  const { choice } = step.request;
  checkAuthority(record.route, context, choice, step.execution.channel);
  requireRoute(context.actor === choice.actor && context.purpose === choice.purpose, 'Wrong actor or purpose');
  requireRoute(context.fingerprint === step.decision.packet.fingerprint, 'Stale inputs');
  return step;
}

export function assignedStep(record, context, stage) {
  requireRoute(context.assigned, 'Missing assignment');
  return authorized(record, context, stage);
}

export function stageRequest(dir, context, stage) {
  const record = readRoute(dir);
  if (record.route.funding) return fundedRequest(dir, context, fresh => pausedRequest(fresh, context, stage));
  return pausedRequest(record, context, stage).request;
}

function pausedRequest(record, context, stage) {
  const step = authorized(record, context, stage);
  const { execution } = step;
  requireRoute(!execution.answer, 'Already answered');
  const ticket = ticketOf(step, record.route);
  const { prompt, repair, channel, epoch } = execution;
  const answerWith = channel === 'mcp' ? { tool: repair ? 'repair_reply' : 'submit_stage' }
    : { file: fileOf(stage, epoch, ticket) };
  return { step, request: { stage, ticket, channel, answerWith, ...prompt,
    ...(sessionStep(record.route, step) && { packetOnly: true }),
    ...(repair ? { repair: { marker: repair.marker, original: repair.original } } : {}) } };
}

function rejection(stage, text, { repair, retagBatch, frame }, declined) {
  if (typeof text !== 'string' || !text.trim()) return 'empty';
  if (secretShapesIn(text, { exemptReservedHosts: true }).length) return 'credential';
  if (frame && (Buffer.byteLength(text) > frame.bytes || (frame.rule && !acceptsCreative(frame.rule, text)))) return 'invalid_return';
  if (retagBatch) return judgeRetagBatch(text, retagBatch) ? null : 'invalid_batch';
  if (repair) {
    if (declined && text !== repair.original) return 'wrong_original';
    if (!acceptanceFor(repair.marker, repair.original, text).ok) return 'wrong_repair';
    if (declined || text === repair.original) return null;
  }
  const kind = answerShapeKindOf(stage);
  return kind && !validateDeliverable(kind, text).ok ? 'shape' : null;
}

// A reply can withdraw its own development only. Check both the originating
// receipt and the exact passage the author saw again. Keep the original.
function wrongWithdrawal(record, step, text) {
  const { frame } = step.execution;
  if (frame?.rule?.role !== 'peer') return false;
  const w = JSON.parse(text).withdrawal;
  if (!w) return false;
  const source = record.steps.find(s => s.request.id === w.id);
  if (!sealed(source) || source.execution.frame?.role !== 'development'
    || source.execution.answer.actor !== step.request.choice.actor) return true;
  const { answer } = source.execution;
  return !frame.sources.some(s => s.id === w.id && s.hash === answer.hash && !s.via)
    || w.quote !== JSON.parse(answer.text).text;
}

function consider(record, step, incoming, forced = null) {
  const { execution, request: { choice } } = step;
  const { text, via, declined = false } = incoming;
  const reason = rejection(choice.stage, text, execution, declined)
    ?? (wrongWithdrawal(record, step, text) ? 'invalid_withdrawal' : null);
  const hash = digest(text);
  if (!forced && !reason && execution.answer?.hash === hash) return 'duplicate';
  if (forced || reason || execution.answer) {
    const why = reason ?? forced ?? 'late';
    if (!execution.quarantine.some(q => q.hash === hash && q.reason === why && q.via === via)) {
      execution.quarantine.push({ hash, via, reason: why, ...(reason === 'credential' ? {} : { text }) });
    }
    return reason ? 'invalid' : 'quarantined';
  }
  // An invoking session is not an API call. Word counts cannot supply
  // a subscription usage record.
  const usage = sessionStep(record.route, step) ? null : execution.repair?.usage ?? incoming.usage ?? {
    provider: 'external', model: 'session', usage: { input: 0, output: words(text) }, usd: 0, ms: 0,
  };
  execution.answer = { hash, text, via, ...(usage !== null && { usage }), declined, actor: choice.actor, purpose: choice.purpose,
    ...(execution.attempts.length ? { attempt: execution.attempts.at(-1).id } : {}),
    ...(incoming.claimedBy ? { claimedBy: incoming.claimedBy } : {}) };
  reconcileDelivery(record, execution);
  return 'accepted';
}

function collect(dir, record, step) {
  const { execution: e, request: { choice: { stage } } } = step;
  const active = e.channel === 'file' ? fileOf(stage, e.epoch, ticketOf(step, record.route)) : null;
  const files = new Set([`${stage}.md`, `${stage}.late.md`, ...e.retired, ...(active ? [active] : [])]);
  const arrivals = [];
  for (const via of files) {
    const text = readRegular(join(dir, via));
    if (text !== null && (!e.answer || digest(text) !== e.answer.hash)) arrivals.push({ via, text });
  }
  const plausible = arrivals.filter(r => (r.via === active || (active && r.via === `${stage}.late.md`))
    && !rejection(stage, r.text, e, false) && !wrongWithdrawal(record, step, r.text));
  if (!e.answer && (new Set(plausible.map(r => r.text)).size > 1 || (plausible.length && plausible[0].via !== active))) {
    e.conflict = true;
    for (const r of arrivals) consider(record, step, r, 'conflict');
    return 'conflict';
  }
  for (const r of arrivals) consider(record, step, r, r.via === active ? null : 'inactive');
  return e.answer ? 'answered' : 'pending';
}

// A file that was already present when a switch took the lock goes first.
// A fresh name on every return to file prevents an old partial winning.
export function receiveStage(dir, context, stage, { submission, switchTo } = {}) {
  const outcome = updateReceipt(dir, context, record => {
    const step = authorized(record, context, stage, !switchTo);
    const e = step.execution;
    if (submission || switchTo) requireRoute(context.ticket === ticketOf(step, record.route), 'Stale stage ticket');
    if (sessionStep(record.route, step)) {
      const text = Object.getOwnPropertyDescriptor(submission ?? {}, 'text')?.value;
      requireRoute(switchTo === undefined && typeof text === 'string'
        && Object.getPrototypeOf(submission) === Object.prototype && Reflect.ownKeys(submission).length === 1,
        'Only the invoking session may answer');
      const window = handleSession(dir, record, context, step, 'submit');
      collect(dir, record, step);
      const outcome = consider(record, step, { text, via: 'mcp' });
      if (outcome === 'accepted') {
        const h = e.handling;
        e.answer.handoff = h.id;
        h.accepted = sessionStamp(record, step, 'session-answer',
          { prior: digest(h.resumptions.at(-1) ?? h.opened), answer: e.answer.hash }, window);
      }
      return outcome;
    }
    if (controlled(record.route)) {
      requireRoute(!switchTo && submission && !submission.repair, 'Pilot receipt required');
      const attempt = e.attempts.at(-1);
      const { details, units } = context.invoice ?? {};
      verifyInvoice(dir, record, details, attempt, units, submission.text);
      // A paid but unusable return cannot be accepted by replaying
      // the invoice after an approval is restored.
      requireRoute(e.issued?.id === attempt.id && (!attempt.settlement ||
        (attempt.settlement.outcome === 'answered' && e.answer &&
          digest(attempt.settlement.details) === digest(details)))
        && details.usage && digest(submission.usage?.usage) === digest(details.usage)
        && submission.usage?.provider === details.provider && submission.usage?.model === details.model
        && submission.usage?.usd === units / 1000000, 'Unmatched pilot usage');
    }
    const status = collect(dir, record, step);
    if (status === 'conflict') return status;
    if (submission && context.switchFromFile && e.channel === 'file') {
      checkAuthority(record.route, context, step.request.choice, 'mcp');
      if (!e.answer) {
        e.retired.push(fileOf(stage, e.epoch, context.ticket));
        e.channel = 'mcp';
        e.epoch++;
      } else {
        requireRoute(!!e.repair === !!submission.repair, 'Wrong answer channel');
        return consider(record, step, { ...submission, via: 'mcp' });
      }
    }
    if (switchTo) {
      requireRoute(['mcp', 'file'].includes(switchTo), 'Unsupported channel');
      checkAuthority(record.route, context, step.request.choice, switchTo);
      if (e.answer) return 'answered';
      if (e.channel === switchTo) return 'pending';
      if (e.channel === 'file') e.retired.push(fileOf(stage, e.epoch, context.ticket));
      e.channel = switchTo;
      e.epoch++;
      if (switchTo === 'file') requireRoute(readRegular(join(dir,
        fileOf(stage, e.epoch, ticketOf(step, record.route)))) === null, 'Pre-existing stage evidence');
      return 'switched';
    }
    if (!submission) return status;
    requireRoute(e.channel === 'mcp' && !!e.repair === !!submission.repair, 'Wrong answer channel');
    return consider(record, step, { ...submission, via: 'mcp' });
  });
  requireRoute(outcome !== 'conflict', 'Conflicting stage answers');
  return outcome;
}

export function receiptRepair(dir, context, stage) {
  const record = readRoute(dir);
  const step = authorized(record, context, stage);
  requireRoute(context.ticket === ticketOf(step, record.route) && step.execution.repair, 'Stale repair');
  return step.execution.repair;
}

// Resolve each managed pause using the current sitting's own authority and
// inputs. Recheck even on cache hits, before the stale-cache retry policy.
export function receiptCache(dir, fingerprint, resume) {
  const managed = hasRoute(dir);
  requireRoute(managed ? typeof resume === 'function' : !resume, 'Route requires compatible resume');
  function lookup(stage, promptHash, collect) {
    if (!managed) return undefined;
    let record = readRoute(dir);
    requireRoute(record && !record.cancelled, 'Missing or cancelled route');
    requireRoute(!record.route.creative, 'Use the pinned proposal session');
    const context = { ...resume(stage), fingerprint };
    checkPin(record.route, context);
    const step = byStage(record, stage);
    if (!step?.execution.prompt) {
      // A funded cache is a recovery source, never a dispatch grant.
      // Only a declared external pause may be prepared without a receipt.
      const planned = record.route.decisions.find(d => d.choices.some(c => c.stage === stage));
      if (record.route.funding) {
        const choice = planned?.choices.find(c => c.stage === stage);
        requireRoute(choice?.channels.some(c => c === 'file' || c === 'mcp')
          && grantStatus(dir).ready.includes(planned.id), 'Unapproved funded stage');
      }
      // A raw file cannot make a scheduled stage look complete before it
      // has even paused. Unrelated ordinary stages keep their own cache.
      if (planned) {
        requireRoute(!step && ['md', 'usage.json', 'repair.json'].every(suffix =>
          readRegular(join(dir, `${stage}.${suffix}`)) === null), 'Unbound stage evidence');
      }
      return undefined;
    }
    const { hash } = step.decision.packet;
    requireRoute(!promptHash || hash.slice(0, 16) === promptHash, 'Stale receipt prompt');
    if (collect) {
      receiveStage(dir, context, stage);
      record = readRoute(dir);
    }
    const pinned = authorized(record, context, stage);
    if (record.route.funding) {
      const status = grantStatus(dir);
      requireRoute(!status.paused && !status.breach, 'Reconcile prior work');
    }
    return pinned;
  }
  return {
    beforeSend: managed ? (provider, projected) => {
      // The mixed-chain fixture also exercises ordinary zero-cost mock
      // stages. All funded dispatches must enter their own admission path.
      requireRoute(!readRoute(dir)?.route.funding && provider === 'mock' && projected === 0,
        'Unapproved provider dispatch');
    } : undefined,
    get(stage, promptHash) {
      const step = lookup(stage, promptHash, true);
      if (!step) return undefined;
      const { answer } = step.execution;
      if (!answer) return null;
      return { ...answer.usage, text: answer.text, promptHash: step.decision.packet.hash.slice(0, 16),
        inputsFingerprint: fingerprint, staleInputs: false, fromDisk: true };
    },
    repair(stage, hash, accepted) {
      const e = lookup(stage, hash, false)?.execution;
      if (!e) return undefined;
      if (accepted) return !!(e.repair && e.answer);
      if (e.answer || !e.repair) return null;
      return { ...e.repair.marker, original: e.repair.original, paid: e.repair.usage };
    },
    holds: stage => managed && !!byStage(readRoute(dir), stage)?.execution.prompt,
  };
}
