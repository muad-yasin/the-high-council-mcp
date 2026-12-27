// A required table is a decision on a specific list. Word overlap can help
// explain an objection, but it does not identify a requirement for approval.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  criterionConflict, criterionIndexOf, rowCriterionIndex, metEvidenceFor,
  signoffTableGap, missingCriteriaRows, outsideCriteriaRows,
} from '../src/criteria-ledger.js';
import { tableRowsAcceptance } from '../src/near-json.js';

const row = criterion => ({ criterion, verdict: 'MET', evidence: 'The import section keeps the original file.' });
const table = (...names) => ({ meets: true, criteria: names.map(row), failures: [] });
const other = 'Keep an offline index of all filenames';
const pairs = [
  ['Retain photos for ≤ 30 days', 'Retain photos for ≥ 30 days'],
  ['Allow at most 3 retries and 30 seconds', 'Allow at most 30 retries and 3 seconds'],
  ['Do not delete originals. Delete copies.', 'Delete originals. Do not delete copies.'],
  ['Never publish private drafts', 'Publish private drafts for the whole project team'],
  ['Capture photographs locally.', 'Never capture photographs locally on this device during a session.'],
  ['Capture photographs locally.', 'Never capture photographs locally.'],
  ['Store at most 5 photos', 'Store at least 5 photos'],
  ['Export at most 30 images per batch', 'Export at most 3 images per batch'],
  ['Cloud sync stays off by default', 'Cloud sync stays on by default'],
  ['Recommend whether to add cloud sync. Do not authorise building it.', 'Authorise building cloud sync and enable it by default.'],
  ['The cache is recommended for owner approval', 'We switch caching on for everybody as soon as the build finishes'],
  ['Look up get_item by ID', 'Look up getitem by ID'],
  ['Open /Users/Me/name', 'Open /users/Me/name'],
  ['Write "a  b"', 'Write "a b"'],
  ['Write /tmp/a  b', 'Write /tmp/a b'],
  ['Look for --no-cache', 'Look for --cache'],
  ['Allow 5 MB', 'Allow 5 Mb'],
  ['Write to user_log.', 'Write to userlog.'],
  ['Use a > b, then b > c.', 'Use a < b, then b < c.'],
  ['Keep originals before removing copies.', 'Keep copies before removing originals.'],
  ['Only the owner may share a file.', 'The owner may share a file.'],
  ['Wait 5 seconds.', 'Wait 5 seconds unless the owner is absent.'],
  ['Wait 5 seconds.', 'Wait 5 seconds or publish the local files.'],
  ['Set x = -5', 'Set x = +5'],
  ['Use the field "no retry".', 'Use the field "no_retry".'],
  ['Conserver les originaux à Paris.', 'Conserver les originaux à Lyon.'],
  ['利用者のみ保存できる。', '誰でも保存できる。'],
  ['Keep all drafts.', 'Do not keep all drafts.'],
  ['Store 3.5 MB.', 'Store 35 MB.'],
  ['The worker retries the request.', 'The worker retries the request without encryption.'],
];

for (const [official, changed] of pairs) {
  test(`no sign-off or restored verdict for ${changed} instead of ${official}`, () => {
    const list = [official, other];
    const ok = table(official, other);
    for (const prefix of ['', 'C1: ']) {
      const bad = table(prefix + changed, other);
      const first = bad.criteria[0];
      assert.deepEqual(signoffTableGap(bad, list)?.criterion_ids, ['C1']);
      assert.equal(criterionConflict(first.criterion, official, 1), true);
      assert.equal(criterionIndexOf(first.criterion, list), -1);
      assert.equal(rowCriterionIndex(bad, list).has(first), false);
      assert.deepEqual(metEvidenceFor(bad, list, 0), []);
      assert.deepEqual(missingCriteriaRows(bad, list)?.criterion_ids, ['C1']);
      assert.deepEqual(outsideCriteriaRows(bad, list), [first.criterion]);
      const text = JSON.stringify(bad);
      assert.equal(tableRowsAcceptance(text, JSON.stringify(ok), list, [1]).ok, false);
      assert.deepEqual(tableRowsAcceptance(text, text, list, [1]), { ok: true, changed: [] });
      assert.equal(signoffTableGap(table(prefix + official, other), list), null);
    }
  });
}

test('an exact already numbered title belongs to its own slot, independent of row order', () => {
  for (const prefix of ['C1 ', 'C1: ', 'Criterion 1. ', '1. ', '(1) ']) {
    const title = prefix + 'Keep 12 MB free.';
    const list = [title, 'C2 The plan names an owner'];
    const reply = table(list[1], title);
    assert.equal(signoffTableGap(reply, list), null, title);
    assert.deepEqual(reply.criteria.map(r => rowCriterionIndex(reply, list).get(r)), [1, 0]);
    assert.deepEqual(metEvidenceFor(reply, list, 0), [reply.criteria[1].evidence]);
    assert.equal(criterionConflict(title, title, 1), false);
    assert.equal(criterionIndexOf(title, [...list].reverse()), -1);
    assert.equal(criterionIndexOf(prefix + 'Keep 12 Mb free.', list), -1);
    assert.ok(signoffTableGap(table(title, 'C1', list[1]), list));
  }
});

