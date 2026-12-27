// Run-local, fail-closed exercise of the proposal replacement. Every packet,
// including the existing engineering calls, crosses the same turn boundary.
// Scripted returns and a separate strictly local request rehearsal only.
import { isDeepStrictEqual as same } from 'node:util';
import * as R from './roles.js';
import { finishedResult, rememberDraft } from './creative-evidence.js';
import { digest, requireRoute as need, readRoute, omitted } from './route-store.js';
import { checkPin, checkAuthority, checkCoreApproval, confirmCore, stepOf, remainingWork } from './route-decision.js';
import { promptHashOf, promptSha256Of } from './cache-integrity.js';
import { stageRequest, pauseStage, receiveStage, issuedTicket } from './stage-receipt.js';
import { submitStageAnswer } from './stage-submission.js';
import { FABRICATED, fabricate, readFabrication, checkFixture, screenFixture } from './flash-rehearsal.js';
import { PILOT, controlled, checkPilotSeat } from './pilot-terms.js';
import { sessionStep, SessionPending } from './handling.js';
import { screenPilot, dispatchPilot, reconcilePost } from './pilot-transport.js';
import { enterWave, firstDeferral } from './flash-review.js';
import { grantStatus, reserveAttempt, settleAttempt, pauseGrant } from './route-budget.js';
import { candidateRun } from './run-revision.js';
import { checkCore, planCreative, proposalIdentity } from './creative-program.js';
import { isPass } from './creative-return.js';
import { flashCommon } from './flash-method.js';
import { projection, freezeCrossing } from './reunions.js';
import { resolveWindow } from './creative-window.js';
import { units, UNIT } from './route-cost.js';

import { creativeState, sealed } from './run-state.js';
import { checkProposalReplay } from './stage-cache.js';
import { routeMismatch } from './stale-guard.js';

export { creativeState };

// Only the referenced passages, in the chosen order. In particular no
// barrier list, private actor aliases, file paths, titles or ranking.
export function assemble(record, brief, words, id) {
  const { route } = record;
  const node = route.decisions.find(d => d.id === id);
  const c = node?.choices[0];
  need(c?.frame && route.creative.brief === digest(brief) && route.creative.words === digest(words), 'Changed program');
  const { role, read, prepared, detail } = c.frame;
  need(node.after.every(k => omitted(record, k) || sealed(stepOf(record, k))), 'Missing predecessor');
  const sources = [];
  const passages = [], omissions = [];
  for (const ref of read) {
    const unused = omitted(record, ref);
    if (unused) { omissions.push(unused); continue; }
    const source = stepOf(record, ref);
    need(sealed(source), 'Unsealed source');
    const { hash, text } = source.execution.answer;
    if (!prepared) {
      sources.push({ id: ref, hash });
      continue;
    }
    const raw = source.request.choice.frame.role === 'writer' ? { text } : JSON.parse(text);
    const { via, value, prior } = projection(record, detail, ref, raw, passages);
    if (!value) {
      omissions.push({ id: ref, reason: via });
      continue;
    }
    sources.push({ id: ref, hash, pass: isPass(value),
      ...(via === 'whole' ? {} : { via, excerpt: digest(value), ...(prior && { prior }) }) });
    passages.push({ id: detail?.snapshot && ref === 'earlier-outline' ? 'outline' : ref, value });
  }
  const system = prepared ? words[role] : null;
  need(digest(system) === c.frame.system, 'Changed wording');
  const rule = prepared ? { role, bytes: c.cost.output } : null;
  if (role === 'core') rule.fixed = brief.criteria;
  if (role === 'outline') rule.criteria = passages.find(p => p.id === 'core').value.criteria;
  if (detail?.snapshot) rule.snapshot = true;
  const question = detail?.position ? record.window?.proposal : null;
  if (detail?.position) need(question, 'Missing question');
  const frame = { role, sources, rule, bytes: c.cost.output, ...(omissions.length && { omissions }),
    ...(question && { decision: record.window.ref }) };
  const fingerprint = digest([route.run, route.scope, route.method, route.seed, id, c.inputs, frame]);
  const { task, understanding, fixed, amendments, draft, criteria } = brief;
  const evidence = brief.evidence.map(({ id, text }) => ({ id, text }));
  const common = route.creative.flash ? flashCommon(brief) : { task, understanding, fixed, amendments, draft, criteria, evidence };
  if (route.creative.flash) need(digest(common) === route.creative.flash.common, 'Changed confirmed brief');
  return { frame, fingerprint, ...(prepared ? { system, user: JSON.stringify({ brief: common, passages, ...(question && { question }) }) } : {}) };
}

