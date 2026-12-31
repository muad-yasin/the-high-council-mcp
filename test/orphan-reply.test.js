// An interrupted bill can still sit beside a NEEDS file. A reply
// cannot pay off or replace the missing result of another seat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { session } from './helpers/mcp-stdio-session.js';
import { runSpendOf } from '../src/spend.js';
import { waitingStages } from '../src/run-status.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));

test('an old invitation cannot redirect an interrupted priced answer through MCP', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'earlier-ask-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  mkdirSync(join(cwd, 'tasks'));
  mkdirSync(join(cwd, 'chains'));
  writeFileSync(join(cwd, 'tasks', 'test.md'), 'Plan a desk.');
  const config = JSON.parse(readFileSync(new URL('../chains/mock-budget.json', import.meta.url), 'utf8'));
  const file = join(cwd, 'chains', 'local.json');
  config.name = 'local';
  const seat = config.seats.builder;
  config.seats.builder = { provider: 'external', model: 'host' };
  writeFileSync(file, JSON.stringify(config));
  const cut = join(cwd, 'after-charge.mjs');
  writeFileSync(cut, [
    "import fs from 'node:fs';",
    "import { basename } from 'node:path';",
    "import { syncBuiltinESMExports } from 'node:module';",
    'const original = fs.renameSync;',
    'fs.renameSync = (a, b) => {',
    '  original(a, b);',
    "  if (basename(b) === 'build.usage.json') process.exit(53);",
    '};',
    'syncBuiltinESMExports();',
  ].join('\n'));
  const run = (args, stop = false) => spawnSync(process.execPath, [
    ...(stop ? ['--import', pathToFileURL(cut).href] : []), cli, ...args,
  ], { cwd, env: { PATH: process.env.PATH, HOME: cwd }, encoding: 'utf8', timeout: 60000 });
  const a = run(['--chain', 'local', '--task', 'tasks/test.md', '--max-usd', '4']);
  assert.equal(a.status, 3, a.stderr);
  const id = readdirSync(join(cwd, 'runs'))[0];
  const dir = join(cwd, 'runs', id);
  const read = name => readFileSync(join(dir, name), 'utf8');
  assert.deepEqual(waitingStages(dir), ['build']);
  config.seats.builder = seat;
  writeFileSync(file, JSON.stringify(config));
  const b = run(['--resume', dir], true);
  assert.equal(b.status, 53, b.stderr);
  const prior = read('build.usage.json');
  const paid = JSON.parse(prior);
  assert.ok(paid.usd > 0);
  assert.equal(paid.model, 'mock-priced');
  assert.ok(existsSync(join(dir, 'NEEDS-build.md')));
  assert.ok(!existsSync(join(dir, 'build.md')));
  const spent = runSpendOf(dir).usd;
  const [offer, sub] = await session(cwd, [
    { name: 'external_prompt', arguments: { run: id, stage: 'build' } },
    { name: 'submit_stage', arguments: { run: id, stage: 'build', content: '# Plan\n\nCheck clearance.' } },
  ]);
  assert.ok(sub.error && !sub.written && !sub.resumed, JSON.stringify(sub));
  assert.equal(read('build.usage.json'), prior);
  assert.equal(runSpendOf(dir).usd, spent);
  assert.ok(!existsSync(join(dir, 'build.md')));
  assert.ok(offer.error && !offer.prompt, 'the stale question is still displayed');
  assert.deepEqual(waitingStages(dir), []);
  const c = run(['--resume', dir]);
  assert.equal(c.status, 0, c.stderr);
  assert.equal(read('superseded/build.1.usage.json'), prior);
  const next = JSON.parse(read('build.usage.json'));
  assert.ok(next.usd > 0 && runSpendOf(dir).usd >= spent + next.usd);
});
