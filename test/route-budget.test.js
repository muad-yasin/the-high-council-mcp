import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { job, terms, fixture, packetOf } from './helpers/route-fixture.js';
import { decideStep, remainingWork, cancelRoute } from '../src/route-decision.js';
import { readRoute } from '../src/route-store.js';
import { grantStatus, pauseGrant, reserveAttempt, settleAttempt, commitTurn } from '../src/route-budget.js';
import { quotation, routeQuote } from '../src/route-cost.js';
import { runSpendOf, capSpentOf } from '../src/spend.js';
import { budgetOf } from '../src/run-budget.js';
import { countedRecordsOf } from '../src/counted-spend.js';
import { unsettledReservations } from '../src/spend-reservations.js';
import { projectedFile } from '../src/stage-view.js';
import { pauseStage, receiveStage, receiptCache, stageRequest } from '../src/stage-receipt.js';
import { submitStageAnswer } from '../src/stage-submission.js';

const actual = (c, extra = {}) => ({ system: 'Review', user: 'Test case', fingerprint: 'task-1', index: 1,
  seat: c.cost.seat, output: c.cost.output, ...extra });
function turn({ dir, ctx, route }, id, branch = 0, channel = 'internal') {
  const choice = route.decisions.find(d => d.id === id).choices[branch];
  const request = { id, choice }, data = actual(choice), packet = packetOf(data);
  const select = () => decideStep(dir, ctx, request, channel, packet);
  const reserve = (change = {}) => reserveAttempt(dir, ctx, id, actual(choice, change));
  const settle = (a, units, outcome = 'answered', exposure = 'delivered') =>
    settleAttempt(dir, ctx, id, a.id, { units, outcome, exposure, packet: packet.hash });
  const reply = (a, text = 'Done') => commitTurn(dir, ctx, id, a.id,
    { packet: packet.hash, text }, body => body === 'Done');
  const status = () => grantStatus(dir);
  const limit = (kind = 'parent') => status().limits.find(l => l.kind === kind && (kind !== 'run' || l.key === route.run));
  return { request, data, packet, select, reserve, settle, reply, status, limit };
}

for (const order of [['one', 'two'], ['two', 'one']]) test(`${order[0]} first, two six-cent calls share ten cents`, () => {
  const [run] = fixture(order.map(id => job(id)));
  const [a, b] = order.map(id => turn(run, id));
  assert.ok(a.select().accepted && b.select().accepted);
  const { attempt } = a.reserve();
  assert.equal(a.limit().available, 40000);
  assert.equal(b.reserve().accepted, false);
  assert.equal(a.reserve().reason, 'Reconcile prior work');
  assert.equal(a.status().attempts.length, 1);
  // A timeout and two restarts leave the maximum charged.
  for (let i = 0; i < 2; i++) {
    assert.equal(a.status().held, 60000);
    assert.equal(a.status().unresolved[0].attempt, attempt.id);
    assert.equal(unsettledReservations(run.dir)[0].id, attempt.id);
    assert.equal(runSpendOf(run.dir).usd, 0.06);
    assert.equal(b.reserve().accepted, false);
  }
  assert.equal(a.settle(attempt, 30000), 'settled');
  assert.equal(a.settle(attempt, 30000), 'duplicate');
  assert.equal(a.limit().available, 70000);
  assert.equal(a.reserve().accepted, false);   // settled, no committed reply
  assert.equal(a.reply(attempt), 'accepted');
  assert.equal(a.reply(attempt), 'duplicate');
  assert.equal(a.status().spent, 30000);
  assert.equal(a.limit().held, 0);
  assert.ok(b.reserve().accepted);
  assert.equal(a.limit().available, 10000);
});

test('sibling runs compete for the same parent grant and one completion reserve', () => {
  const [x, y] = fixture([job('extra'), job('review', terms(10000, { protected: true }))],
    { members: ['x', 'y'] });
  const a = turn(x, 'extra'), b = turn(y, 'extra');
  a.select(); b.select();
  assert.equal(a.limit().reserve, 20000);
  const { attempt } = a.reserve();
  assert.equal(b.limit().free, 20000);
  assert.equal(b.reserve().accepted, false);
  assert.equal(b.limit('run').held, 0);
  a.settle(attempt, 30000);
  assert.equal(b.reserve().reason, 'Completion reserve');
  const review = turn(y, 'review');
  review.select();
  assert.ok(review.reserve().accepted);
  assert.equal(a.limit().reserve, 10000);
});

