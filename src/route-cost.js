// Internal experimental quotes. All money is in integer millionths of a
// dollar. The caller must supply a verified upper tariff and token bounds.
// The ordinary expected-cost policy and its historical prices stay separate.
import { digest, requireRoute as requireFact, omitted } from './route-store.js';

export const UNIT = 1_000_000;
export const units = n => Number.isSafeInteger(n) && n >= 0;
const named = s => typeof s === 'string' && s.trim().length > 0;
const fields = ['input', 'output', 'write', 'from'];
const total = a => a.reduce((n, v) => {
  requireFact(units(v) && units(n + v), 'Unrepresentable amount');
  return n + v;
}, 0);

function atRate(tier, input, output, fixed, worst) {
  const rate = worst ? Math.max(tier.input, tier.write) : tier.input;
  const amount = BigInt(input) * BigInt(rate) + BigInt(output) * BigInt(tier.output);
  return total([fixed, Number((amount + 999999n) / 1000000n)]);
}

export function quotation(cost) {
  if (!cost) return null;
  const { tariff, input, output, typical, attempts, duration, depth, seat, kind, protected: protectedWork } = cost;
  if (![kind, seat?.provider, seat?.model, seat?.host, seat?.effort, seat?.retention].every(named)
    || !Array.isArray(seat.tools) || !seat.tools.every(named)
    || ![input, output, typical?.input, typical?.output, attempts, duration, depth].every(units)
    || !attempts || !duration || !output || typical.input > input || typical.output > output
    || typeof protectedWork !== 'boolean' || !tariff || !named(tariff.version) || !units(tariff.asOf)
    || !units(tariff.until) || tariff.until <= tariff.asOf || !Array.isArray(tariff.tiers)
    || ![tariff.fee, tariff.tools, tariff.downstream].every(units)) return null;
  const tiers = tariff.tiers;
  if (!tiers.length || tiers[0]?.from !== 0 || !tiers.every((r, i) =>
    fields.every(f => units(r?.[f])) && (!i || r.from > tiers[i - 1].from))) return null;
  const fixed = total([tariff.fee, tariff.tools, tariff.downstream]);
  const typicalRate = tiers.findLast(t => t.from <= typical.input);
  // Upper price over the whole reachable range, including a cache miss or
  // write and all billable output (reasoning included), rounded upward.
  const bound = Math.max(...tiers.filter(t => t.from <= total([input, output]))
    .map(t => atRate(t, input, output, fixed, true)));
  return { expected: atRate(typicalRate, typical.input, typical.output, fixed, false), bound,
    maximum: total([bound * attempts]), attempts, duration, worstDuration: total([attempts * duration]) };
}

export function pricedChoice(choice, cost) {
  return { ...choice, cost, bound: quotation(cost)?.bound ?? null };
}

// A node is a choice, not a sum of mutually exclusive branches. Reuse the
// pinned selection once made. A second paid attempt is always a new row.
export function routeQuote(route, steps = []) {
  const rows = route.decisions.map(({ id, after, choices }) => {
    const pinned = steps.find(s => s.request.id === id);
    const branches = (pinned ? [pinned.request.choice] : choices).map(c => {
      const q = quotation(c.cost);
      return { branch: c.branch, label: c.stage, purpose: c.purpose, recipients: c.recipients,
        sources: c.inputs, kind: c.cost?.kind, provider: c.cost?.seat?.provider, model: c.cost?.seat?.model,
        effort: c.cost?.seat?.effort, protected: c.cost?.protected, tariff: c.cost?.tariff?.version,
        actor: c.actor, channels: c.channels, stop: c.stop, host: c.cost?.seat?.host,
        tools: c.cost?.seat?.tools, retention: c.cost?.seat?.retention, depth: c.cost?.depth,
        asOf: c.cost?.tariff?.asOf, until: c.cost?.tariff?.until, input: c.cost?.input, output: c.cost?.output,
        ...(q && q.bound === c.bound ? q : { bound: null }) };
    });
    return { id, after, branches };
  });
  const unknown = rows.flatMap(r => r.branches.filter(c => c.bound === null).map(c => c.label));
  const sum = (field, predicate = () => true) => unknown.length ? null : total(rows.map(r =>
    Math.max(0, ...r.branches.map(c => predicate(c) ? c[field] : 0))));
  return { route: digest(route), run: route.run, method: route.method, scope: route.scope, grant: route.grant,
    currency: 'USD', unitsPerDollar: UNIT, rows, unknown,
    // These are alternative maxima per metric. Never add the reserve to the total.
    optional: sum('maximum', b => b.kind === 'optional'),
    expected: sum('expected'), maximum: sum('maximum'), normal: sum('bound'),
    completion: sum('bound', b => b.protected), calls: sum('attempts'), duration: sum('worstDuration') };
}

