// A caller with a source path must not turn a request for another method
// into an ordinary stage, or use an old writer against a protected record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { runChain } from '../src/chain.js';
import { listRunFiles, nextRunId, readRunFile, writeRunFile, writeRunFileAtomic } from '../src/run-files.js';
import { openReservations, unsettledUsd } from '../src/spend-reservations.js';
import { runIdToDate, runSpendOf, runSpendIsKnown, costToday, spendReport } from '../src/spend.js';
import { budgetOf } from '../src/run-budget.js';

const config = JSON.parse(readFileSync(new URL('../chains/mock.json', import.meta.url), 'utf8'));

test('a direct import refuses an unsupported choice before ordinary work can start', async () => {
  const calls = [];
  const start = opts => runChain({ request: 'Plan a desk.', config, log: () => {},
    onStage: row => calls.push(row.label), ...opts });
  for (const key of ['creative', 'creativity', 'creativeMethod', 'creative_method', 'creativeMode',
    'creative_mode', 'runRevision', 'run_revision', 'flash', 'pilot']) {
    await assert.rejects(start({ [key]: 'full' }), /Unsupported run revision/, key);
    await assert.rejects(start({ config: { ...config, [key]: 'full' } }), /Unsupported run revision/, key);
    assert.deepEqual(calls, [], key);
  }
  await start({});
  assert.ok(calls.length > 0);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'thc-boundary-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, nextRunId());
  mkdirSync(dir);
  return { root, dir };
}

test('loose writers and already open reservation handles stop at a different record format', t => {
  const { dir } = fixture(t);
  const old = openReservations(dir);
  const issue = () => ({ label: 'build', seat: 'mock/fixture', usd: 1 });
  const first = old.reserve(issue());
  assert.equal(unsettledUsd(dir), 1);
  mkdirSync(join(dir, '.thc-route'));
  const contents = () => readFileSync(join(dir, 'spend-reservations.jsonl'), 'utf8');
  const before = contents();
  assert.throws(() => openReservations(dir).reserve(issue()), /Unsupported run revision/);
  assert.throws(() => old.reserve(issue()), /Unsupported run revision/);
  old.settle(first, { outcome: 'recorded', usd: 0 });
  assert.equal(contents(), before, 'a stale settlement cannot discharge the original obligation');
  assert.throws(() => unsettledUsd(dir), /Unsupported run revision|Incomplete route record/);
  for (const write of [writeRunFile, writeRunFileAtomic]) {
    assert.ok(write(dir, 'answer.md', 'wrong folder').refusal);
    assert.equal(existsSync(join(dir, 'answer.md')), false);
  }
  assert.ok(readRunFile(dir, 'spend-reservations.jsonl').refusal);
  assert.deepEqual(listRunFiles(dir), []);
  assert.deepEqual(readdirSync(dir).sort(), ['.thc-route', 'spend-reservations.jsonl']);
});

for (const kind of ['directory', 'file']) test('unreadable ' + kind + ' marker leaves the cost unknown', t => {
  const { root, dir } = fixture(t);
  const marker = join(dir, '.thc-route');
  if (kind === 'directory') mkdirSync(marker);
  else writeFileSync(marker, 'unrecognized');
  const report = { chain: 'untrusted-name', totals: { usd: 789 }, passed: true };
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
  writeFileSync(join(dir, 'build.usage.json'), '{"usd":543}');
  assert.equal(runSpendIsKnown(dir), false);
  const stamp = runIdToDate(basename(dir));
  for (const row of [runSpendOf(dir), costToday(root, { date: stamp, now: stamp.getTime() }),
    spendReport(root), budgetOf(dir, report)]) {
    assert.equal(row.unknownFigures, 1);
    assert.equal(row.usd ?? row.spentUsd ?? row.totalUsd, 0);
    assert.doesNotMatch(JSON.stringify(row), /untrusted-name/);
  }
  assert.equal(budgetOf(dir, report).remainingUsd, null);
});
