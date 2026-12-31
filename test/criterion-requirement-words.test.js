// Item 194. Keep the historical word comparison separate from decisive
// sign-off. Identity requires a canonical quotation or an allowed bare ID.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as ledger from '../src/criteria-ledger.js';
const { signoffTableGap, missingCriteriaRows, outsideCriteriaRows, criterionIndexOf, rowCriterionIndex } = ledger;

const row = (criterion, verdict = 'MET') => ({ criterion, verdict, evidence: 'The draft covers it.' });
const signOff = rows => ({ meets: true, criteria: rows, failures: [] });
const gapOf = (criterion, rowText) => signoffTableGap(signOff([row(rowText)]), [criterion]);

const SOL = [
  ['"must write" for "must not write"', 'must not write secret tokens', 'Must write secret tokens'],
  ['"at least three" for "at most three"', 'The plan says the worker makes at most three failed attempts.', 'The plan says the worker makes at least three failed attempts.'],
  ['"thirty" for "three"', 'The worker stops after three failed attempts.', 'The worker stops after thirty failed attempts.'],
];

for (const [name, criterion, retyped] of SOL) {
  test(`Sol's case, ${name}: the table is NOT a full table (a row for the criterion is missing), and the row is an outside row`, () => {
    assert.equal(gapOf(criterion, retyped)?.kind, 'missing_rows');
    assert.deepEqual(missingCriteriaRows(signOff([row(retyped)]), [criterion])?.criterion_ids, ['C1']);
    assert.equal(rowCriterionIndex(signOff([row(retyped)]), [criterion]).size, 0, 'no row is assigned to the criterion');
    assert.deepEqual(outsideCriteriaRows(signOff([row(retyped)]), [criterion]), [retyped]);
    assert.equal(criterionIndexOf(retyped, [criterion]), -1);
  });
}

test('neither a dropped negation nor a trim losing a bound identifies a criterion for sign-off', () => {
  const long = 'The plan must not write secret tokens into the run log files';
  const dropped = 'The plan must write secret tokens into the run log files';
  assert.equal(criterionIndexOf(dropped, [long]), -1, 'wordsDropped: one word removed in order, but it is the negation');
  assert.equal(gapOf(long, dropped)?.kind, 'missing_rows');
  const trimmed = 'The worker must retry failed requests, but not more than three times in a row';
  assert.equal(criterionIndexOf('The worker must retry failed requests', [trimmed]), -1);
  assert.equal(ledger.historicalObjectionIndex('The worker must retry failed requests', [trimmed]), 0);
});

test('position never authorizes a different requirement, even a likely filler change', () => {
  const C = ['The plan names an owner for every step.', 'The worker must not write secret tokens to any log.', 'The retry limit is at most three attempts.'];
  const swapped = ['Restated names an owner for every step.', 'Restated must write secret tokens to any log.', 'Restated retry limit is at most three attempts.'];
  assert.equal(signoffTableGap(signOff(swapped.map(t => row(t))), C)?.kind, 'missing_rows', 'row 2 lost its "not"');
  const filler = ['Restated names an owner for every step.', 'Restated must not write secret tokens to any log.', 'Restated retry limit is at most three attempts.'];
  assert.deepEqual(signoffTableGap(signOff(filler.map(t => row(t))), C)?.criterion_ids, ['C1','C2','C3']);
  const bound = ['Restated names an owner for every step.', 'Restated must not write secret tokens to any log.', 'Restated retry limit is at least three attempts.'];
  assert.equal(signoffTableGap(signOff(bound.map(t => row(t))), C)?.kind, 'missing_rows', 'row 3 says at least for at most');
});

