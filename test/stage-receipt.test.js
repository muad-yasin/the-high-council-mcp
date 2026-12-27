import { countedRecordsOf } from '../src/counted-spend.js';
import { unreplayedOf } from '../src/unreplayed.js';
import { providerReportedOf } from '../src/provider-reported.js';
import { budgetOf } from '../src/run-budget.js';
import { capSpentOf, runSpendOf } from '../src/spend.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, renameSync, readFileSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { askedForOfNeeds } from '../src/answered-by.js';
import { promptHashOf } from '../src/cache-integrity.js';
import { runChain, setCache, setBudget, ExternalPause } from '../src/chain.js';
import { pickBuildDraft, pickDraft, readCriteria } from '../src/handoff-from-run.js';
import { verifyIntegrityFooter } from '../src/integrity.js';
import { setAsideOriginal } from '../src/near-json.js';
import { checkClaimStaleness, writeClaim } from '../src/peer-claim.js';
import { repairReply } from '../src/repair-reply.js';
import { generateResumeBrief } from '../src/resume-brief.js';
import { pinRoute, cancelRoute, recoverStep, decideStep, remainingWork } from '../src/route-decision.js';
import { readRoute } from '../src/route-store.js';
import { readRunFile, readRunJson, listRunFiles } from '../src/run-files.js';
import { acquireRunLock } from '../src/run-lock.js';
import './helpers/approved-session.js';
import { CANDIDATE_RUN } from '../src/run-revision.js';
import { waitingStages } from '../src/run-status.js';
import { makeStageCache, writeSideStage } from '../src/stage-cache.js';
import { buildStageContract, renderStagePromptBundle } from '../src/stage-contract.js';
import { verifiedSystemOfNeeds, renderPausedStage } from '../src/stage-instructions.js';
import { pauseStage, receiveStage, stageRequest } from '../src/stage-receipt.js';
import { submitStageAnswer } from '../src/stage-submission.js';

const fresh = () => mkdtempSync(join(tmpdir(), 'two-answers-'));
function rename(dir, name, text) {
  writeFileSync(join(dir, name + '.partial'), text);
  renameSync(join(dir, name + '.partial'), join(dir, name));
}

const method = { id: 'existing', version: 'v1' };
function request(stage, after = [], channels = ['mcp', 'file']) {
  return { id: stage, after, choices: [{ stage, branch: 'ordinary', purpose: stage, actor: 'editor',
    recipients: ['editor'], inputs: [{ id: 'brief', version: 'v1' }], channels, stop: 'answer', bound: 0 }] };
}
function start(dir, decisions = [request('build')]) {
  const run = basename(dir);
  const scope = 'scope-1', grant = 'grant-1';
  const route = { run, scope, grant, method, seed: 'abc', roster: ['editor'], decisions };
  const authority = { run, scope, grant, channels: ['file', 'mcp'], recipients: ['editor'],
    sources: [{ id: 'brief', version: 'v1', to: ['editor'], purposes: decisions.map(d => d.id) }] };
  const context = { runRevision: CANDIDATE_RUN, supported: method, authority, actor: 'editor', fingerprint: 'same' };
  pinRoute(dir, context, route);
  const resume = purpose => ({ ...context, purpose });
  function pause(label = 'build', channel = 'mcp', data = { label, system: 'review', user: 'task' }) {
    const current = resume(label);
    const choice = decisions.find(d => d.id === label).choices[0];
    const decision = pauseStage(dir, current, { id: label, choice }, data, 'same', channel);
    assert.ok(decision.accepted, decision.reason);
    return { ...current, ticket: stageRequest(dir, current, label).ticket };
  }
  return { context, resume, pause, route };
}

const first = '# Plan\n\nPreserve the two retry limits.';
const second = '# Changed\n\nDiscard both limits.';
const get = (dir, resume) => makeStageCache({ dir, resume, fingerprint: 'same' });
const state = dir => readRoute(dir).steps[0].execution;
const directions = ({ answerWith }) => answerWith.tool ?? `${answerWith.file}.partial → ${answerWith.file} --resume`;
const brief = (dir, resume) => generateResumeBrief({ runId: basename(dir), dir, resume, directions, chainConfig: {} });

