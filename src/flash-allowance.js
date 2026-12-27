// Entirely local rehearsal. Limits are gross lifetime amounts in
// millionths of USD, inclusive of prior charges. The fixture attestation
// exercises a grant interface. It cannot authenticate an owner.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need, omitted } from './route-store.js';
import { balances, units } from './route-cost.js';
import { remainingWork, stepOf, checkPin, breachOf, verifyAccess } from './route-decision.js';

import { completedSession, sessionStep } from './handling.js';
import { controlled } from './pilot-terms.js';
import { livePilot } from './pilot-control.js';

const simulated = route => (route.creative ?? route.solo)?.rehearsal === 'local-only-1';
const trialRoute = route => simulated(route) || controlled(route);
const common = route => (route.creative?.flash ?? route.solo)?.common;
const safe = xs => xs.every(units) && units(xs.reduce((n, x) => n + x, 0));

// Readers have different assignments in the two designs. Compare the
// terms for doing a given kind of work at a seat, not the turn positions.
function treatments(records, members) {
  const ordered = members.map(run => records.find(r => r.route.run === run)?.route);
  need(ordered.length === records.length && ordered.length <= 3 && ordered.every(r => r && trialRoute(r) && controlled(r) === controlled(ordered[0])),
    'Invalid trial membership');
  const methods = new Set(ordered.map(r => r.method.id));
  const first = ordered.find(r => r.creative);
  if (ordered.length > 1) {
    const suffix = first?.creative.approved === 'full' ? '-full' : '';
    need(methods.has('flash-a' + suffix) && methods.has('flash-b' + suffix)
      && (ordered.length === 2 || methods.has('flash-solo')), 'Unmatched comparison');
  }
  const terms = new Map(), versions = [];
  for (const route of ordered) {
    const { creative, solo } = route;
    if (first) {
      need(first.creative.brief === (creative ?? solo).brief && first.seed === route.seed
        && common(first) === common(route), 'Unmatched trial brief');
      if (creative) need(first.scope === route.scope && first.engineering === route.engineering
        && first.method.version === route.method.version && same(creative, first.creative), 'Unmatched treatment');
    }
    for (const { choices } of route.decisions) {
      const { actor, cost } = choices[0];
      versions.push([route.run, cost]);
      // Same deployment and tariff even for the separate, longer solo.
      const bucket = controlled(route) && solo ? cost.kind + '/' + choices[0].purpose : cost.kind;
      for (const [key, value] of [[actor, [cost.seat, cost.tariff]], [actor + '/' + bucket, cost]]) {
        if (terms.has(key)) need(same(terms.get(key), value), 'Unmatched trial terms');
        else terms.set(key, value);
      }
    }
  }
  return digest(versions);
}

function coverage(limits, trial, live) {
  const limit = (kind, key) => limits.find(l => l.kind === kind && l.key === key);
  const direct = limit('provider', 'openai');
  const router = limit('provider', 'openrouter');
  const handler = limit('provider', 'external');
  need(safe([trial.credit, trial.cash]) && safe([live.credit, live.cash]) && direct
    && direct.cap <= Math.min(live.credit, trial.credit) + Math.min(live.cash, trial.cash)
    && (!router || (units(live.routed) && router.cap <= live.routed))
    && (!handler || (units(live.handler) && handler.cap <= live.handler)), 'Insufficient provider coverage');
  need(limits.every(l => l.concurrent === 1 && !l.exhausted && l.maximum <= l.available
    && l.callsUsed + l.pathCalls <= l.calls), 'Incomplete combined reserve');
  return limit;
}

export function verifyAllowance(records, ctx, now, issuing = null, dir = null) {
  const { route } = records[0];
  const { funding } = route;
  if (!trialRoute(route) && !funding.trial) return;
  const { members, trial } = funding;
  const live = controlled(route) ? livePilot(dir, records, ctx, now) : ctx.refreshTrial?.();
  if (controlled(route)) now = live.asOf;
  need(trial && live?.grant === digest(funding) && live.revoked === false
    && live.versions === trial.versions && trial.versions === treatments(records, members)
    && units(trial.time) && units(live.until) && units(now) && now >= funding.from, 'Unconfirmed trial');
  const limit = coverage(balances(records), trial, live);
  const term = controlled(route) ? live.until - trial.margin : live.until;
  let duration = 0, occupiedUntil, end = Math.min(term, funding.until, funding.from + trial.time);
  const active = [];
  for (const record of records) {
    const { route: sibling } = record;
    const grant = live.grants?.[sibling.run];
    need(grant && grant.approvedRoute === digest(sibling) && grant.run === sibling.run
      && grant.scope === sibling.scope && grant.grant === sibling.grant
      && grant.approvedCommon === common(sibling) && grant.revoked === false
      && !record.cancelled && !record.paused && !breachOf(record), 'Unavailable trial member');
    if (members.indexOf(sibling.run) < members.indexOf(route.run))
      need(remainingWork(record).complete, 'Previous arm incomplete');
    for (const d of sibling.decisions) {
      const choice = d.choices[0];
      const { cost } = choice;
      const handling = sessionStep(sibling, { request: { id: d.id, choice } });
      need(d.choices.length === 1 && cost.protected && cost.attempts === (handling ? 0 : 1)
        && cost.depth <= funding.depth && (handling || limit('run-provider', sibling.run + '/' + cost.seat.provider)), 'Unprotected trial expense');
      if (omitted(record, d.id)) continue;
      // A revoked recipient in the last arm must stop even the first send.
      verifyAccess(grant, choice, sibling.solo ? 'internal' : 'mcp');
      const step = stepOf(record, d.id);
      const execution = step?.execution;
      if (handling) {
        if (completedSession(step)) continue;
        need(now >= cost.asOf, 'Future session terms');
        const h = execution?.handling;
        if (h) {
          active.push(h.id);
          // The current slot started at opening. A second page, a resume
          // or the answer cannot restart its clock or spend it twice.
          occupiedUntil = h.opened.body.now + cost.duration;
          need(now >= (h.resumptions.at(-1) ?? h.opened).body.now
            && now <= occupiedUntil, 'Session time exhausted');
        } else duration += cost.duration;
        end = Math.min(end, cost.until);
        continue;
      }
      const attempt = execution?.attempts.at(-1);
      if (attempt?.settlement) {
        need(attempt.settlement.outcome === 'answered' && attempt.settlement.exposure === 'delivered'
          && execution.answer && !execution.conflict, 'Incomplete paid work');
        continue;
      }
      if (attempt) active.push(attempt.id);
      duration += cost.duration;
      need(now >= cost.tariff.asOf, 'Future trial tariff');
      end = Math.min(end, cost.tariff.until);
    }
  }
  need(issuing ? active.length === 1 && active[0] === issuing : !active.length, 'Trial in flight');
  const finish = (occupiedUntil ?? now) + duration;
  need(units(duration) && units(finish) && finish <= end, 'Insufficient time to finish trial');
  checkPin(route, ctx);
  return { now, duration, occupiedUntil, latestStart: occupiedUntil ?? end - duration };
}