test('former loose matches are unresolved for sign-off, IDs and formatted exact text still count', () => {
  const C1 = 'The plan shows a declared model as declared rather than as verified in the final summary table';
  assert.ok(gapOf(C1, 'The plan shows a declared model as declared rather than verified in the final summary table'));
  const C2 = 'The worker retries failed requests up to three times before it stops';
  assert.ok(gapOf(C2, 'The worker retries failed requests up to 3 times before it stops'));
  assert.ok(gapOf(C2, 'The worker retries failed requests up to three times, then it stops'));
  assert.ok(signoffTableGap(signOff([row('1. The worker retries failed requests up to 3 times before it stops')]), [C2]));
  assert.equal(gapOf(C2, 'C1'), null, 'the id itself');
});

test('sameRequirementWords: negations are one class, bounds count as themselves, numbers by value and only a substituted number counts, and only for a row near its criterion', () => {
  assert.equal(ledger.sameRequirementWords('The worker cannot retry', 'The worker must not retry'), true);
  assert.equal(ledger.sameRequirementWords('no more than three', 'no fewer than three'), false);
  assert.equal(ledger.sameRequirementWords('three attempts', '3 attempts'), true);
  assert.equal(ledger.sameRequirementWords('three attempts', '30 attempts'), false);
  assert.equal(ledger.sameRequirementWords('the retry limit', 'the retry limit of five'), true, 'a number only added (or only dropped) is left to the other rules');
  assert.equal(ledger.sameRequirementWords('Restated plan states what it chose and why it lost without any reviewer saying so and when', 'The plan does not state what it chose and why it lost without any reviewer saying so'), true, 'a heavily reworded row has no word-for-word pair: the position reading stands, as before');
});

const conflicts = [
  ['Never send private drafts to the public board', 'Send private drafts to the public board'],
  ['Send files only to the project owner', 'Never send files only to the project owner'],
  ['The service permits a maximum of 20', 'The service permits a maximum of 2'],
  ['Allow at most 5.2', 'Allow at most 5'],
  ['The worker must wait 5 seconds', 'The worker must wait -5 seconds'],
  ['3.5 seconds are allowed for retry', '4.5 seconds are allowed for retry'],
  ['The service must preserve the order', 'C2. The service must preserve the order'],
  ['The service must preserve the order', 'Criterion 2: The service must preserve the order'],
  ['The service must preserve the order', 'C2 The service must preserve the order'],
  ['Never send private drafts to the public board', 'C1: Send private drafts to the public board'],
];

for (const [criterion, other] of conflicts) {
  test('a different requirement or explicit id cannot claim the verdict or evidence for C1 (' + other + ')', () => {
    const reply = signOff([row(other)]);
    const list = [criterion];
    assert.equal(criterionIndexOf(other, list), -1);
    assert.deepEqual(signoffTableGap(reply, list)?.criterion_ids, ['C1']);
    assert.equal(rowCriterionIndex(reply, list).size, 0);
    assert.deepEqual(ledger.metEvidenceFor(reply, list, 0), []);
    assert.deepEqual(outsideCriteriaRows(reply, list), [other]);
  });
}

test('two rows cannot turn a repeated explicit id into approval for two different checks', () => {
  const criteria = ['The worker waits five seconds for each request', 'The sender logs each outage.'];
  const reply = signOff([row('C2. ' + criteria[0]), row('C2')]);
  assert.deepEqual(signoffTableGap(reply, criteria)?.criterion_ids, ['C1','C2']);
  assert.deepEqual(ledger.metEvidenceFor(reply, criteria, 0), []);
  assert.deepEqual(ledger.metEvidenceFor(reply, criteria, 1), []);
});

test('matching IDs and list markers preserve a leading decimal, substitutions and extensions need review', () => {
  const label = '3.5 seconds are allowed for retry';
  for (const prefix of ['', '1. ', '(1) ', 'C1. ', 'Criterion 1: ']) {
    assert.equal(criterionIndexOf(prefix + label, [label]), 0, prefix);
    assert.equal(gapOf(label, prefix + label), null, prefix);
  }
  assert.equal(gapOf(label, 'C1'), null);
  const title = 'Keep exactly three copies of the archive';
  assert.ok(gapOf(title, 'C1. Keep exactly 3 copies of the archive'));
  assert.ok(gapOf(title, title + ' (see section 4)'));
});
