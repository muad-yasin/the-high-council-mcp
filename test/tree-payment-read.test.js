// A failed read must never increase the amount a member can return.
// Exercise each individual read, including the ones after the strict check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join, resolve } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { gateTree, returnedUsdOf, closeReturnOf } from '../src/tree-budget.js';
import { appendTreeEvent } from '../src/tree-record.js';
import { RESERVATIONS_FILE } from '../src/spend-reservations.js';
import {
  IDS, approveFrontier, claim, closedRootTree, hostnameOf, registerKid,
  reservedLine, settledLine, syntheticRun, writeLines,
} from './helpers/tree-fixture.js';

function interrupt(path, at, run) {
  const original = fs.readFileSync;
  let reads = 0;
  try {
    fs.readFileSync = function (file, ...args) {
      if (typeof file === 'string' && resolve(file) === resolve(path) && ++reads === at) {
        throw Object.assign(new Error('interrupted read'), { code: 'EIO' });
      }
      return original(file, ...args);
    };
    syncBuiltinESMExports();
    const result = run();
    assert.ok(reads >= at && reads > 0);
    return { result, reads };
  } finally {
    fs.readFileSync = original;
    syncBuiltinESMExports();
  }
}

function setup(source) {
  const t = closedRootTree({ cap: 100 });
  const key = approveFrontier(t.rootDir, ['R/M1']);
  const runId = IDS[0];
  registerKid(t, key, 'R/M1', runId, 10);
  appendTreeEvent(t.rootDir, { event: 'node_started', ...claim('R/M1', runId, process.pid, 1, hostnameOf()) });
  const dir = syntheticRun(t, runId, {});
  if (source === RESERVATIONS_FILE) writeLines(t, runId, 'R/M1', [reservedLine('r1', 2.5, 'build')]);
  else fs.writeFileSync(join(dir, source), JSON.stringify({ provider: 'mock', model: 'mock-priced', usd: 2.5 }), { flag: 'wx' });
  return { dir, root: t.rootDir, node: { phase: 'stopped', runId, grant: { amount: 10 }, topUps: [] } };
}

for (const source of [RESERVATIONS_FILE, 'build.usage.json']) {
  test('a tree gate never clears a missing cost after checking ' + source, () => {
    const { dir, root } = setup(source);
    const read = at => interrupt(join(dir, source), at, () => gateTree(root));
    const { result, reads } = read(0);
    assert.ok(result.ok, JSON.stringify(result.problems));
    assert.equal(result.treeSpentUsd, 2.5);
    for (let at = 1; at <= reads; at++) {
      const g = read(at).result;
      assert.ok(!g.ok || g.treeSpentUsd === 2.5, JSON.stringify({ at, reads, spent: g.treeSpentUsd, problems: g.problems }));
    }
    assert.equal(gateTree(root).treeSpentUsd, 2.5);
  });
  test('a failed ' + source + ' read cannot refund a call at a close', () => {
    const { dir, node } = setup(source);
    for (const fn of [closeReturnOf, returnedUsdOf]) {
      const read = at => interrupt(join(dir, source), at, () => fn(node, dir, 0));
      const { result, reads } = read(0);
      assert.equal(result.returnedUsd ?? result, 7.5);
      for (let at = 1; at <= reads; at++) {
        const r = read(at).result;
        const amount = r.returnedUsd ?? r;
        assert.ok(amount === 7.5 || amount === 0, JSON.stringify({ at, reads, amount, fn: fn.name }));
        if (fn === closeReturnOf) assert.equal(r.spendUnknown, amount === 0);
      }
      assert.deepEqual(read(0).result, result);
    }
  });
}

test('a malformed member report with no supporting records cannot establish a full refund', () => {
  const { dir, node } = setup(RESERVATIONS_FILE);
  const lost = join(dir, 'lost');
  fs.mkdirSync(lost);
  fs.writeFileSync(join(lost, 'report.json'), '{');
  assert.deepEqual(closeReturnOf(node, lost, 0), { returnedUsd: 0, spendUnknown: true });
  assert.equal(returnedUsdOf(node, lost, 0), 0);
});