test('both readings of a labelled title must point to the same entry', () => {
  const title = 'Keep exactly 12 MB free.';
  for (const [label, list] of [
    ['C1 ' + title, [title, 'C1 ' + title]],
    ['C1 ' + title, ['C1 ' + title, title]],
    ['1. ' + title, [title, '1. ' + title]],
    ['C1: C2 ' + title, ['C2 ' + title, other]],
    ['C1: ' + title, [title, title]],
  ]) {
    const reply = table(label, 'C2');
    assert.equal(criterionIndexOf(label, list), -1, label);
    assert.deepEqual(metEvidenceFor(reply, list, 0), []);
    assert.ok(signoffTableGap(reply, list));
    assert.equal(signoffTableGap(table('C2', 'C1'), list), null);
  }
});

test('IDs belong to this list and text accompanying one must match that exact entry', () => {
  const list = ['Leave copies.', 'Remove copies.'];
  const good = table('C2: Remove copies.', 'C1');
  const indices = rowCriterionIndex(good, list);
  assert.deepEqual(good.criteria.map(r => indices.get(r)), [1, 0]);
  assert.equal(signoffTableGap(good, list), null);
  assert.ok(signoffTableGap(good, [...list].reverse()));
  for (const mismatch of ['C1: Remove copies.', 'C1: C2', 'C2: Leave copies.', '3. Leave copies.', 'C01', 'C1!?', ['C1'], 1, null]) {
    const t = table(mismatch, 'C2');
    assert.ok(signoffTableGap(t, list), String(mismatch));
    assert.deepEqual(metEvidenceFor(t, list, 0), []);
  }
  assert.ok(signoffTableGap(table('C1', 'C2', 'C1: Remove copies.'), list));
  assert.ok(signoffTableGap(table(list[0], list[0]), [list[0],list[0]]));
  assert.equal(signoffTableGap(table('C1', 'C2'), [list[0],list[0]]), null);
});

test('balanced whole-row formatting, plain IDs, unambiguous numbering and an optional final stop', () => {
  const official = 'The plan names a data store.';
  for (const name of [official, ' C1 ', '“The plan names a data store”', '**The plan names a data store.**',
    '`The plan names a data store`', '  The plan names a data store. ', 'C1. ' + official,
    '(1) ' + official, '1. ' + official, 'Criterion 1: ' + official, 'C1: **' + official + '**']) {
    assert.equal(signoffTableGap(table(name), [official]), null, name);
  }
  for (const c of ['3.5 seconds', '5-7 files', '-5 seconds', 'Write **this** phrase.', 'See step 1.', 'Import café.jpg']) {
    assert.equal(signoffTableGap(table('C1: ' + c), [c]), null, c);
  }
  assert.ok(signoffTableGap(table('C1-5 seconds'), ['5 seconds']));
  assert.ok(signoffTableGap(table('1.5 seconds'), ['5 seconds']));
  assert.ok(signoffTableGap(table('Import cafe\u0301.jpg'), ['Import café.jpg']));
});

test('evidence, readability and identity remain separate checks', () => {
  const c = ['Capture photographs locally.'];
  const t = table('C1');
  t.criteria[0].evidence = '';
  assert.equal(signoffTableGap(t, c).kind, 'no_evidence');
  t.criteria[0].evidence = 'There is a chapter about a different subject.';
  assert.equal(signoffTableGap(t, c), null); // a presence check cannot verify a claim
  t.criteria[0].verdict = 'probably';
  assert.equal(signoffTableGap(t, c).kind, 'unreadable_verdict');
});

test('duplicates cannot vote twice or supply conflicting evidence ahead of sign-off', () => {
  const list = ['Cloud sync stays off by default', other];
  for (const labels of [['C1','C1','C2'], ['C1',list[0],'C2'], ['C1','C1: Cloud sync stays on by default','C2']]) {
    const t = table(...labels);
    t.criteria[0].evidence = 'Panel one.';
    t.criteria[1].evidence = 'Panel two.';
    assert.deepEqual(signoffTableGap(t, list)?.criterion_ids, ['C1']);
    assert.deepEqual(metEvidenceFor(t, list, 0), []);
    assert.deepEqual(metEvidenceFor(t, list, 1), [t.criteria[2].evidence]);
    assert.deepEqual([...rowCriterionIndex(t, list).keys()], [t.criteria[2]]);
  }
  for (const invalid of [null, 3, ['C1'], { criterion: ['C1'] }, {criterion: 'C7', verdict:'MET', evidence:'Draft.'}]) {
    const t = table('C2', 'C1');
    t.criteria.push(invalid);
    assert.ok(signoffTableGap(t, list));
  }
  for (const [k,v] of [['verdict',['MET']], ['evidence',true], ['evidence',{words:'Yes'}], ['evidence',['line']]]) {
    const t = table('C1','C2');
    t.criteria[0][k] = v;
    assert.ok(signoffTableGap(t, list));
    assert.deepEqual(metEvidenceFor(t, list, 0), []);
  }
});
