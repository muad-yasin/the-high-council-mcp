// Exposed ordinary stages in isolated temporary folders. Masquerading
// a missing file as a crash must not authorize any other reply or bill.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { acquireRunLock } from '../src/run-lock.js';
import { withIntegrityFooter } from '../src/integrity.js';
import { sittingEntry } from '../src/version.js';
import { submitStageAnswer } from '../src/stage-submission.js';
import { firstSubmissionProblem, readRunFile, listRunFiles } from '../src/run-files.js';
import { publicationIssue, recoverSubmissions } from '../src/submission-recovery.js';
import { archiveOnce, linkedCopy, publishOnce, checkPublication } from '../src/atomic-publication.js';
import { makeStageCache } from '../src/stage-cache.js';

const reply = '# Desk\n\nCheck the door clearance.\n';
const writer = { claimedBy: 'writer one', declaredAnswer: { model: 'session-one', declared_by: 'caller' } };
const source = 'build.submission.json';
const bill = 'build.usage.json';
const body = 'build.md';
const read = (dir, file) => readFileSync(join(dir, file), 'utf8');
const move = (dir, a, b) => renameSync(join(dir, a), join(dir, b));
const write = (dir, name, data) => writeFileSync(join(dir, name), typeof data === 'string' ? data : JSON.stringify(data));
const give = dir => submitStageAnswer(dir, 'build', reply, writer);
const recover = dir => {
  const close = acquireRunLock(dir);
  try { recoverSubmissions(dir, close); } finally { close(); }
};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'resume-ordinary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const entry = sittingEntry();
  write(dir, 'run.json', { chain: 'mock-external', startedAt: entry.at, taskHash: '7fc0d46be04a', sittings: [entry] });
  write(dir, 'NEEDS-build.md', withIntegrityFooter('# External stage: build\n\nPlan a desk.\n'));
  write(dir, 'build.prompt.json', { provider: 'external', promptHash: 'c'.repeat(16), inputsFingerprint: 'd'.repeat(12),
    writtenBy: { version: entry.version, code_sha256: entry.code_sha256, sitting: 1 } });
  give(dir);
  assert.equal(firstSubmissionProblem(dir), null);
  assert.equal(JSON.parse(read(dir, source)).version, 2);
  move(dir, body, 'unpublished');
  return dir;
}

test('a passive read cannot expose the private copy or install the committed reply', t => {
  const dir = fixture(t);
  write(dir, '.thc-publish-exposed', 'unfinished');
  write(dir, source + '.tmp-17-2', 'unfinished');
  for (const file of [source, source + '.tmp-17-2', '.thc-publish-exposed']) {
    assert.equal(readRunFile(dir, file).missing, true);
    assert.ok(!listRunFiles(dir).includes(file));
  }
  assert.equal(readRunFile(dir, body).text, undefined);
  assert.match(firstSubmissionProblem(dir), /build\.md/);
  assert.throws(() => makeStageCache({ dir }).get('build'), /build\.md/);
  assert.equal(publicationIssue(dir), null);
  assert.throws(() => recoverSubmissions(dir, () => {}));
  assert.equal(existsSync(join(dir, body)), false);
  const old = read(dir, bill);
  recover(dir);
  recover(dir);
  assert.equal(give(dir).acknowledged, true);
  assert.equal(read(dir, bill), old);
  assert.equal(read(dir, body), reply);
  assert.equal(makeStageCache({ dir }).get('build').answered_by.model, 'session-one');
  assert.ok(!readdirSync(dir).some(f => f.includes('late.')));
});

