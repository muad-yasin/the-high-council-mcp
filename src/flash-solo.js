// Private one-model comparator. Each pass gets an explicit reading list.
// No Council evidence, session history, construction authority or sign-off.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need, readRoute } from './route-store.js';
import { pinRoute, checkAuthority, decideStep, stepOf, usableAnswer } from './route-decision.js';
import { pricedChoice, units } from './route-cost.js';
import { grantStatus, reserveAttempt, settleAttempt, commitTurn, issueSoloFixture } from './route-budget.js';
import { promptSha256Of } from './cache-integrity.js';
import { flashCommon, pinFlash } from './flash-method.js';
import { acceptsCreative } from './creative-return.js';
import { secretShapesIn } from './outbound-scan.js';
import { candidateRun } from './run-revision.js';
import { invokeSoloPilot } from './chain.js';
import { FABRICATED, participant, profile, fabricate, screenFixture, readFabrication } from './flash-rehearsal.js';
import { EDITION, PILOT, controlled, pilotSeat, profile as pilotProfile, dimensions } from './pilot-terms.js';
import { screenPilot, dispatchPilot, reconcilePost } from './pilot-transport.js';
import { checkOwnerBrief, checkCore } from './creative-program.js';

export const SOLO = Object.freeze({ id: 'flash-solo', version: '1' });
const tasks = ['draft','check','revise'];
const acceptable = (id, text, bytes) => typeof text === 'string' && !!text.trim() &&
  !secretShapesIn(text, { exemptReservedHosts: true }).length && Buffer.byteLength(text) <= bytes
  && (id === 'check' || acceptsCreative({ role: 'writer', bytes }, text));

export function soloPlan(brief, spec) {
  const { pair, run, seed, grant, method, words, price, funding } = spec;
  const simulated = spec.rehearsal === FABRICATED;
  const pilot = spec.rehearsal === PILOT;
  need(simulated || pilot || spec.rehearsal === undefined, 'Unsupported solo transport');
  need(candidateRun(spec.runRevision) && same(SOLO, method) && typeof pair === 'string'
    && /^[a-z0-9][a-z0-9-]{0,47}$/.test(pair)
    && run === pair + '-flash-solo' && seed === pair, 'Wrong solo assignment');
  checkOwnerBrief(brief, true);
  checkCore(brief.criteria);
  const { common } = pinFlash(brief, {});
  const scope = digest([common, method, words, run]);
  need(same(Object.keys(words).sort(), [...tasks].sort()), 'Changed solo roles');
  const decisions = tasks.map((id, i) => {
    const after = tasks.slice(0, i);
    const cost = price(id);
    need((pilot ? cost?.kind === 'solo' && same(cost.seat, pilotProfile('ember'))
      : simulated ? cost?.kind === 'solo' && same(cost.seat, profile(participant('ember')))
        && cost.tariff.version === 'example-only'
      : cost?.seat?.provider === 'mock' && cost.seat.host === 'local' && cost.seat.retention === 'none'
        && !cost.seat.tools.length && cost.seat.effort === 'high' && cost.seat.model === 'mock-review-ember')
      && cost.protected && cost.attempts === 1 && cost.output === 32768 && cost.input === (pilot ? dimensions('solo',id)[0] : 65536)
      && typeof words[id] === 'string' && words[id].trim(), 'Unsupported solo seat');
    const inputs = [{ id: 'brief', version: common }, ...brief.evidence.map(e => ({ id: 'source-' + e.id, version: e.version })),
      ...after.map(k => ({ id: k, version: digest([run, scope, k]) }))];
    const choice = pricedChoice({ stage: 'solo-' + id, actor: 'ember', branch: 'assigned', purpose: id,
      recipients: ['ember'], inputs, channels: ['internal'], stop: 'one response' }, cost);
    return { id, after, choices: [choice] };
  });
  return { run, seed, method, grant, scope, roster: ['ember'],
    solo: { common, brief: digest(brief), ...((simulated || pilot) && { rehearsal: pilot ? EDITION : 'local-only-1' }) },
    decisions, funding: funding(structuredClone(decisions)) };
}

function recordSolo(dir, context, id, attempt, output, result, simulated) {
  need(units(result?.units) && result.exposure === 'delivered', 'Reconcile solo attempt');
  const valid = !result.truncated && acceptable(id, result.text, output);
  const status = settleAttempt(dir, context, id, attempt.id, {
    packet: attempt.packet, units: result.units, exposure: 'delivered', outcome: valid ? 'answered' : 'unusable',
    ...(simulated && { details: result.details }), ...(valid && { result: { text: result.text } }),
  });
  need(valid && ['settled', 'duplicate'].includes(status), 'Incomplete solo return');
  return status;
}

