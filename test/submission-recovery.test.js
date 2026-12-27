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

test('a changed request or claim after publication still closes the first read', t => {
  for (const file of ['build.claim.json', 'NEEDS-build.md']) {
    const dir = fixture(t);
    move(dir, 'unpublished', body);
    assert.equal(firstSubmissionProblem(dir), null);
    const original = read(dir, file);
    write(dir, file, file === 'build.claim.json'
      ? { claimed_by: 'another peer' }
      : withIntegrityFooter('# External stage: build\n\nDifferent request.\n'));
    const before = [read(dir, body), read(dir, bill), read(dir, source)];
    assert.match(firstSubmissionProblem(dir), /build\.md/, file);
    assert.throws(() => recover(dir));
    assert.throws(() => makeStageCache({ dir }).get('build'), e => e.controlFlow === true);
    assert.deepEqual([read(dir, body), read(dir, bill), read(dir, source)], before);
    write(dir, file, original);
    assert.equal(firstSubmissionProblem(dir), null);
  }
});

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

// An explicit resume supplies the current request inputs. The private
// copy is evidence, never authority to run or to spend.
function recoverCurrent(dir, patch = {}) {
  const close = acquireRunLock(dir);
  const current = { taskHash: '7fc0d46be04a', fingerprint: 'd'.repeat(12), ...patch };
  try { return recoverSubmissions(dir, close, current); } finally { close(); }
}

function privateOnly(t) {
  const dir = fixture(t);
  move(dir, bill, 'previous-bill');
  assert.equal(existsSync(join(dir, body)), false);
  return dir;
}

test('the private record can restore both derived files only on the original authorized request', t => {
  const dir = privateOnly(t);
  const receipt = read(dir, source);
  assert.match(JSON.parse(receipt).savedSha256, /^[a-f0-9]{64}$/);
  assert.equal(publicationIssue(dir), null);
  assert.throws(() => recover(dir));
  assert.equal(readRunFile(dir, source).missing, true);
  assert.throws(() => makeStageCache({ dir }).get('build'));
  for (const patch of [{ fingerprint: 'a'.repeat(12) }, { taskHash: 'changed' }, { contextHash: 'later' }]) {
    assert.throws(() => recoverCurrent(dir, patch));
    assert.equal(existsSync(join(dir, body)), false);
    assert.equal(existsSync(join(dir, bill)), false);
  }
  assert.ok(recoverCurrent(dir).has('build'));
  recoverCurrent(dir);
  assert.equal(give(dir).acknowledged, true);
  assert.equal(read(dir, bill), read(dir, 'previous-bill'));
  assert.equal(read(dir, source), receipt);
  assert.equal(read(dir, body), reply);
  assert.ok(!readdirSync(dir).some(f => f.includes('.late.')));
});

test('exact explicit re-entry also checks the previous answer, claim and attribution before writing usage', t => {
  const dir = privateOnly(t);
  const claim = read(dir, 'build.claim.json');
  for (const [value, options] of [[reply, { ...writer, claimedBy: 'another peer' }],
    [reply, { ...writer, declaredAnswer: null }], [reply + ' ', writer]]) {
    assert.throws(() => submitStageAnswer(dir, 'build', value, options));
    assert.equal(read(dir, 'build.claim.json'), claim);
    assert.equal(existsSync(join(dir, bill)), false);
    assert.equal(existsSync(join(dir, body)), false);
  }
  give(dir);
  assert.equal(read(dir, bill), read(dir, 'previous-bill'));
  assert.equal(read(dir, body), reply);
});

for (const [label, apply] of [
  ['equal length text', o => { o.text = o.text.replace('door', 'desk'); }],
  ['author', o => { o.usage.answered_by.model = 'changed'; }],
  ['claim', o => { o.origin.claim = null; }],
  ['falsely paid', o => { o.usage.usd = 1; }],
  ['producer', o => { o.origin.code = '0'.repeat(64); }],
  ['repair', o => { o.repair = true; }],
  ['missing checksum', o => { delete o.savedSha256; }],
]) {
  test('a change before publication is not permission to re-create a receipt, ' + label, t => {
    const dir = privateOnly(t);
    const record = JSON.parse(read(dir, source));
    apply(record);
    write(dir, source, record);
    assert.throws(() => recoverCurrent(dir));
    assert.throws(() => give(dir));
    assert.equal(existsSync(join(dir, bill)), false);
    assert.equal(existsSync(join(dir, body)), false);
    assert.equal(read(dir, source), JSON.stringify(record));
  });
}