test('a session pin cannot turn an ordinary stage into a subscription handoff', () => {
  const dir = fresh();
  const { pause } = start(dir);
  const stageContext = pause();
  const extra = { ...stageContext, sessionPin:'a'.repeat(64) };
  assert.throws(() => submitStageAnswer(dir,'build',first,{ stageContext:extra }), /Wrong session assignment/);
  assert.equal(state(dir).answer,null);
  assert.equal(submitStageAnswer(dir,'build',first,{ stageContext, declaredAnswer:{ model:'writer-1' } }).outcome,'accepted');
  assert.equal(state(dir).answer.usage.answered_by.model,'writer-1');
});

for (const order of ['MCP before use', 'MCP after use', 'file first']) test(`accepted response and attribution survive rename, ${order}`, () => {
  const dir = fresh();
  const { pause, resume } = start(dir);
  const fromFile = order === 'file first';
  const stageContext = { ...pause('build', fromFile ? 'file' : 'mcp'), switchFromFile: fromFile };
  writeClaim(dir, 'build', 'editor', { now: () => new Date(1) });
  if (fromFile) rename(dir, 'build.md', second);
  assert.deepEqual(waitingStages(dir), ['build']);
  assert.ok(checkClaimStaleness(dir, 'build'));
  assert.equal(pickBuildDraft(dir), null);
  const result = submitStageAnswer(dir, 'build', first, { stageContext, declaredAnswer: { model: 'writer-1' } });
  assert.equal(result.outcome, fromFile ? 'quarantined' : 'accepted');
  if (order === 'MCP after use') assert.equal(get(dir, resume).get('build').text, first);
  if (!fromFile) rename(dir, 'build.md', second);
  rename(dir, 'build.usage.json', '{"answered_by":{"model":"late"}}');
  const expected = fromFile ? second : first;
  for (let restart = 0; restart < 2; restart++) {
    const cache = get(dir, resume);
    const hit = cache.get('build');
    assert.equal(hit.text, expected);
    assert.equal(hit.answered_by?.model, fromFile ? undefined : 'writer-1');
    assert.equal(hit.usage.output, expected.split(/\s+/).length);
    assert.deepEqual(waitingStages(dir), []);
    assert.equal(checkClaimStaleness(dir, 'build'), null);
    assert.equal(pickBuildDraft(dir).text, expected);
    assert.equal(pickDraft(dir).text, expected);
    assert.equal(readRunFile(dir, 'build.md').text, expected);
    assert.deepEqual(readRunJson(dir, 'build.usage.json').usage, hit.usage);
    assert.match(brief(dir, resume), /build: complete/);
    assert.ok(listRunFiles(dir).includes('build.md'));
    assert.equal(listRunFiles(dir).includes('.thc-route'), false);
    assert.throws(() => cache.invalidate('build'), /Cannot replace/);
    assert.throws(() => cache.get('build', 'other'), /Stale receipt/);
    if (!restart) unlinkSync(join(dir, 'build.md'));
  }
  assert.equal(state(dir).quarantine.length, 1);
  assert.equal(state(dir).quarantine[0].text, fromFile ? first : second);
});

