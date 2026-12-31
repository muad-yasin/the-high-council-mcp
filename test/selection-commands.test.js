import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { reviewed } from './helpers/choices-fixture.js';
import { readRoute } from '../src/route-store.js';

test('ordinary CLI readers cannot start or regenerate work from an indexed selection', () => {
  const { dir, pick } = reviewed();
  pick('short');
  const before = readRoute(dir);
  const cli = resolve('src/cli.js');
  const cwd = dirname(dir);
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ chain: 'mock-debate', cwd }));
  for (const args of [
    ['handoff', '--from-run', dir],
    ['contract','draft','--from-run',dir],
    ['contract','lock',dir],
    ['contract','check',dir],
    ['--resume',dir],
  ]) {
    const p = spawnSync(process.execPath, [cli, ...args],
      { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd }, timeout: 60000 });
    assert.equal(p.status, 2, p.stdout + p.stderr);
    assert.match(p.stderr, /Unsupported run revision/);
    assert.doesNotMatch(p.stderr + p.stdout, /duration field|at file:/);
  }
  assert.deepEqual(readRoute(dir), before);
  assert.equal(existsSync(join(dir, 'contract')), false);
  assert.equal(existsSync(join(dir, 'HANDOFF.md')), false);
});
