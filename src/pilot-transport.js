// Standard text only. No provider keys, global fetch, project URL,
// prompt caching, follow-up, or retries. Identity and invoice evidence
// must come from an independently authenticated receipt service.
import { isDeepStrictEqual as same } from 'node:util';
import { digest, requireRoute as need, readRoute } from './route-store.js';
import { assertOutboundClean } from './outbound-scan.js';
import { deniedReasonsOf } from './denied-models.js';
import { keyDestinationReasons, compatPost, parseCompatReply } from './providers.js';
import { pinnedExtra } from './price-pin.js';
import { loweringReasons } from './reasoning.js';
import { promptSha256Of } from './cache-integrity.js';
import { hasDuplicateKeys } from './json-keys.js';
import { UNIT, units, quotation } from './route-cost.js';
import { stepOf } from './route-decision.js';
import { sessionChoice } from './handling.js';
import { pilotSeat, checkPilotSeat } from './pilot-terms.js';
import { approvedTerms, billProof } from './pilot-control.js';
import { pauseGrant, recoverIssueProof, sealIssue } from './route-budget.js';
import { verifiedCharge } from './pilot-invoice.js';
import { transmit } from './pilot-boundary.js';

function extraFor(seat, cost) {
  const { effort } = cost.seat;
  const host = cost.endpoint;
  if (seat.provider === 'openai') return { reasoning_effort: effort, store: false, prompt_cache_options: { mode: 'explicit' } };
  need(seat.provider === 'openrouter', 'Wrong pilot endpoint');
  const tiers = cost.tariff.tiers.filter(t => t.from <= cost.input);
  const max_price = { prompt: Math.max(...tiers.map(t => t.input)) / UNIT,
    completion: Math.max(...tiers.map(t => t.output)) / UNIT };
  const provider = { only: [host], order: [host], allow_fallbacks: false, require_parameters: true,
    data_collection: 'deny', zdr: true, max_price };
  const extra = pinnedExtra(seat, { reasoning: { effort }, provider },
    { zeroRetention: [host], promptTokens: cost.input });
  need(same(extra.provider, { ...provider, ignore: ['open-inference'] }), 'Changed routing');
  return extra;
}

export function prepareFrame(packet, choice) {
  if (!sessionChoice(choice)) return preparePost(packet, choice);
  const { system, user, label } = packet;
  checkPilotSeat(pilotSeat(choice.actor), choice.cost);
  need(label === choice.stage && [system,user].every(s => typeof s === 'string' && s.isWellFormed()),
    'Invalid session packet');
  assertOutboundClean(label, packet);
  return { handler: { system, user } };
}

export function preparePost(packet, choice) {
  const { system, user, label } = packet;
  const { cost, actor } = choice;
  const { model, provider } = cost.seat;
  const seat = pilotSeat(actor);
  checkPilotSeat(seat, cost);
  need(label === choice.stage && [system, user].every(s => typeof s === 'string' && s.isWellFormed()),
    'Invalid pilot packet');
  assertOutboundClean(label, packet);
  need(provider === 'openai' || provider === 'openrouter', 'No provider request for an MCP stage');
  const extra = extraFor(seat, cost);
  need(!deniedReasonsOf({ ...seat, extra }).length && !loweringReasons(extra, seat).length, 'Disallowed seat');
  const wire = compatPost(provider, { model, system, sentMessages: [{ role: 'user', content: user }],
    maxTokens: cost.output, extra });
  const expected = provider === 'openai' ? 'https://api.openai.com/v1' : 'https://openrouter.ai/api/v1';
  need(wire.url === expected + '/chat/completions' && !keyDestinationReasons({ ...seat, baseUrl: expected }, {}).length,
    'Unknown endpoint');
  return wire;
}

// One token per serialized UTF-8 byte is a deliberately pessimistic test
// envelope. Real tokenization and hidden framing require independent proof.
export function sizeOfPost(post, cost) {
  const bytes = Buffer.byteLength(JSON.stringify(post.body ?? post.handler));
  const bound = bytes + cost.overhead;
  need(units(bound) && bound <= cost.input, 'Pilot context exhausted');
  return { bytes, bound, output: cost.output };
}

export function screenPilot(dir, ctx, packet, choice) {
  try { return sizeOfPost(prepareFrame(packet, choice), choice.cost); }
  catch (error) {
    if (error.reason === 'Pilot context exhausted') pauseGrant(dir, ctx, true, 'oversize');
    throw error;
  }
}

function wireFor(route, packet, choice, attempt) {
  const { cost, actor } = choice;
  const { provider, model, host } = cost.seat;
  const { permission, build, terms } = approvedTerms(actor);
  need(digest(terms) === cost.verification && promptSha256Of(packet.system, packet.user) === attempt.packet,
    'Unapproved pilot request');
  const post = preparePost(packet, choice);
  const measured = sizeOfPost(post, cost);
  const context = digest([build, route.run, 'isolated']);
  return { run: route.run, label: packet.label, actor, provider, model, host, permission,
    deployment: terms.deployment, account: terms.account, endpoint: terms.endpoint,
    context, invocation: digest([context, attempt.id]), request: digest([route.run, attempt.id]),
    method: 'POST', redirect: 'error', retry: false, packet: attempt.packet, attempt: attempt.id,
    grant: digest(route), maximum: attempt.held, measured, ...post };
}

export async function dispatchPilot(dir, ctx, id, packet, choice, attempt) {
  const wire = wireFor(readRoute(dir).route, packet, choice, attempt);
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(choice.cost.duration)]);
  signal.throwIfAborted();
  const claim = sealIssue(dir, ctx, id, wire);
  signal.throwIfAborted();
  need(Date.now() <= claim.deadline, 'Pilot issue deadline passed');
  const result = await transmit(structuredClone(wire), claim, signal);
  const receipt = reconcilePost(dir, id, result);
  if (signal.aborted) delete receipt.text;
  return receipt;
}