test('all dimensions, lifetime opening, exact fit, a single unit short', () => {
  for (const key of ['parent', 'run', 'recipient', 'purpose', 'provider']) {
    for (const cap of [10000, 19999, 20000]) {
      const [run] = fixture([job('one', terms(20000))],
        { adjust(l) { if (l.kind === key) l.cap = cap; else if (l.kind === 'run') l.cap = 20000; } });
      const s = turn(run, 'one');
      s.select();
      assert.equal(s.reserve().accepted, cap >= 20000, key);
      assert.equal(s.status().attempts.length, cap >= 20000 ? 1 : 0);
    }
  }
  const [run] = fixture([job('one')], { parent: 5000000, opening: 2000000 });
  const s = turn(run, 'one');
  s.select();
  assert.equal(s.limit().available, 3000000);
  assert.equal(s.limit().available, 3000000);
});

test('a cheap expectation cannot cover long context, cache writes, output, tools, fees or downstream work', () => {
  const cost = terms(5, { input: 300, output: 100, attempts: 2 });
  Object.assign(cost.tariff, { tools: 9, downstream: 80, tiers: [
    { from: 0, input: 1, write: 1, output: 1 },
    { from: 200, input: 100000000, write: 125000000, output: 800000000 },
  ] });
  const q = quotation(cost);
  assert.deepEqual([q.expected, q.bound, q.maximum], [95, 117594, 235188]);
  const [run] = fixture([job('call', cost)]);
  const s = turn(run, 'call');
  assert.ok(s.select().accepted);
  assert.equal(s.reserve().reason, 'Strict amount not covered');
  assert.equal(s.status().attempts.length, 0);
  assert.equal(s.status().quote.maximum, q.maximum);
  const bad = structuredClone(cost);
  delete bad.tariff.tiers[0].write;
  const rows = [job('call', bad)];
  assert.deepEqual(routeQuote({ decisions: rows }).unknown, ['call']);
  assert.throws(() => fixture(rows), /Unknown or changed bound/);
});

test('fail closed before a new attempt on changed authority or an unapproved packet', () => {
  for (const [why, change] of [
    ['Grant expired', s => { s.ctx.now = () => 99999; }],
    ['Price expired', s => { s.ctx.now = () => 89999; }],
    ['Unapproved route', s => { s.ctx.refresh = () => ({ ...s.ctx.authority, approvedRoute: 'other' }); }],
    ['Changed authority', s => { s.ctx.refresh = () => ({ ...s.ctx.authority, revoked: true }); }],
    ['Denied evidence', s => { s.ctx.refresh = () => ({ ...s.ctx.authority, sources: [] }); }],
    ['Denied evidence', s => { s.ctx.refresh = () => ({ ...s.ctx.authority, recipients: [] }); }],
    ['Unsupported pinned', s => { s.ctx.supported = { id: 'new', version: '2' }; }],
  ]) {
    const [run] = fixture([job('free', terms(0))]);
    const s = turn(run, 'free');
    s.select();
    change(run);
    assert.match(s.reserve().reason, new RegExp(why));
    assert.equal(s.status().attempts.length, 0);
  }
  const [run] = fixture([job('one')]);
  const s = turn(run, 'one');
  s.select();
  for (const edit of [{ host: 'other' }, { tools: ['read'] }, { retention: 'forever' }, { effort: 'low' },
    { provider: 'other' }, { model: 'other' }]) {
    assert.equal(s.reserve({ seat: { ...s.data.seat, ...edit } }).reason, 'Changed seat or effort');
  }
  for (const edit of [{ fingerprint: 'v2' }, { user: 'Other' }, { output: 1001 }]) assert.equal(s.reserve(edit).accepted, false);
  assert.equal(s.status().attempts.length, 0);
});

test('zero, time, call, depth and concurrency stops are independent', () => {
  for (const [opts, reason] of [[{ parent: 0 }, 'Zero grant'], [{ adjust: l => { l.calls = 0; } }, 'Call limit'],
    [{ adjust: l => { l.concurrent = 0; } }, 'Concurrency limit']]) {
    const [r] = fixture([job('one', terms(0))], opts);
    const s = turn(r, 'one');
    s.select();
    assert.equal(s.reserve().reason, reason);
  }
  const [r] = fixture([job('one', terms(1, { depth: 6 }))]);
  const s = turn(r, 'one');
  s.select();
  assert.equal(s.reserve().reason, 'Depth limit');
});

