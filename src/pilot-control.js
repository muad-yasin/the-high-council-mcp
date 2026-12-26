// Trust comes from outside the planning process. No caller-supplied key,
// path, hash, function or record is an authority. This build has no trust
// roots. The controls can be exercised at an intercepted module boundary.
import { randomUUID, verify } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { units, quotation } from './route-cost.js';
import { controlled, pilotPrice } from './pilot-terms.js';
import { enrolled } from './pilot-boundary.js';

function authentic(key, domain, body, signature) {
  return key?.type === 'public' && key.asymmetricKeyType === 'ed25519' &&
    typeof signature === 'string' && /^[a-f0-9]{128}$/.test(signature) &&
    verify(null, Buffer.from(JSON.stringify([domain, body])), key, Buffer.from(signature, 'hex'));
}

function folder(path) {
  const stat = lstatSync(path, { bigint: true });
  need(realpathSync(path) === path && stat.isDirectory() && !(Number(stat.mode) & 0o077)
    && stat.uid === BigInt(process.getuid()), 'Unsafe pilot directory');
  return [path, String(stat.dev), String(stat.ino)];
}

// Each permission applies to one destination, version and purpose.
// Reconstruct this projection instead of trusting a union supplied by an arm.
export function pilotRights(route) {
  const { run, scope, grant, roster, decisions } = route;
  const compact = route.creative?.flash ?? route.solo;
  const sources = new Map();
  for (const { choices: [choice] } of decisions) for (const ref of choice.inputs) {
    const row = { ...ref, to: choice.recipients, purposes: [choice.purpose] };
    sources.set(JSON.stringify(row), row);
  }
  return { run, scope, grant, revoked: false, approvedRoute: digest(route), approvedCommon: compact.common,
    channels: [route.solo ? 'internal' : 'mcp'], recipients: roster, sources: [...sources.values()] };
}

// Inspectable before any enrollment. Hashes refer to the attached exact
// routes, input versions, redaction policy, terms and held roles.
export function permission(root, routes, build, terms, display) {
  const { members } = routes[0].funding;
  const index = routes.map(r => r.method.id);
  need(same(members, routes.map(r => r.run)) && [2,3].includes(members.length)
    && index.slice(0,2).sort().join() === 'flash-a,flash-b'
    && (members.length === 2 || index[2] === 'flash-solo')
    && /^[a-f0-9]{64}$/.test(build) && /^[a-f0-9]{64}$/.test(display), 'Incomplete pilot scope');
  return {
    protocol: 'standard-pair/1', allowance: 2, purpose: 'one private planning comparison', build, display,
    copies: ['private anonymous plan and applicable handoff', 'private evidence for informed comparison'],
    derivative: 'only within the approved same-run reading graph and engineering obligations',
    training: false, reuse: false, caching: false, construction: false, publication: false,
    parent: folder(root), terms: digest(terms), resources: digest(routes[0].funding),
    members: routes.map(route => {
      need(controlled(route) && route.method.version === '1' && route.grant === routes[0].grant
        && same(route.funding, routes[0].funding)
        && (route.solo || (route.creative.approved === 'standard' && route.creative.engineeringAllowance === 2
          && route.creative.flash.protected === 'b')), 'Changed experiment');
      const checked = new Set();
      for (const { choices } of route.decisions) {
        const { actor, cost } = choices[0];
        const key = actor + '/' + cost.kind + '/' + (cost.phase ?? '');
        if (!checked.has(key)) {
          need(same(cost, pilotPrice(actor, cost.kind, terms[actor], choices[0].purpose)), 'Changed deployment or tariff');
          checked.add(key);
        }
      }
      return { run: route.run, folder: folder(join(root, route.run)), method: route.method,
        route: digest(route), rights: digest(pilotRights(route)), brief: (route.creative ?? route.solo).brief,
        context: digest([build, route.run, 'isolated']) };
    }),
  };
}

