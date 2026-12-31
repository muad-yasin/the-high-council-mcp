// Real CLI and MCP boundaries with a mock chain. For the unmarked case
// remove only the marker to simulate an older pause. All stamps are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync as exists, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { acquireRunLock, ownsRunLock } from '../src/run-lock.js';
import { mcpCalls } from './helpers/mcp-calls.js';
import { childGone, waitForRunEnd } from './helpers/child-gone.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const json = p => JSON.parse(readFileSync(p, 'utf8'));
const snapshot = dir => readdirSync(dir, { recursive: true }).sort().map(f => {
  const name = join(dir, f);
  const st = statSync(name, { bigint: true });
  return st.isDirectory() ? [f, st.ino]
    : [f, st.ino, st.mode, st.mtimeNs, createHash('sha256').update(readFileSync(name)).digest('hex')];
});
function paused(t, base = 'mock-external') {
  const cwd = mkdtempSync(join(tmpdir(), 'resume-compat-'));
  t.after(() => rmSync(cwd, { force: true, recursive: true }));
  for (const name of ['tasks', 'chains']) mkdirSync(join(cwd, name));
  const task = 'tasks/plan.md';
  writeFileSync(join(cwd, task), 'Plan a local photo organizer.\n');
  const source = json(join(root, 'chains', base + '.json'));
  const name = 'pause-check';
  const chain = (description = source.description) =>
    writeFileSync(join(cwd, 'chains', name + '.json'), JSON.stringify({ ...source, name, description }));
  const cli = (...args) => {
    const p = spawnSync(process.execPath, [join(root, 'src/cli.js'), ...args], {
      cwd, env: { PATH: process.env.PATH, HOME: cwd }, encoding: 'utf8', timeout: 90_000,
    });
    assert.ifError(p.error);
    assert.equal(p.signal, null);
    return { status: p.status, log: p.stdout + p.stderr };
  };
  chain();
  const first = cli('--chain', name, '--task', task);
  assert.equal(first.status, base === 'mock-external' ? 3 : 0, first.log);
  const id = readdirSync(join(cwd, 'runs'))[0];
  const dir = join(cwd, 'runs', id);
  const mcp = async (tool, args = {}) => {
    const calls = await mcpCalls(cwd, [{ name: tool, arguments: { run: id, ...args } }]);
    const reply = calls.get(2);
    assert.ok(!reply.error, JSON.stringify(reply.error));
    return JSON.parse(reply.result.content[0].text);
  };
  return { dir, cli, chain, mcp, resume: () => cli('--resume', dir) };
}
function refused(ret) {
  assert.equal(ret.status, 2, ret.log);
  assert.match(ret.log, /original build, original chain and original inputs/);
  assert.match(ret.log, /nothing was run or spent/i);
  assert.doesNotMatch(ret.log, /\n\s+at |from disk|^Stage: /m);
}

test('a refused CLI resume preserves all files, pending answers and the existing lease', t => {
  const x = paused(t);
  const marker = join(x.dir, 'review-format.json');
  writeFileSync(join(x.dir, 'build.md'), '# A plan\n\nKeep photos local.\n');
  writeFileSync(marker, '{"criteria":"unknown"}\n');
  const invalid = snapshot(x.dir);
  refused(x.resume());
  assert.deepEqual(snapshot(x.dir), invalid);
  unlinkSync(marker);
  assert.ok(json(join(x.dir, 'build.prompt.json')).inputsFingerprint);
  x.chain('Change only the display description.');
  const release = acquireRunLock(x.dir);
  try {
    const locked = x.resume();
    assert.match(locked.log, /locked|already running|holds the lock/i);
    assert.doesNotMatch(locked.log, /original build/);
    assert(ownsRunLock(x.dir, release));
  } finally { release(); }
  const old = snapshot(x.dir);
  refused(x.resume());
  assert.deepEqual(snapshot(x.dir), old);
  x.chain();
  const resumed = x.resume();
  assert.equal(resumed.status, 3, resumed.log);
  assert.match(resumed.log, /criteria: .*from disk/);
  assert.match(resumed.log, /build: .*from disk/);
  assert(!exists(marker));
});

test('MCP resume, submission and repair leave an incompatible pause untouched', async t => {
  const x = paused(t);
  unlinkSync(join(x.dir, 'review-format.json'));
  writeFileSync(join(x.dir, '.spawn.json'), '{"pid":0,"host":"prior"}\n');
  x.chain('Only the display description changed.');
  const old = snapshot(x.dir);
  const resume = await x.mcp('resume_run');
  assert.equal(resume.resumed, false, JSON.stringify(resume));
  refused({ status: resume.exitCode, log: resume.logTail });
  assert.deepEqual(snapshot(x.dir), old);
  const answer = { stage: 'build', content: '# Plan\n\nREVISED MOCK DELIVERABLE\n\nKeep photos local.\n' };
  const submit = await x.mcp('submit_stage', answer);
  assert.match(submit.error, /original chain/);
  assert.deepEqual(snapshot(x.dir), old);
  const repair = await x.mcp('repair_reply', { stage: 'build', decline: true });
  assert.match(repair.error, /original chain/);
  assert.deepEqual(snapshot(x.dir), old);
  x.chain();
  const ok = await x.mcp('submit_stage', answer);
  assert.equal(ok.written, 'build.md', JSON.stringify(ok));
  // This child pauses again for the external handoff. Only a second
  // answer can produce the final report.
  assert(await childGone(x.dir));
  const pid = json(join(x.dir, '.spawn.json')).pid;
  assert(pid > 0);
  assert(exists(join(x.dir, 'NEEDS-handoff.md')));
  const handoff = await x.mcp('submit_stage', { stage: 'handoff', content: '# Guide\n\nKeep photos local.\n' });
  assert.equal(handoff.written, 'handoff.md', JSON.stringify(handoff));
  const report = json(await waitForRunEnd(x.dir));
  assert.equal(report.totals.usd, 0);
  assert(report.stages.some(s => s.label === 'criteria' && s.cached === true));
  assert.notEqual(json(join(x.dir, '.spawn.json')).pid, pid);
  assert.equal(readFileSync(join(x.dir, 'build.md'), 'utf8').trim(), answer.content.trim());
  assert(!exists(join(x.dir, 'review-format.json')));
});

test('legacy rematch and replay keep their spend stops on refusal, then reuse their paid stage', t => {
  const x = paused(t, 'mock-budget');
  for (const [suffix, args] of [
    ['.rematch-1', ['--rematch', x.dir, '--rematch-seed', '1']],
    ['.replay-2026-10-13', ['--replay', x.dir, '--replay-date', '2026-10-13']],
  ]) {
    const dir = x.dir + suffix;
    const run = cap => x.cli(...args, '--max-usd', cap);
    const stop = run('1');
    assert.equal(stop.status, 4, stop.log);
    assert(exists(join(dir, 'STOPPED-budget.json')));
    unlinkSync(join(dir, 'review-format.json'));
    x.chain('A new display description.');
    const kept = snapshot(dir);
    refused(run('none'));
    assert.deepEqual(snapshot(dir), kept);
    x.chain();
    const continued = run('none');
    assert.equal(continued.status, 0, continued.log);
    const report = json(join(dir, 'report.json'));
    assert(report.stages.some(s => s.label === 'criteria' && s.cached === true));
    assert(!exists(join(dir, 'review-format.json')));
  }
});
