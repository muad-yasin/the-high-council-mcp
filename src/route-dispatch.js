// Private exercise of the real admission and invocation path. Only the local
// priced mock has an audited tariff here. There is no live transport fallback.
import { isDeepStrictEqual as same } from 'node:util';
import { costOf } from './cost.js';
import { promptSha256Of } from './cache-integrity.js';
import { digest, requireRoute as need } from './route-store.js';
import { decideStep, recoverStep } from './route-decision.js';
import { reserveAttempt, settleAttempt, commitTurn, grantStatus } from './route-budget.js';
import { UNIT, units } from './route-cost.js';

export function bindFundedTurn({ dir, context, request, fingerprint, validate }, { seat, system, user, label }) {
  const { id, choice } = request;
  const { cost, actor, stage } = choice;
  const { tariff, output } = cost;
  const identity = { provider: 'mock', model: 'mock-priced' };
  need(label === stage && typeof validate === 'function'
    && same(seat, { ...identity, lab: actor, maxTokens: output })
    && same(cost.seat, { ...identity, host: 'local', effort: 'high', retention: 'none', tools: [] }),
    'Unsupported dispatch');
  const rate = (input, output) => costOf(seat.provider, seat.model, { input, output }).usd * UNIT;
  const price = rate(UNIT, 0);
  need(price > 0 && !tariff.fee && !tariff.tools && !tariff.downstream &&
    same(tariff.tiers, [{ from: 0, input: price, write: price, output: rate(0, UNIT) }]), 'Changed price');
  const packet = { hash: promptSha256Of(system, user), fingerprint };
  const decision = decideStep(dir, context, request, 'internal', packet);
  need(decision.accepted, decision.reason);
  const { step: { execution } } = recoverStep(dir, context, id);
  const last = execution.attempts.at(-1);
  const status = grantStatus(dir);
  need(status && execution.channel === 'internal' && !status.breach, 'Unsupported grant');
  const key = digest([dir, status.quote.route, id]);
  const accept = (attempt, result) => {
    const status = commitTurn(dir, context, id, attempt, { packet: packet.hash, text: result.text }, validate);
    need(status === 'accepted' || status === 'duplicate', 'Late delivery');
  };
  if (last?.settlement?.outcome === 'answered') {
    // Includes a restart after recording the charge but before accepting text.
    need(last.result && last.resultHash === digest(last.result), 'Missing delivery');
    accept(last.id, last.result);
    return { key, replay: last.result };
  }
  need(!execution.answer && (!last || last.settlement), 'Unresolved attempt');
  let attempt;
  return {
    key,
    reserve(maxTokens, extra) {
      need(!attempt && maxTokens === output && !extra, 'Unsupported retry or controls');
      const verdict = reserveAttempt(dir, context, id, { system, user, fingerprint, output,
        index: execution.attempts.length + 1, seat: cost.seat });
      need(verdict.accepted, verdict.reason);
      attempt = verdict.attempt;
    },
    record(result) {
      const { usage, usd, provider, model, text, priced, promptSha256, promptHash } = result;
      need(attempt && priced && provider === seat.provider && model === seat.model
        && promptSha256 === packet.hash && units(usage?.input) && units(usage?.output)
        && Math.abs(usd * UNIT - Math.round(usd * UNIT)) < 1e-6, 'Unresolved usage');
      const usable = typeof text === 'string' && validate(text, choice) === true;
      const receipt = { units: Math.round(usd * UNIT), outcome: usable ? 'answered' : 'unusable',
        packet: packet.hash, exposure: 'delivered', result: { usage, usd, provider, model, text, priced, promptHash } };
      need(settleAttempt(dir, context, id, attempt.id, receipt) === 'settled', 'Reconciliation required');
      need(usable, 'Unusable answer');
      accept(attempt.id, result);
    },
  };
}