test('first valid answer, no re-attribution and no overwrite through a legacy entry', () => {
  const dir = fresh();
  const { pause, resume } = start(dir, [request('criteria')]);
  const stageContext = pause('criteria');
  const submit = (text, claimedBy) => submitStageAnswer(dir, 'criteria', text, { stageContext, claimedBy });
  assert.equal(submit('garbled', 'one').outcome, 'invalid');
  assert.equal(get(dir, resume).get('criteria'), null);
  const valid = '{"criteria":["keep each limit"]}';
  assert.equal(submit(valid, 'one').outcome, 'accepted');
  const before = readRoute(dir);
  assert.equal(submit(valid, 'two').outcome, 'duplicate');
  assert.deepEqual(readRoute(dir), before);
  assert.equal(submit('{"criteria":[]}', 'two').outcome, 'quarantined');
  assert.throws(() => submitStageAnswer(dir, 'criteria', valid), /pinned/);
  assert.throws(() => makeStageCache({ dir, fingerprint: 'same' }), /compatible/);
  assert.throws(() => repairReply(dir, 'criteria', { stageContext, decline: true }), /Stale repair/);
  assert.deepEqual(readCriteria(dir), ['keep each limit']);
  assert.equal(state(dir).answer.claimedBy, 'one');
  assert.equal(state(dir).quarantine[0].text, 'garbled');
});

test('two plausible files without a known first answer stop even if one disappears', () => {
  const dir = fresh();
  const { pause, resume } = start(dir);
  pause('build', 'file');
  rename(dir, 'build.late.md', second);
  rename(dir, 'build.md', first);
  assert.throws(() => get(dir, resume).get('build'), /Conflicting/);
  unlinkSync(join(dir, 'build.late.md'));
  assert.throws(() => get(dir, resume).get('build'), /Unavailable/);
  assert.equal(state(dir).answer, null);
  assert.equal(state(dir).quarantine.length, 2);
  assert.equal(pickDraft(dir), null);
  assert.ok(readRunFile(dir, 'build.md').missing);
  assert.deepEqual(remainingWork(readRoute(dir)).ready, []);
});

test('the chosen channel alone appears in the prompt, bundle and resume instructions', () => {
  const dir = fresh(), stage = 'build';
  const { pause, resume } = start(dir);
  const system = 'Review 🧱\n' + '共同'.repeat(43), user = 'Retain the two limits.';
  const original = pause(stage, 'file', { label: stage, system, user, askedFor: 'editor-1' });
  let current = original;
  for (const channel of ['file', 'mcp', 'file']) {
    const view = renderPausedStage(dir, current, stage, directions);
    assert.equal(view.channel, channel);
    const pages = Array.from({ length: Math.ceil(view.total_chars / 37) },
      (_, i) => renderPausedStage(dir, current, stage, directions, { maxChars: 37, part: i + 1 }).prompt);
    assert.equal(pages.join(''), view.prompt);
    assert.ok(verifyIntegrityFooter(view.prompt).ok);
    assert.equal(askedForOfNeeds(view.prompt), 'editor-1');
    assert.equal(verifiedSystemOfNeeds(view.prompt, readRunFile(dir, 'build.prompt.json').text).system, system);
    const bundle = renderStagePromptBundle({ contract: buildStageContract({}, stage), taskText: user,
      run: basename(dir), label: stage, references: [], runRevision: CANDIDATE_RUN, returnRoute: view.how });
    for (const output of [view.prompt, bundle, brief(dir, resume)]) {
      assert.ok(output.includes(view.how));
      assert.doesNotMatch(output, channel === 'mcp' ? /--resume|\.partial/ : /submit_stage|prepare_stage_prompt/);
    }
    if (channel === 'file' && current !== original) break;
    assert.equal(receiveStage(dir, current, stage, { switchTo: channel === 'file' ? 'mcp' : 'file' }), 'switched');
    current = { ...current, ticket: stageRequest(dir, current, stage).ticket };
  }
  assert.throws(() => receiveStage(dir, original, stage, { switchTo: 'mcp' }), /Stale/);
  rename(dir, 'build.md', second);
  assert.equal(get(dir, resume).get(stage), null);
  rename(dir, stageRequest(dir, current, stage).answerWith.file, first);
  assert.equal(get(dir, resume).get(stage).text, first);
});