function trust() {
  const t = enrolled();
  const g = t?.approval;
  need(t && t.owner?.type === 'public' && t.monitor?.type === 'public' && t.auditor?.type === 'public'
    && !t.owner.equals(t.monitor) && !t.owner.equals(t.auditor) && !t.monitor.equals(t.auditor)
    && authentic(t.owner, 'pilot/approval', g?.body, g?.signature)
    && g.body.build === t.build && g.body.terms === digest(t.terms), 'No enrolled pilot authority');
  return t;
}

// The operator may need to post a charge after revocation. Verify the
// physical parent and member without granting fresh access or a new turn.
export function checkPilotFolder(route, dir) {
  if (!controlled(route)) return;
  const { approval } = trust();
  const member = approval.body.members.find(m => m.run === route.run);
  need(member && same(folder(resolve(dir)), member.folder)
    && same(folder(dirname(resolve(dir))), approval.body.parent), 'Pilot folder mismatch');
}

export function checkEnrolled(route, rights, dir = null) {
  if (!controlled(route)) return;
  const t = trust();
  const { members } = t.approval.body;
  const member = members.find(m => m.run === route.run);
  need(member && member.route === digest(route) && member.rights === digest(rights)
    && (!dir || same(folder(resolve(dir)), member.folder)), 'Pilot authority mismatch');
  const proof = witness(t, 'access', { run: route.run });
  need(same(proof.active, route.funding.members) && units(proof.until)
    && proof.now >= route.funding.from && proof.now < Math.min(route.funding.until, proof.until),
    'Expired or mismatched approval');
}

function witness(t, action, values) {
  const challenge = { action, nonce: randomUUID(), permission: digest(t.approval.body), ...values };
  const signed = t.attest(structuredClone(challenge));
  const body = signed?.body;
  need(authentic(t.monitor, 'pilot/witness', body, signed?.signature) && same(body.challenge, challenge)
    && units(body.now) && Math.abs(body.now - Date.now()) <= 1000
    && body.enabled === true && body.revoked === false, 'Stale or revoked pilot');
  return body;
}

// Paid history must be independently attested before replay. A recovered
// solo result may be stored even when its answer commit was interrupted.
export function checkHistory(records) {
  const ids = new Set();
  for (const record of records) for (const { request, execution } of record.steps) {
    for (const a of execution.attempts) {
      if (!a.settlement) continue;
      const { details, units: paid, outcome } = a.settlement;
      const answer = execution.answer;
      const text = answer?.text ?? a.result?.text;
      billProof(details, a, paid, outcome === 'answered' ? text : undefined,
        { run: record.route.run, choice: request.choice });
      const seat = request.choice.cost.seat;
      need(!ids.has(details.id) && details.provider === seat.provider && details.host === seat.host
        && details.model === seat.model && (outcome !== 'answered' || (typeof text === 'string'
          && (answer ? answer.attempt === a.id && digest(text) === answer.hash
            : record.route.solo && a.resultHash === digest(a.result)))), 'Invalid receipt history');
      ids.add(details.id);
    }
  }
}

export function livePilot(dir, records, ctx, now) {
  const t = trust();
  const { route } = records[0];
  const { members, trial } = route.funding;
  const routes = members.map(run => records.find(r => r.route.run === run)?.route);
  need(routes.length === records.length && routes.every(Boolean) && resolve(dir) === join(dirname(resolve(dir)), route.run)
    && same(t.approval.body, permission(dirname(resolve(dir)), routes, t.build, t.terms, t.approval.body.display)),
  'Unmatched whole-pair approval');
  const grants = Object.fromEntries(routes.map(r => [r.run, pilotRights(r)]));
  need(same(ctx.refresh(), grants[route.run]) && trial.cash === 0, 'Unapproved cash or rights');
  checkHistory(records);
  const proof = witness(t, 'validate', { run: route.run });
  need(proof.now >= now && proof.now - now <= 1000 && same(proof.active, members)
    && units(proof.until) && proof.now < proof.until, 'Expired or mismatched approval');
  return { grant: digest(route.funding), grants, versions: trial.versions, revoked: false,
    until: proof.until, credit: proof.credit, cash: 0, routed: proof.routed, handler: proof.handler, asOf: proof.now };
}

