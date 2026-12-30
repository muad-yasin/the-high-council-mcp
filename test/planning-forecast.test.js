import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  costOf, estimateChainRows, expectedCallUsd, priceAt, projectAttemptsTokens, typicalCallUsd,
} from '../src/cost.js';
import { dryRunReport } from '../src/dry-run.js';
import { resetUserPrices, setUserPrices } from '../src/price-table.js';
import { planningForecast, planningForecastLine } from '../src/planning-forecast.js';

const medium = () => JSON.parse(readFileSync(new URL('../chains/plan-medium-council.json', import.meta.url)));
test('planning forecast separates the opening, primary reviews, follow-ups and exchanges', () => {
  const c = medium();
  const copy = structuredClone(c);
  const old = [false, true].map(maximum => estimateChainRows(c, { maximum, accounts: true }));
  const f = planningForecast(c);
  assert.deepEqual(f.typical.passes, [8, 3, 2]);
  assert.ok(f.openingUsd > 0 && f.short.totalUsd < f.typical.totalUsd && f.typical.totalUsd < f.long.totalUsd);
  for (const s of [f.short, f.typical, f.long]) {
    assert.equal(s.totalUsd, f.openingUsd + f.otherUsd + s.panelUsd + s.exchangeUsd + s.followupUsd);
    assert.ok(Math.abs((s.totalUsd - f.openingUsd - f.otherUsd) / s.panelUsd - 1.48) < 1e-10);
  }
  assert.deepEqual(c, copy);
  assert.deepEqual([false, true].map(maximum => estimateChainRows(c, { maximum, accounts: true })), old);
});
test('draft skips opening, task and longer draft count, typed and chain limits bind', () => {
  const c = medium();
  const f = planningForecast(c, { taskChars: 4000, draftChars: 200000, typedReads: 1 });
  assert.equal(f.openingUsd, 0);
  assert.equal(f.promptTokens, 1000);
  assert.equal(f.draftTokens, 50000);
  assert.deepEqual(f.long.passes, [4, 1.5, 1]);
  assert.ok(f.typical.totalUsd < planningForecast(c, { taskChars: 400000, draftChars: 200000, typedReads: 1 }).typical.totalUsd);
  assert.equal(planningForecast({ ...c, maxRounds: 2 }).long.passes[2], 2);
});
test('unknown price, non-ladder and extra paid reviser omit the projection', () => {
  const c = medium();
  assert.equal(planningForecast({ ...c, ladder: undefined }), null);
  const extra = medium();
  extra.seats.reviser = extra.seats.critics[0];
  assert.equal(planningForecast(extra), null);
  c.seats.critics[0].model = 'unknown-planning-rate';
  assert.equal(planningForecast(c), null);
});
test('seat output overrides and caps are honoured, including the opening', () => {
  const c = medium();
  const f = planningForecast(c);
  c.estimate.proposalOutTokens = 500;
  assert.ok(planningForecast(c).openingUsd < f.openingUsd);
  c.seats.critics[0].panelMaxTokens = 500;
  const limited = planningForecast(c).typical.panelUsd;
  assert.ok(limited < f.typical.panelUsd);
  c.seats.critics[0].estimate = { critiqueTokens: 200 };
  assert.ok(planningForecast(c).typical.panelUsd < limited);
});
test('the text and JSON dry runs agree and only the extra forecast treats --draft as a review', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thc-plan-forecast-'));
  writeFileSync(join(dir, 'draft.md'), 'A draft');
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const env = { PATH: process.env.PATH, HOME: dir, NODE_OPTIONS: process.env.NODE_OPTIONS };
  const dry = (...args) => execFileSync(process.execPath, [cli, '--dry-run', '--chain', 'plan-medium-council', ...args],
    { cwd: dir, env, encoding: 'utf8' });
  const a = JSON.parse(dry('--json'));
  assert.ok(dry().includes(planningForecastLine(a.planningForecast)));
  const b = JSON.parse(dry('--json', '--draft', 'draft.md'));
  assert.ok(a.planningForecast.openingUsd > 0);
  assert.equal(b.planningForecast.openingUsd, 0);
  assert.deepEqual(b.estimate, a.estimate);
  assert.deepEqual(b.cap, a.cap);
  assert.deepEqual(b.rows, a.rows);
  assert.ok(dry('--draft', 'draft.md').includes(planningForecastLine(b.planningForecast)));
  const bad = spawnSync(process.execPath, [cli, '--dry-run', '--chain', 'plan-medium-council', '--task', '.'],
    { cwd: dir, env: { ...env, COUNCIL_PII_GATE: 'hardstop' }, encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /COUNCIL_PII_GATE/);
  assert.doesNotMatch(bad.stderr, /EISDIR/);
});

