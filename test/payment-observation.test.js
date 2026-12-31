// An incomplete earlier figure is a floor. A fresh read cannot retroactively
// prove that the calculation which authorized another call saw every cost.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openReservations, RESERVATIONS_FILE } from '../src/spend-reservations.js';
import { runSpendOf } from '../src/spend.js';
import { budgetOf } from '../src/run-budget.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const fresh = () => fs.mkdtempSync(join(tmpdir(), 'thc-prior-'));
const put = (dir, name, obj) => fs.writeFileSync(join(dir, name), JSON.stringify(obj), { flag: 'wx' });
const bill = { provider: 'mock', model: 'mock-priced', usd: 120 };
const prior = 'superseded/digest.call-1.usage.json';
const report = { totals: { usd: 0 }, stages: [], outcome: 'no_consensus', disagreement_groups: [
  { on: 'a', title: 'workshop', posts: [{ by: 'one', stance: 'object', text: 'Measure first.' }] },
] };

function folder(withReport = true) {
  const dir = fresh();
  put(dir, 'run.json', { chain: 'fixture', maxUsd: 200 });
  if (withReport) put(dir, 'report.json', report);
  fs.mkdirSync(join(dir, 'superseded'));
  return dir;
}

function readOnce(dir, name, operation, run) {
  const old = fs[operation];
  let hit = false;
  try {
    fs[operation] = function (file, ...args) {
      if (!hit && typeof file === 'string' && resolve(file) === resolve(dir, name)) {
        hit = true;
        throw Object.assign(new Error('interrupted read'), { code: 'EIO' });
      }
      return old(file, ...args);
    };
    syncBuiltinESMExports();
    return run();
  } finally {
    fs[operation] = old;
    syncBuiltinESMExports();
    assert.ok(hit, name + ' must have been read');
  }
}

for (const [file, operation, setup] of [
  [RESERVATIONS_FILE, 'readFileSync', dir => openReservations(dir).reserve({ label: 'stage', seat: 'mock/priced', usd: bill.usd })],
  ['superseded', 'readdirSync', dir => put(dir, prior, bill)],
  [prior, 'readFileSync', dir => put(dir, prior, bill)],
  ['handoff-from-run.usage.json', 'readFileSync', dir => put(dir, 'handoff-from-run.usage.json', bill)],
  ['extra.usage.json', 'readFileSync', dir => put(dir, 'extra.usage.json', bill)],
]) {
  for (const complete of [true, false]) test('an interrupted read of ' + file + ' preserves uncertainty, report ' + complete, () => {
    const dir = folder(complete);
    setup(dir);
    const observe = () => runSpendOf(dir);
    const budget = () => budgetOf(dir, complete ? report : null);
    assert.deepEqual(observe(), { usd: bill.usd, unknownFigures: 0, unknownFiles: [] });
    assert.equal(budget().remainingUsd, 80);
    const result = readOnce(dir, file, operation, observe);
    assert.equal(result.unknownFigures, 1);
    assert.deepEqual(result.unknownFiles, [file]);
    const stopped = readOnce(dir, file, operation, budget);
    assert.equal(stopped.unknownFigures, 1);
    assert.equal(stopped.remainingUsd, 0);
    assert.equal(observe().usd, bill.usd);
    assert.equal(budget().remainingUsd, 80);
  });
}

test('a report read error is distinct from a run with no report', () => {
  const dir = folder(false);
  assert.deepEqual(runSpendOf(dir), { usd: 0, unknownFigures: 0, unknownFiles: [] });
  put(dir, 'report.json', { totals: { usd: 120 } });
  assert.equal(runSpendOf(dir).usd, 120);
  const partial = readOnce(dir, 'report.json', 'readFileSync', () => runSpendOf(dir));
  assert.deepEqual(partial.unknownFiles, ['report.json']);
  assert.equal(partial.unknownFigures, 1);
  assert.equal(runSpendOf(dir).usd, 120);
});

for (const command of ['digest', 'resume']) test(command + ' refuses another priced call when earlier costs cannot be read', () => {
  const dir = fresh();
  const prelude = join(dir, 'incomplete.mjs');
  fs.writeFileSync(prelude, `
    import fs from 'node:fs';
    import { resolve } from 'node:path';
    import { syncBuiltinESMExports } from 'node:module';
    const old = fs.readFileSync;
    fs.readFileSync = function (file, ...args) {
      if (typeof file === 'string' && resolve(file).replaceAll('\\\\', '/').endsWith('/${prior}')) {
        fs.writeFileSync('fault-observed', 'yes');
        throw Object.assign(new Error('interrupted read'), { code: 'EIO' });
      }
      return old(file, ...args);
    };
    syncBuiltinESMExports();
  `);
  const invoke = (args, problem = false) => {
    const r = spawnSync(process.execPath, [...(problem ? ['--import', prelude] : []), cli, ...args], {
      cwd: dir, timeout: 60000, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir },
    });
    if (r.error) throw r.error;
    assert.equal(r.signal, null);
    return r;
  };
  let run, args;
  if (command === 'resume') {
    fs.mkdirSync(join(dir, 'tasks'));
    fs.writeFileSync(join(dir, 'tasks', 't.md'), 'Plan a reading list.');
    const first = invoke(['--chain', 'mock-budget', '--task', 'tasks/t.md', '--max-usd', '0.00001']);
    assert.equal(first.status, 4, first.stderr);
    run = join(dir, 'runs', fs.readdirSync(join(dir, 'runs'))[0]);
    args = ['--resume', run, '--max-usd', '100'];
  } else {
    run = dir;
    put(dir, 'run.json', { chain: 'fixture' });
    put(dir, 'report.json', report);
    args = ['digest', '--run', '.', '--provider', 'mock', '--model', 'mock-priced', '--max-usd', '100'];
  }
  fs.mkdirSync(join(run, 'superseded'), { recursive: true });
  put(run, prior, bill);
  const ledger = join(run, RESERVATIONS_FILE);
  const before = () => fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8') : '';
  const old = before();
  const stop = invoke(args, true);
  assert.equal(fs.readFileSync(join(dir, 'fault-observed'), 'utf8'), 'yes');
  assert.equal(before(), old);
  // A post-run check refuses at the prompt. A resuming run first
  // restores its cache and can still complete already-paid work.
  assert.equal(stop.status, command === 'resume' ? 16 : 2, stop.stdout + stop.stderr);
  if (command === 'resume') assert.ok(fs.existsSync(join(run, 'STOPPED-error.md')));
  assert.match(stop.stdout + stop.stderr, /earlier (?:spending|costs)|previous (?:spending|costs)/i);
  assert.deepEqual(fs.readdirSync(join(run, 'superseded')), ['digest.call-1.usage.json']);
  assert.deepEqual(runSpendOf(run), { usd: bill.usd, unknownFigures: 0, unknownFiles: [] });
  const held = invoke(args);
  assert.equal(held.status, 4, held.stderr);
  assert.equal(before(), old);
});
