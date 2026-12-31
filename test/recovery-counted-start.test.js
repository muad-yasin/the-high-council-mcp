// Paid stages are ordinary files, including those a resumed run has not
// reached yet. Replaying a paid answer must never charge it twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resume } from '../src/api.js';
import { countedRecordsOf } from '../src/counted-spend.js';
import { runSpentUsd } from '../src/spend.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
function example(limit = '1') {
  const cwd = mkdtempSync(join(tmpdir(), 'thc-counted-start-'));
  const chainFile = join(cwd, 'chains', 'priced.json');
  const chain = json(new URL('../chains/mock-budget.json', import.meta.url));
  chain.name = 'priced';
  mkdirSync(join(cwd, 'tasks'));
  mkdirSync(join(cwd, 'chains'));
  writeFileSync(chainFile, JSON.stringify(chain));
  writeFileSync(join(cwd, 'tasks', 'x.md'), 'Plan a retry limit for an HTTP client.');
  const run = args => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH } });
  const result = run(['--chain', 'priced', '--task', 'tasks/x.md', '--max-usd', limit]);
  assert.equal(result.status, limit === 'none' ? 0 : 4, result.stdout + result.stderr);
  const runDir = join(cwd, 'runs', readdirSync(join(cwd, 'runs'))[0]);
  const ledger = join(runDir, 'spend-reservations.jsonl');
  const lines = () => readFileSync(ledger, 'utf8');
  const stop = () => json(join(runDir, 'STOPPED-budget.json'));
  return { cwd, runDir, ledger, lines, stop, chain, chainFile, run };
}

test('a paid label absent from the resumed path counts before the next request', async () => {
  const { cwd, runDir, lines, stop } = example();
  const original = stop().spentUsd;
  assert.ok(original > 0);
  const old = lines();
  writeFileSync(join(runDir, 'unvisited.usage.json'), JSON.stringify({ usd: 100, basis: 'token_priced' }));
  close(runSpentUsd(runDir), original + 100);
  const result = await resume({ cwd, runDir, maxUsd: original + 100.01 });
  assert.equal(result.exitCode, 4, result.outputTail);
  assert.equal(lines(), old);
  close(stop().spentUsd, original + 100);
});

test('a payment whose settlement write was lost holds the larger figure once through replay', () => {
  const { runDir, ledger, lines, stop, run } = example();
  const saved = countedRecordsOf(runDir).filter(r => r.source === 'stage');
  assert.equal(saved.length, 1);
  const [paid] = saved;
  const rows = lines().trim().split('\n').map(l => JSON.parse(l));
  const pending = rows.filter(r => r.event === 'reserved');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].id, paid.reservationId);
  assert.ok(paid.usd > 0 && pending[0].usd > paid.usd);
  assert.equal(rows.filter(r => r.event === 'settled' && r.id === paid.reservationId).length, 1);
  // Only the settle append failed. The reservation and paid stage both survived.
  writeFileSync(ledger, JSON.stringify(pending[0]) + '\n');
  const held = lines();
  for (const amount of [paid.usd, pending[0].usd * 2]) {
    const file = join(runDir, paid.file);
    writeFileSync(file, JSON.stringify({ ...json(file), usd: amount }));
    const expected = Math.max(amount, pending[0].usd);
    close(runSpentUsd(runDir), expected);
    const result = run(['--resume', runDir, '--max-usd', '1']);
    assert.equal(result.status, 4, result.stdout + result.stderr);
    assert.equal(lines(), held, 'neither a reconciliation nor a second send');
    close(stop().spentUsd, expected);
  }
});

test('editing the chain after a budget stop counts later paid steps before reissuing the first one', () => {
  const { runDir, chain, chainFile, lines, run, stop } = example('2');
  const before = runSpentUsd(runDir);
  const old = lines();
  const first = old.trim().split('\n').map(l => JSON.parse(l)).find(r => r.event === 'reserved');
  const paid = countedRecordsOf(runDir).filter(r => r.source === 'stage');
  assert.equal(first.label, 'criteria');
  assert.ok(paid.length > 2);
  const original = paid.find(r => r.label === first.label);
  const cap = 0.8;
  assert.ok(original.usd + first.usd < cap && before + first.usd > cap, 'only a partial count would fit');
  // No changes to the run folder. A real chain edit stales the cache.
  chain.seats.criteria.maxTokens += 2;
  writeFileSync(chainFile, JSON.stringify(chain));
  const result = run(['--resume', runDir, '--max-usd', String(cap)]);
  assert.equal(result.status, 4, result.stdout + result.stderr);
  assert.equal(stop().stoppedAt, 'criteria');
  assert.equal(lines(), old, 'do not issue, even though later steps have not yet been replayed');
  close(stop().spentUsd, before);
  close(runSpentUsd(runDir), before);
  // A second stop after archiving must still hold the original charge.
  assert.equal(run(['--resume', runDir, '--max-usd', String(cap)]).status, 4);
  assert.equal(lines(), old);
  close(stop().spentUsd, before);
});
