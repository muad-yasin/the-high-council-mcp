// Dropping the saved route or retention setting must not silently turn a
// session stage into an API call. All real runs stop at a session or use mocks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './helpers/round-stop-project.js';
import { session } from './helpers/mcp-stdio-session.js';
import { reviewReplayProblem } from '../src/resolve-run.js';

const failure = /saved Claude route or zero-retention setting/;
function project(mock = false) {
  const dir = mkdtempSync(join(tmpdir(), 'thc-saved-routes-'));
  for (const sub of ['chains', 'tasks']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'tasks/t.md'), 'Plan a small thing with a retry limit.\n');
  if (!mock) {
    const chain = JSON.parse(readFileSync(new URL('../chains/mock-external.json', import.meta.url), 'utf8'));
    chain.name = 'sess-one';
    chain.seats.builder = { provider: 'anthropic', model: 'claude-haiku-5-5', maxTokens: 2000, lab: 'haiku5.5', extra: { output_config: { effort: 'high' } } };
    chain.seats.critics = [{ provider: 'mock', model: 'mock-critic-a', lab: 'mock-a' }];
    writeFileSync(join(dir, 'chains/sess-one.json'), JSON.stringify(chain));
  }
  const run = args => spawnSync(process.execPath, [cli, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, encoding: 'utf8', timeout: 90_000 });
  const start = run(['--chain', mock ? 'mock-budget' : 'sess-one', '--task', 'tasks/t.md', '--zero-retention', 'on',
    ...(mock ? ['--max-usd', 'none'] : ['--claude-route', 'session'])]);
  assert.equal(start.status, mock ? 0 : 3, start.stdout + start.stderr);
  const id = readdirSync(join(dir, 'runs'))[0];
  const rd = join(dir, 'runs', id);
  const read = (file = 'run.json') => JSON.parse(readFileSync(join(rd, file), 'utf8'));
  const save = meta => writeFileSync(join(rd, 'run.json'), JSON.stringify(meta));
  const resume = flags => run(['--resume', rd, ...flags]);
  return { dir, id, rd, run, read, save, resume };
}

test('resume notices one missing or changed nondefault on a paused session, before the dry run and MCP spawn', async () => {
  const p = project();
  const original = p.read();
  assert.deepEqual([original.claude_route, original.zero_retention], ['session', true]);
  assert.equal(p.resume(['--dry-run', '--json']).status, 0);
  for (const [field, value] of [['zero_retention', undefined], ['zero_retention', false], ['claude_route', undefined],
    ['claude_route', 'anthropic'], ['zero_retention', 'false'], ['claude_route', 'damaged']]) {
    const record = { ...original, [field]: value };
    p.save(record);
    const dry = p.resume(['--dry-run', '--json']);
    assert.equal(dry.status, 2, field);
    assert.match(dry.stderr, failure);
    assert.equal(dry.stdout.includes('claude-haiku'), false);
  }
  p.save({ ...original, zero_retention: undefined });
  const [reply] = await session(p.dir, [{ name: 'resume_run', arguments: { run: p.id } }]);
  assert.equal(reply.resumed, false);
  assert.match(reply.error, failure);
  assert.equal(reply.pid, undefined);
  assert.deepEqual(readdirSync(p.rd).filter(n => n === 'build.usage.json'), []);
});

test('older session stage stamps expose a missing route without guessing a route from a stale answer', () => {
  const p = project();
  const meta = p.read();
  delete meta.route_record;
  assert.equal(p.read('criteria.usage.json').writtenBy.route, 'session');
  p.save(meta);
  assert.equal(p.resume(['--dry-run']).status, 0);
  delete meta.claude_route;
  p.save(meta);
  const bad = p.resume(['--dry-run']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, failure);
  // A deliberately changed route is recorded even after a return to direct.
  p.save({ ...meta, claude_route: 'anthropic' });
  assert.doesNotMatch(p.resume(['--dry-run', '--claude-route', 'anthropic']).stderr, failure);
});

