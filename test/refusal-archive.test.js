// A refusal changes what the next question must say. An interruption
// while moving the answer must neither lose that decision nor grant an
// earlier writer another vote. These cuts use actual local hard links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sittingEntry } from '../src/version.js';
import { withIntegrityFooter } from '../src/integrity.js';
import { acquireRunLock } from '../src/run-lock.js';
import { firstSubmissionProblem } from '../src/run-files.js';
import { linkedCopy } from '../src/atomic-publication.js';
import { submitStageAnswer } from '../src/stage-submission.js';
import { publicationIssue, recoverSubmissions } from '../src/submission-recovery.js';
import { makeStageCache } from '../src/stage-cache.js';
import { refusalRowsOf, refusedAnswersOf } from '../src/build-check.js';

const current = { taskHash: '7fc0d46be04a', fingerprint: 'd'.repeat(12) };
const hash = 'a'.repeat(16);
const answer = 'It looks good.';
const names = ['submission.json', 'usage.json', 'prompt.json', 'md'];
const read = file => readFileSync(file, 'utf8');

function example(t, label = 'build-check-1') {
  const dir = mkdtempSync(join(tmpdir(), 'ordinary-refusal-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = sittingEntry();
  const write = (file, data) => writeFileSync(join(dir, file), typeof data === 'string' ? data : JSON.stringify(data));
  write('run.json', { chain: 'mock', startedAt: entry.at, taskHash: current.taskHash, sittings: [entry] });
  write('NEEDS-' + label + '.md', withIntegrityFooter('# External stage: ' + label + '\n\nDecide.\n'));
  write(label + '.prompt.json', { provider: 'external', promptHash: hash, inputsFingerprint: current.fingerprint,
    writtenBy: { version: entry.version, code_sha256: entry.code_sha256, sitting: 1 } });
  submitStageAnswer(dir, label, answer, { claimedBy: 'original' });
  assert.equal(firstSubmissionProblem(dir), null);
  const archive = join(dir, 'superseded');
  mkdirSync(archive);
  const file = k => join(dir, label + '.' + k);
  const saved = k => join(archive, label + '.1.' + k);
  const row = { n: 1, label, pass: 1, why: 'unreadable', missing: [], required: [] };
  const expected = new Map(names.map(key => [key, read(file(key))]));
  const resume = (settings = current) => {
    const lease = acquireRunLock(dir);
    try {
      const recoveredStages = recoverSubmissions(dir, lease, settings);
      assert.ok(recoveredStages.has(label));
      const cache = makeStageCache({ dir, lease, recoveredStages, fingerprint: current.fingerprint });
      assert.equal(cache.get(label, hash).text, answer);
      const pick = label.startsWith('retag-');
      cache.invalidate(label, 'unreadable', pick ? 'retag_pick_refused' : 'build_check_refused', pick ? null : row);
    } finally { lease(); }
  };
  return { dir, archive, file, saved, resume, row, expected };
}

test('replay of a refused submission completes one archive after each link and removal', t => {
  for (const label of ['build-check-1', 'sort-1', 'retag-pick-1']) {
    for (let cut = 0; cut < names.length * 2; cut++) {
      const x = example(t, label);
      const { dir, archive, file, saved, row, resume, expected } = x;
      for (const k of names.slice(0, cut)) linkSync(file(k), saved(k));
      if (cut >= names.length && !label.startsWith('retag-')) writeFileSync(saved('refusal.json'), JSON.stringify(row));
      for (const k of names.slice().reverse().slice(0, Math.max(0, cut - names.length))) unlinkSync(file(k));
      assert.equal(publicationIssue(dir), null);
      if (cut) assert.ok(publicationIssue(dir, 'submit_stage', label));
      resume();
      for (const [k, value] of expected) {
        assert.equal(read(saved(k)), value);
        assert.equal(existsSync(file(k)), false);
      }
      assert.equal(firstSubmissionProblem(dir), null);
      assert.equal(refusedAnswersOf(dir), label === 'build-check-1' ? 1 : 0);
      assert.deepEqual(refusalRowsOf(dir), label.startsWith('retag-') ? [] : [row]);
      assert.equal(readdirSync(archive).length, label.startsWith('retag-') ? 4 : 5);
    }
  }
});

test('a different arrival, a copied name and a conflicting refusal remain in place on both attempts', t => {
  for (const ext of ['md', 'prompt.json', 'usage.json', 'refusal.json']) {
    const { file, saved, resume } = example(t);
    linkSync(file('submission.json'), saved('submission.json'));
    writeFileSync(saved(ext), ext === 'usage.json' ? read(file(ext)) : 'another arrival');
    const before = read(saved(ext));
    assert.equal(linkedCopy(file(ext), saved(ext)), false);
    for (let n = 0; n < 2; n++) {
      assert.throws(() => resume(), /refus/i);
      assert.equal(read(saved(ext)), before);
      assert.equal(read(file('md')), answer);
    }
  }
});

test('recovery of a refused answer rechecks the task, request, author, archive and usage before restoring a name', t => {
  for (const change of ['task', 'claim', 'request', 'bill', 'answer', 'second', 'reason', 'index']) {
    const { dir, archive, file, saved, resume, row } = example(t);
    for (const k of names) linkSync(file(k), saved(k));
    writeFileSync(saved('refusal.json'), JSON.stringify(row));
    unlinkSync(file('md'));
    if (change === 'claim') writeFileSync(file('claim.json'), '{"claimed_by":"another"}');
    if (change === 'request') writeFileSync(join(dir, 'NEEDS-build-check-1.md'), 'a different question');
    if (change === 'bill') writeFileSync(file('usage.json'), '{"usd":1}');
    if (change === 'answer') writeFileSync(saved('md'), 'A changed answer');
    if (change === 'reason') writeFileSync(saved('refusal.json'), JSON.stringify({ ...row, required: null }));
    if (change === 'index') writeFileSync(saved('refusal.json'), JSON.stringify({ ...row, n: 9 }));
    if (change === 'second') linkSync(file('submission.json'), join(archive, 'build-check-1.2.submission.json'));
    const snapshot = names.map(k => read(saved(k)));
    assert.throws(() => resume(change === 'task' ? { ...current, taskHash: 'different' } : current), /refus|submis/i);
    assert.deepEqual(names.map(k => read(saved(k))), snapshot);
    assert.ok(!existsSync(file('md')));
  }
});

test('a partial manual move never supplies a decision or counts a second time', t => {
  for (const cut of ['prompt', 'both', 'retired']) {
    const { dir, file, saved } = example(t);
    unlinkSync(file('submission.json'));
    unlinkSync(file('usage.json'));
    linkSync(file('prompt.json'), saved('prompt.json'));
    if (cut !== 'prompt') linkSync(file('md'), saved('md'));
    if (cut === 'retired') unlinkSync(file('md'));
    const before = readdirSync(dir).sort();
    const counts = refusedAnswersOf(dir);
    for (let attempt = 0; attempt < 2; attempt++) {
      const lease = acquireRunLock(dir);
      try {
        assert.match(publicationIssue(dir), /refusal/i);
        assert.throws(() => recoverSubmissions(dir, lease, current), /refusal/i);
      } finally { lease(); }
      assert.equal(refusedAnswersOf(dir), counts);
      assert.deepEqual(readdirSync(dir).sort(), before);
      assert.equal(read(cut === 'retired' ? saved('md') : file('md')), answer);
    }
  }
});
