// An ordinary run keeps its file contract. A new accepted MCP answer
// cannot silently acquire another writer's words on the next read.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, renameSync, unlinkSync, statSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { submitStageAnswer } from '../src/stage-submission.js';
import { makeStageCache } from '../src/stage-cache.js';
import { readRunFile, firstSubmissionProblem } from '../src/run-files.js';
import { textHashOf } from '../src/stale-guard.js';
import { pickBuildDraft, pickDraft } from '../src/handoff-from-run.js';
import { archiveSuperseded } from '../src/superseded.js';

const first = '# Desk\n\nCheck the door clearance.';
const later = '# Shelf\n\nUse the left wall.';
const text = (dir, f) => readFileSync(join(dir, f), 'utf8');
const read = (dir, f) => JSON.parse(text(dir, f));
const give = dir => submitStageAnswer(dir, 'build', first, { declaredAnswer: { model: 'desk-writer', declared_by: 'caller' } });
function save(dir, content) {
  writeFileSync(join(dir, 'build.md.partial'), content);
  renameSync(join(dir, 'build.md.partial'), join(dir, 'build.md'));
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'original-draft-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'NEEDS-build.md'), 'Plan a desk.');
  return dir;
}

for (const readFirst of [false, true]) test('a later rename is a visible conflict ' + (readFirst ? 'after' : 'before') + ' first use', t => {
  const dir = folder(t);
  give(dir);
  const get = () => makeStageCache({ dir }).get('build');
  if (readFirst) assert.equal(get().text, first);
  save(dir, later);
  const before = readdirSync(dir).sort();
  assert.throws(get, /build\.md/);
  assert.match(readRunFile(dir, 'build.md').refusal, /build\.md/);
  for (const pick of [pickDraft, pickBuildDraft]) assert.throws(() => pick(dir), /build\.md/);
  assert.deepEqual(readdirSync(dir).sort(), before);
  assert.equal(text(dir, 'build.md'), later);
  const receipt = read(dir, 'build.submission.json');
  assert.equal(receipt.text, first);
  assert.equal(receipt.usage.answered_by.model, 'desk-writer');
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'build.submission.json')).mode & 0o777, 0o600);
  // A deliberate restoration of exactly the recorded text leaves both
  // arrivals available and does not change the stored attribution.
  renameSync(join(dir, 'build.md'), join(dir, 'build.late.md'));
  save(dir, receipt.text);
  assert.equal(get().text, first);
  assert.equal(get().answered_by.model, 'desk-writer');
  assert.equal(text(dir, 'build.late.md'), later);
  assert.equal(pickBuildDraft(dir).text.trim(), first);
});

test('missing or inconsistent answer parts cannot pass as a cache hit or trigger another request', t => {
  for (const part of ['body', 'usage', 'receipt', 'missing', 'author', 'label']) {
    const dir = folder(t);
    give(dir);
    if (part === 'body') unlinkSync(join(dir, 'build.md'));
    if (part === 'missing') unlinkSync(join(dir, 'build.submission.json'));
    if (part === 'usage') unlinkSync(join(dir, 'build.usage.json'));
    if (part === 'receipt') writeFileSync(join(dir, 'build.submission.json'), '{');
    if (part === 'author') {
      const wrong = read(dir, 'build.usage.json');
      wrong.answered_by.model = 'other';
      writeFileSync(join(dir, 'build.usage.json'), JSON.stringify(wrong));
    }
    if (part === 'label') {
      const wrong = read(dir, 'build.submission.json');
      wrong.stage = 'another';
      writeFileSync(join(dir, 'build.submission.json'), JSON.stringify(wrong));
    }
    assert.throws(() => makeStageCache({ dir }).get('build'), /build\.md/, part);
  }
});