// Atomically claim this immutable request at the independent controller.
// The controller must durably refuse a second claim, including after a
// restored local checkpoint. An ambiguous claim is never issued again.
export function claimPilot(route, wire, now, deadline, duration) {
  const t = trust();
  const proof = witness(t, 'consume', { run: route.run, attempt: wire.attempt, identity: digest(wire), deadline });
  const cover = (provider, amount) => units(amount) && amount >= route.funding.limits
    .find(l => l.kind === 'provider' && l.key === provider).cap;
  need(proof.consumed === true && proof.now >= now && proof.now <= deadline && units(proof.until)
    && proof.until >= proof.now + duration + route.funding.trial.margin
    && cover('openai', proof.credit) && cover('openrouter', proof.routed) && cover('external', proof.handler)
    && same(proof.active, route.funding.members), 'Unavailable issue authority');
  return proof.challenge;
}

export function billProof(details, attempt, paid, text, binding) {
  const t = trust();
  const { facts, signature } = details ?? {};
  const fields = ('attempt packet identity units id model provider host permission usage exposure request '
    + 'response answer deployment endpoint account effort retention training reuse cache context invocation usable').split(' ');
  need(facts && same(Object.keys(facts).sort(), fields.sort())
    && Object.values(facts).every(v => v === null || typeof v === 'boolean' || units(v)
      || (typeof v === 'string' && v.length <= 160) || v === facts.usage)
    && (facts.usage === null || (same(Object.keys(facts.usage).sort(), ['cacheRead','cacheWrite','input','output','thinking'])
      && Object.values(facts.usage).every(units))), 'Unsupported invoice fields');
  need(authentic(t.auditor, 'pilot/receipt', facts, signature) && facts.attempt === attempt.id
    && facts.packet === attempt.packet && facts.identity === details.identity && details.identity === attempt.identity && facts.units === paid
    && facts.id === details.id && facts.model === details.model && facts.provider === details.provider
    && facts.host === details.host && facts.permission === digest(t.approval.body)
    && same(facts.usage, details.usage) && facts.exposure === 'delivered'
    && (text === undefined || facts.answer === digest(text)), 'Unverified pilot receipt');
  if (text !== undefined) {
    // Paid does not imply usable. Recheck even on history reads. The
    // independent auditor also binds raw refusal/finish status so the
    // clerk never has to store unredacted response bodies to prove it.
    const { run, choice } = binding;
    const { cost, actor } = choice;
    const terms = t.terms[actor];
    const u = facts.usage;
    const expected = u && quotation({ ...cost, typical: { input: u.input, output: u.output } })?.expected;
    need(facts.usable === true && facts.request === digest([run, attempt.id])
      && facts.context === digest([t.build, run, 'isolated']) && facts.invocation === digest([facts.context, attempt.id])
      && facts.provider === cost.seat.provider && facts.model === cost.seat.model && facts.host === cost.seat.host
      && facts.deployment === terms.deployment && facts.endpoint === terms.endpoint && facts.account === terms.account
      && facts.effort === cost.seat.effort && facts.retention === 'none' && facts.training === false
      && facts.reuse === false && facts.cache === false && u?.input && u.output && !u.cacheRead && !u.cacheWrite
      && u.thinking <= u.output && expected === paid && paid <= attempt.held, 'Unusable pilot receipt');
  }
}

export function approvedTerms(actor) {
  const t = trust();
  return { terms: t.terms[actor], permission: digest(t.approval.body), build: t.build };
}
