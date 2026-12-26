import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { film, drawer, reviewed, passages } from './helpers/choices-fixture.js';
import { digest, readRoute } from '../src/route-store.js';
import { choosePath, selectedWork, selectedHandoff, selectedInputs, verifySelected, lockSelected } from '../src/selected-work.js';
import { checkPaths } from '../src/reviewed-paths.js';
import { cancelRoute } from '../src/route-decision.js';
import { lintMilestones } from '../src/milestones.js';
import { lintContractDraft } from '../src/contract-lint.js';
import { checkLock } from '../src/criteria-lock.js';
import { answerGate } from '../src/gate.js';
import { checkContract, requestAmendment, prepareAmendment, ensureGate, commitAmendment,
  GATE_KIND_AMEND } from '../src/contract-record.js';
import { contractCommand } from '../src/contract-cli.js';

const work = r => selectedWork(r.dir, r.ctx);
const inputs = r => selectedInputs(r.dir, r.ctx, work(r).ref);
const verify = (r, copy) => verifySelected(r.dir, r.ctx, copy);
function active(r) {
  const view = work(r);
  assert.ok(verify(r, view));
  assert.deepEqual(view, work(r));
  const pair = inputs(r);
  assert.ok(pair.contract.ok);
  assert.ok(checkLock(view.handoff, { expected: r.report.criteria, expectedChecksSha256: view.checks }).ok);
  return [view.draft, view.handoff, JSON.stringify(view.contract), pair.handoff.user, pair.contract.user];
}
function inactive(r, status, gap) {
  const view = work(r);
  assert.equal(view.status, status);
  assert.equal(view.gap, gap);
  assert.equal(view.handoff, null);
  assert.equal(view.contract, null);
  assert.equal(view.construction, false);
  assert.deepEqual(view.work, []);
  assert.deepEqual(inputs(r), { status, gap, ref: view.ref });
  assert.throws(() => lockSelected(r.dir, r.ctx, view), /Unavailable selection/);
  assert.throws(() => verify(r, view), /No builder work/);
  return view;
}

test('the only export check cannot be moved under timing, even if the full list passes', () => {
  const d = film();
  d.parts[0].tests = d.parts[0].tests.filter(t => t !== 'export');
  d.parts[3].tests.push('export');
  const ids = ['C1','C2','C3','C4'];
  const sections = d.parts.map((p, i) => `### M${i} - ${p.id}\nExit:\n` + p.tests.map(id => {
    const t = d.examples.find(e => e.id === id);
    return `- check: ${t.criterion} | ${t.action} => ${t.expect}`;
  }).join('\n'));
  const check = rows => lintMilestones({ text: 'Status: ready_for_build\n## Milestones\n' + rows.join('\n'),
    criteriaIds: ids }).findings;
  assert.deepEqual(check(sections), []);
  assert.ok(check(sections.slice(0, 1)).some(f => f.kind === 'criterion_not_discharged'));
  assert.throws(() => checkPaths(d, passages(d), ids), /Missing path check/);
  const fixed = film();
  const prior = passages(fixed);
  fixed.examples[3].action = 'Look at the toolbar';
  assert.throws(() => checkPaths(fixed, prior, ids), /Missing reviewed example/);
});

test('selection B keeps recovery, insertion and export in every reader, including regeneration', () => {
  const r = reviewed();
  const before = inactive(r, 'needs_decision', 'undecided');
  assert.equal(before.recommendation, 'long');
  const decision = r.pick('short', { change: { declined: ['timing'] } });
  assert.equal(choosePath(r.dir, r.ctx, decision), digest(decision));
  assert.equal(readRoute(r.dir).review.history.length, 1);
  const view = work(r);
  assert.deepEqual(view.declined, ['timing']);
  assert.deepEqual(view.work, ['movie', 'restore', 'fixed']);
  for (const text of active(r)) {
    assert.match(text, /between 12 and 13/);
    assert.match(text, /49 images and 49 intervals/);
    assert.match(text, /48 intervals in order/);
    assert.doesNotMatch(text, /timing editor|duration field|51 intervals|three intervals/);
  }
  assert.equal(readFileSync(join(r.dir, 'deliverable.md'), 'utf8'), r.draft);
  assert.match(r.draft, /51 intervals/);
  assert.throws(() => selectedInputs(r.dir, r.ctx, before.ref), /Stale selection/);
  r.pick('plain', { change: { declined: ['recovery', 'timing'] } });
  for (const text of active(r)) {
    assert.match(text, /48 intervals/);
    assert.doesNotMatch(text, /49 images|timing editor|pose and insertion/);
  }
  assert.throws(() => verify(r, view), /Stale selection/);
  assert.equal(readRoute(r.dir).review.history.length, 2);
});

