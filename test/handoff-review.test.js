// Compare factual sections, independent of the two writers' prose.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { earlyTasksFromReport } from '../src/chain.js';
import { withSavedReview } from '../src/handoff-review.js';
import { reportJsonShape } from '../src/report-shape.js';
import { objectionId } from '../src/objection-ids.js';
import { setHeldForTest } from '../src/held-roles.js';
import { SORTING } from './helpers/rating-demand.js';
import { scenario, idOf, CRITERION } from './helpers/layer-two-run.js';

afterEach(() => setHeldForTest(null));
const seat = ([lab, layer]) => ({ lab, layer, model: 'mock-review-fixture', provider: 'mock', maxTokens: 3000 });
const panel = [['la', 1], ['lb', 2], ['lc', 3], ['ld', 3]];
const finish = [{ choice: 'finish', stop: 'layer_bound:1:8', kind: 'layer_bound', why: 'revisions', layer: 1 }];
const blocker = { criterion: CRITERION, problem: 'No back-off is specified.', fix: 'Specify one.', quote: 'The worker', severity: 5, relation: 'new' };
const other = objectionId('la', blocker);
const issue = idOf(1);
const read = lab => JSON.stringify({
  meets: true, criteria: [{ criterion: CRITERION, verdict: 'MET', evidence: 'Section two sets the retry limit to five attempts.' }],
  failures: [], verdict_line: 'Met.', sorting: [issue, other].map(id => ({
    id, sort: 'may_leave', reason: lab + ': verify the schedule at deployment.'
  }))
});
function reportOf(result) {
  const config = { signoff: 'unanimous', seats: { critics: panel.map(seat) } };
  const report = reportJsonShape({ runId: 'r-l2', chain: 'fixture-l2', task: 'task.md', result, config });
  return JSON.parse(JSON.stringify(report));
}
const section = text => text.slice(text.indexOf('\n## ')).trim();
const rebuild = r => withSavedReview('# Second writer', r, { tasks: earlyTasksFromReport(r) });

test('sign-off retains the id, original judge, effective rating and problem', async () => {
  setHeldForTest(SORTING);
  const { result } = await scenario({ answerBack: true, ladder: false, l1Severity: 3, critics: panel, extra: { handoff: true } });
  assert.equal(result.passed, true);
  const data = reportOf(result);
  assert.match(result.handoff, /SO-1 .*severity 3/);
  assert.equal(section(rebuild(data)), section(result.handoff));
  data.severity.swept[0].severity = 2.5;
  assert.match(rebuild(data), /SO-1 .*severity 2\.5/);
  data.severity.swept[0].lab = 'different';
  assert.match(rebuild(data), /Review record incomplete/);
  assert.doesNotMatch(rebuild(data), /SO-1/);
});

