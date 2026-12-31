// The settlement is durable before the usage file is published. A different
// call under the same label can predate identifiers or the report itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { countedSummaryOf } from '../src/counted-spend.js';
import { openReservations, reservationLinesOf } from '../src/spend-reservations.js';
import { budgetOf } from '../src/run-budget.js';
import { runSpendOf, capSpentOf, runSpentUsd, settledNoFileCountedBy, spendReport } from '../src/spend.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const near = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + ' versus ' + y);
const save = (path, data) => fs.writeFileSync(path, JSON.stringify(data), { flag: 'wx' });
function folder() {
  const parent = fs.mkdtempSync(join(tmpdir(), 'thc-after-report-'));
  const dir = join(parent, '2026-11-03T11-00-00-000Z');
  const saved = join(dir, 'superseded');
  fs.mkdirSync(saved, { recursive: true });
  const check = amount => {
    near(runSpentUsd(dir), amount);
    near(spendReport(parent, { now: Date.parse('2026-11-03T12:00:00Z') }).totalUsd, amount);
    near(countedSummaryOf(dir)?.usd ?? 0, amount);
  };
  return { dir, saved, check };
}

for (const legacy of [false, true]) {
  test('a later digest counts at the next cap even before its receipt exists, earlier file ' + legacy, () => {
    const { dir, saved, check } = folder();
    const earlier = legacy ? 0.25 : 0;
    save(join(dir, 'run.json'), { chain: 'fixture' });
    save(join(dir, 'report.json'), { totals: { usd: 0 }, outcome: 'no_consensus', disagreement_groups: [
      { on: 'a', title: 'workshop', posts: [{ by: 'one', stance: 'object', text: 'Measure first.' }] },
    ] });
    if (legacy) save(join(saved, 'digest.call-2.usage.json'), { usd: earlier, provider: 'mock', model: 'older' });
    check(earlier);
    const digest = limit => spawnSync(process.execPath, [cli, 'digest', '--run', '.', '--provider', 'mock', '--model', 'mock-priced', '--max-usd', limit],
      { cwd: dir, timeout: 60_000, encoding: 'utf8', env: { PATH: process.env.PATH } });
    const first = digest('none');
    assert.equal(first.status, 0, first.stderr);
    const [reserved, settled] = reservationLinesOf(dir);
    assert.ok(settled.usd > 0 && settled.usd < reserved.usd);
    assert.equal(settled.id, reserved.id);
    const total = earlier + settled.usd;
    check(total);
    // Reconstruct the interval after settlement and before publication.
    const receipt = join(saved, 'digest.call-1.usage.json');
    const held = join(saved, 'fixture.saved');
    fs.renameSync(receipt, held);
    check(total);
    assert.deepEqual(settledNoFileCountedBy(dir), new Map([[reserved.id, settled.usd]]));
    const retry = digest(String(earlier + reserved.usd + settled.usd / 2));
    assert.equal(retry.status, 4, retry.stdout + retry.stderr);
    assert.deepEqual(reservationLinesOf(dir), [reserved, settled]);
    fs.renameSync(held, receipt);
    check(total);
    assert.equal(settledNoFileCountedBy(dir).size, 0);
  });
}

test('older label matching still applies to an older reservation but cannot cover a fresh stage', () => {
  const { dir, saved, check } = folder();
  const capName = 'openrouter';
  const ask = { label: 'build', seat: 'mock/fixture', capName, usd: 1 };
  const make = (sink, usd) => {
    const id = sink.reserve(ask);
    sink.settle(id, { outcome: 'recorded', usd });
    return id;
  };
  save(join(dir, 'run.json'), { chain: 'fixture' });
  save(join(saved, 'build.1.usage.json'), { usd: 0.25, capName });
  make(openReservations(dir), 0.25);
  check(0.25);
  const reservationId = make(openReservations(dir, { usageById: true }), 0.25);
  check(0.50);
  near(capSpentOf(dir, capName), 0.50);
  save(join(dir, 'build.usage.json'), { reservationId, capName, usd: 0.25 });
  check(0.50);
  near(capSpentOf(dir, capName), 0.50);
});

for (const label of ['digest', 'handoff-from-run', 'contract-draft']) {
  for (const basis of [undefined, 'token_priced']) {
    test('a ' + (basis ? '0.8.4' : '0.8.3') + ' ' + label + ' settlement without a receipt survives an upgrade', () => {
      const { dir, saved, check } = folder();
      save(join(dir, 'run.json'), { chain: 'fixture' });
      save(join(dir, 'report.json'), { totals: { usd: 0 } });
      const sink = openReservations(dir);
      const id = sink.reserve({ label, seat: 'mock/fixture', usd: 1 });
      sink.settle(id, { outcome: 'recorded', usd: 0.125, basis });
      check(0.125);
      assert.deepEqual(settledNoFileCountedBy(dir), new Map([[id, 0.125]]));
      // A receipt with a different figure cannot be this call. Neither can
      // an older unlabelled price explain a later token-priced settlement.
      const prior = basis ? 0.125 : 0.25;
      save(join(saved, label + '.call-2.usage.json'), { usd: prior });
      check(prior + 0.125);
      save(join(saved, label + '.call-1.usage.json'), { usd: 0.125, reservationId: id, basis });
      check(prior + 0.125);
      assert.equal(settledNoFileCountedBy(dir).size, 0);
    });
  }
}

