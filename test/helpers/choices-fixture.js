// Fabricated plan, approval source and reviewed checks. No participant can
// supply a decision or a construction authorization in this harness.
import { reviewNotes } from './review-notes.js';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { digest } from '../../src/route-store.js';
import { buildTextLabels } from '../../src/text-labels.js';
import { thinContractOf } from '../../src/report-shape.js';
import { bindReview, choosePath } from '../../src/selected-work.js';
import { decideStep } from '../../src/route-decision.js';
import { reserveAttempt, settleAttempt, commitTurn } from '../../src/route-budget.js';
import { job, terms, fixture, packetOf } from './route-fixture.js';

export const example = (id, criterion, action, expect) => ({ id, criterion, action, expect });
export const part = (id, work, tests, changes = {}) => ({ id, entry: 'Start with the saved project.',
  work, reason: 'Protect the work already done.', needs: [], excludes: [], tests, verify: [], ...changes });
export function film() {
  const basics = ['capture', 'edit', 'preview', 'export'];
  return {
    presentation: 'B', recommended: 'long', requiresBuild: true, delivery: 'available',
    examples: [
      example('capture', 'C1', 'Take 48 photographs', 'The project holds 48 images'),
      example('edit', 'C2', 'Move image 12 between 15 and 16', 'Only its position changes'),
      example('preview', 'C3', 'Play from the start', 'The preview follows the edited order'),
      example('export', 'C4', 'Export a fresh 48-photo scene', 'The file plays 48 intervals in order'),
      example('insert', 'C2', 'Commit once between 12 and 13', 'The new image is 13 of 49'),
      example('suspend', 'C4', 'Export while suspended, then discard', 'Both copies contain exactly 48 images'),
      example('resume', 'C4', 'Commit and export again', 'The movie has 49 images and 49 intervals'),
      example('stretch', 'C4', 'Hold one new shot for three intervals', 'One edit updates all 51 intervals at playback and export'),
    ],
    parts: [
      part('movie', 'Capture, edit, preview and export one local movie.', basics),
      part('restore', 'Restore the pose and insertion point of the unfinished shot.', ['insert', 'suspend'],
        { needs: ['movie'], option: 'recovery' }),
      part('fixed', 'Use one interval per image after resuming.', ['resume'], { needs: ['restore'], excludes: ['timer'] }),
      part('timer', 'Install the timing editor and migrate the duration field.', ['stretch'],
        { needs: ['restore'], excludes: ['fixed'], option: 'timing' }),
    ],
    paths: [
      { id: 'plain', kind: 'build', reason: 'Keep a single local scene.', options: [],
        use: ['movie'], proof: basics, defaults: {} },
      { id: 'short', kind: 'build', reason: 'Return after a break.', options: ['recovery'],
        use: ['movie', 'restore', 'fixed'], proof: [...basics, 'insert', 'suspend', 'resume'],
        defaults: { recovery: true } },
      { id: 'long', kind: 'build', reason: 'Edit the rhythm of a shot.', options: ['recovery', 'timing'],
        use: ['movie', 'restore', 'timer'], proof: [...basics, 'insert', 'suspend', 'stretch'],
        defaults: { recovery: true, timing: false } },
    ],
  };
}

export function drawer() {
  return {
    presentation: 'C', recommended: 'outline', requiresBuild: false, delivery: 'available',
    parts: [part('box', 'Detect empty slots with individually fitted holders.', ['holder'])],
    examples: [
      example('gap', 'C1', 'Remove a specimen from the drawer', 'The exposed outline is visible'),
      example('holder', 'C1', 'Lift a sample', 'The empty holder is visible'),
    ],
    paths: [
      { id: 'holder', kind: 'build', reason: 'Separate objects with fitted holders.', use: ['box'],
        options: [], defaults: {}, proof: ['holder'] },
      { id: 'outline', kind: 'advice', reason: 'Use an available sheet.', use: [], options: [], proof: ['gap'],
        advice: 'Place the existing printed outlines beneath the samples.',
        limits: 'An exchange of similarly sized items can go unnoticed.',
        reconsider: 'Revisit the approach if identity matters.' },
    ],
  };
}

