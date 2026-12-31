import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRun } from '../src/api.js';
import { pauseStage, stageRequest } from '../src/stage-receipt.js';
import { submitStageAnswer } from '../src/stage-submission.js';
import { makeStageCache } from '../src/stage-cache.js';
import { acquireRunLock } from '../src/run-lock.js';
import { readRunFile } from '../src/run-files.js';
import { runResumability } from '../src/run-status.js';
import { generateResumeBrief } from '../src/resume-brief.js';
import { decideStep } from '../src/route-decision.js';
import { reserveAttempt, settleAttempt } from '../src/route-budget.js';
import { packetOf } from './helpers/route-fixture.js';
import { planningScope, previewRoute, dryRunReport } from '../src/dry-run.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { job, terms, fixture } from './helpers/route-fixture.js';
import { budgetState, runFundedStage, setBudget, setCache, BudgetExceeded, runChain, ExternalPause } from '../src/chain.js';
import { grantStatus } from '../src/route-budget.js';
import { readRoute } from '../src/route-store.js';
import { runSpendOf } from '../src/spend.js';

const seat = { provider: 'mock', model: 'mock-priced', lab: 'editor', maxTokens: 100 };
const input = { label: 'build', system: 'Draft.', user: 'Design a small lamp.' };
function priced() {
  const cost = terms(0, { input: 100, output: 100 });
  cost.seat.model = seat.model;
  cost.tariff.tiers = [{ from: 0, input: 1e9, write: 1e9, output: 1e9 }];
  return job(input.label, cost);
}
function prepare(first = priced(), opts = {}) {
  const [{ dir, route, ctx }] = fixture([first], { parent: 200000, ...opts });
  const bind = { dir, context: ctx, request: { id: first.id, choice: first.choices[0] },
    fingerprint: 'v1', validate: text => text.includes('MOCK') };
  const ask = (change = {}, edits = {}, options = {}) =>
    runFundedStage({ ...seat, ...change }, { ...input, ...edits }, { ...bind, ...options });
  return { dir, ctx, route, bind, ask, view: () => grantStatus(dir) };
}
test('real mock invocation passes both gates once and replays its own receipt twice', async t => {
  const { dir, ask, view, ctx } = prepare();
  setCache({ get: () => { throw new Error('ordinary cache must not supply this turn'); } });
  t.after(() => { setCache(null); setBudget(null); });
  setBudget(0.001);
  await assert.rejects(ask(), BudgetExceeded);
  assert.equal(view().attempts.length, 0);
  setBudget(1);
  const a = await ask();
  assert.ok(a.usd > 0 && a.usd < 0.2 && !a.cached);
  const ledger = view();
  assert.equal(ledger.complete, true);
  assert.equal(ledger.attempts.length, 1);
  assert.equal(ledger.attempts[0].packet, a.promptSha256);
  assert.equal(ledger.attempts[0].held, ledger.quote.normal);
  assert.equal(ledger.spent, Math.round(a.usd * 1e6));
  assert.equal(ledger.held, 0);
  assert.equal(JSON.stringify(ledger).includes(a.text), false);
  assert.equal(readRoute(dir).steps[0].execution.answer.text, a.text);
  for (const reset of [false, true]) {
    if (reset) setBudget(1);
    const replay = await ask();
    assert.ok(replay.cached);
    assert.equal(replay.text, a.text);
    assert.equal(replay.promptHash, a.promptHash);
    assert.equal(budgetState().spent, a.usd);
    assert.equal(runSpendOf(dir).usd, a.usd);
  }
  await assert.rejects(ask({}, { user: 'Different.' }), /already pinned/);
  ctx.authority.revoked = true;
  await assert.rejects(ask(), /Changed authority/);
  assert.equal(view().attempts.length, 1);
});

test('one unit short, different actor, tools, tariff or output get no adapter attempt', async () => {
  const { ask, view } = prepare(priced(), { parent: 199999 });
  await assert.rejects(ask(), /Strict amount/);
  for (const change of [{ lab: 'peer' }, { extra: { tools: [] } }, { maxTokens: 90 }, { model: 'other' }]) {
    await assert.rejects(ask(change), /Unsupported dispatch/);
  }
  const different = priced();
  different.choices[0].cost.tariff.tiers[0].write--;
  await assert.rejects(prepare(different).ask(), /Changed price/);
  assert.equal(view().attempts.length, 0);
});