function requirePacket(packet, earlier) {
  need(packet.system === earlier.system && packet.user === earlier.user, 'Changed packet');
}

function acceptDelivery(dir,ctx,{ id, label, attempt, ticket, receipt, simulated }) {
  need(receipt && units(receipt.units), 'Unconfirmed delivery');
  const { text, units:charge, exposure, details } = receipt;
  const settle = outcome => settleAttempt(dir,ctx,id,attempt.id,
    { packet:attempt.packet, units:charge, outcome, exposure, ...(simulated && {details}) });
  if (exposure!=='delivered' || receipt.truncated || typeof text!=='string') {
    settle(exposure==='delivered' ? 'unusable' : 'failed');
    need(false, 'Incomplete response');
  }
  let outcome;
  try {
    const stageContext = { ...ctx,ticket, ...(simulated && { invoice: receipt }) };
    if (simulated) {
      const usage = { provider:details.provider, model:details.model, usage:details.usage, usd:charge/UNIT, ms:0 };
      outcome = receiveStage(dir,stageContext,label,{submission:{text,usage}});
    } else outcome = submitStageAnswer(dir,label,text,{stageContext}).outcome;
  } catch (error) {
    // Keep a known charge even when the original grant has been revoked.
    settle('unusable');
    throw error;
  }
  const success = ['accepted','duplicate'].includes(outcome);
  const result = settle(success ? 'answered':'unusable');
  need(result==='settled' || (result==='duplicate' && outcome==='duplicate'),'Reconciliation required');
  need(success && sealed(stepOf(readRoute(dir),id)), 'Unusable answer');
  return outcome;
}

// Intake of an independently obtained, local test receipt. No new issue,
// no disclosure of the prompt and no call to the injected transport.
export function recoverFabrication(dir, context, id, returned) {
  const record=readRoute(dir);
  const step=stepOf(record,id);
  const attempt=step?.execution.attempts.at(-1);
  need(record.route.creative?.rehearsal==='local-only-1' && attempt && step.execution.issued?.id===attempt.id,
    'No issued fixture request');
  const { choice }=step.request;
  const label=choice.stage;
  const ctx={...context,actor:choice.actor,purpose:choice.purpose,fingerprint:step.decision.packet.fingerprint};
  const ticket=issuedTicket(record,step);
  const receipt=readFabrication({ ...step.execution.prompt,label },choice,attempt,returned);
  return acceptDelivery(dir,ctx,{id,label,attempt,ticket,receipt,simulated:true});
}

export function recoverPilot(dir, context, id, result) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  need(controlled(record.route) && record.route.creative && step, 'No pilot issue');
  const attempt = step.execution.attempts.at(-1);
  const { choice } = step.request;
  const ctx = { ...context, actor: choice.actor, purpose: choice.purpose, fingerprint: step.decision.packet.fingerprint };
  const receipt = reconcilePost(dir, id, result);
  return acceptDelivery(dir, ctx, { id, label: choice.stage, attempt, ticket: issuedTicket(record, step),
    receipt, simulated: true });
}