test('only an exact explicit retry can complete usage alone, with the original claim', t => {
  const dir = fixture(t);
  move(dir, source, 'not-yet-saved');
  const claim = read(dir, 'build.claim.json');
  const usage = read(dir, bill);
  assert.throws(() => recover(dir), /submit_stage/);
  for (const [content, options] of [[reply, { ...writer, claimedBy: 'second peer' }],
    [reply, { ...writer, declaredAnswer: null }], [reply + ' ', writer]]) {
    assert.throws(() => submitStageAnswer(dir, 'build', content, options));
    assert.equal(read(dir, 'build.claim.json'), claim);
    assert.equal(read(dir, bill), usage);
    assert.equal(existsSync(join(dir, source)), false);
    assert.equal(existsSync(join(dir, body)), false);
  }
  give(dir);
  assert.equal(read(dir, source), read(dir, 'not-yet-saved'));
  assert.equal(read(dir, bill), usage);
  assert.equal(read(dir, body), reply);
});

test('each independent inconsistency blocks recovery before publication', t => {
  const dir = fixture(t);
  for (const [name, alter] of [
    ['run.json', x => { x.startedAt = 'different'; }],
    ['run.json', x => { x.sittings[0].version = 'unknown'; }],
    ['build.prompt.json', x => { x.promptHash = 'a'.repeat(16); }],
    ['build.prompt.json', x => { x.inputsFingerprint = 'a'.repeat(12); }],
    ['build.claim.json', x => { x.claimed_by = 'new owner'; }],
    [source, x => { x.stage = 'revise-1'; }],
    [source, x => { x.origin.producer = 'other'; }],
    [source, x => { x.text = reply + ' '; }],
    [source, x => { delete x.origin; }],
    [source, x => { x.version = 1; }],
    [bill, x => { x.answered_by.model = 'other'; }],
    [bill, x => { x.usd = 1; }],
    [bill, x => { x.writtenBy = { text: 'already-read' }; }],
  ]) {
    const original = read(dir, name);
    const changed = JSON.parse(original);
    alter(changed);
    write(dir, name, changed);
    assert.throws(() => recover(dir), name);
    assert.ok(!existsSync(join(dir, body)));
    write(dir, name, original);
  }
  const needs = read(dir, 'NEEDS-build.md');
  write(dir, 'NEEDS-build.md', withIntegrityFooter('# External stage: build\n\nOther.\n'));
  assert.throws(() => recover(dir));
  write(dir, 'NEEDS-build.md', needs);
  move(dir, bill, 'absent');
  assert.throws(() => recover(dir));
  move(dir, 'absent', bill);
  write(dir, 'report.json', {});
  assert.throws(() => recover(dir));
  assert.ok(!existsSync(join(dir, body)));
});

test('a competing arrival wins exclusive creation but never inherits the saved attribution', t => {
  const dir = fixture(t);
  assert.equal(checkPublication(dir), null);
  write(dir, body, 'A different desk.');
  assert.throws(() => publishOnce(dir, body, reply), { code: 'EEXIST' });
  assert.throws(() => recover(dir));
  assert.throws(() => give(dir));
  assert.equal(read(dir, body), 'A different desk.');
  assert.equal(JSON.parse(read(dir, source)).text, reply);
  assert.match(readRunFile(dir, body).refusal, /build\.md/);
  assert.ok(!readdirSync(dir).some(f => f.startsWith('.thc-publish-')));
});

test('only two names of the exact archived file can complete a cut-short move', t => {
  const dir = fixture(t);
  const old = join(dir, 'originals');
  mkdirSync(old);
  for (const name of ['pending.md', 'decision.json']) {
    const live = join(dir, name);
    const archive = join(old, name);
    write(dir, name, 'Same bytes.');
    write(old, name, 'Same bytes.');
    assert.equal(linkedCopy(live, archive), false);
    assert.throws(() => archiveOnce(live, archive), /exclusively/);
    assert.equal(read(old, name), 'Same bytes.');
    assert.equal(read(dir, name), 'Same bytes.');
    renameSync(archive, archive + '.kept');
    linkSync(live, archive);
    assert.equal(linkedCopy(live, archive), true);
    archiveOnce(live, archive);
    assert.equal(read(old, name), 'Same bytes.');
    assert.equal(existsSync(live), false);
  }
});
