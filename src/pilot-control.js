// Trust comes from outside the planning process. No caller-supplied key,
// path, hash, function or record is an authority. This build has no trust
// roots. The controls can be exercised at an intercepted module boundary.
import { randomUUID, verify } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { units, quotation } from './route-cost.js';
import { verifiedCharge } from './pilot-invoice.js';
import { promptSha256Of } from './cache-integrity.js';
import { sessionChoice, sessionStep, completedSession, SESSION } from './handling.js';
import { EDITION, SESSION_LAYOUT, controlled, pilotWork } from './pilot-terms.js';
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
    protocol: 'standard-pair/3', handling: SESSION, instructions: SESSION_LAYOUT, allowance: 2, purpose: 'one private planning comparison', build, display,
    copies: ['private anonymous plan and applicable handoff', 'private evidence for informed comparison'],
    derivative: 'only within the approved same-run reading graph and engineering obligations',
    training: false, reuse: false, caching: false, construction: false, publication: false,
    parent: folder(root), terms: digest(terms), resources: digest(routes[0].funding),
    members: routes.map(route => {
      need((route.creative ?? route.solo).rehearsal === EDITION && route.method.version === '1' && route.grant === routes[0].grant
        && same(route.funding, routes[0].funding)
        && (route.solo || (route.creative.approved === 'standard' && route.creative.engineeringAllowance === 2
          && route.creative.flash.protected === 'b')), 'Changed experiment');
      for (const { id, choices } of route.decisions) {
        const { actor, cost } = choices[0];
        need(choices.length === 1 && (actor === 'editor') === sessionStep(route, { request: { id, choice: choices[0] } })
          && same(cost, pilotWork(actor, cost.kind, terms, choices[0].purpose)), 'Changed deployment or tariff');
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
  need((route.creative ?? route.solo).rehearsal === EDITION, 'Incompatible pilot edition');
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

function witness(t, action, values, withSignature = false) {
  const challenge = { action, nonce: randomUUID(), permission: digest(t.approval.body), ...values };
  const signed = t.attest(structuredClone(challenge));
  const body = signed?.body;
  need(authentic(t.monitor, 'pilot/witness', body, signed?.signature) && same(body.challenge, challenge)
    && units(body.now) && Math.abs(body.now - Date.now()) <= 1000
    && body.enabled === true && body.revoked === false, 'Stale or revoked pilot');
  return withSignature ? signed : body;
}

// An attestation records a client handoff, not a financial transaction.
// The monitor must bind a fresh, isolated operator context to one member,
// and record the first answer for each stage idempotently across restarts.
function sessionIdentity(t, record, step) {
  const { route, revision } = record;
  const { request, decision, execution: e } = step;
  const packet = decision.packet.hash;
  const member = t.approval.body.members.find(m => m.run === route.run);
  need(sessionStep(route, step) && member && member.route === digest(route)
    && revision === route.creative.version && e.channel === 'mcp' && !e.attempts.length
    && !e.issued && !e.repair && !e.conflict && e.epoch === 0 && e.promptHash === packet
    && digest(e.frame) === decision.packet.frame && promptSha256Of(e.prompt.system, e.prompt.user) === packet,
  'Changed session request');
  const id = 'mcp-' + digest([route.run, request.id, member.route]);
  const binding = digest([revision, member.route, member.rights, request, decision, e.prompt, e.frame, e.channel, e.epoch]);
  return { id, run: route.run, context: member.context, binding, packet };
}

function checkSessionStamp(t, stamp, action, identity, extra, route, cost) {
  const b = stamp?.body;
  const c = b?.challenge;
  need(authentic(t.monitor, 'pilot/witness', b, stamp?.signature) && typeof c?.nonce === 'string'
    && same(c, { action, nonce: c.nonce, permission: digest(t.approval.body), ...identity, ...extra })
    && b.enabled === true && b.revoked === false && b.operator === identity.context && b.confirmed === true
    && units(b.now) && units(b.until) && b.now < b.until, 'Unverified session history');
  const { funding } = route;
  const cover = (provider, amount) => units(amount) && amount >= funding.limits
    .find(l => l.kind === 'provider' && l.key === provider).cap;
  need(same(b.active,funding.members) && b.now >= funding.from && b.now >= cost.asOf
    && b.now < Math.min(funding.until, cost.until) && b.now + funding.trial.margin <= b.until
    && cover('openai', b.credit) && cover('openrouter', b.routed)
    && (b.retryHash === null || (action !== 'session-open' && /^[a-f0-9]{64}$/.test(b.retryHash)
      && (action !== 'session-answer' || b.retryHash === extra.answer))), 'Session authority changed');
  return b.now;
}

export function checkSessionAccess(route) {
  const t = trust();
  const member = t.approval.body.members.find(m => m.run === route.run);
  need(member && member.route === digest(route) && !route.solo, 'Wrong session member');
  const control = witness(t, 'session-access', { run: route.run, context: member.context });
  need(control.operator === member.context && same(control.active, route.funding.members)
    && control.now >= route.funding.from && units(control.until)
    && control.now < Math.min(route.funding.until, control.until), 'No current session access');
}

// Called only at the permission boundary, under both locks. Keep the
// approval check adjacent to the actual return of a prompt or its answer.
export function sessionStamp(record, step, action, extra, window) {
  const t = trust();
  const identity = sessionIdentity(t, record, step);
  const challenge = { action, nonce: randomUUID(), permission: digest(t.approval.body), ...identity, ...extra };
  const stamp = t.attest(structuredClone(challenge));
  need(same(stamp?.body?.challenge,challenge), 'Stale session receipt');
  const { funding } = record.route;
  const { cost } = step.request.choice;
  const now = checkSessionStamp(t, stamp, action, identity, extra, record.route, cost);
  const proof = stamp.body;
  need(now >= window.now && now <= window.latestStart && Math.abs(now - Date.now()) <= 1000
    && (window.occupiedUntil ?? now) + window.duration + funding.trial.margin <= proof.until, 'Session authority changed');
  const h = step.execution.handling;
  if (h) {
    const prior = (h.resumptions.at(-1) ?? h.opened).body;
    need(now >= prior.now && now <= h.opened.body.now + cost.duration, 'Session time exhausted');
    need(!prior.retryHash || prior.retryHash === proof.retryHash, 'Changed session retry');
  }
  return structuredClone(stamp);
}

function checkSessionHistory(t, record, step) {
  const identity = sessionIdentity(t, record, step);
  const { handling: h, answer } = step.execution;
  if (!h) return need(!answer, 'Missing session handoff');
  need(h.id === identity.id && h.packet === identity.packet && Array.isArray(h.resumptions)
    && h.inputBytes === Buffer.byteLength(step.execution.prompt.system) + Buffer.byteLength(step.execution.prompt.user),
  'Damaged session handoff');
  const { cost } = step.request.choice;
  const start = checkSessionStamp(t, h.opened, 'session-open', identity, {}, record.route, cost);
  let at = start, retry = null;
  for (const [i, stamp] of h.resumptions.entries()) {
    const next = checkSessionStamp(t, stamp, 'session-resume', identity,
      { prior: digest(i ? h.resumptions[i - 1] : h.opened) }, record.route, cost);
    need(next >= at && next <= start + cost.duration
      && (!retry || stamp.body.retryHash === retry), 'Changed resumption order');
    at = next;
    retry = stamp.body.retryHash;
  }
  if (answer || h.accepted) {
    need(completedSession(step) && !answer.usage && !answer.claimedBy && !answer.declined,
      'Unmatched session answer');
    const end = checkSessionStamp(t, h.accepted, 'session-answer', identity,
      { prior: digest(h.resumptions.at(-1) ?? h.opened), answer: answer.hash }, record.route, cost);
    need(end >= at && end <= start + cost.duration
      && (!retry || (answer.hash === retry && h.accepted.body.retryHash === retry)), 'Changed handling time');
  }
}

// Paid history must be independently attested before replay. A recovered
// solo result may be stored even when its answer commit was interrupted.
export function checkHistory(records) {
  const ids = new Set();
  const t = trust();
  for (const record of records) for (const step of record.steps) {
    const { request, execution } = step;
    need(record.route.decisions.find(d => d.id === request.id)?.choices.some(c => same(c,request.choice)),
      'Unapproved history');
    if (sessionChoice(request.choice)) {
      checkSessionHistory(t, record, step);
      continue;
    }
    need(!execution.handling, 'A billable seat cannot be a session');
    need(!execution.answer || execution.attempts.length, 'Missing seat attempt');
    for (const a of execution.attempts) {
      if (a.issue) issueProof(t, record.route, a, a.issue);
      if (!a.settlement) continue;
      const { details, units: paid, outcome } = a.settlement;
      const answer = execution.answer;
      const text = answer?.text ?? a.result?.text;
      billProof(details, a, paid, outcome === 'answered' ? text : undefined,
        { run: record.route.run, route: record.route, choice: request.choice });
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
    until: proof.until, credit: proof.credit, cash: 0, routed: proof.routed, asOf: proof.now };
}

// The controller may lose the response to 'consume'. Its separately
// signed witness identifies exactly one request. Reading that witness
// later never permits a send or proves the absence of a charge.
function issueProof(t, route, attempt, stamp) {
  const b = stamp?.body;
  const c = b?.challenge;
  const member = t.approval.body.members.find(m => m.run === route.run);
  const cover = (provider, amount) => units(amount) && amount >= route.funding.limits
    .find(l => l.kind === 'provider' && l.key === provider).cap;
  need(member && member.route === digest(route) && authentic(t.monitor, 'pilot/witness', b, stamp?.signature)
    && c?.action === 'consume' && c.permission === digest(t.approval.body) && c.run === route.run
    && c.attempt === attempt.id && c.identity === attempt.identity && /^[a-f0-9]{64}$/.test(c.identity)
    && typeof c.nonce === 'string' && units(c.deadline) && units(b.now) && b.now <= c.deadline
    && units(c.duration) && c.duration > 0 && b.now >= route.funding.from
    && c.deadline + c.duration <= route.funding.until
    && b.now + c.duration + route.funding.trial.margin <= b.until
    && b.consumed === true && b.enabled === true && b.revoked === false
    && (route.solo || b.operator === member.context) && units(b.until) && b.now < b.until
    && cover('openai', b.credit) && cover('openrouter', b.routed)
    && same(b.active, route.funding.members), 'Unavailable issue authority');
  return structuredClone(stamp);
}

export function claimPilot(route, wire, now, deadline, duration) {
  const t = trust();
  const attempt = { id: wire.attempt, identity: digest(wire) };
  const stamp = witness(t, 'consume', { run: route.run, attempt: wire.attempt,
    identity: attempt.identity, deadline, duration }, true);
  const proof = stamp.body;
  const member = t.approval.body.members.find(m => m.run === route.run);
  need(member && member.context === wire.context && proof.now >= now, 'Unavailable issue authority');
  return issueProof(t, route, attempt, stamp);
}

export function recallPilot(route, attempt) {
  const t = trust();
  const stamp = attempt.issue ?? t.recall?.({ permission: digest(t.approval.body), run: route.run,
    attempt: attempt.id, identity: attempt.identity });
  return stamp == null ? null : issueProof(t, route, attempt, stamp);
}

export function billProof(details, attempt, paid, text, binding) {
  const t = trust();
  need(!sessionChoice(binding?.choice) && ['openai','openrouter'].includes(details?.provider), 'A seat invoice is required');
  const { facts, signature } = details ?? {};
  const fields = ('attempt packet identity units id model provider host permission usage exposure request chargeUsd reportedUsd replyName '
    + 'response answer deployment endpoint account effort retention training reuse cache context invocation usable').split(' ');
  need(facts && same(Object.keys(facts).sort(), fields.sort())
    && [facts.chargeUsd, facts.reportedUsd, facts.replyName].every(v => v === null || typeof v === 'string')
    && Object.values(facts).every(v => v === null || typeof v === 'boolean' || units(v)
      || (typeof v === 'string' && v.length <= 160) || v === facts.usage)
    && (facts.usage === null || (same(Object.keys(facts.usage).sort(), ['cacheRead','cacheWrite','input','output','thinking'])
      && Object.values(facts.usage).every(units))), 'Unsupported invoice fields');
  need(authentic(t.auditor, 'pilot/receipt/3', facts, signature) && facts.attempt === attempt.id
    && facts.packet === attempt.packet && facts.identity === details.identity && details.identity === attempt.identity && facts.units === paid
    && facts.id === details.id && facts.provider === details.provider && facts.permission === digest(t.approval.body)
    // Keep an auditor's debit against the exact wire request even
    // when the observed deployment differs. Never accept its text.
    && [facts.model, facts.host].every(v => typeof v === 'string' && v.length > 0)
    && (text === undefined || (facts.host === details.host && facts.model === details.model))
    && (!binding || facts.request === digest([binding.run, attempt.id]))
    && same(facts.usage, details.usage) && facts.exposure === 'delivered'
    && (text === undefined || facts.answer === digest(text)), 'Unverified pilot receipt');
  if (text !== undefined) {
    const { run, choice, route } = binding;
    issueProof(t, route, attempt, attempt.issue);
    const { cost, actor } = choice;
    const terms = t.terms[actor];
    const u = facts.usage;
    const expected = u && quotation({ ...cost, typical: { input: u.input, output: u.output } })?.expected;
    need(verifiedCharge(cost, details) && facts.usable === true && facts.request === digest([run, attempt.id])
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
