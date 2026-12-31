import test from 'node:test';
import assert from 'node:assert/strict';
import { budgetState, runSingleStage, setBudget, setCache, setChargeHook } from '../src/chain.js';
import { parseCompatReply } from '../src/providers.js';
import { withMalformedKeysInProcess } from './helpers/no-real-keys.js';

const seat = { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', originalProvider: 'anthropic', maxTokens: 2000 };
const head = 'A shared opening.\n';
const body = { prompt_tokens: 100000, completion_tokens: 10 };
const error = usage => ({ error: { code: 400, message: 'synthetic rejection' }, usage });

test('an error with usage retains the same cache class and counts as a normal reply', () => {
  const options = { model: seat.model, base: 'https://example.invalid', cache: { ttl: '5m', head } };
  for (const usage of [body, { ...body, prompt_tokens_details: { cached_tokens: 1000, cache_write_tokens: 50000 } }]) {
    const { stop, ...successful } = parseCompatReply(seat.provider, options, { usage, choices: [{ message: { content: 'ok' } }] }).usage;
    assert.equal(successful.cacheAsked, '5m');
    assert.throws(() => parseCompatReply(seat.provider, options, error(usage)), e => {
      assert.deepEqual(e.errorBody.usage, successful);
      return true;
    });
  }
});

test('one marked request, an error carrying usage but no cache counts, one conservative debit', async t => {
  const original = globalThis.fetch;
  const calls = [], charges = [];
  t.after(() => { globalThis.fetch = original; setChargeHook(null); setBudget(null); setCache(null); });
  await withMalformedKeysInProcess(async () => {
    setCache(null);
    setBudget(1);
    setChargeHook(charge => charges.push(charge));
    globalThis.fetch = async (_, options) => {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify(error(body)));
    };
    // The adapter rejects malformed headers before invoking the installed stub.
    process.env.OPENROUTER_API_KEY = 'synthetic-offline-adapter';
    await assert.rejects(runSingleStage(seat, {
      system: 's', user: head + 'u'.repeat(4 * body.prompt_tokens - head.length - 1), cacheHead: head, cacheTtl: '5m', label: 'panel-1-judge',
    }), /synthetic rejection/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].messages.at(-1).content[0].cache_control.type, 'ephemeral');
    assert.equal(charges.length, 1);
    assert.equal(charges[0].basis, 'provider_usage');
    const due = (100000 * 0.5 * 1.375 + 10 * 2.5) / 1e6;
    assert.equal(charges[0].usd, budgetState().spent);
    assert.ok(Math.abs(charges[0].usd - due) < 1e-12, `${charges[0].usd} expected ${due}`);
  });
});
