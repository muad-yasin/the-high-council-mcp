import './helpers/approved-session.js';
import { CANDIDATE_RUN } from '../src/run-revision.js';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { runChain, setPromptSpy, setCache, setBudget } from '../src/chain.js';
import { setHeldForTest } from '../src/held-roles.js';
import { reportJsonShape } from '../src/report-shape.js';
import { objectionId } from '../src/objection-ids.js';
import * as HESC from './held-prompts/held-escalation.js';
import * as HB084 from './held-prompts/held-084-b.js';
import { DEMAND } from './helpers/rating-demand.js';
import { CHECK, answer } from './helpers/build-check.js';
import { writeFileSync } from 'node:fs';
import { selectedWork, selectedInputs, verifySelected } from '../src/selected-work.js';
import { part, example, approvedIndex, scriptedRun, passages } from './helpers/choices-fixture.js';
const INJECT = { escalationRulingSystem: HESC.escalationRulingSystem, escalationRulingUser: HESC.escalationRulingUser, ledgerRulingsSection: HESC.ledgerRulingsSection };
const W6 = { relationRule: HB084.relationRule };
const CRITERION = 'The plan defines a retry limit.';
const X5 = { criterion: CRITERION, problem: 'No limit on retries.', quote: 'retries failed requests', fix: 'State a limit.', severity: 5 };
const row = verdict => ({ criterion: CRITERION, verdict, evidence: 'Section two.' });
const meets = (answers) => JSON.stringify({ meets: true, criteria: [row('MET')], failures: [], ...(answers ? { answers } : {}), verdict_line: 'ok' });
const objects = (...fs) => JSON.stringify({ meets: false, criteria: [row('FAILED')], failures: fs, verdict_line: 'no' });
const rules = list => JSON.stringify({ rulings: list });
const rel = (f, relation) => ({ ...f, relation });

const task = 'Write a worker plan with a retry limit.';
const seat = ([lab, layer]) => ({ provider: 'mock', model: 'mock-review-fixture', lab, maxTokens: 3000, layer });
const writer = { provider: 'external', model: 'claude-code-session', lab: 'handler' };
// Use the same handler cache boundary as UB-8 in stall-ratings.
const base = { name: 'fixture-q-g', criteria: [CRITERION], handoff: true, signoff: 'unanimous',
  answer_back: { enabled: true }, dispute: { enabled: true, stall_rounds: 2 }, maxRounds: 4,
  seats: { builder: writer, reviser: writer, handoff: writer, critics: [['raiser', 1], ['mid', 2], ['top', 3]].map(seat) } };
const id = objectionId('raiser', X5);
const index = {
  presentation: 'B', recommended: 'local', requiresBuild: true, delivery: 'available',
  examples: [example('retry', 'C1', 'Keep returning failures', 'Stop after the second retry')],
  parts: [part('worker', 'Limit each request to two retries.', ['retry'])],
  paths: [{ id: 'local', kind: 'build', reason: 'Finish without indefinite waiting.', options: [],
    use: ['worker'], proof: ['retry'], defaults: {}, standing: [{ id, test: 'retry' }] }],
};
const draft = 'The worker retries failed requests.\n' + passages(index);
const request = { 'panel-1-raiser': objects(rel(X5, 'new')), 'panel-2-raiser': objects(rel(X5, 'continues ' + id)),
  'rule-3-mid': rules([{ id, ruling: 'overrule', reason: 'Section two sets the limit.' }]),
  'build-check-1': answer('good_to_build', id + ': the limit is specified and can be verified at build time.'),
  handoff: 'Keep two retries. ' + id };