test('a retry gets its own attempt and can be refused, billed failures survive settlement', () => {
  const [run] = fixture([job('one', terms(60000, { attempts: 2 }))]);
  const s = turn(run, 'one');
  s.select();
  const a = s.reserve().attempt;
  s.settle(a, 30000, 'unusable');
  assert.equal(s.reserve().reason, 'Stale attempt');
  const b = s.reserve({ index: 2 }).attempt;
  assert.notEqual(a.id, b.id);
  s.settle(b, 25000, 'failed');
  assert.equal(s.reserve({ index: 3 }).reason, 'Attempt limit');
  assert.deepEqual(countedRecordsOf(run.dir).map(r => r.reservationId), [a.id, b.id]);
  assert.equal(s.status().complete, false);
  assert.equal(s.status().spent, 55000);
  assert.equal(s.status().attempts.length, 2);
  assert.equal(s.status().countedUsd, 0.055);
  const [thin] = fixture([job('one', terms(60000, { attempts: 2 }))]);
  const t = turn(thin, 'one');
  t.select();
  t.settle(t.reserve().attempt, 50000, 'unusable');
  assert.equal(t.reserve({ index: 2 }).accepted, false);
  assert.equal(t.limit().available, 50000);
});

test('a breached bound or contradictory settlement stops the entire grant', () => {
  for (const flag of ['excess', 'dispute']) {
    const [x, y] = fixture([job('work')], { members: ['x', 'y'], parent: 300000 });
    const s = turn(x, 'work'), t = turn(y, 'work');
    s.select(); t.select();
    const a = s.reserve().attempt;
    if (flag === 'excess') assert.equal(s.settle(a, 65000), 'halt');
    else {
      s.settle(a, 25000);
      assert.equal(s.settle(a, 35000), 'conflict');
    }
    assert.ok(t.status().breach);
    assert.deepEqual(t.status().ready, []);
    assert.equal(t.reserve().reason, 'Reconciliation required');
    assert.equal(s.status().spent, flag === 'excess' ? 65000 : 25000);
  }
});

test('a durable stop suppresses new work and cancellation preserves a late charge', () => {
  const [run] = fixture([job('one'), job('two')], { parent: 300000 });
  const a = turn(run, 'one'), b = turn(run, 'two');
  a.select(); b.select();
  pauseGrant(run.dir, run.ctx, true);
  assert.equal(a.reserve().reason, 'Stopped route');
  pauseGrant(run.dir, run.ctx, false);
  const { attempt } = a.reserve();
  let requests = 0;
  run.ctx.abort = () => requests++;
  for (let i = 0; i < 2; i++) cancelRoute(run.dir, run.ctx);
  assert.equal(requests, 1);
  assert.equal(b.reserve().reason, 'Stopped route');
  assert.equal(a.limit().held, 60000);
  run.ctx.refresh = () => ({ ...run.ctx.authority, revoked: true });
  assert.equal(a.settle(attempt, 20000), 'settled');
  assert.equal(a.reply(attempt), 'late');
  assert.equal(a.limit().spent, 20000);
  assert.equal(a.status().complete, false);
  assert.equal(readRoute(run.dir).steps[0].execution.answer, null);
});