test('explicit retention changes persist through another sitting and a preview alone never changes them', () => {
  const p = project();
  for (const setting of ['off', 'on']) {
    const before = p.read();
    assert.equal(p.resume(['--zero-retention', setting, '--dry-run']).status, 0);
    assert.deepEqual(p.read(), before);
    const r = p.resume(['--zero-retention', setting]);
    assert.equal(r.status, 3, r.stderr + r.stdout);
    assert.equal(p.read().zero_retention, setting === 'on');
    const again = p.resume(['--dry-run', '--json']);
    assert.equal(again.status, 0, again.stderr + again.stdout);
    assert.equal(Boolean(JSON.parse(again.stdout).zeroRetention?.on), setting === 'on');
  }
});

test('side previews retain the recorded zero-retention notice and refuse contradictory settings', () => {
  const p = project(true);
  const commands = [
    ['handoff', '--from-run', p.rd],
    ['digest', '--run', p.rd, '--provider', 'mock', '--model', 'mock-priced'],
    ['contract', 'draft', '--from-run', p.rd],
    ['--rematch', p.rd, '--rematch-seed', '7'], ['--replay', p.rd, '--replay-date', '2026-10-14'],
  ];
  const meta = p.read();
  const checks = [];
  for (const args of commands) {
    p.save(meta);
    const clear = p.run([...args, '--dry-run']);
    assert.equal(clear.status, 0, clear.stdout + clear.stderr);
    p.save({ ...meta, zero_retention: undefined });
    const lost = p.run([...args, '--dry-run']);
    checks.push([args[0], /Zero retention is on/.test(clear.stdout), lost.status, failure.test(lost.stderr)]);
  }
  assert.deepEqual(checks, commands.map(([verb]) => [verb, true, 2, true]));
});

test('a later sitting cannot authorize a solo call on an unstamped last review retry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'thc-last-review-'));
  const check = () => reviewReplayProblem(dir, new Set(['mock-a', 'mock-a-l2', 'lab-reask2']), '0.8.5');
  const put = (name, obj) => writeFileSync(join(dir, name + '.json'), JSON.stringify(obj));
  const entry = { version: '0.8.4', code_sha256: 'a'.repeat(64) };
  const writtenBy = { ...entry, sitting: 1 };
  put('run', { sittings: [entry, { version: '0.8.5' }] });
  for (const label of ['panel-1-mock-a-reask1', 'panel-1-lab-reask2', 'panel-1-mock-a-reask3', 'propose-mock-a-reask2']) {
    put(label + '.usage', {});
  }
  assert.equal(check(), null);
  const retry = 'panel-10-mock-a-l2-reask2';
  for (const stamp of [undefined, null, { version: '0.8.3', sitting: 1 }, { ...writtenBy, sitting: 2 },
    { ...writtenBy, sitting: '1' }, { ...writtenBy, code_sha256: 'b'.repeat(64) }]) {
    put(retry + '.usage', { writtenBy: stamp });
    assert.match(check(), /solo review/);
  }
  put(retry + '.usage', { provider: 'mock', writtenBy });
  assert.equal(check(), null);
  const external = 'panel-1-mock-a-reask2';
  put(external + '.prompt', { provider: 'external', writtenBy: { version: '0.8.5', sitting: 2 } });
  assert.equal(check(), null);
  put(external + '.usage', { provider: 'external' });
  assert.equal(check(), null);
  put(external + '.usage', { provider: 'mock' });
  assert.match(check(), /solo review/);
  put(external + '.usage', { provider: 'external', writtenBy });
  put(external + '.prompt', { provider: 'external' });
  assert.match(check(), /solo review/);
});

test('a resume stops before changing an ambiguous review, even with a limit', () => {
  const p = project();
  const before = p.read();
  writeFileSync(join(p.rd, 'panel-1-mock-a-reask2.usage.json'), JSON.stringify({ provider: 'mock', usd: 0 }));
  for (const flags of [[], ['--max-usd', '4']]) {
    const r = p.resume(flags);
    assert.equal(r.status, 2, r.stderr + r.stdout);
    assert.match(r.stderr, /solo review/);
    assert.deepEqual(p.read(), before);
    assert.equal(readdirSync(p.rd).some(n => n.includes('-solo.')), false);
  }
});
