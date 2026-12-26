// A real relayed finish can stop at exactly the same unread final plan.
// Model exit-before-poll and compare the MCP result, ledger and run record.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { cli, untilRunIdle } from './helpers/round-stop-project.js';
import { session } from './helpers/mcp-stdio-session.js';
import { stopIdOf } from '../src/overseer-rounds.js';

const seat = extra => ({ provider: 'mock', model: 'mock-priced', maxTokens: 4000, ...extra });
const chain = {
  name: 'sf', signoff: 'unanimous', handoff: true, maxOverseerRounds: 3, layerRevisions: { 1: 2, 2: 1 },
  estimate: { promptTokens: 1000, draftTokens: 1000, critiqueTokens: 300 },
  seats: {
    criteria: seat({ maxTokens: 100 }), builder: seat({ lab: 'author' }), reviser: { provider: 'external', model: 'host' },
    critics: [seat({ lab: 'l1', layer: 1, maxTokens: 12000 }), seat({ lab: 'l2', layer: 2 }),
      seat({ lab: 'l3', layer: 3, model: 'mock-unreadable' })],
  },
};

test('a same-stop finish recorded by the CLI stays taken if MCP observes exit 23 first, including on repeat', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'thc-last-read-'));
  for (const sub of ['chains', 'tasks']) mkdirSync(join(dir, sub));
  writeFileSync(join(dir, 'chains/sf.json'), JSON.stringify(chain));
  writeFileSync(join(dir, 'tasks/t.md'), 'Plan a small thing with a retry limit.\n');
  const run = (args, code) => {
    const p = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir }, timeout: 90_000 });
    assert.equal(p.status, code, p.stdout + p.stderr);
  };
  run(['--chain', 'sf', '--task', 'tasks/t.md', '--max-usd', '2'], 4);
  const id = readdirSync(join(dir, 'runs'))[0];
  const runDir = join(dir, 'runs', id);
  const read = name => JSON.parse(readFileSync(join(runDir, name), 'utf8'));
  const stop = () => read('report-partial.json').stop;
  assert.equal(read('STOPPED-budget.json').phase, 'loop');
  run(['--resume', runDir, '--finish'], 4);
  run(['--resume', runDir, '--max-usd', 'none'], 23);
  assert.equal(stop().why, 'final_read');
  const original = stopIdOf(stop());
  const call = async args => (await session(dir, [{ name: 'stop_decide', arguments: { run: id, ...args } }], 90_000, { observeExit: true }))[0];
  const observations = [];
  for (const expected of ['ran', 'repeat']) {
    const q = await call({ step: 'quote' });
    assert.ok(q.gate && q.shown, JSON.stringify(q).slice(0, 360));
    const a = await call({ step: 'answer', choice: 'finish', gate: q.gate, shown: q.shown, person_words: 'Please finish.' });
    await untilRunIdle(runDir);
    assert.deepEqual([stopIdOf(stop()), stop().finish_refused, stop().finish_read_used], [original, expected, true]);
    const entry = read('run.json').roundChoices.find(c => c.stop === original);
    assert.deepEqual([entry.choice, entry.gate, entry.relayed], ['finish', q.gate, true]);
    const events = readFileSync(join(runDir, 'gate-ledger.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    const closed = events.find(e => e.gate === q.gate && e.event === 'stop_answer_closed');
    observations.push([a.exitCode, a.resumed, a.recorded?.gate === entry.gate, closed?.code]);
  }
  assert.deepEqual(observations, [[23, true, true, undefined], [23, true, true, undefined]]);
});