test('the accepted pause and the outstanding attempt survive in either order on every reader', () => {
  for (const channel of ['mcp', 'file']) for (const settleFirst of [true, false]) {
    const [r] = fixture([job('build', terms(), [], { channels: [channel] })]);
    const { ctx, dir } = r;
    const s = turn(r, 'build', 0, channel);
    Object.assign(ctx, { purpose: 'build', actor: 'editor', fingerprint: s.data.fingerprint });
    assert.ok(pauseStage(dir, ctx, s.request, { ...s.data, label: 'build' }, ctx.fingerprint, channel).accepted);
    assert.throws(() => stageRequest(dir, ctx, 'build'), /No funded pause/);
    const { attempt } = s.reserve();
    const ask = stageRequest(dir, ctx, 'build');
    const text = '# Revised plan\n\nDeliver the local check.';
    const replay = () => receiptCache(dir, ctx.fingerprint, () => ctx).get('build', s.packet.hash.slice(0, 16));
    if (settleFirst) {
      s.settle(attempt, 30000);
      assert.equal(s.status().complete, false);
      assert.equal(s.status().held, 0);
    }
    if (channel === 'mcp') {
      const stageContext = { ...ctx, ticket: ask.ticket };
      assert.equal(submitStageAnswer(dir, 'build', text, { stageContext }).outcome, 'accepted');
    } else writeFileSync(join(dir, ask.answerWith.file), text);
    if (settleFirst) assert.equal(replay().text, text);
    else {
      assert.throws(replay, /Unconfirmed delivery/);
      const record = readRoute(dir);
      assert.equal(record.steps[0].execution.answer.text, text);
      assert.ok(projectedFile(record, 'build.md').missing);
      assert.equal(s.status().complete, false);
      assert.equal(s.status().held, 60000);
      assert.equal(budgetOf(dir, null).spentUsd, 0.06);
      s.settle(attempt, 30000);
    }
    writeFileSync(join(dir, 'build.md'), 'Later submission');
    writeFileSync(join(dir, 'report.json'), JSON.stringify({ totals: { usd: 0.06, counted: { usd: 0.06 } } }));
    for (let i = 0; i < 2; i++) {
      assert.equal(replay().text, text);
      assert.equal(s.settle(attempt, 30000), 'duplicate');
      assert.equal(s.status().spent, 30000);
      assert.equal(runSpendOf(dir).usd, 0.03);
      assert.equal(budgetOf(dir, {}).spentUsd, 0.03);
      assert.equal(capSpentOf(dir, 'mock'), 0.03);
      assert.equal(remainingWork(readRoute(dir)).complete, true);
      assert.equal(s.status().complete, true);
      assert.equal(s.reserve().accepted, false);
    }
  }
});

test('pin only one of two same-text choices, refuse a changed audience, preserve required review', () => {
  const a = job('d', terms(20000), [], { branch: 'private' });
  const peer = job('d', terms(40000), [], { branch: 'peer', actor: 'other', recipients: ['other'] });
  a.choices.push(peer.choices[0]);
  const [r] = fixture([a, job('review', terms(30000, { protected: true, kind: 'review' }), ['d'])]);
  const one = turn(r, 'd'), two = turn(r, 'd', 1), review = turn(r, 'review');
  assert.equal(one.status().quote.maximum, 70000);
  assert.equal(review.select().accepted, false);
  const bad = structuredClone(two.request);
  bad.choice.recipients.push('third');
  assert.equal(decideStep(r.dir, r.ctx, bad, 'internal', two.packet).accepted, false);
  assert.ok(one.select().accepted);
  assert.equal(two.select().accepted, false);
  assert.equal(one.status().quote.maximum, 50000);
  const { attempt } = one.reserve();
  assert.equal(review.select().accepted, false);
  assert.equal(one.settle(attempt, 10000), 'settled');
  assert.equal(review.select().accepted, false);
  assert.throws(() => one.reply(attempt, 'Invalid'), /Invalid reply/);
  one.reply(attempt);
  assert.deepEqual(one.status().ready, ['review']);
  assert.ok(review.select().accepted);
  assert.equal(review.limit().reserve, 30000);
  const next = review.reserve().attempt;
  assert.equal(review.limit().reserve, 0);
  review.settle(next, 20000);
  review.reply(next);
  assert.equal(review.status().complete, true);
  assert.equal(review.status().spent, 30000);
});

function waiting() {
  const [r] = fixture([job('build', terms(60000, { attempts: 2 }), [], { channels: ['mcp'] })]);
  const { ctx, dir } = r;
  const s = turn(r, 'build', 0, 'mcp');
  Object.assign(ctx, { purpose: 'build', actor: 'editor', fingerprint: s.data.fingerprint });
  assert.ok(pauseStage(dir, ctx, s.request, { ...s.data, label: 'build' }, ctx.fingerprint, 'mcp').accepted);
  const { attempt } = s.reserve();
  const ask = () => stageRequest(dir, ctx, 'build');
  const submit = ticket => submitStageAnswer(dir, 'build', 'Accepted plan', { stageContext: { ...ctx, ticket } });
  return { ctx, s, attempt, ask, submit };
}

test('expired funding and old tickets cannot disclose or settle a fresh attempt', () => {
  const { ctx, s, attempt, ask, submit } = waiting();
  const old = ask();
  ctx.now = () => 110000;
  assert.throws(ask, /expired/);
  ctx.now = () => 1100;
  assert.equal(s.settle(attempt, 20000, 'failed'), 'settled');
  assert.ok(s.reserve({ index: 2 }).accepted);
  const next = ask();
  assert.notEqual(old.ticket, next.ticket);
  assert.throws(() => submit(old.ticket), /Stale stage ticket/);
  assert.equal(submit(next.ticket).outcome, 'accepted');
});

