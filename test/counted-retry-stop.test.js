// Item 175. Exercise both real stop writers. The mock fixture fails in transit
// just after issue. Its amount is counted even though no reply is available.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readGateAnswer, answerGate } from '../src/gate.js';
import { LEDGER_FILE } from '../src/gate-ledger.js';
import { RESERVATIONS_FILE } from '../src/spend-reservations.js';
import { runResumability } from '../src/run-status.js';
import { runSpentUsd } from '../src/spend.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const read = f => readFileSync(f, 'utf8');
const fixture = JSON.parse(read(new URL('./fixtures/caps/mock-bills-two-caps.json', import.meta.url)));
fixture.seats.criteria.mockBills = 'anthropic';
const id = '2026-11-01T14-30-00-000Z';

function stopped(split, limit) {
  const root = mkdtempSync(join(tmpdir(), 'counted-connection-'));
  const dir = join(root, 'runs', id);
  const lines = name => read(join(dir, name)).trim().split('\n').map(l => JSON.parse(l));
  mkdirSync(join(root, 'tasks'));
  mkdirSync(join(root, 'chains'));
  writeFileSync(join(root, 'tasks', 'x.md'), 'Plan a tiny change.\n');
  writeFileSync(join(root, 'chains', fixture.name + '.json'), JSON.stringify(fixture));
  function run(args, expected) {
    const env = { PATH: process.env.PATH, HOME: root, COUNCIL_MOCK_NETFAIL: '1:budget' };
    if (split) env.COUNCIL_SPEND_CAPS = 'openrouter,anthropic';
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: root, env, encoding: 'utf8', timeout: 90000 });
    assert.equal(p.status, expected, p.error?.message ?? p.stdout + p.stderr);
    return p.stdout + p.stderr;
  }
  const start = ['--task', 'tasks/x.md', '--chain', fixture.name, '--run-id', id];
  let out;
  if (split) {
    run(start, 21);
    const gates = lines(LEDGER_FILE).filter(l => l.event === 'gate_requested');
    assert.equal(gates.length, 2);
    for (const { gate: key } of gates) {
      const gate = readGateAnswer(dir, key).gate;
      const typedCap = gate.cap.cap_name === 'anthropic' ? limit : '1000';
      const a = answerGate(dir, key, {
        channel: 'cli', shownSha256: gate.sha256, decision: 'approved', actor: 'tester', tty: true, typedCap,
      });
      assert.equal(a.ok, true, JSON.stringify(a));
    }
    out = run(['--resume', dir], 4);
  } else out = run([...start, '--max-usd', limit], 4);
  const stop = JSON.parse(read(join(dir, 'STOPPED-budget.json')));
  const text = read(join(dir, 'STOPPED-budget.md'));
  return { dir, stop, text, lines, out };
}

for (const split of [false, true]) {
  test((split ? 'provider' : 'run') + ' cap distinguishes refusal before issue from a counted attempt without a reply', () => {
    const before = stopped(split, '0.01');
    assert.equal(before.stop.spentUsd, 0);
    assert.match(before.stop.note, /before the stage above was paid for/);
    assert.match(before.text, /never paid for/);
    assert.ok(before.stop.gateStageUsd > 0.02);
    const { dir, stop, text, lines, out } = stopped(split, (1.3 * before.stop.gateStageUsd).toFixed(2));
    assert.equal(stop.stoppedAt, before.stop.stoppedAt);
    assert.equal(stop.capName, split ? 'anthropic' : undefined);
    const records = lines(RESERVATIONS_FILE);
    const reserved = records.filter(r => r.event === 'reserved');
    const settled = records.filter(r => r.event === 'settled');
    assert.equal(reserved.length, 1, out);
    assert.equal(reserved[0].label, stop.stoppedAt);
    assert.equal(settled.length, 1);
    assert.equal(settled[0].id, reserved[0].id);
    assert.equal(settled[0].outcome, 'billed_unreadable');
    assert.equal(stop.spentUsd, settled[0].usd);
    assert.ok(stop.spentUsd > 0);
    assert.equal(runSpentUsd(dir), stop.spentUsd);
    if (split) assert.equal(stop.capSpentUsd, stop.spentUsd);
    assert.equal(runResumability(dir, {}).status, 'budget_stopped');
    assert.doesNotMatch(stop.note + text, /never paid for|stage above was paid for|its first attempt was paid|at a bigger cap/);
    assert.equal(stop.priorAttemptCounted, true);
    assert.match(stop.note, /attempt.*counted/);
    assert.match(text, /attempt.*counted/);
    assert.match(out, /before the retry/);
  });
}
