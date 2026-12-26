// Deliberately non-dispatchable. Only exact fabricated seats can enter.
// This module has no provider caller, HTTP client, key or URL override.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need } from './route-store.js';
import { compatRequestBody, parseCompatReply } from './providers.js';
import { quotation, units, UNIT } from './route-cost.js';
import { pauseGrant } from './route-budget.js';

export const FABRICATED = Symbol('local-only-compat-exercise');
const routed = ['birch', 'delta', 'flint'];
export const participant = lab => ({ lab, provider: routed.includes(lab) ? 'openrouter' : 'openai',
  model: 'fixture-' + lab + '-v1', maxTokens: 16384 });
export const handler = Object.freeze({ lab: 'editor', provider: 'external', model: 'fixture-handler-v1', maxTokens: 16384 });
export function profile(seat) {
  const { provider, model, lab } = seat;
  const remote = provider === 'openrouter';
  return { provider, model, effort: lab === 'birch' ? 'max' : 'high', tools: [], retention: 'none',
    host: remote ? 'fixture-' + lab : provider === 'external' ? 'local-handler' : 'fixture-direct' };
}

export function checkFixture(seat, cost) {
  const { layer, ...rest } = seat;
  need(same(rest, seat.provider === 'external' ? handler : participant(seat.lab))
    && same(cost.seat, profile(seat)) && cost.tariff.version === 'example-only'
    && cost.input === (cost.kind === 'creative' ? 32768 : 65536), 'Unsupported fabricated route');
}

// Check the complete local serialization before reserving. The deliberately
// conservative byte limit is separate from verifying reported token counts.
export function fixtureBody({ system, user }, { cost }) {
  const { provider, model, effort, host } = cost.seat;
  let body;
  if (provider === 'external') body = { system, user };
  else {
    need(['openai', 'openrouter'].includes(provider), 'Unsupported fixture provider');
    const extra = provider === 'openrouter' ? { reasoning: { effort },
      provider: { only: [host], allow_fallbacks: false, zdr: true, data_collection: 'deny' } }
      : { reasoning_effort: effort, store: false };
    body = compatRequestBody(provider, { model, system,
      sentMessages: [{ role: 'user', content: user }], maxTokens: cost.output, extra });
  }
  need(Buffer.byteLength(JSON.stringify(body)) <= cost.input, 'Fixture packet too long');
  return provider === 'external' ? { handler: body } : { body };
}

// A failed local size check is a durable stop. A fresh reader must
// never suggest continuing as though the next request were covered.
export function screenFixture(dir,context,packet,choice) {
  try { fixtureBody(packet,choice); }
  catch (error) {
    if (error.reason==='Fixture packet too long') pauseGrant(dir,context,true,'oversize');
    throw error;
  }
}

function request(packet, choice, attempt) {
  const { provider, model, host } = choice.cost.seat;
  return { label: packet.label, provider, model, attempt: attempt.id, packet: attempt.packet,
    actor: choice.actor, host, ...fixtureBody(packet, choice) };
}

// A charge is a separate, local simulated billing receipt, never inferred
// from a response body or waived after a malformed or truncated answer.
export async function fabricate(deliver, packet, choice, attempt) {
  const returned = await deliver(request(packet, choice, attempt));
  return readFabrication(packet, choice, attempt, returned);
}

// The two fabricated chat endpoints include reasoning inside completion.
// Enforce that narrow contract here, without changing ordinary parsing for
// providers where reasoning or cache writes are reported differently.
function measured(provider, raw, usage, cost) {
  if (!usage || usage.unreadable) return null;
  const { input, output, thinking, cacheRead = 0, cacheWrite = 0 } = usage;
  if (![input, output, thinking, cacheRead, cacheWrite].every(units) || !input || !output
    || input > cost.input || output > cost.output || thinking > output || cacheRead || cacheWrite) return null;
  if (provider !== 'external') {
    const prompt = raw?.prompt_tokens_details;
    if (raw?.prompt_tokens !== input || raw.completion_tokens !== output || raw.total_tokens !== input + output
      || raw.completion_tokens_details?.reasoning_tokens !== thinking || prompt?.cached_tokens !== 0
      || (Object.hasOwn(prompt, 'cache_write_tokens') && prompt.cache_write_tokens !== 0)) return null;
  }
  return { input, output, thinking, cacheRead, cacheWrite };
}

export function readFabrication(packet, choice, attempt, returned) {
  const sent = request(packet, choice, attempt);
  const identity = digest(sent);
  const { provider, model, host } = sent;
  const { bill, json } = returned ?? {};
  need(bill && bill.identity === identity && bill.attempt === attempt.id && bill.packet === attempt.packet
    && bill.provider === provider && bill.model === model && bill.host === host && units(bill.units)
    && bill.id === 'gen-' + attempt.id && bill.id === json?.id, 'Reconcile fixture billing');
  const details = { identity, id: bill.id, provider, model, host, usage: null };
  const failed = { units: bill.units, exposure: 'delivered', details };
  let reply;
  try {
    reply = provider === 'external' ? json :
      parseCompatReply(provider, { model, base: 'https://fixture.invalid' }, json);
  } catch (error) {
    if (error?.errorBody?.usage) reply = { usage: error.errorBody.usage };
    else return failed;
  }
  const usage = measured(provider, json.usage, reply.usage, choice.cost);
  if (!usage) return failed;
  details.usage = usage;
  const expected = quotation({ ...choice.cost, typical: { input: usage.input, output: usage.output } });
  if (bill.units !== expected?.expected || json.model !== model || reply.model !== model || json.error
    || (Object.hasOwn(json, 'provider') && json.provider !== host)
    || (provider === 'openrouter' && (reply.endpoint !== host || reply.generationId !== bill.id
      || reply.providerReportedCost !== bill.units / UNIT))
    || reply.usage.stop !== 'stop' || typeof reply.text !== 'string' || !reply.text.trim()) return failed;
  if (provider !== 'external') {
    const first = json.choices?.[0], message = first?.message;
    if (!Array.isArray(json.choices) || json.choices.length !== 1 || first?.index !== 0
      || message?.role !== 'assistant' || message.tool_calls || message.function_call || message.refusal) return failed;
  }
  return { ...failed, text: reply.text };
}