test('billed unusable text is kept privately and never silently re-asked', async t => {
  setBudget(1);
  t.after(() => setBudget(null));
  const { ask, dir, view } = prepare();
  await assert.rejects(ask({}, {}, { validate: () => false }), /Unusable answer/);
  const row = readRoute(dir).steps[0].execution;
  assert.ok(row.attempts[0].result.text);
  assert.equal(row.answer, null);
  assert.ok(view().spent > 0);
  assert.equal(view().complete, false);
  await assert.rejects(ask(), /Attempt limit/);
  assert.equal(view().attempts.length, 1);
});

const critics = [1,1,1,1,1,2,2,2,2,2,3,3].map((layer,i) =>
  ({ provider: 'mock', model: 'mock-critic-a', lab: 'l' + i, layer }));
const config = { name: 'simple', maxOverseerRounds: 2, layerRevisions: { 1: 2, 2: 2 },
  signoff: 'unanimous', criteria: ['It exists.'], decisions: { enabled: true }, answer_back: { enabled: true },
  dispute: { enabled: true, stall_rounds: 2 }, seats: { builder: seat, critics, proposers: critics.slice(0, 3) } };
const inputs = { task: 'A lamp', criteria: config.criteria, evidence: ['source-v1'] };
const plan = () => {
  const d = job('idea', terms(10000), [], { branch: 'private' });
  d.choices.push(job('peer', terms(20000, { attempts: 2 }), [], { actor: 'peer',
    branch: 'reply', recipients: ['peer'] }).choices[0]);
  return [d, ...['writer', 'review', 'final-read', 'delivery'].map(kind =>
    job(kind, terms(10000, { kind, protected: true }), ['idea']))];
};

test('a pinned preview and the ledger share each alternative, mandatory completion and return roster', () => {
  for (const index of [0, 1]) {
    const rows = plan();
    const [r] = fixture(rows, { parent: 55000, planning: planningScope(config, inputs) });
    const { ctx, route, dir } = r;
    const preview = previewRoute(config, inputs, route, ctx);
    assert.deepEqual(preview.reasons, ['Insufficient grant']);
    assert.equal(preview.dispatchAuthorized, false);
    assert.equal(preview.taskWithinAssumption, true);
    assert.equal(preview.ceiling.returns, 9);
    assert.equal(preview.ceiling.proposers, 3);
    assert.equal(preview.ceiling.attempts, 6);
    assert.equal(preview.quote.maximum, 80000);
    assert.equal(preview.quote.completion, 40000);
    assert.equal(preview.limits[0].pathShortfall, 5000);
    assert.deepEqual(preview.quote, grantStatus(dir).quote);
    assert.deepEqual(preview.limits, grantStatus(dir).limits);
    const choice = rows[0].choices[index];
    const payload = { ...input, fingerprint: 'v1', seat: choice.cost.seat, output: 1000, index: 1 };
    const request = { id: 'idea', choice };
    assert.ok(decideStep(dir, ctx, request, 'internal', packetOf(payload)).accepted);
    const result = reserveAttempt(dir, ctx, 'idea', payload);
    assert.equal(result.accepted, !index);
    const status = grantStatus(dir);
    assert.equal(status.quote.route, preview.ceiling.fingerprint);
    assert.deepEqual(status.quote.rows[0].branches, [preview.quote.rows[0].branches[index]]);
    if (index) assert.equal(result.reason, 'Completion reserve');
    else assert.equal(status.held, preview.quote.rows[0].branches[index].bound);
    assert.equal(status.limits[0].reserve, 40000);
    assert.equal(status.complete, false);
    const different = { ...config, seats: { ...config.seats, proposers: critics } };
    assert.equal(dryRunReport(different).callCeiling.terms.Pn, 36);
    assert.throws(() => previewRoute(different, inputs, route, ctx), /Changed scope/);
    assert.throws(() => previewRoute(config, { ...inputs, task: 'B lamp' }, route, ctx), /Changed scope/);
    ctx.authority.sources.length = 0;
    assert.ok(previewRoute(config, inputs, route, ctx).reasons.includes('Denied evidence or recipient'));
  }
});

