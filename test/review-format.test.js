import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeStageCache, isReviewFormatRecord } from '../src/stage-cache.js';
import { capsPendingStart } from '../src/caps.js';
import { tableOptions, tableRepairNeedsBody, tableRowsAcceptance } from '../src/near-json.js';
import { criterionWords, withCriterionWords } from '../src/prompts/criterion-ids.js';
import { systemTextsFor } from '../src/stage-system.js';
import * as R from '../src/roles.js';

test('new and continued reviewer systems match all the priced variants', () => {
  const seat = { provider: 'mock', model: 'mock-critic', lab: 'leaf' };
  const cfg = { signoff: 'unanimous', seats: { critics: [seat] } };
  for (const stage of ['panel', 'critique', 'final-read', 'ldebate']) {
    const texts = systemTextsFor(stage + '-1-leaf', cfg, seat);
    const post = stage === 'ldebate';
    const old = texts.filter(t => t.includes(post ? '<the criterion it breaks>' : '<the criterion, verbatim>'));
    assert.ok(old.length);
    for (const text of old) {
      const current = withCriterionWords(text, post ? 'debate' : 'panel');
      assert.ok(texts.includes(current));
      for (const key of post ? ['post'] : ['panel', 'table', 'failure']) {
        assert.equal(current.split(criterionWords[key]).length, 2);
      }
      assert.throws(() => withCriterionWords(current, post ? 'debate' : 'panel'), /Unknown criterion/);
    }
  }
  for (const again of [false, true]) {
    const reply = R.layerReplySystem(again);
    assert.equal(withCriterionWords(reply, 'reply'), reply);
    assert.ok(withCriterionWords(R.layerDebateSystem(again), 'debate').includes(criterionWords.post));
  }
  assert.throws(() => withCriterionWords(R.CRITIC_SYSTEM.repeat(2), 'panel'), /Unknown criterion/);
});

test('resume cannot promote an unmarked old run or silently ignore a changed format', t => {
  const dir = mkdtempSync(join(tmpdir(), 'language-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'review-format.json');
  const read = reviewStarted => makeStageCache({ dir, fingerprint: 'unchanged', reviewStarted }).legacyReview;
  assert.equal(read(true), true);
  assert.equal(existsSync(file), false);
  assert.equal(read(false), false);
  const bytes = readFileSync(file, 'utf8');
  assert.equal(read(true), false);
  assert.equal(readFileSync(file, 'utf8'), bytes);
  for (const bad of ['', '{}', bytes + bytes, bytes.replace('v1', 'v2')]) {
    writeFileSync(file, bad);
    for (const started of [true, false]) assert.throws(() => read(started), /review format/);
    assert.equal(readFileSync(file, 'utf8'), bad);
  }
});

test('only the exact review marker is metadata while provider limits are pending', t => {
  const dir = mkdtempSync(join(tmpdir(), 'language-caps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = 'review-format.json';
  const file = join(dir, marker);
  const gates = ['run.json', 'gates', 'gate-ledger.jsonl', 'gates/g1.json', '.spawn.json'];
  const pending = entries => capsPendingStart(entries.filter(n => !isReviewFormatRecord(dir, n)), {});
  assert.equal(pending(gates), true);
  assert.equal(pending([...gates, marker]), false, 'a listed but unreadable marker is not ignored');
  makeStageCache({ dir, fingerprint: 'fixture', reviewStarted: false });
  const bytes = readFileSync(file, 'utf8');
  assert.equal(pending([...gates, marker]), true);
  assert.equal(pending([marker]), false, 'the marker cannot stand in for the gates');
  for (const stage of ['build.md', 'build.usage.json', 'STOPPED-budget.json', 'spend-reservations.jsonl', 'gates/' + marker]) {
    assert.equal(pending([...gates, marker, stage]), false, stage);
  }
  for (const other of ['', '{}', bytes.trim(), bytes + bytes, bytes.replace('v1', 'v2')]) {
    writeFileSync(file, other);
    assert.equal(pending([...gates, marker]), false);
    assert.equal(readFileSync(file, 'utf8'), other);
  }
});

const criteria = ['Keep the original.', 'Flag missing records.', 'Print the result.'];
const reply = labels => JSON.stringify({
  criteria: labels.map(criterion => ({ criterion, evidence: 'Specific quoted passage', verdict: 'MET' })),
  meets: true, failures: [],
});
test('a reordered unmatched label is reported at its actual position', () => {
  const original = reply(['C2', 'Keep', 'C3']);
  const marker = { criteria, rows: [1] };
  assert.deepEqual(tableOptions(original, marker), { unmatched: [2], expand: [] });
  const page = tableRepairNeedsBody({ ...marker, original, label: 'panel-1-leaf' });
  assert.match(page, /Check row 2\./);
  assert.ok(page.includes(original));
  assert.doesNotMatch(page, /Only expand|asked again|same thing/);
  assert.equal(tableRowsAcceptance(original, reply([criteria[0], 'Keep', 'C3']), criteria, [1]).ok, false);
  assert.equal(tableRowsAcceptance(original, original, criteria, [1]).ok, true);
});

test('offer only changed expansions that both readers support, even for an old pause', () => {
  const marker = { criteria, rows: [1, 2, 3] };
  const old = reply(['C1', criteria[1], 'C3']);
  assert.deepEqual(tableOptions(old, marker), { unmatched: [], expand: [1, 3] });
  assert.deepEqual(tableRowsAcceptance(old, reply(criteria), criteria, marker.rows), { ok: true, changed: [1, 3] });
  assert.match(tableRepairNeedsBody({ ...marker, original: old }), /Only expand/);
  for (const input of [
    reply(['C2', 'C3', 'C1']), reply(['C1', 'C1', 'Other']), reply(criteria),
    reply(['C1: Discard the original.', 'C2: Ignore records.', 'C4']),
    old.replace('"C1"', '"C1", "criterion":"C1"'), old.replace('"C1"', '"C1", "criter\\u0069on":"C1"'),
  ]) assert.deepEqual(tableOptions(input, marker).expand, []);
  const two = [criteria[0], criteria[0]];
  assert.deepEqual(tableOptions(reply(['C1', 'C2']), { criteria: two, rows: [1, 2] }).expand, []);
});

test('a continuation cannot release an older question to buy a replacement', t => {
  const dir = mkdtempSync(join(tmpdir(), 'earlier-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = fingerprint => makeStageCache({ dir, fingerprint, reviewStarted: true });
  for (const ext of ['prompt', 'usage', 'repair']) {
    const file = join(dir, 'panel-1-leaf.' + ext + '.json');
    const before = JSON.stringify({ inputsFingerprint: 'same', promptHash: 'first', provider: 'external' });
    writeFileSync(file, before);
    assert.throws(() => read('new'), /original build/);
    const saved = read('same');
    assert.equal(saved.legacyReview, true);
    if (ext === 'prompt') assert.throws(() => saved.get('panel-1-leaf', 'changed'), /saved question/);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.ok(!existsSync(join(dir, 'review-format.json')));
  }
});