test('same text grants no authority, changed default cannot reselect, cancellation is final', () => {
  const dir = fresh();
  const { pause, route } = start(dir, [request('build', [], ['mcp']), request('handoff', ['build'])]);
  const c = pause();
  const { packet } = readRoute(dir).steps[0].decision;
  const ordinary = route.decisions[0].choices[0];
  const forbidden = { ...ordinary, inputs: [{ id: 'hidden', version: 'v1' }] };
  for (const [id, choice] of [['build', forbidden], ['handoff', route.decisions[1].choices[0]]]) {
    const decision = decideStep(dir, c, { id, choice }, 'mcp', packet);
    assert.equal(decision.accepted, false);
  }
  assert.equal(JSON.stringify(readRoute(dir)).includes('hidden'), false);
  assert.throws(() => receiveStage(dir, c, 'build', { switchTo: 'file' }), /Denied/);
  const resumed = recoverStep(dir, { ...c, defaultMethod: { version: 'v2' } }, 'build');
  assert.deepEqual(resumed.work, { ready: ['build'], pending: ['build', 'handoff'], unresolved: [], complete: false });
  assert.equal(resumed.step.execution.attempts.length, 0);
  assert.deepEqual(resumed.step.request.choice, ordinary);
  for (const change of [{ actor: 'intruder' }, { purpose: 'reuse' }, { ticket: 'stale' }, { fingerprint: 'new' },
    { supported: { id: 'existing', version: 'v2' } }, { authority: { ...c.authority, sources: [] } },
    { authority: { ...c.authority, grant: 'other' } }, { runRevision: { ...CANDIDATE_RUN } }]) {
    assert.throws(() => submitStageAnswer(dir, 'build', first, { stageContext: { ...c, ...change } }),
      /Wrong|Stale|Unsupported|Denied|Changed/);
  }
  assert.equal(state(dir).answer, null);
  cancelRoute(dir, c);
  assert.throws(() => submitStageAnswer(dir, 'build', first, { stageContext: c }), /Unavailable/);
  assert.throws(() => recoverStep(dir, c, 'build'), /Unavailable/);
  assert.deepEqual(remainingWork(readRoute(dir)).ready, []);
});

test('a stale response cannot bypass a pause, even on the first reads', () => {
  const dir = fresh();
  const { pause, resume } = start(dir);
  rename(dir, 'build.md', first);
  assert.throws(() => get(dir, resume).get('build'), /Unbound/);
  assert.equal(pickBuildDraft(dir), null);
  assert.throws(() => pause(), /Pre-existing/);
  assert.equal(readRoute(dir).steps.length, 0);
});

test('lease, symbolic links and damaged evidence fail closed', () => {
  const dir = fresh(), other = fresh();
  const { pause, resume } = start(dir);
  const c = pause('build', 'file');
  const release = acquireRunLock(other);
  try { assert.throws(() => receiveStage(dir, { ...c, lease: release }, 'build'), /lock/); }
  finally { release(); }
  rename(other, 'x.md', second);
  symlinkSync(join(other, 'x.md'), join(dir, 'build.md'));
  assert.throws(() => receiveStage(dir, c, 'build'), /regular/);
  rename(dir, 'build.md', first);
  const cache = get(dir, resume);
  assert.equal(cache.get('build').text, first);
  writeFileSync(join(dir, '.thc-route', 'state.json'), '{');
  assert.throws(() => cache.get('build'), /Incomplete/);
  assert.ok(readRunFile(dir, 'build.md').refusal);
  assert.throws(() => pickDraft(dir), /Incomplete/);
});

