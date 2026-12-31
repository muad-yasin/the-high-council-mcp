// A post-report reservation is outside the earlier total even if
// only the report survives. The matching receipt can appear later.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openReservations, reservationLinesOf } from '../src/spend-reservations.js';
import { budgetOf } from '../src/run-budget.js';
import { runSpendOf, runSpentUsd } from '../src/spend.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const save = (d, name, data) => fs.writeFileSync(join(d, name), JSON.stringify(data), { flag: 'wx' });
const price = { provider: 'mock', model: 'mock-priced' };
const ask = { label: 'digest', seat: 'mock/mock-priced', usd: 1 };

function earlier(totals, complete = false) {
  const d = fs.mkdtempSync(join(tmpdir(), 'thc-later-'));
  fs.mkdirSync(join(d, 'superseded'));
  save(d, 'run.json', { chain: 'fixture' });
  const report = { totals, maxUsd: 5, stages: [], outcome: 'no_consensus', disagreement_groups: [
    { on: 'a', title: 'workshop', posts: [{ by: 'one', stance: 'object', text: 'Measure first.' }] },
  ] };
  save(d, 'report.json', report);
  if (complete) save(d, 'superseded/digest.call-1.usage.json', { ...price, usd: totals.usd });
  return { d, report };
}

for (const counted of [true, false]) for (const complete of [true, false]) {
  test('a later charge is outside the reported figure, counted ' + counted + ', earlier files ' + complete, () => {
    const { d, report } = earlier({ usd: 2, supersededUsd: 2, ...(counted && { counted: { usd: 2 } }) }, complete);
    const check = (expected, state) => {
      assert.equal(runSpentUsd(d), expected, state);
      assert.equal(budgetOf(d, report).spentUsd, expected, state);
      assert.equal(budgetOf(d, report).remainingUsd, 5 - expected, state);
    };
    check(2, 'report');
    const sink = openReservations(d, { usageById: true, afterReport: true });
    const id = sink.reserve(ask);
    check(3, 'unsettled');
    sink.settle(id, { outcome: 'recorded', usd: 0.125 });
    check(2.125, 'settled');
    save(d, 'superseded/digest.call-2.usage.json', { ...price, usd: 0.125, reservationId: id });
    check(2.125, 'receipt arrived');
    const next = sink.reserve(ask);
    save(d, 'superseded/digest.call-3.usage.json', { ...price, usd: 0.125, reservationId: next });
    check(3.125, 'unsettled with a receipt');
    sink.settle(next, { outcome: 'recorded', usd: 0.125 });
    check(2.25, 'both receipts');
  });
}

test('earlier reservations, including a standalone request, are never added to their own report', () => {
  const { d, report } = earlier({ usd: 2, counted: { usd: 2 }, supersededUsd: 2 });
  const sink = openReservations(d, { usageById: true });
  const id = sink.reserve({ ...ask, usd: 3 });
  sink.settle(id, { outcome: 'recorded', usd: 2 });
  assert.equal(runSpentUsd(d), 2);
  save(d, 'superseded/digest.call-2.usage.json', { ...price, usd: 2, reservationId: id });
  assert.deepEqual(runSpendOf(d), { usd: 2, unknownFigures: 0, unknownFiles: [] });
  assert.equal(budgetOf(d, report).remainingUsd, 3);
});

for (const [label, totals] of [
  ['superseded', { usd: 0, supersededUsd: '120' }],
  ['unreplayed', { usd: 0, unreplayedUsd: -2 }],
  ['counted', { usd: 0, counted: { usd: '120' } }],
]) test('an unreadable ' + label + ' subtotal cannot authorize new spending', () => {
  const { d, report } = earlier(totals);
  save(d, 'superseded/digest.call-1.usage.json', { ...price, usd: 120 });
  const cost = runSpendOf(d);
  assert.deepEqual(cost.unknownFiles, ['report.json']);
  assert.equal(cost.unknownFigures, 1);
  assert.equal(budgetOf(d, report).remainingUsd, 0);
});

function digest(d, amount) {
  const r = spawnSync(process.execPath, [cli, 'digest', '--run', '.', '--provider', 'mock', '--model', 'mock-priced', '--max-usd', String(amount)],
    { cwd: d, env: { PATH: process.env.PATH, HOME: d }, timeout: 60000, encoding: 'utf8' });
  if (r.error) throw r.error;
  assert.equal(r.signal, null);
  return r;
}

for (const complete of [false, true]) test('a second digest cannot spend a later payment again, earlier files ' + complete, () => {
  const { d } = earlier({ usd: 2, supersededUsd: 2, counted: { usd: 2 } }, complete);
  const first = digest(d, 99);
  assert.equal(first.status, 0, first.stderr);
  const [reservation, settlement] = reservationLinesOf(d);
  assert.ok(reservation.afterReport && reservation.usageById && settlement.id === reservation.id);
  assert.ok(settlement.usd > 0 && settlement.usd < reservation.usd);
  const second = digest(d, 2 + reservation.usd + settlement.usd / 2);
  assert.equal(second.status, 4, second.stdout + second.stderr);
  assert.deepEqual(reservationLinesOf(d), [reservation, settlement]);
  assert.ok(Math.abs(runSpentUsd(d) - (2 + settlement.usd)) < 1e-8);
});