for (const listed of [true, false]) test('an interrupted report cannot increase the refund, stage listed ' + listed, () => {
  const { dir, node } = setup('build.usage.json');
  const stages = listed ? [{ label: 'build', usd: 2.5 }] : [];
  fs.writeFileSync(join(dir, 'report.json'), JSON.stringify({ totals: { usd: 7 }, stages }), { flag: 'wx' });
  // An unlisted file is a real additional payment beyond the report.
  const dollars = listed ? 3 : 0.5;
  assert.equal(closeReturnOf(node, dir, 0).returnedUsd, dollars);
  assert.deepEqual(interrupt(join(dir, 'report.json'), 1, () => closeReturnOf(node, dir, 0)).result,
    { returnedUsd: 0, spendUnknown: true });
  assert.equal(closeReturnOf(node, dir, 0).returnedUsd, dollars);
});

for (const outcome of ['unknown', 'negative', 'malformed', 'higher']) {
  for (const receipt of [true, false]) {
    test('a rejected close does not add a second hold, ' + outcome + ', receipt ' + receipt, () => {
      const { dir, root, node } = setup(RESERVATIONS_FILE);
      if (receipt) fs.writeFileSync(join(dir, 'build.usage.json'), JSON.stringify({
        provider: 'mock', model: 'mock-priced', reservationId: 'r1', usd: 1.5,
      }), { flag: 'wx' });
      const amount = outcome === 'negative' ? -1 : outcome === 'malformed' ? '1.50' : outcome === 'higher' ? 3.25 : 1.5;
      const line = { ...reservedLine('r1', 2.5, 'build'), event: 'settled', usd: amount,
        outcome: outcome === 'negative' || outcome === 'malformed' ? 'recorded' : 'unknown' };
      fs.appendFileSync(join(dir, RESERVATIONS_FILE), JSON.stringify(line) + '\n');
      const gate = gateTree(root);
      const due = outcome === 'higher' ? 3.25 : 2.5;
      assert.equal(gate.ok, false);
      assert.ok(gate.problems.some(p => p.code === 'reservations_unreadable' && !p.keys.length));
      const [r] = gate.reservations;
      assert.equal(r.row, 5);
      assert.equal(r.settledAccepted, false);
      assert.equal(r.settledOnlyUsd, 0);
      assert.equal(gate.members.find(m => m.runId === node.runId).spentUsd, due);
      assert.equal(gate.treeSpentUsd, due);
      assert.equal(r.addedUsd, 0);
      assert.deepEqual(closeReturnOf(node, dir, 0), { returnedUsd: 0, spendUnknown: true });
    });
  }
}

// The fallback holds a failed publication, without proving it.
for (const link of ['full', 'partial', 'independent']) test('same-label handoffs retain their own bounds, ' + link, () => {
  const linked = link !== 'independent';
  const fallback = link === 'partial' ? 0.75 : 1;
  const t = closedRootTree({ cap: 100 });
  const key = approveFrontier(t.rootDir, ['R/M1']);
  const runId = IDS[0];
  registerKid(t, key, 'R/M1', runId, 10);
  appendTreeEvent(t.rootDir, { event: 'node_started', ...claim('R/M1', runId, process.pid, 1, hostnameOf()) });
  const dir = syntheticRun(t, runId);
  const hold = id => reservedLine(id, 1, 'handoff-from-run');
  writeLines(t, runId, 'R/M1', [
    hold('r1'), settledLine('r1', 'recorded', 0.5),
    { ...hold('r2'), usd: fallback, ...(linked && { standsFor: 'r1' }) },
    hold('r3'), settledLine('r3', 'recorded', 0.5),
  ]);
  const check = () => gateTree(t.rootDir);
  const gate = check();
  assert.equal(gate.ok, false);
  assert.deepEqual(gate.problems.map(p => [p.code, p.keys]), [
    ['settlement_without_evidence', [runId + ':r1']],
    ['settlement_without_evidence', [runId + ':r3']],
  ]);
  assert.equal(gate.members.find(m => m.runId === runId).spentUsd, linked ? fallback + 0.5 : 2);
  assert.deepEqual(gate.reservations.map(r => [r.id, r.row, r.addedUsd]), [
    ['r1', 5, linked ? 1 - fallback : 0.5], ['r2', 2, 0], ['r3', 5, 0.5],
  ]);
  const counted = linked ? 2 : 3;
  assert.equal(gate.treeSpentUsd, counted);
  const path = join(dir, RESERVATIONS_FILE);
  const { reads } = interrupt(path, 0, check);
  assert.equal(reads, 1, 'the member and the strict gate use the same journal');
  for (let at = 1; at <= reads; at++) {
    const { result } = interrupt(path, at, check);
    assert.equal(result.ok, false);
    assert.ok(result.treeSpentUsd >= counted, JSON.stringify({ at, amount: result.treeSpentUsd }));
  }
  assert.equal(check().treeSpentUsd, counted);
});