async function make(onLadder = false) {
  setHeldForTest({ ...INJECT, ...DEMAND, ...W6, ...CHECK });
  setPromptSpy(() => {});
  const config = onLadder ? { ...base, dispute: { enabled: true, stall_rounds: 4 },
    maxOverseerRounds: 3, layerRevisions: { 1: 3, 2: 2 } } : base;
  let body = draft;
  setCache({ invalidate() {}, get(label) {
    if (label.startsWith('revise-')) body = draft + '\nRevision ' + label.slice(7) + '.';
    const text = request[label] ?? (/^(panel|final-read)-/.test(label) ? meets() : body);
    return { text, provider: 'mock', model: 'm', usage: { input: 0, output: 0 }, usd: 0 };
  } });
  try {
    const runId = 'first';
    const ladder = onLadder ? { ladder: { block: 2, visits: 2, credit: 2, exchange: 0 }, ladderRounds: 2,
      ladderSteps: [{ pass: 3, floor: 3, at: '2026-10-30T00:00:00Z' }] } : {};
    const result = await runChain({ request: task, runId, log: () => {}, config, runRevision: CANDIDATE_RUN, ...ladder });
    const report = reportJsonShape({ runId, chain: config.name, task: 't.md', taskText: task, result, config });
    return { result, report: JSON.parse(JSON.stringify(report)), body };
  } finally { setHeldForTest(null); setPromptSpy(null); setCache(null); setBudget(null); }
}
function select({ result, report, body }, paths = index) {
  const local = scriptedRun();
  const { dir } = local;
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
  writeFileSync(join(dir, 'deliverable.md'), result.deliverable);
  if (result.handoff) writeFileSync(join(dir, 'HANDOFF.md'), result.handoff);
  const r = approvedIndex(local, paths, task, body, report);
  r.pick('local');
  const view = selectedWork(r.dir, r.ctx);
  return { r, view };
}

for (const ladder of [false, true]) {
  const mode = ladder ? 'ladder' : 'escalated';
  test(mode + ' agreement carries an open issue into exactly the linked active check', async () => {
    const data = await make(ladder);
    const { report } = data;
    assert.equal(report.passed, false);
    assert.equal(report.signed_text.signed_off, false);
    assert.equal(report.ending.kind, 'agreed');
    assert.equal(report.build_checks.at(-1).kind, mode);
    assert.deepEqual(report.build_checks.at(-1).required, [id]);
    assert.deepEqual(report.handoff_text.open_objections.map(o => o.id), [id]);
    const { r, view } = select(data);
    assert.equal(view.agreed, true);
    assert.equal(view.status, 'ready_for_build');
    assert.equal(verifySelected(r.dir, r.ctx, view), true);
    assert.equal(view.handoff.split(id).length, 2);
    assert.equal(view.open.length, 1);
    assert.equal(view.open[0].severity, 5);
    assert.equal(view.open[0].id, id);
    const work = view.contract.obligations.find(o => o.id === 'retry');
    assert.ok(work.text.includes(id));
    assert.match(work.check, /after the second retry/);
    const inputs = selectedInputs(r.dir, r.ctx, view.ref);
    for (const text of [view.handoff, inputs.handoff.user, inputs.contract.user]) {
      assert.ok(text.includes(id));
      assert.ok(text.includes('Limit each request to two retries.'));
      assert.ok(!text.includes(X5.problem));
    }
    const unmapped = structuredClone(index);
    delete unmapped.paths[0].standing;
    assert.equal(select(data, unmapped).view.gap, 'objections');
    const wrong = structuredClone(index);
    wrong.paths[0].standing[0].test = 'time';
    assert.throws(() => select(data, wrong), /Invalid standing/);
    for (const corrupt of [
      w => { w.build_checks.at(-1).pass--; },
      w => { w.ending.signed_sha = '000000000000'; },
      w => { w.ending.basis = []; },
      w => { w.ending.handler_check = 'not_yet'; },
      w => { w.signed_text.review.open[0].holding = true; },
    ]) {
      const altered = structuredClone(report);
      corrupt(altered);
      const { view: blocked } = select({ ...data, report: altered });
      assert.equal(blocked.status, 'blocked');
      assert.equal(blocked.handoff, null);
      assert.equal(blocked.contract, null);
    }
  });
}