// Read the JSON number lexeme before Number conversion can hide a
// small difference. Only the cost on this reply's own usage object
// counts. An unrelated nested cost cannot repair it.
function observeReply(raw) {
  const absent = { json: null, rawUsd: null, replyName: null };
  if (typeof raw?.body !== 'string' || Buffer.byteLength(raw.body) > 4000000 || hasDuplicateKeys(raw.body)) return absent;
  try {
    const prices = new WeakMap();
    const json = JSON.parse(raw.body, function(key, value, context) {
      if (key === 'cost' && typeof value === 'number' && context?.source?.length <= 160) {
        prices.set(this, context.source);
      }
      return value;
    });
    const name = json?.provider;
    return { json, rawUsd: prices.get(json?.usage) ?? null,
      replyName: typeof name === 'string' && name.length <= 64 ? name : null };
  } catch { return absent; }
}

function rawReply(wire, raw, cost, json, details) {
  const { provider, model, host } = wire;
  if (raw?.status !== 200 || !json || !verifiedCharge(cost, details)) return null;
  let parsed;
  try {
    parsed = parseCompatReply(provider, { model, base: wire.url }, json);
  } catch { return null; }
  if (!parsed || parsed.model !== model || json?.model !== model || json.error ||
      parsed.usage?.unreadable || parsed.usage?.stop !== 'stop' || typeof parsed.text !== 'string' ||
      !parsed.text.trim() || !parsed.text.isWellFormed()) return null;
  const { input, output, thinking, cacheRead = 0, cacheWrite = 0 } = parsed.usage;
  if (![input, output, thinking, cacheRead, cacheWrite].every(units) || !input || !output || cacheRead || cacheWrite
    || input > wire.measured.bound || input > cost.input || output > cost.output || thinking > output) return null;
  {
    const { choices, usage } = json;
    const message = choices?.[0]?.message;
    if (!Array.isArray(choices) || choices.length !== 1 || choices[0].index !== 0 || message?.role !== 'assistant'
      || message.tool_calls || message.function_call || message.refusal || choices[0].finish_reason !== 'stop'
      || usage.prompt_tokens !== input || usage.completion_tokens !== output || usage.total_tokens !== input + output
      || usage.completion_tokens_details?.reasoning_tokens !== thinking || usage.prompt_tokens_details?.cached_tokens !== 0
      || (Object.hasOwn(usage.prompt_tokens_details, 'cache_write_tokens') && usage.prompt_tokens_details.cache_write_tokens !== 0)
      || (Object.hasOwn(json,'provider') && json.provider !== (cost.replyName ?? host))
      || (provider === 'openrouter' && (parsed.endpoint !== cost.replyName || parsed.generationId !== json.id))) return null;
  }
  const quote = quotation({ ...cost, typical: { input, output } });
  if (!quote || (provider === 'openrouter' && parsed.providerReportedCost !== json.usage.cost)) return null;
  return { id: json.id, text: parsed.text, units: quote.expected, usage: { input, output, thinking, cacheRead, cacheWrite } };
}

// Reconstruct from the approved run. Never take a wire or a receipt
// identity from the caller for a recovery.
export function recoverPilotIssue(dir, context, id) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  const attempt = step?.execution.attempts.at(-1);
  const issued = step?.execution.issued;
  need(attempt && issued?.id === attempt.id && !attempt.settlement, 'No pending issue');
  const { choice } = step.request;
  const packet = record.route.solo ? issued : { ...step.execution.prompt, label: choice.stage };
  const wire = wireFor(record.route, packet, choice, attempt);
  return recoverIssueProof(dir, context, id, wire);
}

// A verified invoice may still describe a refusal, an unusable reply, or
// a breach. Without a verified invoice leave the original hold unchanged.
export function reconcilePost(dir, id, returned) {
  const record = readRoute(dir);
  const step = stepOf(record, id);
  const attempt = step?.execution.attempts.at(-1);
  const issued = step?.execution.issued;
  need(attempt?.identity && issued?.id === attempt.id && returned?.receipt?.facts, 'No authenticated pilot delivery');
  const { choice } = step.request;
  const packet = record.route.solo ? issued : { ...step.execution.prompt, label: choice.stage };
  const wire = wireFor(record.route, packet, choice, attempt);
  const { facts, signature } = returned.receipt;
  const { provider, model, host } = wire;
  const { json, rawUsd, replyName } = observeReply(returned.raw);
  const details = { identity: digest(wire), provider, model, host, id: facts.id, rawUsd, replyName,
    usage: facts.usage, facts, signature };
  billProof(details, attempt, facts.units);
  need(/^[A-Za-z0-9_.:-]{1,100}$/.test(facts.id) && units(facts.units)
    && facts.request === wire.request && facts.response === digest(returned.raw), 'Invalid pilot invoice');
  const result = { units: facts.units, exposure: 'delivered', details };
  const reply = rawReply(wire, returned.raw, choice.cost, json, details);
  if (reply && attempt.issue && facts.usable === true && facts.invocation === wire.invocation && facts.id === reply.id && facts.answer === digest(reply.text)
    && facts.units === reply.units && same(facts.usage, reply.usage)
    && facts.effort === choice.cost.seat.effort && facts.retention === 'none'
    && facts.training === false && facts.reuse === false && facts.cache === false
    && facts.context === wire.context && facts.deployment === wire.deployment &&
    facts.endpoint === wire.endpoint && facts.account === wire.account &&
    facts.units <= wire.maximum) result.text = reply.text;
  return result;
}
