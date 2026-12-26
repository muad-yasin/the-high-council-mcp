// Private protocol 1, allowance 2. Selecting a method cannot enroll a
// provider. No mutable host, URL, account or model override in the plan.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { quotation, units } from './route-cost.js';

export const PILOT = Symbol('intercept only');
export const EDITION = 'controlled-1';
export const controlled = route => (route?.creative ?? route?.solo)?.rehearsal === EDITION;
const roster = new Map([
  ['amber', ['openai', 'gpt-6-luna', 'api.openai.com']],
  ['birch', ['openrouter', 'z-ai/glm-5.3-flash', 'together']],
  ['cedar', ['openai', 'gpt-6.1-terra', 'api.openai.com']],
  ['delta', ['openrouter', 'deepseek/deepseek-v4.1-flash-1214', 'deepinfra']],
  ['ember', ['openai', 'gpt-6.3-astra', 'api.openai.com']],
  ['flint', ['openrouter', 'mistralai/mistral-5-flash', 'mistral']],
  ['editor', ['external', 'parzival', 'isolated-mcp']],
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

function endpointAllowed(seat, endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 128) return false;
  if (seat.provider !== 'openrouter') return /^[a-zA-Z0-9._-]+$/.test(endpoint);
  // A base slug matches every eligible variant, even without fallbacks.
  const [base, ...parts] = endpoint.split('/');
  return base === seat.host && parts.length >= 1 && parts.length <= 3
    && parts.every(p => /^[a-z0-9][a-z0-9-]{0,39}$/.test(p));
}

export function pilotPrice(lab, kind, terms, phase) {
  const { tariff, duration, context, maxOutput, deployment, account, overhead, training, reuse, caching,
    verified, termsId, effort, retention, endpoint, evidence } = terms;
  const [input, output, i, o] = dimensions(kind, phase);
  const seat = profile(lab);
  need([context, maxOutput, overhead, duration].every(units) && overhead >= 256 && overhead < input
    && context >= input + output && maxOutput >= output && verified === true && seat.effort === effort
    && seat.retention === retention && training === false && reuse === false && caching === false
    && endpointAllowed(seat, endpoint) && [deployment, account, termsId, evidence].every(s => typeof s === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(s)),
  'Missing private deployment evidence');
  const cost = { kind, ...(kind === 'solo' && { phase }), input, output, typical: { input: i, output: o }, duration, attempts: 1, depth: 1,
    protected: true, seat, endpoint, tariff, verification: digest(terms), overhead };
  const q = quotation(cost);
  need(q?.bound > 0 && q.expected > 0 && tariff.tiers.every(t => t.input && t.output), 'Unpriced deployment');
  return cost;
}

export function checkPilotSeat(seat, cost) {
  const { layer, ...rest } = seat;
  const [input, output] = dimensions(cost.kind, cost.phase);
  need(same(rest, pilotSeat(seat.lab)) && same(cost.seat, profile(seat.lab))
    && endpointAllowed(cost.seat, cost.endpoint) && input === cost.input && output === cost.output && cost.protected && cost.attempts === 1
    && typeof cost.verification === 'string' && quotation(cost)?.bound > 0, 'Unapproved pilot expense');
}