test('a concurrent usage record or answer is never replaced by recovery', t => {
  for (const target of [bill, body]) {
    const dir = privateOnly(t);
    const content = target === bill ? JSON.stringify({ usd: 1 }) : 'Other arrival.';
    write(dir, target, content);
    assert.throws(() => recoverCurrent(dir));
    assert.equal(read(dir, target), content);
    assert.equal(existsSync(join(dir, target === bill ? body : bill)), false);
  }
});

test('a historical pair still needs its separate usage commitment', async t => {
  const dir = privateOnly(t);
  const { externalUsage } = await import('../src/submission-record.js');
  const record = JSON.parse(read(dir, source));
  delete record.savedSha256;
  write(dir, source, record);
  assert.throws(() => recoverCurrent(dir));
  write(dir, bill, externalUsage(record));
  move(dir, source, 'old-copy');
  assert.throws(() => recoverCurrent(dir));
  assert.throws(() => submitStageAnswer(dir, 'build', reply + ' ', writer));
  give(dir);
  assert.equal(read(dir, source), read(dir, 'old-copy'));
  assert.equal(read(dir, body), reply);
});

function withPackagedFlag(t) {
  const prior = Object.getOwnPropertyDescriptor(process, 'pkg');
  Object.defineProperty(process, 'pkg', { configurable: true, value: {} });
  t.after(() => {
    if (prior) Object.defineProperty(process, 'pkg', prior);
    else delete process.pkg;
  });
}

test('with packaged mode simulated, a completed answer can enter the original build once', t => {
  withPackagedFlag(t);
  const dir = fixture(t);
  move(dir, 'unpublished', body);
  const before = [read(dir, source), read(dir, bill)];
  const saved = JSON.parse(before[0]);
  assert.equal(saved.origin.code, null);
  assert.equal(Object.hasOwn(sittingEntry(), 'code_sha256'), false);
  assert.ok(recoverCurrent(dir).has('build'));
  assert.equal(read(dir, body), reply);
  assert.deepEqual([read(dir, source), read(dir, bill)], before);
  assert.match(saved.origin.executableSha256, /^[a-f0-9]{64}$/);
});

test('with packaged mode simulated, an interruption after private publication keeps its producer', t => {
  withPackagedFlag(t);
  const dir = privateOnly(t);
  const prior = read(dir, source);
  delete process.pkg;
  assert.throws(() => recoverCurrent(dir));
  assert.throws(() => give(dir));
  assert.equal(existsSync(join(dir, bill)), false);
  assert.equal(existsSync(join(dir, body)), false);
  Object.defineProperty(process, 'pkg', { configurable: true, value: {} });
  assert.ok(recoverCurrent(dir).has('build'));
  assert.equal(give(dir).acknowledged, true);
  assert.equal(read(dir, bill), read(dir, 'previous-bill'));
  assert.equal(read(dir, source), prior);
  assert.equal(read(dir, body), reply);
});

test('a relocated complete copy does not acknowledge the same submission under different authority', t => {
  const dir = fixture(t);
  move(dir, 'unpublished', body);
  const other = mkdtempSync(join(tmpdir(), 'resume-elsewhere-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const replica = join(other, dir.split(/[/\\]/).at(-1));
  mkdirSync(replica);
  for (const name of readdirSync(dir)) write(replica, name, read(dir, name));
  const before = readdirSync(replica).sort().map(f => [f, read(replica, f)]);
  assert.throws(() => recoverCurrent(replica));
  assert.throws(() => give(replica));
  assert.deepEqual(readdirSync(replica).sort().map(f => [f, read(replica, f)]), before);
  assert.equal(give(dir).acknowledged, true);
});

test('a different or unidentified executable cannot recover a saved submission by version alone', async t => {
  const { privateSubmission } = await import('../src/submission-record.js');
  withPackagedFlag(t);
  const dir = privateOnly(t);
  const prior = read(dir, source);
  for (const digest of [null, '0'.repeat(64)]) {
    const { savedSha256, ...original } = JSON.parse(prior);
    if (digest === null) delete original.origin.executableSha256;
    else original.origin.executableSha256 = digest;
    write(dir, source, privateSubmission(original));
    assert.throws(() => recoverCurrent(dir));
    assert.throws(() => give(dir));
    assert.equal(existsSync(join(dir, bill)), false);
    assert.equal(existsSync(join(dir, body)), false);
  }
  write(dir, source, prior);
  assert.ok(recoverCurrent(dir).has('build'));
  assert.equal(read(dir, body), reply);
});
