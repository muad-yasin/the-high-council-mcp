// An explicit host restriction must never be treated as an absent restriction.
import test from 'node:test';
import assert from 'node:assert/strict';
import { lintChain } from '../src/chain-lint.js';
import { setBudget, setZeroRetention, runSingleStage } from '../src/chain.js';
import { pinnedExtra, PinRefused, ZeroRetentionNoHost } from '../src/price-pin.js';
import { zeroRetentionStops, zdrAllowedHosts } from '../src/zero-retention.js';

const model = 'z-ai/glm-5.3';
const seatOf = only => ({ provider: 'openrouter', model, maxTokens: 500, lab: 'host-scope', extra: { provider: { only } } });
const cfg = seat => ({ name: 'scope', maxRounds: 1, seats: { builder: seat, critics: [{ provider: 'mock', model: 'mock-critic' }] } });
const malformed = ['fireworks', null, [], {}, [''], ['  '], [' fireworks'], ['fireworks', null], ['fireworks\n'], new Array(1)];
const refused = e => e instanceof PinRefused && e.controlFlow === true && e.field === 'extra.provider.only';

test('host restriction: malformed filters are visible in lint and cannot expand the eligible list', () => {
  const all = zdrAllowedHosts(model);
  assert.ok(all.some(t => t.split('/')[0] === 'fireworks') && all.some(t => t.split('/')[0] !== 'fireworks'));
  for (const own of malformed) {
    const seat = seatOf(own);
    assert.deepEqual(zdrAllowedHosts(model, { own }), [], JSON.stringify(own));
    assert.deepEqual(zeroRetentionStops([seat]).stops, [{ model, why: 'own_only', count: 1 }]);
    assert.ok(lintChain(cfg(seat)).some(f => f.kind === 'invalid-provider-only'));
    for (const size of [{}, { zeroRetention: all }]) assert.throws(() => pinnedExtra(seat, seat.extra, size), refused);
  }
  const secretLike = 'do-not-echo-this-value';
  const seat = seatOf(secretLike);
  assert.throws(() => pinnedExtra(seat, seat.extra), e => refused(e) && !e.message.includes(secretLike));
  assert.ok(!JSON.stringify(lintChain(cfg(seat)).filter(f => f.kind === 'invalid-provider-only')).includes(secretLike));
});

test('host restriction: the real call boundary refuses malformed input before the in-memory adapter', async () => {
  const original = globalThis.fetch, saved = process.env.OPENROUTER_API_KEY;
  const attempts = [];
  globalThis.fetch = async (_, options) => {
    attempts.push(JSON.parse(options.body).provider.only);
    return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 5, completion_tokens: 2 }, model, provider: 'Host' }), { status: 200 });
  };
  process.env.OPENROUTER_API_KEY = 'sk-test';
  const stage = only => runSingleStage(seatOf(only), { system: 's', user: 'u', label: 'host-scope' });
  try {
    setBudget(5);
    for (const setting of [true, false]) {
      setZeroRetention(setting);
      for (const only of malformed) await assert.rejects(stage(only), refused);
    }
    assert.deepEqual(attempts, []);
    setZeroRetention(true);
    await stage(['fireworks']);
    assert.deepEqual(attempts, [zdrAllowedHosts(model).filter(x => x.split('/')[0] === 'fireworks')]);
  } finally {
    setBudget(null);
    setZeroRetention(false);
    globalThis.fetch = original;
    if (saved === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = saved;
  }
});

test('host restriction: no request for an empty intersection, no effect on a different provider', () => {
  const seat = seatOf(['a']);
  seat.extra.provider.ignore = ['a'];
  assert.throws(() => pinnedExtra(seat, seat.extra, { zeroRetention: ['a/one', 'b'] }), ZeroRetentionNoHost);
  const omit = seatOf(undefined);
  delete omit.extra.provider.only;
  assert.deepEqual(pinnedExtra(omit, omit.extra, { zeroRetention: ['a', 'b'] }).provider.only, ['a', 'b']);
  const direct = { ...seatOf('a'), provider: 'openai', model: 'gpt-5' };
  assert.equal(pinnedExtra(direct, direct.extra), direct.extra);
  assert.ok(!lintChain(cfg(direct)).some(f => f.kind === 'invalid-provider-only'));
});
