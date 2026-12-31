// Item 206. Different cutoffs are deliberate. The routed price is a
// conservative local row, not a quotation from the provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import { costOf, estimateChainRows, priceAt, projectAttempts, projectStage, summarise } from '../src/cost.js';
import { dryRunReport } from '../src/dry-run.js';
import { pinnedExtra } from '../src/price-pin.js';

const direct = { provider: 'anthropic', model: 'claude-haiku-5-5', maxTokens: 2000 };
const routed = { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5', originalProvider: 'anthropic', maxTokens: 2000 };
const sizes = [99999, 100000, 100001];
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, `${a} expected ${b}${a < b ? ' (short)' : ''}`);
const tier = (s, n) => n >= (s === direct ? 100001 : 100000) ? 0.5 : 0.1;
const config = (seat, promptTokens) => ({
  name: 'tier-example', maxRounds: 1, estimate: { promptTokens, draftTokens: 100, critiqueTokens: 300 },
  seats: { builder: seat, reviser: seat, criteria: seat, critics: [{ ...seat, lab: 'fixture' }] },
});

for (const seat of [direct, routed]) {
  const { provider, model, maxTokens } = seat;
  const read = seat === direct ? 0.1 : 0.11;
  for (const n of sizes) {
    const rate = tier(seat, n);
    test(`${provider} ${n} · the framed dry run uses the per-call tier, including the output`, () => {
      const row = cfg => dryRunReport(cfg).rows.find(r => r.label === 'build');
      const assumed = 2000;
      const offset = row(config(seat, assumed)).inputTokens - assumed;
      const cfg = config(seat, n - offset);
      const built = row(cfg);
      assert.equal(built.inputTokens, n);
      const max = estimateChainRows(cfg, { maximum: true }).find(r => r.label === 'build');
      assert.equal(max.input, n);
      near(max.usd, projectStage(seat, { user: 't'.repeat(4 * n) }));
      near(built.usd, rate * (n + 5 * built.outputTokens) / 1e6);
    });

    test(`${provider} ${n} · read, short and long write, held amount, prompt threshold and settled total`, () => {
      const p = priceAt(provider, model, n);
      assert.deepEqual([p.in, p.out], [rate, rate * 5]);
      if (seat === routed) assert.deepEqual(pinnedExtra(seat, undefined, { promptTokens: n }).provider.max_price, { prompt: rate, completion: 5 * rate });
      for (const ttl of seat === direct ? ['5m', '1h'] : ['5m']) {
        const mult = ttl === '1h' ? 2 : seat === direct ? 1.25 : 1.375;
        const frame = { system: 's', user: 't'.repeat(4 * n - 1), cache: { headChars: 4 * (n - 9), ttl } };
        const { first, retry } = projectAttempts(seat, frame);
        near(first, (9 + (n - 9) * mult + 5 * maxTokens) * rate / 1e6);
        near(projectStage(seat, frame), first + retry);
        assert.ok(retry >= first);
        const usage = { input: 9, cacheRead: 11, cacheWrite: n - 20, cacheAsked: ttl, output: 100, thinking: 90 };
        const cost = costOf(provider, model, usage);
        const measured = rate * (9 + read * 11 + (n - 20) * mult + 500) / 1e6;
        near(cost.usd, measured);
        const sum = summarise([{ provider, model, usage }]);
        near(sum.usd, measured);
        assert.equal(sum.input + sum.cacheRead + sum.cacheWrite, n);
        assert.ok(measured <= first);
      }
    });
  }
}

test('repeated long rows charge the tier of ONE call, and a higher own pin survives the preview', () => {
  const seat = { ...routed, extra: { provider: { max_price: { prompt: 0.6, completion: 3 } } } };
  const cfg = { ...config(seat, 210000), deep_dive: { enabled: true, chunkChars: 400000, maxCalls: 2 } };
  cfg.seats.deep_dive = seat;
  const rows = estimateChainRows(cfg);
  const dives = rows.filter(r => /^deep-dive-.*-\d+$/.test(r.label));
  assert.equal(dives.length, 2);
  for (const r of [...dives, rows.find(r => r.label === 'build')]) {
    assert.ok(r.input > 100000);
    near(r.usd, (0.6 * r.input + 3 * r.output) / 1e6);
  }
  const short = { ...cfg, deep_dive: { ...cfg.deep_dive, chunkChars: 240000 } };
  short.seats = { ...cfg.seats, deep_dive: routed };
  const small = estimateChainRows(short).filter(r => /^deep-dive-.*-\d+$/.test(r.label));
  assert.equal(small.length, 2);
  for (const r of small) {
    assert.ok(r.input < 100000 && r.input * 2 > 100000);
    near(r.usd, (0.1 * r.input + 0.5 * r.output) / 1e6);
  }
});