// Recovery settles an already issued local attempt. Reading its answer,
// committing it or continuing still requires the current grant.
export function recoverSoloFixture(dir, context, id, returned) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  const attempt = step?.execution.attempts.at(-1);
  const issued = step?.execution.issued;
  need(record?.route.solo?.rehearsal === 'local-only-1' && attempt && issued?.id === attempt.id
    && issued.label === step.request.choice.stage && promptSha256Of(issued.system, issued.user) === attempt.packet,
    'No issued solo fixture');
  const { choice } = step.request;
  const result = readFabrication(issued, choice, attempt, returned);
  return recordSolo(dir, context, id, attempt, choice.cost.output, result, true);
}

export function recoverPilotSolo(dir, context, id, returned) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  need(controlled(record.route) && record.route.solo && step, 'No pilot control');
  const result = reconcilePost(dir, id, returned);
  return recordSolo(dir, context, id, step.execution.attempts.at(-1), step.request.choice.cost.output, result, true);
}

export function soloInvocation(dir, context, id) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  need(controlled(record.route) && record.route.solo && step?.execution.issued, 'Missing solo pilot');
  const { choice } = step.request;
  const { label, system, user } = step.execution.issued;
  const seat = { ...pilotSeat('ember'), maxTokens: choice.cost.output };
  return { isolated: true, seat, packet: { label, system, user, log: () => {} }, async turn(actual, packet) {
    need(same(actual, seat) && packet.label === label && packet.system === system && packet.user === user,
      'Changed solo invocation');
    return dispatchPilot(dir, context, id, packet, choice, step.execution.attempts.at(-1));
  } };
}

export async function rehearseSolo(dir, context, brief, spec, answer) {
  const route = soloPlan(brief, spec);
  const pilot = controlled(route);
  if (pilot) need(answer === undefined, 'No solo transport override');
  const old = readRoute(dir);
  if (!old) {
    need(context.startAllowed?.(digest(route)) === true, 'New starts disabled');
    pinRoute(dir, context, route);
  } else need(same(old.route, route), 'Changed solo run');
  const passages = [];
  for (const { id, choices: [choice] } of route.decisions) {
    need(same(route, soloPlan(brief, spec)), 'Changed solo inputs');
    const system = spec.words[id];
    const user = JSON.stringify({ brief: flashCommon(brief), passages });
    const fingerprint = digest([route.run, route.scope, id, system, user]);
    const packet = { hash: promptSha256Of(system, user), fingerprint };
    checkAuthority(route, context, choice, 'internal');
    const decision = decideStep(dir, context, { id, choice }, 'internal', packet);
    need(decision.accepted, decision.reason);
    const before = readRoute(dir);
    const { execution } = stepOf(before, id);
    const { seat, output } = choice.cost;
    if (!usableAnswer(before, execution)) {
      let attempt = execution.attempts.at(-1);
      if (!attempt) {
        if (pilot) screenPilot(dir, context, { system, user, label: choice.stage }, choice);
        else if (route.solo.rehearsal) screenFixture(dir,context,{ system, user },choice);
        const admitted = reserveAttempt(dir, context, id, { index: 1, seat, output, fingerprint, system, user });
        need(admitted.accepted, admitted.reason);
        attempt = admitted.attempt;
        checkAuthority(route, context, choice, 'internal');
        const sent = Object.freeze({ label: choice.stage, system, user });
        if (route.solo.rehearsal) issueSoloFixture(dir, context, id, attempt.id, sent);
        const result = pilot ? await invokeSoloPilot(dir, context, id)
          : route.solo.rehearsal ? await fabricate(answer, sent, choice, attempt) : await answer(sent);
        recordSolo(dir, context, id, attempt, output, result, !!route.solo.rehearsal);
        attempt = stepOf(readRoute(dir), id).execution.attempts.at(-1);
      }
      need(attempt.settlement?.outcome === 'answered' && attempt.result && digest(attempt.result) === attempt.resultHash,
        'Reconcile solo attempt');
      const committed = commitTurn(dir, context, id, attempt.id, { packet: packet.hash, text: attempt.result.text },
        text => acceptable(id, text, output));
      need(['accepted','duplicate'].includes(committed), 'Solo work stopped');
    }
    const now = readRoute(dir);
    const done = stepOf(now, id).execution;
    need(usableAnswer(now, done) && done.answer.hash === digest(done.answer.text), 'Missing solo reply');
    passages.push({ id, text: done.answer.text });
  }
  for (const d of route.decisions) checkAuthority(route, context, d.choices[0], 'internal');
  const status = grantStatus(dir);
  need(status.complete && same(route, soloPlan(brief, spec)), 'Incomplete solo result');
  return { plan: passages.at(-1).text, status, reviewedByCouncil: false, construction: false };
}