// Only a versioned controller supplies this language, bound into its
// route. A ruling changes responsibility for revision, never the judge
// who must decide whether the objection has been resolved.
export function reviewRoles(settings, binding) {
  const words = Object.freeze({ ...settings });
  // These are authored *system* instructions before cache layout. No
  // request, evidence, quoted objection or rendered user text is searched.
  const ids = Object.freeze({ ...binding });
  function judge(system, kind) {
    // Replace unique authored template fields before attaching any user,
    // draft, prior-review or evidence text. A drifted role stops the run.
    const rule = '- Never answer "could this be better?"';
    const fields = kind === 'panel' ? [
      [rule, ids.panel + '\n' + rule],
      ['<the criterion, verbatim>', ids.table],
      ['"criterion": "<verbatim>"', '"criterion": "' + ids.failure + '"'],
    ] : kind === 'debate' ? [['<the criterion it breaks>', ids.post]] : [];
    for (const [from, to] of fields) {
      need(ids.table && to && system.split(from).length === 2, 'Unknown criterion instructions');
      system = system.replace(from, () => to);
    }
    for (const [from, to] of [
      [R.SEVERITY_TOLD, words.severity], [R.SEVERITY_TOLD_PLAIN, words.severity],
      [R.SEVERITY_TOLD_HANDLER, words.severity], [R.SEVERITY_TOLD_BOTH, words.severity],
      [R.relationRule(), words.relation], [R.signoffLineRule(), words.signoff],
    ]) {
      if (!system.includes(from)) continue;
      need(system.indexOf(from) === system.lastIndexOf(from), 'Ambiguous review instructions');
      system = system.replace(from, () => to);
    }
    return system;
  }

  // Keep the existing row renderer and omission notices byte for byte.
  // Change only a known prefix rendered without any rows or notices.
  function section(render, args, introduction) {
    const prefix = render({ ...args, rows: [], omitted: null, left: 0, notDebated: [] }).trimEnd();
    const text = render(args);
    need(prefix && text.startsWith(prefix), 'Unknown review heading');
    return introduction + text.slice(prefix.length);
  }
  function role(name) {
    switch (name) {
      case 'escalationRulingSystem': return ({ sendUp } = {}) => sendUp ? words.advance : words.stall;
      case 'goUpRulingSystem': return () => words.goUp;
      case 'layerOneRulingsSection': return args => section(R[name], args, words.layerOne);
      case 'overseerLedgerSection': return args => args.severityShown
        ? section(R[name], args, words.ledger) : R[name](args);
      case 'ledgerRulingsSection':
      case 'goUpRulingsSection':
      case 'layerOneRulingsLedgerSection': return args => {
        need(args.rows.every(r => r.outcome === 'overruled'), 'A sustain cannot transfer an objection');
        return section(R[name], args, words.closed);
      };
      case 'sustainRulings': return ({ rows }) => words.sustains + '\n'
        + JSON.stringify(rows).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e');
      default: throw new Error('Unknown ruling role');
    }
  }
  return { judge, role, retag: words.retag, reminder: ids.reminder };
}