for (const channel of ['file', 'mcp']) test(`paid repair via ${channel} keeps the original and cannot be displaced`, () => {
  const dir = fresh(), label = 'panel-1-editor';
  const { pause, resume } = start(dir, [request(label)]);
  const text = '{"meets":false,"criteria":[{"criterion":"C1","verdict":"FAILED"}],"failures":[{"problem":"no owner"}]}';
  const original = text.replace('],', ',');
  const promptHash = promptHashOf('review', 'task');
  rename(dir, label + '.md', original);
  rename(dir, label + '.usage.json', JSON.stringify({ usd: 2, provider: 'openrouter', model: 'judge', promptHash,
    reservationId: 'r1', capName: 'openrouter', providerReportedCost: 1.5 }));
  const { keptAs } = setAsideOriginal({ runDir: dir, label, promptHash, fingerprint: 'same' });
  const stageContext = pause(label, channel, { label, system: 'review', user: 'task', repair: { original } });
  const cache = get(dir, resume);
  assert.equal(cache.awaitingRepair(label, promptHash).original, original);
  const view = renderPausedStage(dir, stageContext, label, directions);
  assert.doesNotMatch(view.prompt, /submit_stage/);
  assert.throws(() => submitStageAnswer(dir, label, text, { stageContext }), /Wrong/);
  const bad = text.replace('no owner', 'owner');
  if (channel === 'mcp') {
    assert.equal(view.answerWith.tool, 'repair_reply');
    assert.equal(repairReply(dir, label, { text: bad, stageContext }).code, 'not_taken');
    assert.equal(repairReply(dir, label, { text, stageContext }).outcome, 'accepted');
    assert.equal(repairReply(dir, label, { text, stageContext }).outcome, 'duplicate');
  } else {
    rename(dir, view.answerWith.file, bad);
    assert.equal(cache.get(label), null);
    rename(dir, view.answerWith.file, text);
  }
  assert.equal(cache.get(label).text, text);
  rename(dir, label + '.md', bad);
  rename(dir, label + '.usage.json', '{"usd":0}');
  assert.equal(get(dir, resume).get(label).text, text);
  assert.equal(cache.get(label).usd, 2);
  assert.equal(cache.repaired(label, promptHash), true);
  assert.equal(cache.awaitingRepair(label), null);
  assert.equal(readRunJson(dir, label + '.usage.json').usd, 2);
  assert.equal(countedRecordsOf(dir)[0]?.usd, 2);
  assert.equal(runSpendOf(dir).usd, 2);
  assert.equal(budgetOf(dir, null).spentUsd, 2);
  assert.equal(capSpentOf(dir, 'openrouter'), 2);
  assert.equal(unreplayedOf(dir, [])[0]?.usd, 2);
  assert.equal(providerReportedOf(dir).cost, 1.5);
  assert.equal(readFileSync(join(dir, keptAs), 'utf8'), original);
});

test('a real mixed chain pauses at each external seat and never repeats mock work on two more resumes', async () => {
  const dir = fresh();
  const config = JSON.parse(readFileSync('chains/mock-external.json', 'utf8'));
  const { pause, resume } = start(dir, [request('build'), request('revise-1', ['build']), request('handoff', ['revise-1'])]);
  const sent = [];
  async function run() {
    const lease = acquireRunLock(dir);
    try {
      setCache(makeStageCache({ dir, fingerprint: 'same', resume: label => ({ ...resume(label), lease }) }));
      const onStage = s => {
        if (!s.cached) sent.push(s.label);
        writeSideStage(dir, s, { fingerprint: 'same' });
      };
      return await runChain({ request: 'Plan retry limits.', config, runRevision: CANDIDATE_RUN, onStage, log() {} });
    } finally { lease(); setCache(null); setBudget(null); }
  }
  for (const [label, body] of [['build', 'FIRST MOCK DELIVERABLE'], ['revise-1', 'REVISED MOCK DELIVERABLE'], ['handoff', 'Keep both limits.']]) {
    const stopped = await run().catch(e => e);
    assert.ok(stopped instanceof ExternalPause, stopped.stack ?? 'unexpected ending ' + JSON.stringify(stopped).slice(0,200));
    assert.equal(stopped.label, label);
    const stageContext = pause(label, 'mcp', stopped);
    assert.equal(submitStageAnswer(dir, label, body, { stageContext }).outcome, 'accepted');
    rename(dir, label + '.md', 'Different response from an old partial.');
  }
  const done = await run();
  assert.ok(sent.length && sent.length === new Set(sent).size, JSON.stringify(sent));
  for (let i = 0; i < 2; i++) {
    sent.length = 0;
    const replay = await run();
    assert.deepEqual(sent, []);
    assert.equal(replay.deliverable, done.deliverable);
    assert.equal(replay.handoff, done.handoff);
    assert.ok(replay.stages.every(s => s.cached));
  }
  assert.match(done.deliverable, /REVISED MOCK DELIVERABLE/);
  assert.match(done.handoff, /Keep both limits/);
  assert.equal(done.stages.length, 15);
  assert.ok(remainingWork(readRoute(dir)).complete);
});

