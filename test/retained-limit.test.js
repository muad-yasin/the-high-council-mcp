// A paid-shaped start with a synthetic identity, a non-routable local-only
// endpoint and a limit below the first gate. No dispatch is required.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { typeCap } from './helpers/typed-cap.js';
import { LEDGER_FILE } from '../src/gate-ledger.js';
import { changedParts } from '../src/start-scope.js';
import { RESERVATIONS_FILE } from '../src/spend-reservations.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const id = '2026-11-18T16-30-00-000Z';
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const write = (f, obj) => writeFileSync(f, JSON.stringify(obj));
const hash = text => createHash('sha256').update(text).digest('hex');

function fixture() {
  const work = mkdtempSync(join(tmpdir(), 'saved-limit-'));
  const dir = join(work, 'runs', id);
  const meta = join(dir, 'run.json');
  mkdirSync(join(work, 'chains'));
  mkdirSync(join(work, 'tasks'));
  const file = join(work, 'chains', 'named.json');
  const writer = { provider: 'external', model: 'claude-code-session' };
  const critic = (layer, persona) => ({
    provider: 'mock', model: 'mock-critic-script-o-t' + layer, lab: 'l' + layer, layer, persona,
  });
  const config = {
    name: 'named', signoff: 'unanimous', estimate: { promptTokens: 500, draftTokens: 500, critiqueTokens: 200 },
    maxOverseerRounds: 1, layerRevisions: { 1: 2, 2: 2 }, seat_personas: { enabled: true, form: 'title' },
    seats: {
      criteria: { provider: 'openrouter', model: 'anthropic/claude-opus-5', originalProvider: 'anthropic',
        maxTokens: 500, baseUrl: 'http://127.0.0.1:1' },
      builder: writer, reviser: writer, critics: [critic(1, 'Moses'), critic(2, 'Noah'), critic(3, 'Abraham')],
    },
  };
  write(file, config);
  writeFileSync(join(work, 'tasks', 'x.md'), 'Plan a tiny change.\n');
  const start = ['--chain', config.name, '--task', 'tasks/x.md', '--run-id', id, '--ladder', '--rounds', '3'];
  function run(args) {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: work, encoding: 'utf8', timeout: 90000,
      env: { PATH: process.env.PATH, HOME: work, OPENROUTER_API_KEY: 'sk-or-v1-' + 'e'.repeat(40),
        COUNCIL_ALLOW_LOOPBACK_KEY_HOST: '1' } });
    return { exit: p.status, output: p.error?.message ?? p.stdout + p.stderr };
  }
  return { dir, meta, config, start, run, file };
}

for (const kind of ['reads', 'persona', 'unchanged']) {
  test('the original limit covers exactly the saved settings (' + kind + ')', () => {
    const { run, dir, meta, start, file } = fixture();
    const first = run(start);
    assert.equal(first.exit, 21, first.output);
    typeCap(dir, '0.001');
    const before = read(join(dir, 'cap-scope-1.json'));
    const args = ['--resume', dir];
    if (kind === 'reads') args.push('--rounds', '5');
    if (kind === 'persona') write(meta, { ...read(meta), persona_form_default: 'voice' });
    const resume = run(args);
    assert.equal(existsSync(join(dir, RESERVATIONS_FILE)), false);
    const used = readFileSync(join(dir, LEDGER_FILE), 'utf8').trim().split('\n')
      .map(s => JSON.parse(s)).filter(r => r.event === 'cap_consumed');
    if (kind === 'unchanged') {
      assert.equal(resume.exit, 4, resume.output);
      assert.equal(used.length, 1);
      return;
    }
    assert.equal(used.length, 0, 'a previous approval cannot cover changed settings');
    assert.equal(resume.exit, 21, resume.output);
    const next = read(join(dir, 'cap-scope-2.json'));
    assert.equal(before.chain_sha256, hash(readFileSync(file)));
    assert.equal(next.chain_sha256, before.chain_sha256);
    assert.deepEqual(changedParts(before, next), ['the saved run settings']);
  });
}
