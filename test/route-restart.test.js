import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fixture, job, packetOf } from './helpers/route-fixture.js';
import { decideStep } from '../src/route-decision.js';
import { readRoute } from '../src/route-store.js';
import { reserveAttempt, grantStatus } from '../src/route-budget.js';

function prepare(run) {
  const { dir, ctx, route } = run;
  const { id, choices: [choice] } = route.decisions[0];
  const actual = { index: 1, system: 'Review', user: 'Input', fingerprint: 'v1',
    seat: choice.cost.seat, output: choice.cost.output };
  assert.ok(decideStep(dir, ctx, { id, choice }, 'internal', packetOf(actual)).accepted);
  return { dir, actual };
}

test('failed durable writes never reach the caller as permission to send', t => {
  const [run] = fixture([job('step')]);
  const { dir, actual } = prepare(run);
  const rename = fs.renameSync;
  const previous = readRoute(dir);
  const hook = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to.endsWith('state.json')) throw Object.assign(new Error('no room'), { code: 'ENOSPC' });
    return rename(from, to);
  });
  let sends = 0;
  try {
    syncBuiltinESMExports();
    assert.throws(() => {
      if (reserveAttempt(dir, run.ctx, 'step', actual).accepted) sends++;
    }, /no room/);
  } finally { hook.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(sends, 0);
  assert.deepEqual(readRoute(dir), previous);
});

const child = `
import { join, dirname } from 'node:path';
import { existsSync, writeFileSync } from 'node:fs';
import { readRoute } from './src/route-store.js';
import { RunLockedError } from './src/run-lock.js';
import { reserveAttempt, settleAttempt } from './src/route-budget.js';
import { controller } from './test/helpers/route-fixture.js';
const { dir, actual, action } = JSON.parse(process.argv[1]);
const record = readRoute(dir), ctx = controller(record.route);
const signal = name => writeFileSync(join(dirname(dir), name), '1');
function wait(name) {
  const end = Date.now() + 15000;
  while (!existsSync(join(dirname(dir), name))) {
    if (Date.now() > end) throw new Error('Barrier timed out');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
function reserve() { return reserveAttempt(dir, ctx, 'step', actual); }
if (action === 'lead') {
  ctx.refresh = () => { signal('locked'); wait('contended'); return ctx.authority; };
  if (!reserve().accepted) throw new Error('First request denied');
  signal('committed');
  process.exit(0); // after a durable hold and before any response
} else if (action === 'follow') {
  wait('locked');
  try { reserve(); throw new Error('Both processes entered'); }
  catch (e) { if (!(e instanceof RunLockedError)) throw e; }
  signal('contended');
  wait('committed');
  if (reserve().accepted) throw new Error('Overspend');
} else {
  const a = record.steps[0].execution.attempts[0];
  const result = settleAttempt(dir, ctx, 'step', a.id,
    { units: 30000, exposure: 'delivered', outcome: 'answered', packet: a.packet });
  if (result !== action) throw new Error(result);
  process.exit(0); // settlement is durable even with no committed answer
}
`;

function execute(data, action) {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', child, JSON.stringify({ ...data, action })]);
    let err = '';
    proc.stderr.on('data', v => { err += v; });
    proc.on('error', reject);
    proc.on('close', code => code === 0 ? resolve() : reject(new Error(err || 'child failed')));
  });
}

test('different folders race on one parent and restart twice after settlement', async () => {
  const [a, b] = fixture([job('step')], { members: ['x', 'y'] }).map(prepare);
  await Promise.all([execute(a, 'lead'), execute(b, 'follow')]);
  assert.equal(grantStatus(a.dir).held, 60000);
  assert.equal(grantStatus(b.dir).limits[0].available, 40000);
  assert.equal(grantStatus(b.dir).attempts.length, 0);
  for (const action of ['settled', 'duplicate', 'duplicate']) {
    await execute(a, action);
    const status = grantStatus(a.dir);
    assert.deepEqual(status.pending, ['step']);
    assert.deepEqual(status.ready, []);
    assert.deepEqual([status.attempts.length, status.spent, status.held], [1, 30000, 0]);
    assert.equal(grantStatus(b.dir).limits[0].available, 70000);
  }
});
