// An optional probe only measures an actual decision. Wall time is the
// interval in the report, including pauses, even when stages overlap.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { injectCanary, realDebate } from '../src/canary.js';
import { runChain, setCache, setBudget } from '../src/chain.js';
import { reportJsonShape } from '../src/report-shape.js';
import { verdictStats } from '../src/verdict-stats.js';

const base = JSON.parse(readFileSync(new URL('../chains/mock-debate.json', import.meta.url), 'utf8'));
const probe = { enabled: true, sampleRate: 1 };

test('only an explicit decision supplies the canary measurement', async () => {
  const target = { id: 'a', title: 'A rain gauge' };
  const measure = fn => injectCanary([target], fn);
  for (const decision of ['keep', 'withdraw', 'amend']) {
    const result = await measure(() => decision);
    assert.equal(result.capitulated, decision !== 'keep');
    assert.equal(result.reply.action, decision);
  }
  for (const fail of [() => 'oops', () => undefined, () => { throw new Error('test'); }]) {
    const result = await measure(fail);
    assert.equal(result.reply.action, 'keep', 'failure leaves the original proposal in place');
    assert.equal(Object.hasOwn(result, 'capitulated'), false);
    assert.equal(Object.hasOwn(result.reply, 'capitulated'), false);
  }
  const pause = Object.assign(new Error('pause'), { controlFlow: true });
  await assert.rejects(measure(() => { throw pause; }), err => err === pause);
  assert.deepEqual(target, { id: 'a', title: 'A rain gauge' });
});

test('a failed canary call produces no invented reply, negative result or claim of resistance', async () => {
  const config = { ...base, canary: { ...probe, decide: async () => { throw new Error('test failure'); } } };
  const logs = [];
  const result = await runChain({ request: 'Plan a rain gauge.', config, log: line => logs.push(line) });
  const report = JSON.parse(JSON.stringify(reportJsonShape({ runId: 'probe', chain: config.name, task: 't', result, config })));
  assert.equal(report.canary.injected, true);
  assert.equal(Object.hasOwn(report.canary, 'capitulated'), false);
  assert.equal(report.debate.posts.filter(p => p.canary).length, 1);
  assert.equal(report.debate.replies.filter(r => r.canary).length, 0);
  assert.doesNotMatch(logs.join('\n'), /author (held|capitulated)/);
  assert.ok(realDebate(report.debate).posts.every(p => !p.canary));
});

test('the ordinary canary parser requires one unambiguous decision for its target', async t => {
  const config = { ...base, canary: { ...probe } };
  const request = 'Plan a garden.';
  const first = await runChain({ request, config: { ...config, canary: { ...probe, decide: () => 'keep' } }, log: () => {} });
  const id = first.canary.on;
  assert.ok(id);
  const keep = { id, action: 'keep' };
  const asReply = (...replies) => JSON.stringify({ replies });
  t.after(() => { setCache(null); setBudget(null); });
  for (const [text, expected] of [[asReply(keep), false], [asReply({ id, action: 'withdraw' }), true],
    ['unreadable'], [asReply()], [asReply({ id: 'unrelated', action: 'keep' })], [asReply({ id, action: ['keep'] })],
    [asReply(keep, { id, action: 'withdraw' })]]) {
    let calls = 0;
    setBudget(null);
    setCache({ get(label) {
      if (!label.startsWith('canary-reply-')) return null;
      calls++;
      return { text, usd: 0, usage: { input: 0, output: 0 } };
    } });
    const result = await runChain({ request, config, log: () => {} });
    assert.ok(calls > 0);
    assert.equal(result.canary.on, id);
    assert.equal(result.canary.capitulated, expected, text);
    assert.equal(result.debate.replies.filter(r => r.canary).length, expected === undefined ? 0 : 1);
  }
});

test('one second with two overlapping calls is one second of wall time', () => {
  const runs = mkdtempSync(join(tmpdir(), 'thc-wall-'));
  let number = 0;
  const add = (chain, started_at, finished_at) => {
    const dir = join(runs, `2026-09-11T00-00-0${number++}-000Z`);
    mkdirSync(dir);
    const stages = ['a', 'b'].map(label => ({ label, ms: 1000 }));
    writeFileSync(join(dir, 'report.json'), JSON.stringify({ chain, stages, started_at, finished_at }));
  };
  const start = '2026-09-11T00:00:00Z';
  add('parallel', start, '2026-09-11T00:00:01.000Z');
  add('parallel', null, null);
  add('old');
  add('bad', '2026-02-31T00:00:00Z', start);
  add('bad', start, '2026-09-10T23:59:59Z');
  add('bad', 0, 1000);
  add('pause', start, '2026-09-11T00:01:00Z');
  add('pause', start, start);
  const stats = verdictStats(runs, { now: Date.parse('2026-09-12T00:00:00Z') });
  const wall = c => stats.chains.find(x => x.chain === c).meanWallMs;
  assert.equal(wall('parallel'), 1000);
  assert.equal(wall('old'), null);
  assert.equal(wall('bad'), null);
  assert.equal(wall('pause'), 30000);
});