test('file first and historical folders keep their file behaviour with no inferred submission', t => {
  const dir = folder(t);
  save(dir, later);
  const sub = give(dir);
  assert.equal(sub.isDuplicate, true);
  assert.equal(text(dir, 'build.late.md'), first);
  assert.equal(readRunFile(dir, 'build.md').text, later);
  assert.equal(pickBuildDraft(dir).text.trim(), later);
  assert.ok(!readdirSync(dir).includes('build.submission.json'));
});

test('the record travels with the superseded draft, never to the next use of the label', t => {
  const dir = folder(t);
  give(dir);
  const copied = text(dir, 'build.submission.json');
  const number = archiveSuperseded(dir, 'build');
  assert.equal(text(dir, 'superseded/build.' + number + '.submission.json'), copied);
  assert.equal(submitStageAnswer(dir, 'build', later).isDuplicate, false);
  assert.equal(makeStageCache({ dir }).get('build').text, later);
  assert.equal(read(dir, 'build.submission.json').text, later);
});

test('normal first-use stamps preserve the writer and allow subsequent reads', t => {
  const dir = folder(t);
  give(dir);
  const record = read(dir, 'build.usage.json');
  const prompt = { provider: 'external', promptHash: 'first', inputsFingerprint: 'task',
    writtenBy: { version: '0.8.4', sitting: 1 }, text_requests: [], persona_note: null };
  const writer = { ...prompt.writtenBy, text: textHashOf(first) };
  const usage = { ...record, persona: null, persona_name: null, persona_set_sha256: null, model_source: 'declared',
    persona_set_source: null, promptHash: 'first', inputsFingerprint: 'task', writtenBy: writer };
  const saveUsage = row => writeFileSync(join(dir, 'build.usage.json'), JSON.stringify(row));
  writeFileSync(join(dir, 'build.prompt.json'), JSON.stringify(prompt));
  saveUsage(usage);
  const get = () => makeStageCache({ dir }).get('build');
  assert.equal(get().text, first);
  assert.equal(get().answered_by.model, 'desk-writer');
  assert.equal(firstSubmissionProblem(dir), null);
  for (const bad of [{ answered_by: { ...usage.answered_by, model: 'shelf-writer' } }, { extra: 'extra' }, { usd: 1 }]) {
    saveUsage({ ...usage, ...bad });
    assert.throws(get, /build\.md/);
  }
  saveUsage(usage);
  assert.equal(get().text, first);
});

test('a prompt record cannot replace submitted text or supply a missing declaration', t => {
  for (const addition of [{ text: later }, { answered_by: { model: 'shelf-writer', declared_by: 'caller' } }]) {
    const dir = folder(t);
    submitStageAnswer(dir, 'build', first);
    writeFileSync(join(dir, 'build.prompt.json'), JSON.stringify({ provider: 'external', promptHash: 'first', ...addition }));
    assert.throws(() => makeStageCache({ dir }).get('build'), /build\.md/);
  }
});

test('historical external answers detect changed word counts before use and changed stamps after use', t => {
  for (const stamped of [false, true]) {
    const dir = folder(t);
    save(dir, first);
    const usage = { provider: 'external', model: 'session', usage: { input: 0, output: 6 }, usd: 0, ms: 0 };
    if (stamped) usage.writtenBy = { version: '0.8.4', sitting: 1, text: textHashOf(first) };
    writeFileSync(join(dir, 'build.usage.json'), JSON.stringify(usage));
    const get = () => makeStageCache({ dir }).get('build');
    assert.equal(firstSubmissionProblem(dir), null);
    assert.equal(get().text, first);
    save(dir, stamped ? later : later + ' Added.');
    assert.match(firstSubmissionProblem(dir) || '', /build\.md/);
    assert.match(readRunFile(dir, 'build.md').refusal, /build\.md/);
    assert.throws(get, /build\.md/);
    save(dir, first);
    assert.equal(get().text, first);
    assert.ok(!readdirSync(dir).includes('build.submission.json'));
    unlinkSync(join(dir, 'build.md'));
    assert.throws(get, /build\.md/);
    assert.ok(!readdirSync(dir).includes('superseded'));
  }
});
