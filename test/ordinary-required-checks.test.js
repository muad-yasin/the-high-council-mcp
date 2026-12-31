// Held comparison only. The ordinary package has no independent holder for
// these source notes. No ordinary command is made to grant new authority.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { film, passages } from './helpers/choices-fixture.js';
import { reviewNotes } from './helpers/review-notes.js';
import { materials, pathOf, selectedParts } from '../src/reviewed-paths.js';
import { checkRendered, requirementId } from '../src/required-checks.js';
import { buildTextLabels, textSha256 } from '../src/text-labels.js';
import { thinContractOf } from '../src/report-shape.js';
import { lintMilestones } from '../src/milestones.js';
import { lockBlock, stripLockBlock, checkLock, criteriaHash, checksOf } from '../src/criteria-lock.js';
import { prepareLock, ensureGate, commitLock, loadCurrent, GATE_KIND_LOCK } from '../src/contract-record.js';
import { contractCheckOf } from '../src/run-contract-check.js';
import { answerGate } from '../src/gate.js';

for (const missing of [false, true]) {
  test('ordinary record integrity and separate source coverage, missing refusal = ' + missing, () => {
    const work = mkdtempSync(join(tmpdir(), 'ordinary-notes-'));
    const run = '2026-10-24T11-00-00-000Z', dir = join(work, 'runs', run);
    mkdirSync(dir, { recursive: true });
    const read = name => readFileSync(join(dir, name), 'utf8');
    const write = (name, value) => writeFileSync(join(dir, name), value);
    const taskText = 'Design a local editor.', body = passages(film());
    const criteria = ['Capture.', 'Edit.', 'Preview.', 'Export.'];
    const ids = ['C1', 'C2', 'C3', 'C4'];
    const labels = buildTextLabels({ reviewedDraft: body, signed: true, round: 1, body, deliverable: body, handoffMadeFrom: body });
    const thin = thinContractOf({ taskText, result: { criteria, signedText: labels.signed_text } });
    const report = { runId: run, criteria, thin_contract: thin, ...labels };
    const notes = reviewNotes(report, body);
    const head = { run, signed: textSha256(body), criteria: criteriaHash(criteria) };
    const prior = requirementId(notes, head, body);
    const sharedOmission = { ...notes, cases: notes.cases.filter(c => c.id !== 'suspend') };
    assert.throws(() => requirementId(sharedOmission, head, body), /missing signed line/);
    const chosen = { id: 'short', use: ['movie', 'restore', 'fixed'], defaults: { recovery: true } };

    const index = film(), selected = pathOf(index, 'short');
    const parts = selectedParts(index, selected);
    // Construct two ordinary proposals, each consistent with its own recorded
    // bytes. Neither the criterion nor the signed source is ever changed.
    if (missing) parts[1].tests = parts[1].tests.filter(t => t.id !== 'suspend');
    const proposal = materials(parts, selected.defaults, 'ready_for_build', { source: head.signed, selection: 'synthetic' });
    const handoff = proposal.text + '\n' + lockBlock(criteria, { runId: run, checks: checksOf(criteria) });
    report.handoff_text.file_sha256 = textSha256(handoff);
    writeFileSync(join(work, 'brief.txt'), taskText);
    write('run.json', JSON.stringify({ task: 'brief.txt' }));
    write('report.json', JSON.stringify(report));
    write('deliverable.md', body);
    write('HANDOFF.md', handoff);
    assert.ok(checkLock(handoff, { expected: criteria, expectedChecksSha256: thin.checks_sha256 }).ok);
    assert.deepEqual(lintMilestones({ text: handoff, criteriaIds: ids, plan: body, planText: body }).findings, []);
    const prep = prepareLock(dir, proposal.contract, { criteriaIds: ids });
    assert.ok(prep.ok);
    const gate = ensureGate(dir, { kind: GATE_KIND_LOCK, rel: prep.rel, sha256: prep.sha256 }).gate;
    assert.equal(commitLock(dir, { ...prep, gate }).code, 'gate_not_approved');
    // Simulate explicit approval to show what a clean ordinary record means.
    assert.ok(answerGate(dir, gate, { channel: 'cli', shownSha256: prep.sha256, decision: 'approved', actor: 'test', tty: true }).ok);
    assert.ok(commitLock(dir, { ...prep, gate }).ok);
    const check = () => contractCheckOf(dir, { work });
    assert.equal(check().exit, 0);
    const compare = () => {
      const current = JSON.parse(read('report.json'));
      assert.equal(requirementId(notes, { run: current.runId, signed: textSha256(read('deliverable.md')),
        criteria: criteriaHash(current.criteria) }, read('deliverable.md')), prior);
      checkRendered(notes, chosen, { draft: proposal.draft, text: stripLockBlock(read('HANDOFF.md')).trimEnd(),
        contract: loadCurrent(dir).record });
    };
    if (missing) {
      // The holder and all downstream materials agree on the same omission.
      // Rendering alone passes. Require the exact signed source first.
      const copy = { draft: proposal.draft, text: stripLockBlock(read('HANDOFF.md')).trimEnd(),
        contract: loadCurrent(dir).record };
      assert.doesNotThrow(() => checkRendered(sharedOmission, chosen, copy));
      assert.throws(() => requirementId(sharedOmission, head, read('deliverable.md')), /missing signed line/);
      assert.throws(compare, /Required checks/);
    }
    else assert.doesNotThrow(compare);
    write('HANDOFF.md', handoff.replace('49 images and 49 intervals', '49 images and 51 intervals'));
    assert.equal(check().exit, 1);
    assert.throws(compare, /Required checks/);
  });
}