test('a disabled feature still costs work, a declined one does not', () => {
  const r = reviewed();
  r.pick('long');
  const full = work(r);
  assert.deepEqual(full.defaults, { recovery: true, timing: false });
  for (const s of active(r)) {
    assert.match(s, /migrate the duration field/);
    assert.match(s, /51 intervals/);
    assert.doesNotMatch(s, /49 images and 49 intervals/);
  }
  r.pick('short');
  const core = work(r);
  for (const text of ['## Verify First\nInstall the timing editor', '- [ ] Migrate the field',
    '## Open objections\nInstall it', 'timing = true', '## Builder tasks\nPurchase a licence']) {
    assert.throws(() => verify(r, { ...core, handoff: text + '\n' + core.handoff }), /Inconsistent handoff/);
  }
  assert.throws(() => verify(r, { ...core, contract: full.contract }), /Inconsistent obligations/);
  assert.throws(() => verify(r, { ...core, handoff: core.handoff.replace('49 images and 49', '49 images and 51') }));
});

test('a recommendation or a handler sign-off never authorizes construction', () => {
  const r = reviewed(film(), { ending: { kind: 'agreed', handler_check: 'good_to_build' } });
  inactive(r, 'needs_decision', 'undecided');
  assert.throws(() => r.pick('long', { confirmed: false }), /Unverified owner/);
  r.pick('short', { permit: false });
  inactive(r, 'needs_decision', 'construction_authority');
  assert.throws(() => r.pick('short', { change: { use: ['movie','timer'] } }), /Incompatible/);
  assert.throws(() => r.pick('long', { change: { declined: ['timing'] } }), /Incompatible/);
  assert.throws(() => r.pick('long', { change: { defaults: { timing: true } } }), /Incompatible/);
  assert.throws(() => r.pick('custom'), /Unreviewed/);
  assert.throws(() => r.pick('long', { change: { previous: null } }), /stale/);
  const d = film();
  d.paths[2].use.push('fixed');
  assert.throws(() => reviewed(d), /Incompatible/);
  d.paths[2].use = ['movie', 'timer'];
  assert.throws(() => reviewed(d), /missing dependency/);
});

test('only an explicitly independent subset can start while another decision is pending', () => {
  const d = film();
  d.parts[3].verify = ['Verify the duration migration with an old scene.'];
  d.paths.push({ ...d.paths[0], kind: 'subset', id: 'common', reason: 'Shared work only.' });
  const r = reviewed(d);
  r.pick('common');
  assert.equal(work(r).status, 'partial');
  for (const text of active(r)) assert.doesNotMatch(text, /duration migration/);
  r.pick('long');
  const hold = inactive(r, 'needs_evidence', 'verify_first');
  assert.deepEqual(hold.verify, d.parts[3].verify);
  r.pick('short');
  active(r);
  d.parts[0].verify = ['Verify local export on this device.'];
  const other = reviewed(d);
  other.pick('short');
  inactive(other, 'needs_evidence', 'verify_first');
});

