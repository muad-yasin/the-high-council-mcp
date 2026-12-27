// No enrollment fixture here. An explicit but unsupported request must
// never be converted into a start on a different route.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, resume, price, readRun } from '../src/api.js';
import { mcpCalls } from './helpers/mcp-calls.js';
import { malformedProviderKeys } from './helpers/no-real-keys.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const task = 'tasks/work.md';
const runId = '2026-10-24T11-00-00-000Z';
const hidden = 'Unpublished phrase.';
function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), 'ordinary-'));
  mkdirSync(join(cwd, 'tasks'));
  mkdirSync(join(cwd, 'chains'));
  mkdirSync(join(cwd, 'runs'));
  writeFileSync(join(cwd, task), 'Plan a desk for a workshop.');
  const env = { PATH: process.env.PATH, HOME: cwd, ...malformedProviderKeys() };
  const path = join(cwd,'runs',runId);
  const list = () => readdirSync(join(cwd, 'runs'));
  const invoke = (...args) => {
    const p = spawnSync(process.execPath,[cli,...args],{ cwd, env, encoding:'utf8', timeout:45000 });
    assert.ifError(p.error);
    assert.ok(![p.stdout,p.stderr].join('').includes(hidden));
    return p;
  };
  return { cwd, env, invoke, list, path };
}

test('the public CLI rejects a Full switch and preserves an ordinary mock start', () => {
  const { invoke, list } = fixture();
  const args = ['--chain','mock','--task',task];
  assert.equal(invoke(...args,'--creative','full').status, 2);
  assert.deepEqual(list(), []);
  assert.equal(invoke(...args).status, 0);
  assert.equal(list().length, 1);
});

test('a crafted chain cannot enable or silently replace a requested private program', () => {
  const { invoke, list, cwd } = fixture();
  const spec = JSON.parse(readFileSync(new URL('../chains/mock.json', import.meta.url)));
  spec.name = 'mock-claim';
  spec.creative = { requested:'full', approved:'full', method:{ id:'reunions', version:'1' } };
  for (const version of ['0.8.5-dev.1', '0.8.5-dev.2', '0.8.5-dev.3', '0.8.5-dev.4', '0.8.5-dev.5']) {
    spec.runRevision = { version };
    writeFileSync(join(cwd, 'chains', 'mock-claim.json'), JSON.stringify(spec));
    assert.notEqual(invoke('--chain','mock-claim','--task',task).status, 0);
    assert.deepEqual(list(), []);
    assert.throws(() => price({ cwd, chain:'mock-claim' }));
  }
});

test('untyped API callers cannot turn a Full request into ordinary paid work', async () => {
  const { cwd, env, list } = fixture();
  const ask = { env, chain:'mock', cwd, task, creative:'full' };
  await assert.rejects(run(ask), /Unsupported run revision/);
  assert.throws(() => price(ask), /Unsupported run revision/);
  assert.deepEqual(list(), []);
  assert.equal(price({ ...ask, creative:'off' }).totalUsd, 0);
  assert.equal((await run({ ...ask, creative:false })).exitCode, 0);
  assert.equal(list().length, 1);
});

test('the MCP tool rejects an attempted Full request before arguments can be discarded', async () => {
  const { cwd, list } = fixture();
  const responses = await mcpCalls(cwd, [
    { name:'start_run', arguments:{ chain:'mock', task, creative:'full' } },
    { name:'resume_run', arguments:{ run:runId, run_revision:'0.8.5-dev.1' } },
    { name:'dry_run', arguments:{ chain:'mock', creative_method:'flash-a' } },
    { name:'dry_run', arguments:{ chain:'mock', json:true } },
    { name:'resume_run', arguments:{ run:runId, run_revision:'0.8.5-dev.2' } },
    { name:'resume_run', arguments:{ run:runId, run_revision:'0.8.5-dev.3' } },
    { name:'resume_run', arguments:{ run:runId, run_revision:'0.8.5-dev.4' } },
    { name:'resume_run', arguments:{ run:runId, run_revision:'0.8.5-dev.5' } },
  ]);
  for (const id of [2,3,4,6,7,8,9]) {
    assert.equal(responses.get(id).error?.code, -32602);
    assert.equal(responses.get(id).error.message, 'Unsupported run revision');
  }
  assert.ok(responses.get(5).result.content[0].text.includes('mock'));
  assert.deepEqual(list(), []);
});

test('copied private markers stay closed in fresh CLI, API and MCP processes', async () => {
  const { cwd, env, invoke, path, list } = fixture();
  mkdirSync(join(path,'.thc-route'), { recursive:true });
  writeFileSync(join(path,'run.json'), JSON.stringify({ chain:'mock', label:hidden }));
  writeFileSync(join(path,'report.json'), JSON.stringify({ chain:'mock', task:hidden, passed:true }));
  writeFileSync(join(path,'HANDOFF.md'), hidden);
  const before = readdirSync(path);
  const folder = readRun(path);
  assert.equal(folder.status, 'paused');
  assert.equal(folder.report, null);
  const result = await resume({ cwd, env, runDir:path });
  assert.notEqual(result.exitCode, 0);
  assert.ok(!JSON.stringify(result).includes(hidden));
  for (const command of [['replay','--run',path], ['export-board','--run',path],
    ['handoff','--from-run',path], ['contract','draft','--from-run',path]]) {
    assert.equal(invoke(...command).status, 2);
  }
  const responses = await mcpCalls(cwd, ['list_runs','run_status','read_run_file','resume_run'].map(
    name => ({ name, arguments: name === 'list_runs' ? {} : { run:runId,
      ...(name === 'read_run_file' && { file:'HANDOFF.md' }) } })));
  const text = JSON.stringify([...responses]);
  assert.match(text, /Unsupported run revision/);
  assert.ok(!text.includes(hidden));
  assert.deepEqual(list(), [runId]);
  assert.deepEqual(readdirSync(path), before);
  assert.equal(existsSync(join(cwd, 'board.html')), false);
});