for (const rate of [2, 5]) test('closing read and reasons survive at severity ' + rate, async () => {
  setHeldForTest(SORTING);
  const { result } = await scenario({
    answerBack: true, l1Severity: rate, extraFailures: [blocker], critics: panel,
    overrides: { 'final-read-lc': read('lc'), 'final-read-ld': read('ld'), handoff: '# Initial writer' },
    extra: { handoff: true, maxRounds: 1, dispute: { enabled: true } }, runExtra: { roundChoices: finish }
  });
  const data = reportOf(result);
  const text = rebuild(data);
  assert.equal(result.passed, false);
  assert.equal(text.includes('## Closed below 4'), rate < 4);
  assert.match(text, /## Open objections the top layer sorted may-leave/);
  assert.ok(text.includes('rated ' + rate.toFixed(1)));
  for (const lab of ['lc','ld']) assert.ok(text.includes(lab + ': verify the schedule'));
  for (const id of [issue, other]) assert.equal(text.split(id).length, 2);
  assert.equal(section(text), section(result.handoff));
  if (rate < 4) {
    data.final_read.seats[0].sorting = [];
    assert.match(rebuild(data), /Review record incomplete/);
    assert.doesNotMatch(rebuild(data), /## Closed below 4/);
  }
});

test('open final-read objection outranks a sweep, concerns stay separate and discarded late items stay out', () => {
  const f = { id: 'O-one', lab: 'reader', criterion: 'Keep the gate.', problem: 'Missing guard.', severity: 3 };
  const data = { passed: true, layers: [{ layer: 2 }],
    severity: { computed: true, swept: [f], retags: [{ id: 'L-two', to: 5, applied_to: 6 }] },
    lastCritique: { failures: [f] },
    late_findings: [{ id: 'L-two', rating: 1, lab: 'writer', problem: 'Check the backup.' },
      { id: 'L-stale', problem: 'Old draft.', dropped_after_check: true }],
    final_read: { ran: true, seats: [{ lab: 'reader', read: true, meets: false, concern: 'Watch capacity.',
      failures: [{ ...f, open: true }] }] } };
  const text = rebuild(data);
  assert.doesNotMatch(text, /L-stale|Old draft|SO-1/);
  assert.equal(text.split('O-one').length, 2);
  assert.match(text, /## Objections of the final read \(open\)/);
  assert.match(text, /## Concerns\n\nLayer 2[\s\S]+Watch capacity\./);
  assert.match(text, /L-two .*rating 6.*Check the backup\./);
});

test('a task and its may-leave reasons are kept together once', () => {
  const id = 'O-12345678';
  const data = { passed: false, stop: { kind: 'early_finish', items: [{ id, handled: 'declined', declined_reason: 'Not in scope.' }] },
    dispute: { ran: true, open_objections: [{ id, severity: 5, lab: 'first', problem: 'The disk may fill.' }] },
    final_read: { ran: true, seats: [{ lab: 'last', read: true, sorting: [{ id, sort: 'may_leave', reason: 'Regular cleanup.' }] }] } };
  const text = rebuild(data);
  assert.equal(text.split(id).length, 2);
  assert.match(text, /BT-1 .*severity 5.*declined it: Not in scope.*The disk may fill.*Regular cleanup/);
});

test('clean records remain clean, partial and legacy gaps are explicit', () => {
  const plain = { passed: true, lastCritique: { failures: [] } };
  assert.equal(rebuild(plain), '# Second writer');
  assert.match(withSavedReview('H', plain, { partial: true }), /Review record incomplete/);
  assert.match(rebuild({ passed: true, lastCritique: { failures: [{ id: 'other' }] } }), /ratings at sign-off/);
  assert.match(rebuild(null), /may still be open/);
});

const savedFixture = () => {
  const f = { id: 'O-example', lab: 'first', severity: 3, criterion: 'Keep data local.', problem: 'Missing storage location.' };
  const yes = { id: f.id, sort: 'may_leave', reason: 'Confirm with operations.' };
  const report = { passed: false, lastCritique: { failures: [f] },
    severity: { computed: true, swept: [f], open_at_end: [] },
    dispute: { ran: true, open_objections: [{ ...f, closed_by: 'final_read' }] },
    final_read: { ran: true, seats: [{ lab: 'last', read: true, sorting: [yes], concern: 'Check the backup.' }] } };
  return { f, yes, report, reader: report.final_read.seats[0] };
};

for (const [label, change] of [
  ['torn sorting entry', ({ reader }) => reader.sorting.push(null)],
  ['missing reader', ({ report }) => report.final_read.seats.push(null)],
  ['same reader twice', ({ report, reader }) => report.final_read.seats.push(reader)],
  ['conflicting votes', ({ reader, yes }) => reader.sorting.unshift({ ...yes, sort: 'must_do' })],
  ['unknown closure', ({ report }) => { report.dispute.open_objections[0].closed_by = 'unknown'; }],
  ['duplicate ID', ({ report, f }) => report.dispute.open_objections.push(f)],
  ['prior hold', ({ report, f }) => report.severity.open_at_end.push({ ...f, holding: true })],
  ['contradictory last rating', ({ report }) => { report.severity.swept[0].severity = 5; }],
]) test('saved review cannot prove a closure with ' + label, () => {
  const x = savedFixture();
  change(x);
  const text = rebuild(x.report);
  assert.match(text, /Review record incomplete/);
  assert.match(text, /Check the backup/);
  assert.doesNotMatch(text, /## Closed below 4/);
});

test('a malformed handler sort cannot relax an open final objection or hide another finding', () => {
  const { report, f, reader } = savedFixture();
  delete report.dispute;
  reader.meets = false;
  reader.failures = [{ ...f, open: true }];
  report.final_read.sorting = [{ id: f.id, by: 'handler', sort: 'may_leave', reasons: { bad: true } }];
  report.late_findings = [{ id: 'L-backup', lab: 'last', flags: 'check', problem: 'Check the restore.' }];
  const text = rebuild(report);
  assert.match(text, /Review record incomplete/);
  assert.match(text, /Objections of the final read/);
  assert.match(text, /L-backup .*Check the restore/);
  assert.doesNotMatch(text, /sorted may-leave/);
});

test('a partial record never announces a closure or a sweep at sign-off', () => {
  const { report } = savedFixture();
  const partial = () => withSavedReview('H', report, { partial: true });
  assert.doesNotMatch(partial(), /## Closed below 4/);
  report.passed = true;
  delete report.final_read;
  delete report.dispute;
  assert.match(partial(), /Review record incomplete/);
  assert.doesNotMatch(partial(), /SO-1/);
});

test('a complete recorded split retains the handling reason without closing the objection', () => {
  const { report, f, reader } = savedFixture();
  delete report.dispute;
  reader.meets = false;
  reader.failures = [{ ...f, open: true, severity: 5 }];
  report.final_read.seats.push({ lab: 'other', read: true, meets: true });
  report.final_read.sorting = [{ id: f.id, by: 'handler', sort: 'may_leave',
    reasons: [{ seat: 'handler', sort: 'may_leave', reason: 'Confirm on site.' }] }];
  const text = rebuild(report);
  assert.match(text, /sorted may-leave by the handling session; other signed off/);
  assert.match(text, /Confirm on site/);
  assert.doesNotMatch(text, /Review record incomplete|## Closed below 4/);
});
