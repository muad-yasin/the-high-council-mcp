// Concurrent public MCP calls must agree on whose answer and usage were
// committed. A second late arrival cannot erase the first late arrival.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { submitStageAnswer } from '../src/stage-submission.js';
import { acquireRunLock, RunLockedError } from '../src/run-lock.js';
import { repairReply } from '../src/repair-reply.js';
import { acceptedRepairOf, setAsideOriginal } from '../src/near-json.js';

const run = t => {
  const dir = mkdtempSync(join(tmpdir(), 'stage-arrival-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const give = (dir, text, by = text) => submitStageAnswer(dir, 'build', text, {
  declaredAnswer: { client: { name: by, version: '1' }, model: by, declared_by: 'caller' }
});
const body = (dir, file) => readFileSync(join(dir, file), 'utf8');
const inventory = dir => new Map(readdirSync(dir, { withFileTypes: true }).map(entry => [
  entry.name, entry.isDirectory() ? inventory(join(dir, entry.name)) : body(dir, entry.name),
]));

test('one committed external answer and every later arrival keep their own text and attribution', t => {
  const dir = run(t);
  const names = new Set();
  for (let i = 0; i < 5; i++) {
    const { writtenFile, warnings, isDuplicate } = give(dir, 'reply ' + i);
    const name = basename(writtenFile);
    assert.equal(isDuplicate, i !== 0);
    if (i) {
      assert.ok(name.endsWith('.late.md'));
      assert.deepEqual(warnings.find(w => w.type === 'duplicate_answer').kept, ['build.md', name]);
    }
    assert.ok(!names.has(name), name);
    names.add(name);
  }
  assert.deepEqual([...names].slice(0, 2), ['build.md', 'build.late.md']);
  for (const [i, file] of [...names].entries()) {
    assert.equal(body(dir, file), 'reply ' + i);
    const usage = JSON.parse(body(dir, file.slice(0, -3) + '.usage.json'));
    assert.equal(usage.answered_by.model, 'reply ' + i);
    assert.equal(usage.usage.output, 2);
    assert.equal(usage.usd, 0);
  }
});

test('while another writer holds the run lock the pending answer and the claim stay untouched', t => {
  const dir = run(t);
  const release = acquireRunLock(dir);
  try {
    const before = inventory(dir);
    assert.throws(() => submitStageAnswer(dir, 'build', 'other', { claimedBy: 'second peer' }), RunLockedError);
    assert.deepEqual(inventory(dir), before);
  } finally { release(); }
  assert.equal(give(dir, 'first').isDuplicate, false);
  assert.equal(body(dir, 'build.md'), 'first');
});

test('the absence of stage text is insufficient permission to overwrite an orphan payment', t => {
  const dir = run(t);
  writeFileSync(join(dir, 'build.usage.json'), JSON.stringify({ provider: 'mock', usd: 1.25, reservationId: 'original' }));
  const before = inventory(dir);
  assert.throws(() => submitStageAnswer(dir, 'build', 'replacement', { claimedBy: 'second peer' }), /build\.usage\.json/);
  assert.deepEqual(inventory(dir), before);
});

test('new late answers leave an incomplete late receipt alone', t => {
  const dir = run(t);
  writeFileSync(join(dir, 'build.md'), 'first on disk');
  writeFileSync(join(dir, 'build.late.usage.json'), '{"usd":0}');
  const { writtenFile } = give(dir, 'other');
  assert.equal(body(dir, 'build.md'), 'first on disk');
  assert.notEqual(basename(writtenFile), 'build.late.md');
  assert.equal(body(dir, 'build.late.usage.json'), '{"usd":0}');
  assert.equal(readFileSync(writtenFile, 'utf8'), 'other');
});

test('a late claimant cannot take over the original answer’s name', t => {
  const dir = run(t);
  submitStageAnswer(dir, 'build', 'first', { claimedBy: 'peer-a' });
  const first = body(dir, 'build.claim.json');
  const second = submitStageAnswer(dir, 'build', 'second', { claimedBy: 'peer-b' });
  assert.equal(second.isDuplicate, true);
  assert.equal(body(dir, 'build.claim.json'), first);
  assert.equal(JSON.parse(body(dir, 'build.late.usage.json')).claimed_by, 'peer-b');
});

test('a repair never accepts a damaged payment record as an absent one', t => {
  for (const invalid of ['{', 'null', '[]', '0']) {
    const dir = run(t);
    const label = 'panel-1-a';
    writeFileSync(join(dir, label + '.md'), '{"line":"original",}');
    writeFileSync(join(dir, label + '.usage.json'), invalid);
    writeFileSync(join(dir, 'NEEDS-' + label + '.md'), 'repair');
    setAsideOriginal({ runDir: dir, label, promptHash: 'first', fingerprint: 'source' });
    const before = inventory(dir);
    assert.equal(repairReply(dir, label, { decline: true }).code, 'usage', invalid);
    assert.deepEqual(inventory(dir), before);
    assert.equal(acceptedRepairOf(dir, label), null);
  }
});

test('a repair waits for the current writer and cannot replace a decision to decline', t => {
  const dir = run(t);
  const label = 'panel-1-a';
  const original = '{"line":"unchanged",}';
  const text = '{"line":"unchanged"}';
  const usage = '{"provider":"mock","model":"priced","usd":1.25}';
  writeFileSync(join(dir, label + '.md'), original);
  writeFileSync(join(dir, label + '.usage.json'), usage);
  writeFileSync(join(dir, 'NEEDS-' + label + '.md'), 'repair');
  setAsideOriginal({ runDir: dir, label, promptHash: 'first', fingerprint: 'source' });
  const release = acquireRunLock(dir);
  try {
    assert.equal(repairReply(dir, label, { text }).code, 'busy');
    assert.equal(acceptedRepairOf(dir, label), null);
  } finally { release(); }
  assert.equal(repairReply(dir, label, { decline: true }).declined, true);
  const declined = body(dir, label + '.md');
  assert.equal(repairReply(dir, label, { text }).code, 'repaired');
  assert.equal(body(dir, label + '.md'), declined);
  assert.equal(body(dir, label + '.usage.json'), usage);
  assert.equal(acceptedRepairOf(dir, label).declined, true);
});