test('a later no-delivery finding cannot turn an accepted answer into completed work', () => {
  const { s, attempt, ask, submit } = waiting();
  assert.equal(submit(ask().ticket).outcome, 'accepted');
  assert.equal(s.settle(attempt, 0, 'failed', 'none'), 'halt');
  assert.equal(s.status().complete, false);
  assert.ok(s.status().breach);
});

function interleave(channel, settleFirst, exposure, withNext = false, grouped = false, outcome = 'awaiting', paid = 30000) {
  const d = job('build', terms(60000, { attempts: 2 }), [], { channels: [channel] });
  const [r, sibling] = fixture(withNext ? [d, job('review', terms(10000), ['build'])] : [d],
    grouped ? { members: ['x', 'y'] } : {});
  const { dir, ctx } = r;
  const s = turn(r, 'build', 0, channel);
  Object.assign(ctx, { purpose: 'build', actor: 'editor', fingerprint: s.data.fingerprint });
  assert.ok(pauseStage(dir, ctx, s.request, { ...s.data, label: 'build' }, ctx.fingerprint, channel).accepted);
  const { attempt } = s.reserve();
  const ask = stageRequest(dir, ctx, 'build');
  const body = 'Retain the complete original response.';
  const settle = () => s.settle(attempt, exposure === 'none' ? 0 : paid, outcome, exposure);
  const accept = () => {
    if (channel === 'mcp') {
      const result = submitStageAnswer(dir, 'build', body, { stageContext: { ...ctx, ticket: ask.ticket } });
      assert.equal(result.outcome, 'accepted');
    } else {
      writeFileSync(join(dir, ask.answerWith.file), body);
      assert.equal(receiveStage(dir, ctx, 'build'), 'answered');
    }
  };
  if (settleFirst) {
    settle();
    if (paid > attempt.held) assert.throws(() => stageRequest(dir, ctx, 'build'), /Reconciliation required/);
    else if (exposure === 'unknown') assert.throws(() => stageRequest(dir, ctx, 'build'), /Unconfirmed/);
    else if (outcome !== 'awaiting') assert.throws(() => stageRequest(dir, ctx, 'build'), /No funded pause/);
  }
  else accept();
  const half = s.status();
  assert.equal(half.complete, false);
  assert.deepEqual(half.ready, settleFirst && outcome !== 'awaiting' && exposure !== 'unknown' ? ['build'] : []);
  assert.equal(half.held, settleFirst ? 0 : 60000);
  if (settleFirst) accept();
  else settle();
  return { ...r, ...s, sibling, settle, body, attempt, half, ask };
}

for (const channel of ['mcp', 'file']) test(channel + ' accepted answer and an awaiting receipt commute', () => {
  for (const exposure of ['unknown', 'delivered']) for (const withNext of [false, true]) {
    const runs = [false, true].map(first => interleave(channel, first, exposure, withNext));
    const states = runs.map(r => r.status());
    const delivered = exposure === 'delivered';
    const expectedReady = withNext && delivered ? ['review'] : [];
    assert.deepEqual(states[0], states[1]);
    for (const r of runs) {
      assert.equal(r.settle(), 'duplicate');
      assert.equal(r.status().spent, 30000);
      assert.equal(r.status().held, 0);
      assert.equal(runSpendOf(r.dir).usd, 0.03);
      assert.equal(budgetOf(r.dir, {}).spentUsd, 0.03);
      const record = readRoute(r.dir);
      assert.equal(record.steps[0].execution.answer.text, r.body);
      assert.equal(record.steps[0].execution.answer.attempt, r.attempt.id);
      for (const view of [remainingWork(record), r.status()]) {
        assert.equal(view.complete, delivered && !withNext);
        assert.deepEqual(view.ready, expectedReady);
        assert.equal(view.pending.includes('build'), !delivered);
      }
      const replay = () => receiptCache(r.dir, r.ctx.fingerprint, () => r.ctx).get('build', r.packet.hash.slice(0, 16));
      if (delivered) {
        assert.equal(replay().text, r.body);
        assert.equal(projectedFile(record, 'build.md').text, r.body);
        assert.equal(r.status().breach, null);
      } else {
        assert.equal(r.status().breach.attempt, r.attempt.id);
        assert.throws(replay, /Unconfirmed delivery/);
        assert.ok(projectedFile(record, 'build.md').missing);
        // A pre-fix private record could lack the marker. Never infer delivery from its answer.
        delete record.breach;
        assert.equal(remainingWork(record).complete, false);
        assert.deepEqual(remainingWork(record).ready, []);
        if (withNext) assert.equal(turn(r, 'review').select().accepted, false);
      }
      assert.equal(r.reserve().accepted, false);
      assert.equal(r.status().attempts.length, 1);
    }
  }
});

