import { reviewNotes } from './helpers/review-notes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { textSha256 } from '../src/text-labels.js';
import { signedOutcomes, requirementId } from '../src/required-checks.js';
import { reviewed, film, drawer } from './helpers/choices-fixture.js';
import { checkPaths } from '../src/reviewed-paths.js';
import { digest, readRoute } from '../src/route-store.js';
import { previewReview, bindReview, selectedWork, verifySelected, lockSelected } from '../src/selected-work.js';

const refusal = 'Export while suspended, then discard => Both copies contain exactly 48 images';
const success = 'Commit and export again => The movie has 49 images and 49 intervals';
const remove = list => list.filter(id => id !== 'suspend');
function lose(index) {
  index.examples = index.examples.filter(t => t.id !== 'suspend');
  for (const p of index.parts) p.tests = remove(p.tests);
  for (const p of index.paths) p.proof = remove(p.proof);
  return index;
}
const read = r => selectedWork(r.dir, r.ctx);
const decision = { change: { declined: ['timing'] } };
const count = (text, line) => text.split('\n').filter(s => s === line).length;

test('dropping one signed outcome from every list still blocks the handoff', () => {
  const r = reviewed(), original = digest(readRoute(r.dir));
  const incomplete = lose(structuredClone(r.index));
  assert.ok(r.draft.includes(refusal) && r.draft.includes(success));
  assert.equal(checkPaths(incomplete, r.draft, r.report.criteria), incomplete);
  assert.throws(() => previewReview(r.dir, r.ctx, incomplete), /Required checks/);
  assert.throws(() => bindReview(r.dir, r.ctx, incomplete), /Required checks/);
  assert.equal(digest(readRoute(r.dir)), original);
});

test('the inventory lists exact signed gaps, holds ambiguous arrows and cannot certify prose', () => {
  const x = reviewed();
  const notes = x.scope.required, body = x.draft;
  const attach = (more, change = {}) => {
    const text = body + '\n' + more;
    const next = { ...notes, signed: textSha256(text), ...change };
    return () => requirementId(next, next, text);
  };
  const lost = { ...notes, cases: notes.cases.filter(c => !['suspend', 'resume'].includes(c.id)) };
  const result = signedOutcomes(lost, body);
  assert.deepEqual(result.omitted.map(n => body.split('\n')[n - 1]), [refusal, success]);
  assert.equal(result.scope, 'explicit_only');
  assert.equal(result.matched.length, 6);
  assert.throws(() => requirementId(lost, lost, body), /missing signed line/);
  assert.throws(() => requirementId(notes, notes, body + ' '), /signed text/);
  assert.throws(() => requirementId({ ...notes, cases: notes.cases.slice(0,-1).concat({
    ...notes.cases.at(-1), line: refusal }) }, notes, body), /inventory row/);
  assert.throws(attach('Do not lose work.', { complete: true }), /inventory fields/);
  // A different author can still miss a promise in prose. No semantics are inferred.
  assert.doesNotThrow(attach('If the disk fills up, keep the old project.'));
  for (const row of [refusal, refusal + ' again', 'A => ', ' => B', 'A=>B', 'A => B => C', 'A ⇒ B',
    'A → B', 'A = > B', 'A => B\r', '~~~text\nA => B\n~~~']) assert.throws(attach(row), /ambiguous signed/);
  // Even an exact inventory match cannot make a broken row unambiguous.
  const rowWith = mark => {
    const line = 'A => B' + mark + 'C';
    return attach(line, { cases: [...notes.cases, { ...notes.cases[0], id: 'split-row', line }] });
  };
  for (const mark of ['\r', '\v', '\f', '\u0085', '\u2028', '\u2029', '\u2800', '\u200B', '\u007F', '\0'])
    assert.throws(rowWith(mark), /ambiguous signed/);
  for (const mark of [' ', '\t', '\u00AD', '\u200C', '\u200D', '\uFE0F']) assert.doesNotThrow(rowWith(mark));
  assert.throws(attach('Try with a full disk => Keep the old project'), /missing signed/);
});

test('only an exact separately explained code illustration can be set aside', () => {
  const x = reviewed(), line = 'const identity = (value) => value;';
  const body = x.draft + '\n~~~javascript\n' + line + '\n~~~';
  const example = { line, number: body.split('\n').length - 1, reason: 'Syntax sample for the editing team.' };
  const notes = { ...x.scope.required, signed: textSha256(body) };
  assert.throws(() => requirementId(notes, notes, body), /ambiguous/);
  const check = (entries, source = body) => {
    const proposed = { ...notes, signed: textSha256(source), version: 2, codeExamples: entries };
    return () => requirementId(proposed, proposed, source);
  };
  const ref = check([example])();
  assert.notEqual(check([{...example, reason:'Documented language sample.'}])(), ref);
  for (const entries of [[example, example], [{...example, number:1}], [{...example, line:refusal}],
    [{...example, reason:' '}], [{...example, number:body.split('\n').indexOf(refusal) + 1, line:refusal}]])
    assert.throws(check(entries), /code example/);
  assert.throws(check([{ ...example, line: refusal }], body.replace(line, refusal)), /code example/);
  assert.throws(check([example], body.replace('~~~javascript', '~~~text')), /code example/);
});

