// The last step of publishing a cost can lose a race after choosing a free
// number. A reservation is a fallback and cannot replace another call's bill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordCall, recordLostCharge } from '../src/superseded.js';
import { runSpentUsd } from '../src/spend.js';
import { acquireRunLock } from '../src/run-lock.js';

const fixture = () => fs.mkdtempSync(join(tmpdir(), 'thc-payment-'));

for (const [kind, write] of [['call', recordCall], ['charge', recordLostCharge]]) {
  test(kind + ' preserves a second payment that arrives during filing', () => {
    const dir = fixture();
    const path = n => join(dir, 'superseded', 'digest.' + kind + '-' + n + '.usage.json');
    const rival = JSON.stringify({ model: 'earlier', usd: 0.125 });
    const restore = {};
    let touched = false;
    try {
      for (const [op, index] of [['writeFileSync', 0], ['renameSync', 1], ['linkSync', 1]]) {
        const original = restore[op] = fs[op];
        fs[op] = function (...args) {
          if (!touched && args[index] === path(1)) {
            touched = true;
            restore.writeFileSync(path(1), rival, { flag: 'wx' });
          }
          return original.apply(this, args);
        };
      }
      syncBuiltinESMExports();
      const saved = write(dir, 'digest', { model: 'later', provider: 'mock', usd: 0.25, reservationId: 'r2' });
      assert.ok(touched);
      assert.equal(fs.readFileSync(path(1), 'utf8'), rival);
      assert.equal(saved, path(2));
      assert.equal(JSON.parse(fs.readFileSync(saved, 'utf8')).reservationId, 'r2');
      assert.equal(runSpentUsd(dir), 0.375);
    } finally {
      Object.assign(fs, restore);
      syncBuiltinESMExports();
    }
  });
}

test('the priced digest requires exclusive use of the run before counting or reserving', () => {
  const dir = fixture();
  const report = { outcome: 'no_consensus', disagreement_groups: [{ on: 'p1', title: 'workshop',
    posts: [{ by: 'one', stance: 'object', text: 'Measure first.' }] }] };
  fs.writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  const digest = () => spawnSync(process.execPath, [cli, 'digest', '--run', '.', '--provider', 'mock', '--model', 'mock-priced'],
    { cwd: dir, timeout: 60_000, encoding: 'utf8', env: { PATH: process.env.PATH } });
  const unlock = acquireRunLock(dir);
  try {
    const busy = digest();
    assert.equal(busy.status, 13, busy.stdout + busy.stderr);
    assert.match(busy.stderr, /already running/);
    assert.equal(fs.existsSync(join(dir, 'spend-reservations.jsonl')), false);
    assert.equal(runSpentUsd(dir), 0);
  } finally { unlock(); }
  const path = join(dir, 'superseded');
  fs.writeFileSync(path, 'saved receipt', { flag: 'wx' });
  const blocked = digest();
  assert.equal(blocked.status, 2, blocked.stdout + blocked.stderr);
  assert.match(blocked.stderr, /superseded/);
  assert.equal(fs.readFileSync(path, 'utf8'), 'saved receipt');
  assert.equal(fs.existsSync(join(dir, 'spend-reservations.jsonl')), false);
  fs.renameSync(path, path + '.old');
  const done = digest();
  assert.equal(done.status, 0, done.stdout + done.stderr);
  assert.ok(runSpentUsd(dir) > 0);
});