export function openCreative(args) {
  const { creative, config, runId, request, runRevision } = args;
  need(creative && typeof creative === 'object', 'Missing offline controller');
  const { dir, context, spec, brief, deliver } = creative;
  const pilot = spec?.rehearsal === PILOT;
  need(candidateRun(runRevision) && (pilot ? deliver === undefined : typeof deliver === 'function')
    && dir && context && spec && brief,
    'Missing offline controller');
  need(runId === spec.run && request === brief.task && (args.draft ?? null) === brief.draft
    && !Object.keys(args).some(k => !['request', 'config', 'draft', 'log', 'runId', 'runRevision', 'creative'].includes(k)),
    'Changed invocation');
  const initial = readRoute(dir);
  const route = initial?.route;
  need(route && !routeMismatch(route, proposalIdentity(config, brief, spec, context))
    && same(route, planCreative(config, brief, spec)), 'Changed program');
  checkPin(route, context);
  const pinned = digest(route);
  const byLabel = new Map(route.decisions.map(d => [d.choices[0].stage, d]));
  const seatFor = c => c.actor === brief.handler ? config.seats.builder : config.seats.critics.find(s => s.lab === c.actor);
  const words = spec.words;
  const readActiveRoute = () => {
    need(digest(config) === route.engineering, 'Changed configuration');
    const record = readRoute(dir);
    need(digest(record.route) === pinned && !record.paused && !record.cancelled && !record.breach, 'Stopped route');
    return record;
  };
  const build = () => {
    const record = readActiveRoute();
    need(creativeState(record).ready, 'Premature integration');
    const { system, user } = assemble(record, brief, words, 'build');
    return { system, user };
  };

  // Keep the committed exchange prefix out of prompts and exposure lists.
  // Persist it with the pause, before the next possible send. A stopped
  // sibling's answer cannot be treated as a completed batch on recovery.
  let prefix, deferral;
  function exchange(row) {
    const { round, phase } = row.interrupted;
    const kind = phase === 'posts' ? 'ldebate' : 'lreply';
    const start = kind + '-' + row.pass + (round > 1 ? '-x' + round : '') + '-';
    const labels = config.seats.critics.filter(c => c.layer === row.layer).map(c => start + c.lab);
    const objections = row.objections.map(({ id, raised_by, raised_in, criterion, problem, original_problem,
      severity, outcome, reply }) => ({ id, raised_by, raised_in, criterion, problem, original_problem,
      severity, outcome, ...(outcome === 'withdrawn_argued' && { reply }) }));
    prefix = { labels, value: structuredClone({ ...row, objections }) };
  }

  const simulated = spec.rehearsal === FABRICATED || pilot;
  async function turn(seat, packet) {
    const { label, system, user } = packet;
    const d = byLabel.get(label);
    const choice = d?.choices[0];
    // A repeat on the unchanged draft is not the separately budgeted
    // second panel after a revision. Pause before any dispatch or omission.
    if (simulated && (!choice || (choice.frame.detail?.rule === 'revised' && !stepOf(readActiveRoute(), 'revise-1')))) {
      pauseGrant(dir, context, true, 'unpriced');
      need(false, 'Unapproved stage');
    }
    need(choice && (simulated || seat.provider === 'mock') && seat.model === choice.cost.seat.model
      && seat.lab === choice.actor && seat.maxTokens === choice.cost.output, 'Unapproved stage');
    if (simulated) {
      if (pilot) checkPilotSeat(seat, choice.cost);
      else checkFixture(seat,choice.cost);
      enterWave(dir,context,route,d,deferral);
    }
    const { id } = d;
    const before = readActiveRoute();
    const previous = stepOf(before, id);
    checkAuthority(route, context, choice, 'mcp');
    if (choice.frame.role !== 'core' && choice.frame.role !== 'opening') checkCoreApproval(before, context);
    const prepared = assemble(before, brief, words, id);
    if (choice.frame.prepared) requirePacket(packet, prepared);
    const { frame, fingerprint } = prepared;
    const ctx = { ...context, actor: choice.actor, purpose: choice.purpose, fingerprint };
    const handling = pilot && sessionStep(route, { request: { id, choice } });
    const prior = previous?.execution;
    const hash = promptSha256Of(system, user);
    let response, charge, details;
    const exchange = prefix?.labels.includes(label) ? prefix.value : null;
    const evidence = exchange ? digest(exchange) : undefined;
    checkProposalReplay(previous, packet, frame, fingerprint);
    if (previous) need(previous.decision.packet.exchange === evidence, 'Changed exchange on replay');
    const cached = sealed(previous);
    if (cached) {
      response = prior.answer.text;
      charge = handling ? 0 : prior.attempts.at(-1).settlement.units;
      if (simulated && !handling) {
        details = prior.attempts.at(-1).settlement.details;
        need(details?.usage && same(prior.answer.usage.usage, details.usage)
          && prior.answer.usage.usd === charge / UNIT, 'Missing fixture evidence');
      }
    } else {
      need(!prior?.attempts.length && !remainingWork(before).unresolved.length, 'Reconcile prior work');
      // Verify again under the decision lock. The method cannot attach an
      // arbitrary packet, even when it knows the id of an approved choice.
      ctx.verifyPacket = (record, request, identity) => {
        if (request.id !== id || identity.hash !== hash || identity.frame !== digest(frame)
            || identity.fingerprint !== fingerprint || identity.exchange !== evidence) return false;
        const expected = assemble(record, brief, words, request.id);
        if (choice.frame.prepared) requirePacket(packet, expected);
        return same(frame, expected.frame) && expected.fingerprint === fingerprint;
      };
      if (pilot) screenPilot(dir, context, packet, choice);
      else if (simulated) screenFixture(dir,context,packet,choice);
      const verdict = pauseStage(dir, ctx, { id, choice }, { label, system, user, frame, exchange }, fingerprint, 'mcp');
      need(verdict.accepted, verdict.reason);
      if (handling) throw new SessionPending(stepOf(readActiveRoute(), id));
      const reservation = reserveAttempt(dir, ctx, id, { index: 1, seat: choice.cost.seat,
        output: choice.cost.output, system, user, fingerprint });
      need(reservation.accepted, reservation.reason);
      const issued = stageRequest(dir, ctx, label);
      requirePacket(issued, packet);
      let receipt;
      try {
        const sealedPacket = Object.freeze({ label, system: issued.system, user: issued.user });
        receipt = pilot ? await dispatchPilot(dir, ctx, id, sealedPacket, choice, reservation.attempt)
          : simulated ? await fabricate(deliver,sealedPacket,choice,reservation.attempt) : deliver(sealedPacket);
      } catch (e) {
        // A possibly sent packet is not an abstention and cannot buy a retry.
        throw Object.assign(new Error(e?.message || 'Reconcile prior work', { cause: e }), { controlFlow: true });
      }
      acceptDelivery(dir,ctx,{ id, label, attempt:reservation.attempt, ticket:issued.ticket, receipt, simulated });
      response = receipt.text;
      charge = receipt.units;
      if (simulated) details = receipt.details;
      readActiveRoute();
    }
    // The stage result retains the engine's external-session convention.
    // Paid accounting reads attempts only. No token telemetry is implied.
    if (handling) return { text: response, usage: { input: 0, output: 0 }, usd: 0, ms: 0, cached,
      subscriptionUsage: null, promptHash: promptHashOf(system, user), promptSha256: hash };
    return { text: response, usage: details?.usage ?? { input: 0, output: 0 }, usd: charge / UNIT,
      priced: true, ms: 0, cached, promptHash: promptHashOf(system, user), promptSha256: hash };
  }

  // A failed fixture delivery blocks queued siblings before any new issue.
  const readings = new Map();
  let tail = Promise.resolve();
  const serialized = (seat,packet) => (tail = tail.then(()=>turn(seat,packet)));
  return { isolated:pilot || creative.isolated === true, turn:simulated ? serialized : turn, build, exchange,
    review: reviewRoles(words.rulings, words.binding),
    reviewRound(round,rows) {
      if (round===1 && route.creative.engineeringAllowance===2) deferral=firstDeferral(rows);
    },
    rememberDraft: (pass, text) => rememberDraft(dir, context, pass, text),
    rememberTable(pass, stage, text, identity, criteria, rows) {
      if (!Array.isArray(rows)) return;
      const snapshot = structuredClone({ pass, answer: digest(text), identity: identity ?? null, criteria, rows });
      need(!readings.has(stage) || same(readings.get(stage), snapshot), 'Changed table on replay');
      readings.set(stage, snapshot);
    },
    async collect(invoke, log) {
      let criteria, skeleton;
      for (const { id, choices: [choice] } of route.decisions) {
        const { frame } = choice;
        if (!frame.prepared || id === 'build') break;
        if (frame.detail?.position && !resolveWindow(dir, context, id)) continue;
        let before = readActiveRoute();
        if (frame.detail?.freeze && !before.crossing) {
          assemble(before, brief, words, id);
          freezeCrossing(dir, context);
          before = readActiveRoute();
        }
        if (frame.detail?.cross) need(before.crossing?.achieved && before.crossing.achieved !== 'blocked', 'Unavailable transfer');
        const { system, user } = assemble(before, brief, words, id);
        const result = await invoke(seatFor(choice), { label: choice.stage, system, user, log });
        if (frame.role === 'core') {
          criteria = JSON.parse(result.text).criteria;
          checkCore(criteria, config);
          if (!brief.criteria.length) confirmCore(dir, context);
        }
        if (frame.role === 'outline' && !frame.detail?.snapshot) skeleton = result.text;
      }
      need(criteria && skeleton && creativeState(readActiveRoute()).ready, 'Incomplete proposal replacement');
      return { criteria, skeleton };
    },
    finish(result) {
      const record = readRoute(dir);
      if (result.passed && !result.handoffError) {
        need(remainingWork(record).complete && grantStatus(dir).complete, 'Incomplete delivery');
      }
      return finishedResult(record, result, readings);
    },
  };
}