test('coverage by another C4, duplicate text, missing citation and moved work are all distinguishable', () => {
  const r = reviewed(), original = digest(readRoute(r.dir));
  const source = id => r.index.examples.find(t => t.id === id);
  for (const change of [
    i => i.paths.find(p => p.id === 'short').proof = remove(i.paths.find(p => p.id === 'short').proof),
    i => Object.assign(i.examples.find(t => t.id === 'suspend'), { ...source('export'), id: 'suspend' }),
    i => Object.assign(i.examples.find(t => t.id === 'suspend'), { ...source('stretch'), id: 'suspend' }),
    i => { i.parts[1].tests = ['insert']; i.parts[0].tests.push('suspend'); },
    i => i.paths.splice(1, 1),
  ]) {
    const index = structuredClone(r.index);
    change(index);
    checkPaths(index, r.draft, r.report.criteria);
    assert.throws(() => previewReview(r.dir, r.ctx, index), /Required checks/);
    assert.throws(() => bindReview(r.dir, r.ctx, index), /Required checks/);
    assert.equal(digest(readRoute(r.dir)), original);
  }
  const multiple = film();
  multiple.parts[1].tests.push('suspend');
  assert.throws(() => previewReview(r.dir, r.ctx, multiple), /Invalid reviewed work/);
  const notes = r.scope.required;
  for (const value of [undefined, { ...notes, signed: 'elsewhere' }, { ...notes, run: 'other' },
    { ...notes, criteria: 'wrong' }, { ...notes, cases: [...notes.cases, notes.cases[0]] }]) {
    r.scope.required = value;
    assert.throws(() => previewReview(r.dir, r.ctx, r.index), /Required checks/);
  }
});

test('subset and advice require their own checks without claiming full construction', () => {
  const index = film();
  index.paths.push({ ...index.paths[0], kind: 'subset', id: 'common', reason: 'Shared work only.' });
  const partial = reviewed(index);
  partial.pick('common');
  assert.equal(read(partial).status, 'partial');
  assert.deepEqual(read(partial).contract.obligations.map(t => t.id), ['capture', 'edit', 'preview', 'export']);
  const narrowed = structuredClone(index);
  narrowed.paths.at(-1).proof = ['capture'];
  assert.throws(() => previewReview(partial.dir, partial.ctx, narrowed), /Required checks/);
  const r = reviewed(drawer());
  assert.equal(read(r).gap, 'undecided');
  r.pick('outline', { permit: false });
  const view = read(r);
  assert.equal(view.construction, false);
  assert.equal(view.contract, null);
  assert.deepEqual(view.advice.checks.map(t => t.id), ['gap']);
  const wrong = drawer();
  wrong.paths[1].proof = ['holder'];
  assert.throws(() => previewReview(r.dir, r.ctx, wrong), /Required checks/);
});

// Approval is conditional per path. A check can be additional on one path
// without losing its independent duty on another.
test('a different placement needs explicit approval and an uncited check still reaches delivery', () => {
  const d = film();
  d.parts[1].tests = ['insert'];
  d.parts[2].tests.push('suspend');
  d.parts[3].tests.push('suspend');
  d.paths[1].proof = remove(d.paths[1].proof);
  const original = reviewed();
  assert.throws(() => previewReview(original.dir, original.ctx, d), /Required checks/);
  const reviewer = (report, body) => {
    const notes = reviewNotes(report, body);
    notes.cases.find(c => c.id === 'suspend').on = [
      { path: 'short', part: 'fixed', option: null, cited: false },
      { path: 'long', part: 'timer', option: 'timing', cited: true },
    ];
    return notes;
  };
  const r = reviewed(d, {}, undefined, reviewer);
  r.pick('short', decision);
  assert.equal(count(read(r).handoff, '- check: C4 | ' + refusal), 1);
  assert.ok(read(r).contract.obligations.some(row => row.id === 'suspend' && row.check === refusal));
  const altered = structuredClone(d);
  altered.parts[2].tests.pop();
  assert.throws(() => previewReview(r.dir, r.ctx, altered), /Required checks.*suspend/);
});

test('supplying a changed work list or an incomplete draft cannot verify or prepare a gate', () => {
  const r = reviewed();
  r.pick('short', decision);
  const view = read(r);
  for (const change of [{ draft: view.draft.replace(refusal, '') }, { work: ['movie'] }, { defaults: {} },
    { declined: ['recovery'] }, { criteria: ['Different work.'] }]) {
    const copy = { ...view, ...change };
    assert.throws(() => verifySelected(r.dir, r.ctx, copy), /Inconsistent selected material/);
    assert.throws(() => lockSelected(r.dir, r.ctx, copy), /Inconsistent selected material/);
  }
  assert.ok(!existsSync(join(r.dir, 'contract')));
});