test('C retains advice, its check and its limit while skipping every construction reader', () => {
  const r = reviewed(drawer());
  assert.equal(inactive(r, 'needs_decision', 'undecided').recommendation, 'outline');
  r.pick('holder');
  const history = work(r);
  assert.equal(history.status, 'ready_for_build');
  r.pick('outline', { permit: false });
  const view = inactive(r, null, 'no_build');
  assert.match(view.advice.steps, /printed outlines/);
  assert.match(view.advice.limits, /unnoticed/);
  assert.match(view.advice.reconsider, /identity/);
  assert.equal(view.advice.checks[0].id, 'gap');
  assert.throws(() => verify(r, history), /Stale selection/);
  assert.equal(readRoute(r.dir).review.history.length, 2);
  assert.equal(existsSync(join(r.dir, 'contract')), false);
  assert.equal(existsSync(join(r.dir, 'HANDOFF.md')), false);
  assert.deepEqual(work(r), view);
  const d = drawer();
  d.requiresBuild = true;
  assert.throws(() => checkPaths(d, passages(d), ['Spot a gap.']), /Inapplicable advice/);
  const missing = drawer();
  missing.paths[1].missing = ['Verify sample identity'];
  const changed = reviewed(missing);
  changed.pick('outline');
  inactive(changed, 'needs_evidence', 'advice');
});

test('a missing handoff stays missing, a stop or a surviving issue never gives advice or permission', () => {
  const d = film();
  d.delivery = 'failed';
  const unavailable = reviewed(d);
  unavailable.pick('plain');
  inactive(unavailable, 'blocked', 'handoff_failed');
  assert.equal(lintMilestones({ text: '' }).findings[0].kind, 'no_milestones');
  assert.equal(lintContractDraft({ obligations: [] }).ok, false);
  for (const design of [drawer(), film()]) {
    const stopped = reviewed(design, { ending_word: 'early_finish', passed: false });
    stopped.pick(design.recommended);
    assert.equal(inactive(stopped, 'blocked', 'review').advice, null);
    const held = reviewed(design, { dispute: { open_objections: [{ id: 'O-one', holding: true }] } });
    held.pick(design.recommended);
    assert.equal(inactive(held, 'blocked', 'objections').open[0].id, 'O-one');
    const r = reviewed(design);
    r.pick(design.recommended);
    cancelRoute(r.dir, r.ctx);
    inactive(r, 'blocked', 'cancelled');
  }
});

test('every reopen checks the same body, criteria, evidence, scope, decision and authority', () => {
  for (const change of [
    r => { r.scope.taskText += ' Require a licence.'; },
    r => { r.scope.body += ' Additional work.'; },
    r => { r.report.criteria_kinds[0].check = 'Always pass'; },
    r => { r.report.criteria[1] = 'Keep a gallery.'; },
    r => { r.report.ending_word = 'round_cap'; },
    r => r.decisions.clear(),
    r => writeFileSync(join(r.dir,'deliverable.md'), r.draft + '!'),
  ]) {
    const r = reviewed();
    r.pick('short');
    const copy = work(r);
    change(r);
    writeFileSync(join(r.dir, 'report.json'), JSON.stringify(r.report));
    assert.throws(() => work(r));
    assert.throws(() => verify(r, copy));
    assert.throws(() => selectedInputs(r.dir, r.ctx, copy.ref));
    assert.throws(() => lockSelected(r.dir, r.ctx, copy));
  }
});

function approve(r, proposal) {
  const result = answerGate(r.dir, proposal.gate, { channel: 'cli', shownSha256: proposal.sha256,
    decision: 'approved', actor: 'test', tty: true }, { now: r.ctx.now });
  assert.equal(result.ok, true, result.message);
}