test('a refused batch cannot become the first accepted reply on either channel', () => {
  for (const channel of ['file', 'mcp']) {
    const dir = fresh(), label = 'retag-pick-1';
    const { pause, resume } = start(dir, [request(label)]);
    const offer = { pass: 2, sha: 'abc', items: [{ id: 'O-12345678', ratings: [3, 5] }] };
    const stageContext = pause(label, channel, { label, system: 'Rate.', user: 'Plan', retagBatch: offer });
    const answer = JSON.stringify({ pass: 2, sha: 'abc', picks: [{ id: 'O-12345678', pick: 3, reasons: 'O-12345678 is optional.' }] });
    for (const text of [answer.replace('abc', 'old'), answer]) {
      if (channel === 'file') rename(dir, label + '.md', text);
      else submitStageAnswer(dir, label, text, { stageContext });
      assert.equal(get(dir, resume).get(label)?.text, text === answer ? answer : undefined);
    }
  }
});

// Two independent writers meet at the same live lease. The second observes
// contention, then retries once. Neither is allowed to bypass the lock.
const childCode = `
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { acquireRunLock, RunLockedError } from './src/run-lock.js';
import './test/helpers/approved-session.js';
import { CANDIDATE_RUN } from './src/run-revision.js';
import { submitStageAnswer } from './src/stage-submission.js';
import { makeStageCache } from './src/stage-cache.js';
const { dir, actor, context } = JSON.parse(process.argv[1]);
const stageContext = { ...context, runRevision: CANDIDATE_RUN };
const signal = name => writeFileSync(join(dir, name), '1');
function wait(name) {
  const end = Date.now() + 15000;
  while (!existsSync(join(dir, name))) {
    if (Date.now() > end) throw new Error('Barrier timed out');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
  }
}
function submit() {
  const result = submitStageAnswer(dir, 'build', 'Answer from ' + actor, { stageContext });
  console.log(result.outcome);
}
if (actor === 'A') {
  const lease = acquireRunLock(dir);
  try {
    stageContext.lease = lease;
    signal('locked');
    wait('contended');
    submit();
  } finally { lease(); }
  signal('committed');
} else if (actor === 'B') {
  wait('locked');
  try { submit(); throw new Error('Both writers entered'); }
  catch (e) { if (!(e instanceof RunLockedError)) throw e; }
  signal('contended');
  wait('committed');
  submit();
} else {
  const cache = makeStageCache({ dir, fingerprint: 'same', resume: () => stageContext });
  console.log(cache.get('build').text);
}
`;
test('a concurrent second writer cannot win after contention or two process restarts', async () => {
  const dir = fresh();
  const context = start(dir).pause();
  const child = actor => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--input-type=module', '-e', childCode, JSON.stringify({ dir, actor, context })]);
    let out = '', err = '';
    p.stdout.on('data', chunk => { out += chunk; });
    p.stderr.on('data', chunk => { err += chunk; });
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(out.trim()) : reject(new Error(err || 'child failed')));
  });
  assert.deepEqual(await Promise.all([child('A'), child('B')]), ['accepted', 'quarantined']);
  assert.equal(state(dir).quarantine[0].text, 'Answer from B');
  for (let i = 0; i < 2; i++) {
    rename(dir, 'build.md', 'Another value ' + i);
    assert.equal(await child('restart'), 'Answer from A');
  }
});