test('missing review, unknown tariff or expired permission never pass the preflight', () => {
  const planning = planningScope(config, inputs);
  assert.throws(() => fixture(plan().filter(d => d.id !== 'review'), { planning }), /Missing protected review/);
  const [{ ctx, route }] = fixture(plan(), { planning });
  assert.deepEqual(previewRoute(config, inputs, route, ctx).reasons, []);
  ctx.now = () => 101000;
  assert.ok(previewRoute(config, inputs, route, ctx).reasons.includes('Time window'));
  route.decisions[0].choices[0].cost.tariff = null;
  const { quote, reasons } = previewRoute(config, inputs, route, ctx);
  assert.ok(reasons.includes('idea'));
  assert.equal(quote.normal, null);
});

test('funded replay cannot publish or review an unsettled draft, or pay for a cache miss', async () => {
  for (const mode of ['unconfirmed', 'unlisted', 'unreserved']) {
    const build = job('build', terms(60000, { input: 100000 }), [], { channels: ['mcp'] });
    const panel = mode === 'unreserved' ? ['panel-1-mock-a', 'panel-1-mock-b'] : ['review'];
    const [{ dir, ctx }] = fixture([build, ...panel.map(id => job(id, terms(5000), ['build'], { channels: ['mcp'] }))]);
    const choice = build.choices[0];
    const config = JSON.parse(readFileSync('chains/mock-external.json', 'utf8'));
    config.criteria = ['Retry at most twice.'];
    delete config.seats.criteria;
    delete config.seats.skeleton;
    delete config.seats.proposers;
    delete config.proposals;
    config.seats.critics[0].model = 'mock-priced';
    const fingerprint = 'same';
    Object.assign(ctx, { purpose: 'build', actor: 'editor', fingerprint });
    const stages = [];
    async function run() {
      const lease = acquireRunLock(dir);
      try {
        setCache(makeStageCache({ dir, fingerprint, resume: () => ({ ...ctx, lease }) }));
        return await runChain({ request: 'Plan retry limits.', config, runRevision: ctx.runRevision,
          onStage: s => stages.push([s.label, s.cached]), log() {} });
      } finally { lease(); setCache(null); setBudget(null); }
    }

    const pause = await run().catch(e => e);
    assert.ok(pause instanceof ExternalPause && pause.label === 'build');
    assert.ok(pauseStage(dir, ctx, { id: 'build', choice }, pause, fingerprint, 'mcp').accepted);
    const { attempt } = reserveAttempt(dir, ctx, 'build', { index: 1, seat: choice.cost.seat,
      output: choice.cost.output, system: pause.system, user: pause.user, fingerprint });
    const { ticket } = stageRequest(dir, ctx, 'build');
    const text = 'FIRST MOCK DELIVERABLE';
    assert.equal(submitStageAnswer(dir, 'build', text, { stageContext: { ...ctx, ticket } }).outcome, 'accepted');
    writeFileSync(join(dir, 'report.json'), '{"passed":true}');
    writeFileSync(join(dir, 'deliverable.md'), text);
    await assert.rejects(run(), /Unconfirmed delivery/);
    const opened = readRun(dir);
    assert.equal(opened.status, 'paused');
    assert.equal(opened.report, null);
    assert.equal(runResumability(dir).reason, 'pinned_route');
    assert.throws(() => generateResumeBrief({ runId: 'first', dir, resume: () => ctx,
      directions: () => 'wait', chainConfig: config }), /Reconcile prior work/);
    for (const file of ['build.md', 'deliverable.md', 'report.json']) assert.ok(readRunFile(dir, file).missing);
    assert.equal(grantStatus(dir).held, 60000);
    assert.deepEqual(stages, []);
    const exposure = mode === 'unconfirmed' ? 'unknown' : 'delivered';
    settleAttempt(dir, ctx, 'build', attempt.id, { outcome: 'awaiting', units: 30000, packet: attempt.packet, exposure });
    await assert.rejects(run(), mode === 'unconfirmed' ? /Unconfirmed delivery/
      : mode === 'unlisted' ? /Unapproved funded stage/ : /Unapproved provider dispatch/);
    assert.deepEqual(stages, mode === 'unconfirmed' ? [] : [['build', true]]);
    assert.equal(grantStatus(dir).attempts.length, 1);
    assert.equal(grantStatus(dir).spent, 30000);
  }
});
