// Fixed prices and local actors for offline route tests only.
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../../src/route-store.js';
import './approved-session.js';
import { CANDIDATE_RUN } from '../../src/run-revision.js';
import { pinRoute } from '../../src/route-decision.js';
import { pricedChoice } from '../../src/route-cost.js';
import { promptSha256Of } from '../../src/cache-integrity.js';

export const terms = (fee = 60000, change = {}) => ({
  kind: 'work', protected: false, input: 1000, output: 1000, typical: { input: 12, output: 40 },
  attempts: 1, duration: 100, depth: 1,
  seat: { provider: 'mock', model: 'mock-builder', effort: 'high', host: 'local', retention: 'none', tools: [] },
  tariff: { asOf: 10, until: 90000, version: 'test-1', tiers: [{ from: 0, input: 0, write: 0, output: 0 }],
    fee, tools: 0, downstream: 0 }, ...change,
});

export function job(id, cost = terms(), after = [], change = {}) {
  const choice = { stage: id, actor: 'editor', branch: 'ordinary', purpose: id, recipients: ['editor'],
    inputs: [{ id: 'notes', version: 'v1' }], stop: 'one response', channels: ['internal'], ...change };
  return { id, choices: [pricedChoice(choice, cost)], after };
}

export function group(decisions, { members = ['first'], parent = 100000, opening = 0, adjust = () => {} } = {}) {
  const limits = [];
  const add = (kind, key, cap = 10000000) => {
    if (limits.some(l => l.kind === kind && l.key === key)) return;
    const limit = { kind, key, cap, opening: kind === 'parent' ? opening : 0, calls: 100, concurrent: 10 };
    adjust(limit);
    limits.push(limit);
  };
  add('parent', 'family', parent);
  for (const run of members) add('run', run);
  for (const { choices } of decisions) for (const c of choices) {
    add('provider', c.cost.seat.provider);
    add('purpose', c.purpose);
    for (const actor of c.recipients) add('recipient', actor);
  }
  return { members, from: 200, until: 100000, depth: 4, limits };
}

export function controller(route, now = () => 1000) {
  const choices = route.decisions.flatMap(d => d.choices);
  const authority = { approvedRoute: digest(route), run: route.run, scope: route.scope, grant: route.grant,
    channels: ['mcp', 'file', 'internal'], recipients: route.roster,
    sources: choices.flatMap(c => c.inputs.map(i => ({ ...i, to: c.recipients, purposes: [c.purpose] }))) };
  return { authority, supported: route.method, runRevision: CANDIDATE_RUN, refresh: () => authority, now };
}

export function fixture(decisions, opts = {}) {
  const funding = group(decisions, opts);
  const root = mkdtempSync(join(tmpdir(), 'funded-'));
  return funding.members.map(run => {
    const dir = join(root, run);
    mkdirSync(dir);
    const route = { run, scope: 'v1', grant: 'family', seed: 'test', method: { id: 'local', version: 'v1' },
      roster: [...new Set(decisions.flatMap(d => d.choices.flatMap(c => c.recipients)))], funding, decisions, ...opts.planning };
    const ctx = controller(route);
    pinRoute(dir, ctx, route);
    return { dir, route, ctx };
  });
}
export function packetOf({ system, user, fingerprint }) {
  return { hash: promptSha256Of(system, user), fingerprint };
}
