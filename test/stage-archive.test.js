// Real files and the normal spend readers. Interpose a single synchronous
// filesystem call, confined to this fixture, and immediately restore it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { acquireRunLock } from '../src/run-lock.js';
import { recoverSubmissions } from '../src/submission-recovery.js';
import { archiveSuperseded } from '../src/superseded.js';
import { releaseRepairMarker, setAsideOriginal } from '../src/near-json.js';
import { capSpentOf, runSpentUsd } from '../src/spend.js';
import { countedRecordsOf } from '../src/counted-spend.js';
import { providerReportedOf } from '../src/provider-reported.js';
import { appendTreeEvent } from '../src/tree-record.js';
import { gateTree, filesReadForFigure } from '../src/tree-budget.js';
import { IDS, approveFrontier, claim, closedRootTree, hostnameOf, registerKid, reservedLine,
  settledLine, syntheticRun, writeLines } from './helpers/tree-fixture.js';

const fingerprint = 'f'.repeat(12);
const label = 'build';
const load = path => fs.readFileSync(path, 'utf8');

function example(t) {
  const tree = closedRootTree();
  const key = approveFrontier(tree.rootDir, ['R/M1']);
  registerKid(tree, key, 'R/M1', IDS[0], 10);
  appendTreeEvent(tree.rootDir, { event: 'node_started', ...claim('R/M1', IDS[0], process.pid, 1, hostnameOf()) });
  const dir = syntheticRun(tree, IDS[0], { usage: [{ file: label, usd: 0.6, reservationId: 'r1' }] });
  writeLines(tree, IDS[0], 'R/M1', [reservedLine('r1', 1, label), settledLine('r1', 'recorded', 0.6)]);
  const file = suffix => join(dir, label + '.' + suffix);
  const saved = suffix => join(dir, 'superseded', label + '.1.' + suffix);
  const bill = { ...JSON.parse(load(file('usage.json'))), capName: 'openrouter', providerReportedCost: 0.52 };
  fs.writeFileSync(file('usage.json'), JSON.stringify(bill));
  fs.writeFileSync(file('md'), 'The original reply');
  fs.writeFileSync(file('prompt.json'), JSON.stringify({ promptHash: 'first' }));
  const lease = acquireRunLock(dir);
  t.after(lease);
  const check = () => {
    assert.equal(runSpentUsd(dir), 0.6);
    assert.equal(capSpentOf(dir, 'openrouter'), 0.6);
    assert.equal(countedRecordsOf(dir).filter(r => r.reservationId === 'r1' && r.usd === 0.6).length, 1);
    assert.deepEqual(providerReportedOf(dir), { cost: 0.52, attempts: 1, thcUsd: 0.6, attemptsWithout: 0, unverified: true });
    const gate = gateTree(tree.rootDir);
    assert.equal(gate.ok, true, JSON.stringify(gate.problems));
    assert.equal(gate.treeSpentUsd, 0.6);
    assert.equal(filesReadForFigure(dir).filter(({ name }) => name.endsWith('.usage.json')).length, 1);
  };
  check();
  const resume = (fp = fingerprint) => recoverSubmissions(dir, lease, { fingerprint: fp });
  const move = () => archiveSuperseded(dir, label, { lease, fingerprint });
  return { dir, file, saved, check, resume, move, lease };
}

function interrupt(target, op, action, { arrival } = {}) {
  const originals = {};
  let reached = false;
  try {
    for (const fn of op === 'link' ? ['linkSync', 'renameSync'] : ['unlinkSync']) {
      const orig = originals[fn] = fs[fn];
      fs[fn] = function (...args) {
        if (reached || args[op === 'link' ? 1 : 0] !== target) return orig.apply(this, args);
        reached = true;
        if (arrival) {
          fs.writeFileSync(target, arrival, { flag: 'wx' });
          return orig.apply(this, args);
        }
        orig.apply(this, args);
        throw new Error('test interruption');
      };
    }
    syncBuiltinESMExports();
    assert.throws(action);
    assert.ok(reached);
  } finally {
    Object.assign(fs, originals);
    syncBuiltinESMExports();
  }
}

test('a late charge keeps its own name, amount and cap next to the active orphan', t => {
  const { dir, file, saved, resume, move } = example(t);
  fs.unlinkSync(file('md'));
  const paid = load(file('usage.json'));
  const other = JSON.stringify({ provider: 'mock', usd: 0.25, capName: 'openrouter' });
  interrupt(saved('usage.json'), 'link', move, { arrival: other });
  for (let k = 0; k < 2; k++) {
    assert.throws(() => resume());
    assert.equal(load(file('usage.json')), paid);
    assert.equal(load(saved('usage.json')), other);
  }
  assert.equal(runSpentUsd(dir), 0.85);
  assert.equal(capSpentOf(dir, 'openrouter'), 0.85);
});

test('one charge through archive and a second interruption during restoration', t => {
  for (const step of ['usage.json', 'prompt.json', 'md']) {
    const { file, saved, check, resume, move } = example(t);
    interrupt(saved(step), 'link', move);
    check();
    assert.throws(() => resume('another input'));
    check();
    resume();
    check();
    assert.equal(fs.existsSync(saved('usage.json')), false);
    interrupt(file('prompt.json'), 'unlink', move);
    check();
    assert.equal(fs.existsSync(file('md')), false);
    interrupt(file('md'), 'link', resume);
    check();
    resume();
    assert.equal(load(file('md')), 'The original reply');
    assert.equal(move(), 1);
    assert.equal(load(saved('md')), 'The original reply');
    check();
  }
});

test('a copy, even with equal bytes, never takes the place of a linked component', t => {
  const { file, saved, resume, move } = example(t);
  interrupt(file('md'), 'unlink', move);
  fs.copyFileSync(saved('md'), file('md'), fs.constants.COPYFILE_EXCL);
  for (let k = 0; k < 2; k++) {
    assert.throws(() => resume());
    assert.equal(load(file('md')), load(saved('md')));
    assert.equal(fs.statSync(file('md')).nlink, 1);
  }
});

test('releasing a changed repair keeps the paid original, marker and single charge together', t => {
  const { dir, saved, check, resume, lease } = example(t);
  const { keptAs } = setAsideOriginal({ runDir: dir, label, fingerprint, promptHash: 'first' });
  const release = () => releaseRepairMarker(dir, label, { lease, fingerprint });
  const released = join(dir, 'originals', 'build.1.released.json');
  interrupt(join(dir, keptAs), 'unlink', release);
  check();
  resume();
  assert.equal(load(join(dir, keptAs)), 'The original reply');
  assert.equal(fs.existsSync(released), false);
  assert.equal(release(), true);
  assert.equal(load(saved('md')), 'The original reply');
  assert.equal(JSON.parse(load(released)).repairOf, keptAs);
  check();
});