test('the actual contract gate and amendment cannot be bypassed by regeneration', async () => {
  const r = reviewed();
  r.pick('short');
  const copy = work(r);
  const propose = () => lockSelected(r.dir, r.ctx, copy);
  const commit = () => lockSelected(r.dir, r.ctx, copy, { commit: true });
  assert.throws(() => lockSelected(r.dir, r.ctx, { ...copy, contract: { obligations: [] } }));
  const proposal = propose();
  assert.throws(commit, /approval required/);
  approve(r, proposal);
  const locked = commit();
  assert.equal(locked.version, 1);
  assert.equal(checkContract(r.dir).exit, 0);
  assert.deepEqual(work(r).contractVersion, locked);
  assert.ok(verify(r, copy));
  const text = readFileSync(join(r.dir, 'contract', 'CONTRACT.md'), 'utf8');
  assert.match(text, /49 images and 49 intervals/);
  assert.doesNotMatch(text, /duration field/);
  const opts = { now: r.ctx.now };
  const request = requestAmendment(r.dir, { version: 1, obligation_id: 'export',
    reason: 'Different scope', proposed_text: 'Add a timing editor.' }, opts);
  assert.ok(request.ok);
  const a = prepareAmendment(r.dir, request.seq);
  const pending = ensureGate(r.dir, { kind: GATE_KIND_AMEND, rel: a.rel, sha256: a.sha256 }, opts);
  approve(r, { gate: pending.gate, sha256: a.sha256 });
  assert.ok(commitAmendment(r.dir, { ...a, gate: pending.gate }, opts).ok);
  assert.equal(checkContract(r.dir).exit, 0);
  inactive(r, 'blocked', 'contract_changed');
  assert.throws(() => r.pick('long'), /stale decision/);
  let message = '';
  assert.equal(await contractCommand(['lock', r.dir], { stderr: { write: s => { message += s; } } }), 2);
  assert.match(message, /Unsupported run revision/);
});

test('a contract gate issued before a selection change cannot authorize the next choice', () => {
  const r = reviewed();
  r.pick('long');
  const copy = work(r);
  const proposal = lockSelected(r.dir, r.ctx, copy);
  approve(r, proposal);
  r.pick('short');
  assert.throws(() => lockSelected(r.dir, r.ctx, copy, { commit: true }), /Unavailable selection/);
  assert.throws(() => lockSelected(r.dir, r.ctx, work(r), { commit: true }), /approval required/);
  assert.equal(existsSync(join(r.dir, 'contract', 'v1.json')), false);
});

test('a remaining low-rated hold cannot be erased by agreement metadata', () => {
  const r = reviewed(film(), { severity: { sustains: [{ id: 'O-one', seat: 'e', severity: 3, holding: true }],
    open_at_end: [{ id: 'O-one', lab: 'e', holding: true }] } });
  r.pick('plain');
  assert.equal(work(r).gap, 'objections');
  assert.equal(work(r).open.length, 1);
  assert.equal(work(r).open[0].id, 'O-one');
});

test('the operational default reaches the approved obligations', () => {
  const r = reviewed();
  r.pick('long');
  assert.ok(work(r).contract.obligations.find(o => o.id === 'stretch').text.includes('timing = false'));
});

test('the original requirement to build is independent of the path annotations', () => {
  const r = reviewed(drawer());
  r.pick('outline');
  r.scope.requiresBuild = true;
  assert.throws(() => work(r), /scope/);
});

test('a conflicting panel result prevents clearance', () => {
  const r = reviewed(film(), { passed: false, ending: { kind: 'agreed', handler_check: 'none' } });
  r.pick('short');
  assert.equal(work(r).gap, 'review');
});

test('original, regenerated and historical handoffs have distinct duties', () => {
  const r = reviewed();
  const issue = (ref, regenerate = false) => selectedHandoff(r.dir, r.ctx, ref, { regenerate });
  r.pick('long');
  const first = issue(work(r).ref);
  assert.ok(first.text.includes('duration field'));
  assert.equal(first.regenerated, false);
  r.pick('short');
  const next = work(r);
  assert.throws(() => issue(first.ref, true), /Stale/);
  assert.throws(() => issue(next.ref, true), /No original/);
  const original = issue(next.ref);
  assert.equal(original.text, next.handoff);
  const copy = issue(next.ref, true);
  assert.equal(copy.regenerated, true);
  assert.equal(copy.sha256, original.sha256);
  assert.doesNotMatch(copy.text, /duration field/);
  assert.equal(readRoute(r.dir).review.history[0].original.text, first.text);
  const other = reviewed(drawer());
  other.pick('outline');
  assert.equal(selectedHandoff(other.dir, other.ctx, work(other).ref, { regenerate: true }).gap, 'no_build');
});