export function checkFunding(route) {
  const { funding } = route;
  const { members, limits, from, until, depth } = funding ?? {};
  requireFact(Array.isArray(members) && members.includes(route.run) && new Set(members).size === members.length
    && members.every(m => typeof m === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(m))
    && units(from) && units(until) && from < until && units(depth)
    && Array.isArray(limits) && limits.length > 0, 'Invalid grant');
  const seen = new Set();
  for (const l of limits) {
    const id = digest([l.kind, l.key]);
    requireFact((['parent', 'run', 'provider', 'purpose', 'recipient'].includes(l.kind)
      || (funding.trial && l.kind==='run-provider'))
      && named(l.key) && (l.kind !== 'parent' || l.key === route.grant)
      && [l.cap, l.opening, l.calls, l.concurrent].every(units) && !seen.has(id), 'Invalid limit');
    seen.add(id);
  }
  const has = (kind, key) => seen.has(digest([kind, key]));
  requireFact(has('parent', route.grant) && members.every(m => has('run', m)), 'Uncovered grant');
  for (const d of route.decisions) {
    for (const c of d.choices) {
      const q = quotation(c.cost);
      requireFact(q && c.bound === q.bound, 'Unknown or changed bound');
      requireFact(has('provider', c.cost.seat.provider) && has('purpose', c.purpose)
        && c.recipients.every(a => has('recipient', a)), 'Uncovered choice');
    }
  }
  if (route.engineering) {
    for (const kind of ['writer', 'review', 'final-read', 'delivery']) {
      requireFact(route.decisions.some(d => d.choices.every(c => c.cost.kind === kind && c.cost.protected)),
        'Missing protected ' + kind);
    }
  }
  return funding;
}

export function applies(limit, run, choice) {
  switch (limit.kind) {
    case 'parent': return true;
    case 'run': return run === limit.key;
    case 'purpose': return choice.purpose === limit.key;
    case 'provider': return choice.cost.seat.provider === limit.key;
    case 'run-provider': return run+'/'+choice.cost.seat.provider===limit.key;
    case 'recipient': return choice.recipients.includes(limit.key);
    default: throw new Error('Invalid limit');
  }
}

// Each grant has a closed list of contributing runs. "opening" is prior
// lifetime use outside these runs. Each attempt replaces its own hold once.
export function balances(records, replacing = null) {
  const { limits } = records[0].route.funding;
  return limits.map(limit => {
    let calls = 0, active = 0, spent = limit.opening, held = 0, reserve = 0, finishCalls = 0;
    let path = 0, pathCalls = 0, maximum = 0, exhausted = false;
    for (const record of records) {
      const { route, steps, cancelled } = record;
      for (const d of route.decisions) {
        if (omitted(record, d.id)) continue;
        const step = steps.find(s => s.request.id === d.id);
        const choice = step?.request.choice;
        const execution = step?.execution;
        const charges = execution?.attempts ?? [];
        if (choice && applies(limit, route.run, choice)) for (const a of charges) {
          calls++;
          if (a.settlement) spent = total([spent, a.settlement.units]);
          else { active++; held = total([held, a.held]); }
        }
        // A held call already covers this duty. Do not reserve it again.
        if (cancelled || execution?.answer || charges.some(a => !a.settlement
          || ['answered', 'awaiting'].includes(a.settlement.outcome))
          || (replacing?.run === route.run && replacing.id === d.id)) continue;
        const eligible = (choice ? [choice] : d.choices).filter(c => applies(limit, route.run, c));
        if (!eligible.length) continue;
        const left = c => Math.max(0, c.cost.attempts - charges.length);
        if (!eligible.some(left)) exhausted = true;
        path = total([path, Math.max(...eligible.map(c => c.bound))]);
        pathCalls++;
        maximum = total([maximum, Math.max(...eligible.map(c => c.bound * left(c)))]);
        const core = eligible.filter(c => c.cost.protected);
        if (core.length) {
          reserve = total([reserve, Math.max(...core.map(c => c.bound))]);
          finishCalls++;
        }
      }
    }
    const available = limit.cap - total([spent, held]);
    return { ...limit, callsUsed: calls, active, spent, held, reserve, finishCalls,
      path, maximum, pathCalls, exhausted, callShortfall: Math.max(0, calls + pathCalls - limit.calls),
      pathShortfall: Math.max(0, path - available),
      available, free: available - reserve, shortfall: Math.max(0, reserve - available) };
  });
}