test('missing prices block a projection even for a skipped proposer or dormant paid role', () => {
  const c = medium();
  c.seats.proposers[0].model = 'no-price-for-opening';
  assert.equal(planningForecast(c), null);
  assert.equal(planningForecast(c, { draftChars: 1000 }), null);
  const d = medium();
  d.seats.judge = { provider: 'openrouter', model: 'no-price-for-judge' };
  assert.equal(planningForecast(d), null);
  assert.equal(planningForecast(medium(), { taskChars: -1 }), null);
  assert.equal(planningForecast(medium(), { draftChars: Infinity }), null);
});

test('the review sample requires both the provider and complete model ID', () => {
  const folder = mkdtempSync(join(tmpdir(), 'thc-plan-price-'));
  writeFileSync(join(folder, 'pricing.user.json'), JSON.stringify({
    'openrouter/claude-haiku-5-5': { in: 1, out: 2 },
    'anthropic/claude-haiku-5-5-variant': { in: 1, out: 2 },
  }));
  try {
    setUserPrices(folder);
    const c = medium();
    const seat = c.seats.critics.find(s => s.provider === 'anthropic' && s.model === 'claude-haiku-5-5');
    const before = planningForecast(c);
    seat.estimate = { critiqueTokens: 47100 };
    assert.deepEqual(planningForecast(c).typical, before.typical);
    for (const [provider, model] of [['openrouter', 'claude-haiku-5-5'], ['anthropic', 'claude-haiku-5-5-variant']]) {
      Object.assign(seat, { provider, model });
      delete seat.estimate;
      const pooled = planningForecast(c);
      assert.equal(pooled.fallbackSeats, before.fallbackSeats + 1);
      seat.estimate = { critiqueTokens: 27700 };
      assert.deepEqual(planningForecast(c).typical, pooled.typical);
    }
  } finally { resetUserPrices(); }
});

test('each judge uses its own prompt tier and price pin at the scenario size', () => {
  const c = medium();
  const seat = c.seats.critics.find(s => s.provider === 'openrouter' && s.model === 'openai/gpt-6-luna');
  const low = priceAt(seat.provider, seat.model, 50000);
  const high = priceAt(seat.provider, seat.model, 400000);
  assert.ok(high.out > low.out);
  // A 1,000-token output difference changes no prompt here. Isolate that charge.
  function check(taskChars, expected) {
    seat.estimate = { critiqueTokens: 1000 };
    const f = planningForecast(c, { taskChars });
    seat.estimate.critiqueTokens = 2000;
    const g = planningForecast(c, { taskChars });
    const delta = (g.typical.panelUsd - f.typical.panelUsd) * 1000 / f.typical.passes[seat.layer - 1];
    assert.ok(Math.abs(delta - expected) < 1e-8);
  }
  check(4000, low.out);
  check(1_600_000, high.out);
  const completion = high.out + 1;
  seat.extra = { ...seat.extra, provider: { max_price: { prompt: high.in + 1, completion } } };
  check(4000, completion);
  check(1_600_000, completion);
});

test('the display copy cannot alter the report, admission, reservation or settlement', () => {
  const c = medium();
  const quote = () => dryRunReport(c, {
    history: { runsUsed: 2, days: 30, low: 2, high: 6, mean: 4 }, defaultCapUsd: 1,
  });
  const calls = () => [...c.seats.proposers, ...c.seats.critics].map(seat => {
    const label = seat.layer ? 'panel-1-judge' : 'propose-seat';
    const opts = { user: 'a short request', label, estimate: c.estimate };
    return [expectedCallUsd(seat, opts), typicalCallUsd(seat, opts),
      projectAttemptsTokens(seat, { inputTokens: 300, maxTokens: seat.maxTokens }),
      costOf(seat.provider, seat.model, { input: 300, output: 100 })];
  });
  const before = quote(), budget = calls();
  assert.ok(!Object.hasOwn(before, 'planningForecast'));
  assert.ok(planningForecast(c, { taskChars: 500, typedReads: 1 }));
  assert.ok(planningForecast(c, { draftChars: 250000 }));
  assert.deepEqual(quote(), before);
  assert.deepEqual(calls(), budget);
});