test('one historical receipt can account for only one matching settlement, in either filing order', () => {
  for (const fileFirst of [true, false]) {
    const { dir, saved, check } = folder();
    save(join(dir, 'run.json'), { chain: 'fixture' });
    save(join(dir, 'report.json'), { totals: { usd: 0 } });
    const sink = openReservations(dir);
    const earlier = () => save(join(saved, 'digest.call-1.usage.json'), { usd: 0.125 });
    const settle = () => {
      const id = sink.reserve({ label: 'digest', seat: 'mock/fixture', usd: 1 });
      sink.settle(id, { outcome: 'recorded', usd: 0.125 });
    };
    if (fileFirst) earlier();
    settle();
    if (!fileFirst) earlier();
    check(0.125);
    settle();
    check(0.25);
    assert.deepEqual([...settledNoFileCountedBy(dir).values()], [0.125]);
  }
});

test('a report without counted figures still covers its own stage settlements', () => {
  const { dir } = folder();
  const sink = openReservations(dir);
  const id = sink.reserve({ label: 'build', seat: 'mock/fixture', usd: 1 });
  sink.settle(id, { outcome: 'recorded', usd: 0.125 });
  save(join(dir, 'report.json'), { totals: { usd: 0.125 } });
  near(runSpentUsd(dir), 0.125);
  assert.equal(settledNoFileCountedBy(dir).size, 0);
});

for (const otherModel of [false, true]) {
  test('an older unnumbered digest at the same price, another model ' + otherModel, () => {
    const { dir, saved, check } = folder();
    const report = { totals: { usd: 0 }, maxUsd: 100, outcome: 'no_consensus', disagreement_groups: [
      { on: 'a', title: 'workshop', posts: [{ by: 'one', stance: 'object', text: 'Measure first.' }] },
    ] };
    save(join(dir, 'run.json'), { chain: 'fixture', maxUsd: 100 });
    save(join(dir, 'report.json'), report);
    const sink = openReservations(dir);
    const id = sink.reserve({ label: 'digest', seat: 'mock/mock-priced', usd: 1 });
    sink.settle(id, { outcome: 'recorded', usd: 0.125 });
    const data = { provider: 'mock', model: otherModel ? 'older' : 'mock-priced', usd: 0.125 };
    const file = join(saved, 'digest.call-2.usage.json');
    save(file, data);
    if (otherModel) {
      check(0.25);
      assert.equal(runSpendOf(dir).unknownFigures, 0);
      assert.equal(budgetOf(dir, report).remainingUsd, 99.75);
      return;
    }
    // Same price on the same seat is insufficient evidence to collect a
    // fresh payment. Preserve the historical minimum and expose the gap.
    check(0.125);
    assert.deepEqual(runSpendOf(dir).unknownFiles, ['superseded/digest.call-2.usage.json']);
    assert.equal(countedSummaryOf(dir).unknownFigures, 1);
    for (const r of [report, null]) {
      assert.equal(budgetOf(dir, r).unknownFigures, 1);
      assert.equal(budgetOf(dir, r).remainingUsd, 0);
    }
    const before = reservationLinesOf(dir);
    const cliDigest = model => spawnSync(process.execPath, [cli, 'digest', '--run', '.', '--provider', 'mock', '--model', model, '--max-usd', '100'],
      { cwd: dir, timeout: 60_000, encoding: 'utf8', env: { PATH: process.env.PATH } });
    const retry = cliDigest('mock-priced');
    assert.equal(retry.status, 2, retry.stdout + retry.stderr);
    assert.match(retry.stderr, /receipt.*verified backup/i);
    assert.deepEqual(reservationLinesOf(dir), before);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), data);
    const free = cliDigest('mock-critic-a');
    assert.equal(free.status, 0, free.stderr);
    assert.deepEqual(reservationLinesOf(dir), before);
    // Model a restored copy whose original payment identifier proves that
    // the two rows are indeed the same call.
    fs.renameSync(file, file + '.fixture');
    save(file, { ...data, reservationId: id });
    check(0.125);
    assert.equal(runSpendOf(dir).unknownFigures, 0);
    assert.equal(budgetOf(dir, report).remainingUsd, 99.875);
  });
}
