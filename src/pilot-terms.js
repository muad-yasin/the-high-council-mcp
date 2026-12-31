// Private protocol 3, allowance 2. Selecting a method cannot enroll a
// provider. No mutable host, URL, account or model override in the plan.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { quotation, units } from './route-cost.js';

import { CONTROLLED, SESSION } from './handling.js';

export const PILOT = Symbol('intercept only');
export const EDITION = CONTROLLED;
export const SESSION_LAYOUT = 'e3c98989dad6894921715700cfe7531e109b23969ea0373a3ff0e901e7e14766';
// Keep the older enrollment boundary closed even when reading an old record.
export const controlled = route => [EDITION, 'controlled-2', 'controlled-1'].includes((route?.creative ?? route?.solo)?.rehearsal);
const roster = new Map([
  ['amber', ['openai', 'gpt-6-luna', 'api.openai.com']],
  ['birch', ['openrouter', 'z-ai/glm-5.3-flash', 'together']],
  ['cedar', ['openai', 'gpt-6.1-terra', 'api.openai.com']],
  ['delta', ['openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'deepinfra']],
  ['ember', ['openai', 'gpt-6.3-astra', 'api.openai.com']],
  ['flint', ['openrouter', 'mistralai/mistral-5-flash', 'mistral']],
  ['editor', ['external', 'session', 'invoking-mcp']],
]);

export function pilotSeat(lab) {
  need(roster.has(lab), 'Unknown seat');
  const [provider, model] = roster.get(lab);
  return { lab, provider, model, maxTokens: 16384 };
}

export function profile(lab) {
  const { provider, model } = pilotSeat(lab);
  return { provider, model, host: roster.get(lab)[2], effort: lab === 'birch' ? 'max' : 'high',
    retention: 'none', tools: [] };
}

export const dimensions = (kind, phase) => kind === 'solo'
  ? [{ draft: 98304, check: 245760, revise: 524288 }[phase], 32768, 24000, 8000]
  : kind === 'creative' ? [245760, 16384, 3000, 3000]
  : [kind === 'outline' || kind === 'writer' ? 524288 : 245760, 16384, 12000, 6000];

// This is an allowlist for the offline exercise. Each signed deployment
// picks exactly one spelling. No spelling is inferred at response time.
const replyNames = new Map([
  ['together', ['together', 'Together']],
  ['deepinfra', ['deepinfra', 'DeepInfra']],
  ['mistral', ['mistral', 'Mistral']],
]);
function identified(seat, name) {
  return seat.provider === 'openrouter' ? replyNames.get(seat.host)?.includes(name) === true : name === undefined;
}

function endpointAllowed(seat, endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 128) return false;
  if (seat.provider !== 'openrouter') return /^[a-zA-Z0-9._-]+$/.test(endpoint);
  // A base slug matches every eligible variant, even without fallbacks.
  const [base, ...parts] = endpoint.split('/');
  return base === seat.host && parts.length >= 1 && parts.length <= 3
    && parts.every(p => /^[a-z0-9][a-z0-9-]{0,39}$/.test(p));
}

// An allowance for the existing invoking client, with no attempt,
// deployment, tariff, invoice, account identifier or payment authority.
export function pilotWork(lab, kind, terms, phase) {
  if (lab !== 'editor') return pilotPrice(lab, kind, terms[lab], phase);
  const t = terms.session;
  const fields = ['mode','context','maxOutput','duration','overhead','termsId','evidence','verified',
    'effort','retention','training','reuse','caching','asOf','until'];
  const [input, output] = dimensions(kind);
  need(t && !Object.hasOwn(terms, 'editor') && same(Object.keys(t).sort(), fields.sort())
    && t.mode === SESSION && t.verified === true && t.effort === 'high'
    && t.retention === 'none' && t.training === false && t.reuse === false && t.caching === false
    && [t.duration, t.context, t.maxOutput, t.overhead, t.asOf, t.until].every(units)
    && t.duration > 0 && t.asOf < t.until && t.context >= input + output && t.maxOutput >= output
    && t.overhead >= 256 && t.overhead < input
    && [t.termsId,t.evidence].every(s => typeof s === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(s)),
  'Missing session capacity or privacy evidence');
  return { mode: SESSION, kind, input, output, duration: t.duration, attempts: 0, depth: 1,
    protected: true, seat: profile(lab), verification: digest(t), overhead: t.overhead,
    asOf: t.asOf, until: t.until };
}

export function pilotPrice(lab, kind, terms, phase) {
  need(lab !== 'editor', 'No session tariff');
  const { tariff, duration, context, maxOutput, deployment, account, overhead, training, reuse, caching,
    verified, termsId, effort, retention, endpoint, evidence } = terms;
  const [input, output, i, o] = dimensions(kind, phase);
  const seat = profile(lab);
  need([context, maxOutput, overhead, duration].every(units) && overhead >= 256 && overhead < input
    && context >= input + output && maxOutput >= output && verified === true && seat.effort === effort
    && seat.retention === retention && training === false && reuse === false && caching === false
    && identified(seat, terms.replyName) && endpointAllowed(seat, endpoint)
    && [deployment, account, termsId, evidence].every(s => typeof s === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(s)),
  'Missing private deployment evidence');
  const cost = { kind, ...(kind === 'solo' && { phase }), input, output, typical: { input: i, output: o }, duration, attempts: 1, depth: 1,
    protected: true, seat, endpoint, tariff, ...(terms.replyName && { replyName: terms.replyName }),
    verification: digest(terms), overhead };
  const q = quotation(cost);
  need(q?.bound > 0 && q.expected > 0 && tariff.tiers.every(t => t.input && t.output), 'Unpriced deployment');
  return cost;
}

export function checkPilotSeat(seat, cost) {
  const { layer, ...rest } = seat;
  const [input, output] = dimensions(cost.kind, cost.phase);
  if (seat.lab === 'editor') {
    need(layer === undefined && same(rest, pilotSeat('editor')) && same(cost.seat, profile('editor'))
      && cost.mode === SESSION && cost.input === input && cost.output === output && cost.protected
      && cost.attempts === 0 && !Object.hasOwn(cost, 'tariff') && typeof cost.verification === 'string',
    'Unapproved session duty');
    return;
  }
  need(!cost.mode && same(rest, pilotSeat(seat.lab)) && same(cost.seat, profile(seat.lab))
    && identified(cost.seat, cost.replyName) && endpointAllowed(cost.seat, cost.endpoint) && input === cost.input && output === cost.output && cost.protected && cost.attempts === 1
    && typeof cost.verification === 'string' && quotation(cost)?.bound > 0, 'Unapproved pilot expense');
}