export const passages = index => [...new Set([
  ...index.parts.flatMap(p => [p.entry,p.work,p.reason,...p.verify]),
  ...index.examples.map(t => t.action + ' => ' + t.expect),
  ...index.paths.flatMap(p => [p.reason, p.advice, p.limits, p.reconsider]).filter(Boolean),
])].join('\n');

export function scriptedRun() {
  const d = job('conclusion', terms(0));
  const [r] = fixture([d]);
  const { dir, ctx } = r;
  const choice = d.choices[0];
  const data = { system: 'Read.', user: 'Test.', fingerprint: 'v1', seat: choice.cost.seat, index: 1, output: 1000 };
  const packet = packetOf(data);
  decideStep(dir, ctx, { id: d.id, choice }, 'internal', packet);
  const { attempt } = reserveAttempt(dir, ctx, d.id, data);
  settleAttempt(dir, ctx, d.id, attempt.id, { packet: packet.hash, units: 0, exposure: 'delivered', outcome: 'answered' });
  commitTurn(dir, ctx, d.id, attempt.id, { packet: packet.hash, text: 'Recorded' }, s => s === 'Recorded');
  return r;
}

export function approvedIndex(run, index, taskText, draft, report, reviewer = reviewNotes) {
  const { dir, ctx, route } = run;
  const scope = { taskText, body: draft, requiresBuild: index.requiresBuild, required: reviewer(report, draft) };
  const decisions = new Set(), permits = new Set();
  Object.assign(ctx, { currentScope: () => scope, reviewed: (_, head, value) =>
    digest(index) === digest(value) && head.signed === report.signed_text.sha256,
    confirmed: d => decisions.has(digest(d)), permitted: d => permits.has(digest(d)) });
  const review = bindReview(dir, ctx, index);
  let previous = null;
  ctx.activeSelection = () => previous;
  const pick = (id, { change = {}, permit = true, confirmed = true } = {}) => {
    const path = index.paths.find(p => p.id === id);
    const decision = { run: route.run, review, path: id, reason: 'Example decision', use: path?.use,
      defaults: path?.defaults ?? {}, declined: [], proof: 'example-' + decisions.size,
      contract: null, previous, ...change };
    const hash = digest(decision);
    if (confirmed) decisions.add(hash);
    if (permit) permits.add(hash);
    previous = choosePath(dir, ctx, decision);
    return decision;
  };
  return { ...run, scope, review, permits, decisions, pick, report, draft, index };
}

export function reviewed(index = film(), changes = {}, run = scriptedRun(), reviewer = reviewNotes) {
  const draft = passages(index);
  const taskText = index.requiresBuild ? 'Design a local editor.' : 'Spot an empty space in a drawer.';
  const criteria = index.requiresBuild ? ['Capture a frame.', 'Edit a shot.', 'Preview.', 'Export.'] : ['Spot a gap.'];
  const labels = buildTextLabels({ reviewedDraft: draft, signed: true, round: 1, body: draft, deliverable: draft });
  const kinds = criteria.map((c, i) => ({ kind: 'checkable', check: 'Observe ' + c, on: 'Example ' + (i + 1) }));
  const report = { runId: run.route.run, passed: true, ending_word: 'signed_off', criteria, criteria_kinds: kinds, ...labels,
    thin_contract: thinContractOf({ taskText, result: { criteria, criteriaKinds: kinds, signedText: labels.signed_text } }),
    ...changes };
  writeFileSync(join(run.dir, 'report.json'), JSON.stringify(report));
  writeFileSync(join(run.dir, 'deliverable.md'), draft);
  return approvedIndex(run, index, taskText, draft, report, reviewer);
}
