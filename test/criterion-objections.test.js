import test from 'node:test';
import assert from 'node:assert/strict';
import { normaliseCritique, parseJson } from '../src/chain.js';
import { signoffTableGap, metEvidenceFor } from '../src/criteria-ledger.js';
import { assignIds } from '../src/objection-assign.js';
import { markFailures } from '../src/quote-check.js';
import * as ids from '../src/objection-ids.js';

const list = ['Keep photo export off by default.', 'Write get_item to /home/data.', 'Keep 12 MB free.'];
const failure = (criterion, problem = 'Confirm the size.') =>
  ({ criterion, problem, fix: 'Record the bound.', severity: 8, relation: 'new' });

test('indexed objections preserve units, identifiers, quotes, out-of-list concerns and multiple defects on one item', () => {
  const prior = ids.snapshotIds();
  try {
    ids.setIdCriteria(list, true);
    const failures = [failure('C3', 'Writing 12 MB fails.'), failure('C3', 'Writing 12 Mb fails.'),
      failure('task get_item'), failure('task getitem'), failure('C1', 'Keep capture.'), failure('C1', 'Keep editing.'),
      { ...failure('C1'), quote: 'Call get_item' }, { ...failure('C1'), quote: 'Call getitem' }];
    const mapped = assignIds({ lab: 'alpha', failures });
    assert.equal(mapped.unreadable, null);
    assert.equal(new Set(mapped.failures.map(f => f.id)).size, failures.length);
    for (const f of mapped.failures) assert.equal(f.id, ids.objectionId('alpha', f));
    assert.notEqual(ids.lateFindingKey('alpha', failures[0]).base, ids.lateFindingKey('alpha', failures[1]).base);
    assert.notEqual(ids.criterionKeyOf('C1: Keep photo export on by default.'), 'C1');
    assert.equal(ids.criterionKeyOf('C1: ' + list[0]), 'C1');
  } finally { ids.restoreIds(prior); }
});

test('a non-string label cannot borrow the identity or evidence of C1', () => {
  const criteria = [list[0]];
  const rows = [{ criterion: 'C1', verdict: 'FAILED', evidence: 'It says "The limit is missing from this draft."' }];
  for (const label of ['C1', list[0], ['C1'], [list[0]], { id: 'C1' }]) {
    const linked = typeof label === 'string';
    const v = normaliseCritique({ meets: false, criteria: rows, failures: [{ ...failure(label), severity: 3 }] },
      () => {}, { severity: true, requiredTable: true, criteria });
    assert.equal(v.meets, linked);
    const [item] = markFailures(v.failures, false, 'The limit is missing from this draft.', [], { criteria, rows });
    assert.equal(item.severity, 3);
    assert.equal(item.criterion, linked ? label : '(objection named no criterion)');
    assert.equal(item.spans?.length ?? 0, linked ? 1 : 0);
  }
});

test('a malformed table cannot erase a separate severity-bearing objection or manufacture a rating', () => {
  const row = { criterion: 'Keep photo export on by default.', verdict: 'FAILED', evidence: 'Page two.' };
  const options = { severity: true, requiredTable: true, criteria: list };
  const read = failures => normaliseCritique({ meets: false, failures, criteria: [row] }, () => {}, options);
  for (const label of ['C1', 'Additional work outside the list.']) {
    const v = read([failure(label)]);
    assert.ok(!v.unreadable && !v.meets);
    assert.deepEqual(v.failures, [failure(label)]);
  }
  assert.ok(read([]).unreadable);
  assert.ok(read([{ ...failure('C1'), severity: null }]).unreadable);
});

test('a repeated table field, including an escaped or contrary middle value, never approves or supplies evidence', () => {
  const expect = { review_id: 'beefbeefbeef', draft_id: 'feedfeedfeed' };
  const yes = JSON.stringify({ ...expect, meets: true, criteria: [
    { criterion: 'C1', verdict: 'MET', evidence: 'It says "The plan excludes export."' },
  ], failures: [] });
  const clean = parseJson(yes, { expect, verdict: true });
  assert.equal(signoffTableGap(clean, [list[0]]), null);
  for (const [key, extra] of [
    ['criterion', '"criterion":"Wrong.",'], ['criterion', '"criterion":"C1","crit\\u0065rion":"Wrong.",'],
    ['verdict', '"verdict":"FAILED",'], ['evidence', '"evidence":"none",'],
    ['review_id', '"review_id":"deadbeefdead",'], ['draft_id', '"draft_id":"beefdeadfeed",'],
    ['criteria', '"criteria":[{"criterion":"Wrong.","verdict":"MET","evidence":"No."}],'],
  ]) {
    const raw = yes.replace('"' + key + '":', extra + '"' + key + '":');
    for (const options of [{ verdict: true }, { verdict: true, expect }]) {
      const bad = parseJson(raw, options);
      assert.equal(bad, null, raw);
      assert.deepEqual(metEvidenceFor(bad, list, 0), []);
    }
  }
  const dissent = yes.replace('"meets":true', '"meets":false').replace('"criterion":', '"criterion":"Wrong.","criterion":')
    .replace('"failures":[]', '"failures":' + JSON.stringify([failure('C3')]));
  const v = normaliseCritique(parseJson(dissent, { expect, verdict: true }), () => {},
    { criteria: list, severity: true, requiredTable: true });
  assert.deepEqual(v.failures, [failure('C3')]);
  assert.ok(!v.meets && signoffTableGap(v, list));
  assert.deepEqual(metEvidenceFor(v, list, 0), []);
});

test('a FAILED row cannot borrow the rating of a different objection or erase it', () => {
  const failed = { criterion: 'C1', verdict: 'FAILED', evidence: 'The setting is missing.' };
  const met = { criterion: 'C2', verdict: 'MET', evidence: 'See the file.' };
  for (const requiredTable of [true, false]) {
    const read = (rows, failures) => normaliseCritique({ meets: true, criteria: rows, failures },
      () => {}, { criteria: list.slice(0, 2), severity: true, requiredTable });
    for (const rows of [[failed, met], [met, failed]]) {
      for (const label of ['C2', 'Additional work outside the list.', 'Keep photo export on by default.']) {
        for (const severity of [3, 5]) {
          const stated = [{ ...failure(label), severity }];
          const v = read(rows, stated);
          assert.ok(!v.unreadable);
          assert.equal(v.meets, false);
          assert.deepEqual(v.failures, stated);
          assert.deepEqual(v.criteria, rows);
          assert.equal(signoffTableGap(v, list.slice(0, 2)), null);
          assert.deepEqual(metEvidenceFor(v, list, 0), []);
        }
      }
      const a = { ...failure('C1'), severity: 3 };
      const b = { ...failure('Outside the list.'), severity: 2 };
      for (const fs of [[a, b], [b, a]]) assert.equal(read(rows, fs).meets, true);
      assert.equal(read(rows, []).severityGap.kind, 'table_row');
      assert.equal(read(rows, [a, { ...b, severity: null }]).severityGap.kind, 'untagged');
    }
  }
});