test('a charge above the bound stops both orders without erasing a previously issued return', () => {
  for (const channel of ['mcp', 'file']) for (const exposure of ['unknown', 'delivered']) {
    const pair = [false, true].map(paidFirst => interleave(channel, paidFirst, exposure, true, false, 'awaiting', 60001));
    assert.deepEqual(pair[0].status(), pair[1].status());
    for (const r of pair) {
      assert.equal(r.status().spent, 60001);
      assert.equal(r.status().complete, false);
      assert.equal(r.status().breach.reason, 'Charge exceeded bound');
      assert.deepEqual(r.status().ready, []);
      const record = readRoute(r.dir);
      assert.equal(record.steps[0].execution.answer.text, r.body);
      assert.ok(projectedFile(record, 'build.md').missing);
      assert.throws(() => receiptCache(r.dir, r.ctx.fingerprint, () => r.ctx).get('build'), /Unconfirmed delivery/);
    }
  }
});

test('the same uncertain delivery blocks sibling admission in either arrival order', () => {
  for (const first of [true, false]) {
    const r = interleave('mcp', first, 'unknown', false, true);
    const b = turn(r.sibling, 'build', 0, 'mcp');
    b.select();
    assert.equal(b.reserve().reason, 'Reconciliation required');
    assert.equal(b.status().attempts.length, 0);
    assert.deepEqual(b.status().breach, r.status().breach);
    assert.deepEqual(b.status().ready, []);
    assert.equal(b.limit().available, 70000);
  }
});

for (const channel of ['file', 'mcp']) test(channel + ' preserves a conflicting return whichever receipt won the lock', () => {
  for (const outcome of ['failed', 'unusable', 'absent']) for (const exposure of ['none', 'delivered', 'unknown']) {
    if (exposure === 'none' && outcome !== 'failed') continue;
    const pair = [false, true].map(first => interleave(channel, first, exposure, true, false, outcome));
    assert.deepEqual(pair[0].status(), pair[1].status());
    for (const r of pair) {
      const record = readRoute(r.dir);
      assert.equal(record.steps[0].execution.answer.text, r.body);
      assert.equal(record.steps[0].execution.answer.attempt, r.attempt.id);
      assert.ok(projectedFile(record, 'build.md').missing);
      assert.deepEqual(r.status().breach, { reason: 'Inconsistent delivery', attempt: r.attempt.id });
      assert.equal(remainingWork(record).complete, false);
      assert.deepEqual(r.status().ready, []);
      assert.equal(turn(r, 'review').select().accepted, false);
      assert.equal(r.reserve({ index: 2 }).accepted, false);
      assert.equal(r.settle(), 'duplicate');
      assert.equal(r.status().attempts.length, 1);
      assert.equal(r.status().held, 0);
      assert.equal(r.status().spent, exposure === 'none' ? 0 : 30000);
    }
  }
});

test('retry waits for collection of the previous file and cannot orphan an arrived answer', () => {
  for (const valid of [false, true]) {
    const [r] = fixture([job('build', terms(60000, { attempts: 2 }), [], { channels: ['file'] })]);
    const { dir, ctx } = r;
    const s = turn(r, 'build', 0, 'file');
    Object.assign(ctx, { purpose: 'build', actor: 'editor', fingerprint: s.data.fingerprint });
    assert.ok(pauseStage(dir, ctx, s.request, { ...s.data, label: 'build' }, ctx.fingerprint, 'file').accepted);
    const { attempt } = s.reserve();
    const ask = stageRequest(dir, ctx, 'build');
    s.settle(attempt, 30000, 'failed', 'delivered');
    writeFileSync(join(dir, ask.answerWith.file), valid ? 'First valid answer.' : ' ');
    assert.equal(s.reserve({ index: 2 }).reason, 'Collect prior answer');
    assert.equal(s.status().held, 0);
    assert.equal(receiveStage(dir, ctx, 'build'), valid ? 'answered' : 'pending');
    assert.equal(s.reserve({ index: 2 }).accepted, !valid);
    if (valid) assert.equal(s.status().breach.reason, 'Inconsistent delivery');
    else assert.notEqual(stageRequest(dir, ctx, 'build').ticket, ask.ticket);
  }
});
