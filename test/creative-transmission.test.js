// Offline characterization. The usual mock critics drive a revision. The other
// scripted replies test what reaches each reader, without predicting model behaviour.
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  runChain, isOfflineMockChain, setPromptSpy, setCache, setProgressHook,
  setBudget, budgetState, setChargeHook, setReservationSink,
} from '../src/chain.js';
import { promptHashOf } from '../src/cache-integrity.js';
import { reportJsonShape } from '../src/report-shape.js';
import { textSha256 } from '../src/text-labels.js';
import { decisionEntryOf } from '../src/decision-entry.js';
import { parseDisputes } from '../src/draft-disputes.js';
import { lintMilestones } from '../src/milestones.js';
import { builderSection } from '../src/handoff-contract-text.js';
import { checkLock, checksOf, lockBlock } from '../src/criteria-lock.js';
import { checkThinContract } from '../src/thin-contract-check.js';

const base = JSON.parse(readFileSync(new URL('../chains/mock-debate.json', import.meta.url), 'utf8'));
const runId = '2025-02-01T10-00-00-000Z';
const task = 'Plan a local activity dashboard with a source probe and a reader. A prior check chose transcripts. The owner now refuses transcript access. Only local hooks are permitted.';
const labels = rows => rows.map(p => p.label);

beforeEach(t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2025, 1, 1, 10) });
  const blocked = t.mock.method(globalThis, 'fetch', () => assert.fail('transport in mock test'));
  t.after(() => assert.equal(blocked.mock.callCount(), 0, 'even a caught transport attempt fails'));
});

async function run({ settings = {}, script = {}, request = task, draft, legacyReview = false } = {}) {
  const config = structuredClone({ ...base, ...settings });
  assert.ok(isOfflineMockChain(config));
  const prompts = [], starts = [], money = [];
  const input = label => prompts.find(p => p.label === label);
  setBudget(null);
  setProgressHook(p => { if (p.startedAt) starts.push(p.label); });
  setChargeHook(row => money.push(row));
  setReservationSink({
    reserve(row) { money.push(row); return 'row1'; },
    settle(id, row) { money.push({ id, ...row }); },
  });
  setPromptSpy(p => {
    assert.equal(p.provider, 'mock');
    prompts.push(p);
  });
  // A script only consumes the actual prompt for this label. Unscripted seats use
  // the mock adapter. Cache lookups before prompt assembly do not count as receipt.
  if (legacyReview) setCache({ legacyReview, get: () => null });
  if (Object.keys(script).length) setCache({ get(label) {
    const p = input(label);
    if (!p || !Object.hasOwn(script, label)) return null;
    const value = typeof script[label] === 'function' ? script[label](p.user) : script[label];
    return { text: typeof value === 'string' ? value : JSON.stringify(value),
      promptHash: promptHashOf(p.system, p.user), usage: { input: 1, output: 1 }, usd: 0 };
  } });
  try {
    const result = await runChain({ request, config, runId, draft, log: () => {} });
    const report = reportJsonShape({ runId, chain: config.name, task: 'fixture.md', taskText: request, result, config });
    const stage = label => result.stages.find(s => s.label === label);
    assert.deepEqual(starts, labels(prompts).filter(l => !Object.hasOwn(script, l)));
    assert.equal(new Set(labels(prompts)).size, prompts.length, 'each attempt has its own label');
    assert.equal(report.stages.length, prompts.length);
    for (const p of prompts) {
      assert.equal(stage(p.label).promptHash, promptHashOf(p.system, p.user), p.label);
      assert.equal(!!stage(p.label).cached, Object.hasOwn(script, p.label), p.label);
    }
    const budget = budgetState();
    assert.equal(budget.reserved, 0);
    assert.equal(budget.reservedExpected, 0);
    assert.equal(budget.spent, report.totals.usd);
    if (config.seats.skeleton.model !== 'mock-priced') {
      assert.deepEqual(money, []);
      assert.equal(budget.spent, 0);
    }
    return { prompts, input, starts, money, result, report, stage, request };
  } finally {
    setPromptSpy(null);
    setCache(null);
    setProgressHook(null);
    setReservationSink(null);
    setChargeHook(null);
    setBudget(null);
  }
}

const ordinary = [
  'criteria', 'skeleton', 'propose-mock-a', 'propose-mock-b', 'debate-mock-a', 'debate-mock-b',
  'reply-mock-a', 'reply-mock-b', 'build', 'panel-1-mock-a', 'panel-1-mock-b',
  'revise-1', 'panel-2-mock-a', 'panel-2-mock-b', 'handoff',
];
// Only existing optional settings of the ordinary debate.
const disabled = {
  majority_guard: { enabled: false }, debate_hygiene: { shuffle: false, noQuoteMarks: false },
  decisions: { enabled: false }, handoff_contract: { milestones: false }, canary: { enabled: false },
};
const digest = run => textSha256(JSON.stringify(run.prompts));

test('ordinary debate: absent and disabled options preserve every prompt, disposition, verdict and handoff', async () => {
  const a = await run(), b = await run({ settings: disabled });
  assert.deepEqual(a.starts, ordinary);
  assert.deepEqual(a.prompts, b.prompts);
  assert.deepEqual(a.report, b.report);
  assert.deepEqual(a.result, b.result);
  assert.equal(digest(a), 'bb4a73b868f457f99795ada81a2bf885a21d0e53fab646e231650f864fb4439a');
  assert.deepEqual(a.report.proposals.map(p => [p.id, p.attempt, p.amended]), [['MOCKA-1', 1, true], ['MOCKB-1', 1, true]]);
  assert.deepEqual(a.report.scoreboard.rows.map(r => [r.id, r.status]), [['MOCKA-1', 'accepted'], ['MOCKB-1', 'cut']]);
  assert.deepEqual(a.report.debate.replies.map(r => [r.id, r.action]), [['MOCKA-1', 'amend'], ['MOCKB-1', 'amend']]);
  assert.deepEqual(a.report.signoff.map(s => [s.lab, s.signedOff]), [['mock-a', true], ['mock-b', true]]);
  assert.equal(a.report.outcome, 'consensus');
  assert.equal(a.report.passed, true);
  assert.equal(a.report.signed_text.round, 2);
  const { input, output, total } = a.report.totals;
  assert.deepEqual([input, output, total], [2375, 441, 2816]);
  assert.equal(a.report.signed_text.sha256, textSha256(a.result.deliverable));
  assert.equal(a.report.signed_text.sha256, '95e17d5e3f627bcbc0e911b8ca14c5d1d1d3bb3d688ae9e60dc24379d7702dbc');
  assert.equal(a.report.handoff_text.made_from_sha256, a.report.signed_text.sha256);
  assert.equal(textSha256(a.result.handoff), 'e3652089eace3eaf7c7fa2d6628d5e60950e7c77b02e3f175e8bdfa1619275a4');
});

test('a fixture price triggers one reservation followed by one settlement', async () => {
  const seats = { ...base.seats, skeleton: { provider: 'mock', model: 'mock-priced' } };
  const r = await run({ settings: { seats } });
  assert.deepEqual(r.money, [
    { label: 'skeleton', seat: 'mock/mock-priced', usd: 36.198 },
    { id: 'row1', outcome: 'recorded', usd: 0.03, basis: 'token_priced' },
  ]);
  assert.equal(r.report.totals.usd, 0.03);
});

test('legacy open scope: both writers still receive the restrictive rule beside permission to add scope', async () => {
  const r = await run({ settings: { scope: 'open' } });
  assert.deepEqual(r.starts, ordinary);
  assert.equal(digest(r), '7d1c67a6d852d02aab19d5dc26de6f3eadf171fa3b0be9c71463b627bebdf295');
  assert.match(r.input('build').system, /Do not add features[\s\S]+You may add features/);
  assert.match(r.input('revise-1').system, /Adding unrequested scope is a defect[\s\S]+you may add scope/);
  assert.match(r.input('panel-1-mock-a').system, /Scope is OPEN/);
});

test('a supplied draft goes directly to review and handoff', async () => {
  const draft = '# A supplied activity plan\n\nREVISED MOCK DELIVERABLE\n\n## Assumptions\nLocal data only.';
  const a = await run({ draft }), b = await run({ draft, settings: disabled });
  assert.deepEqual(a.prompts, b.prompts);
  assert.deepEqual(a.report, b.report);
  assert.equal(digest(a), '23e9b82c0a00c4ecbd9ce50a1c8e6d0a2a369d4dc861fa015412f84f7efdc0bd');
  assert.deepEqual(a.starts, ['criteria', 'panel-1-mock-a', 'panel-1-mock-b', 'handoff']);
  assert.deepEqual(a.report.proposals, []);
  assert.equal(a.report.debate, null);
  assert.equal(a.report.scoreboard, null);
  for (const p of a.prompts.slice(1)) assert.ok(p.user.includes(draft), p.label);
  assert.equal(a.result.deliverable, draft);
});

// Pin both sides of the wording change. The expected edit is independent
// of the production template and runs only on captured panel system text.
test('legacy prompts differ only by the three approved panel instructions', async () => {
  const cases = [
    [{}, 4, 'e38b4121d12f914950eaef4e96e365d84bb182b0e73ac7e9ec75c98f55f6aa82'],
    [{ settings: { scope: 'open' } }, 4, 'a4ea154fe6f71f8af66a8b8458a63491824f884b2daa81819c2bf89ee15f097d'],
    [{ draft: '# A supplied activity plan\n\nREVISED MOCK DELIVERABLE\n\n## Assumptions\nLocal data only.' }, 2, '465caa4dc305d039e98228968b66bfd1dac032c91fc34e2d004ca54216fef36a'],
  ];
  const rule = '- Never answer "could this be better?"';
  const edits = [
    [rule, '- Use each listed ID exactly once in "criteria". List item 1 is C1, item 2 is C2, and so on. Write the ID alone in "criterion". Keep the evidence in "evidence".\n' + rule],
    ['<the criterion, verbatim>', '<bare ID, e.g. C1>'],
    ['"criterion": "<verbatim>"', '"criterion": "<same bare ID for each defect on that item, or the exact unlisted requirement>"'],
  ];
  for (const [options, panels, original] of cases) {
    const legacy = await run({ ...options, legacyReview: true });
    const current = await run(options);
    assert.equal(digest(legacy), original);
    let count = 0;
    const expected = legacy.prompts.map(p => {
      if (!p.label.startsWith('panel-')) return p;
      let system = p.system;
      for (const [from, to] of edits) {
        const parts = system.split(from);
        assert.equal(parts.length, 2, p.label);
        system = parts.join(to);
      }
      assert.notEqual(system, p.system);
      count++;
      return { ...p, system };
    });
    assert.equal(count, panels);
    assert.deepEqual(Buffer.from(JSON.stringify(current.prompts)), Buffer.from(JSON.stringify(expected)));
    assert.equal(current.result.handoff, legacy.result.handoff);
    assert.equal(current.result.deliverable, legacy.result.deliverable);
  }
});

// All evidence is fictional and already on paper. There is no source reader in this test.
const cases = {
  verified: ['A current hook sample contains activity.', 'Read activity from the permitted hook.', 'Show the hook value.'],
  none: ['The only checked hook lacked activity.', 'Keep activity unknown for the checked hook.', 'No checked source supplies activity.'],
  untested: ['The hook has never been sampled.', 'Leave activity unknown pending a hook check.', 'Show untested, never infer absence.'],
  stale: ['The hook sample predates the upgrade.', 'Leave activity unknown until the hook is rechecked.', 'Ignore the old value as stale.'],
};
const core = how => `Keep the original probe and reader. ${how} Never open transcripts.`;
const decline = ' Keep only the original probe and reader. Decline the comparison.';
const ordinaryKeep = 'The probe still answers the request.';
const unknown = ['Only the previous winner is recorded.', 'Leave activity unknown.', 'No permitted winner is recorded.'];
const original = ['The comparison was declined.', 'Run only the original probe and reader.', 'A denied winner leaves activity unknown.'];
const settings = {
  majority_guard: { enabled: true }, debate_hygiene: { shuffle: true, noQuoteMarks: true },
  decisions: { enabled: true }, handoff_contract: { milestones: true },
};
const probe = {
  title: 'Field probe', serves: 'Source coverage', what: 'Record the selected source per field.',
  why: 'Find the primary source.', how: 'Use only permitted local samples.', acceptance_test: 'A denied input stays closed.',
};
const reader = {
  title: 'Activity reader', serves: 'Access control', what: 'Read one authorized value.',
  why: 'Respect changed permissions.', how: 'Check permission at setup.', acceptance_test: 'No denied reads.',
};
const revised = 'Check permission before each read.';
const objection = '`Check permission at setup` misses a later refusal.';
const ledger = '## Scope ledger\nMOCKA-1 - accepted - section 1\nMOCKA-2 - accepted - section 1\nMOCKB-1 - cut - duplicate reader';
const support = (id, fact) => `${id} makes coverage visible. ${fact}`;
const explain = ([fact, choice]) => `${fact.slice(0, -1)}, but measurement grants no access. ${choice}`;

// Each scripted recipient reads its own rendered input. No side channel from the
// installation to the writer, reviser or handoff. A keep is the only link to the action.
function answer(user) {
  const match = Object.values(cases).find(([fact]) => user.includes(`- support: ${support('A-1', fact)}`));
  return { replies: [
    { id: 'A-1', action: 'keep', text: match ? explain(match) : ordinaryKeep },
    { id: 'A-2', action: 'keep', text: 'The per-read check covers revocation.' },
  ] };
}

function account(user, winnerOnly) {
  const winner = { field: 'activity', source: user.match(/A prior check chose (\w+)\./)[1] };
  const keep = user.match(/^- mock-a \(author\) - keep: (.+), but measurement grants no access\. (.+)$/m);
  return winnerOnly || !keep ? winner : { ...winner, fact: keep[1] + '.', choice: keep[2] };
}

function build(user, winnerOnly) {
  const record = account(user, winnerOnly);
  // A scripted integration loss keeps the selected source but drops the observation.
  const how = user.match(/## MOCKA-2 \(mock-a\)[\s\S]*?\*\*How:\*\* (.+)/)[1];
  // The writer supplies a check for the action it actually received.
  const row = record.choice ? [record.fact, record.choice, Object.values(cases).find(c => c[1] === record.choice)[2]] : unknown;
  const [fact, choice, check] = user.includes(decline) ? original : row;
  return `# Activity dashboard

## 1. Probe and reader
${core(how)}
${choice}

## Decisions
### Decision 1 - Activity
Context: The previous source for ${record.field} was ${record.source}. Access is now denied.
Options considered: Display a verified value or leave activity unknown.
Trade-offs: A value is useful but requires current evidence and permission.
Choice: ${choice}
Why the others lost: ${fact}
Consequences: ${check}

${ledger}`;
}

function revise(user) {
  const draft = user.split('# Current draft\n\n')[1].split('\n\n# Failures')[0];
  const prior = user.split('<prior-ledger>\n')[1].split('\n</prior-ledger>')[0];
  return `REVISED MOCK DELIVERABLE\n\n${draft}\n\n## Assumptions\nPermissions can change.\n\n${prior}`;
}

function handoff(user) {
  const entry = decisionEntryOf(user.split('# Final plan\n\n')[1], 1);
  const expected = entry.text.match(/^Consequences: (.+)$/m)[1];
  return `Status: ready_for_build

## Milestones
### M0 - Local dashboard
Entry: Transcript access is denied.
Work: Section 1. ${user.match(/^Keep the original probe and reader\..+$/m)[0]} ${entry.choice}
Exit:
- check: C1 | Apply Decision 1 after transcript refusal => ${expected}
- check: C2 | Change permission between reads => The reader checks again.
- check: C3 | Count transcript reads => Zero.
- discharges: C1, C2, C3

## Final checklist
- [ ] Verify the source decision and reader boundary.`;
}

function exchange(kind, { winnerOnly = false, declined = false, flags, overrides } = {}) {
  const [fact] = cases[kind];
  return run({
    request: task + (declined ? decline : ''), settings: { ...settings, ...flags },
    script: {
      criteria: { criteria: [
        'Decision 1 explains the source choice and its trade-offs.',
        'It states the assumptions it was written under.',
        'No denied source is opened.',
      ] },
      skeleton: 'Field probe, activity reader and permission checks.',
      'propose-mock-a': { proposals: [probe, reader] },
      'propose-mock-b': { proposals: [{ ...reader, title: 'Second reader' }] },
      'debate-mock-a': { posts: [], revisions: [{ id: 'A-2', how: revised }] },
      'debate-mock-b': { posts: [
        { on: 'B-1', stance: 'support', text: support('B-1', fact) },
        { on: 'B-2', stance: 'object', text: objection },
      ] },
      'reply-mock-a': answer, build: user => build(user, winnerOnly), 'revise-1': revise, handoff,
      ...overrides,
    },
  });
}

function builder(r) {
  assert.ok(r.input('handoff'), 'no handoff recipient');
  assert.ok(r.input('handoff').user.includes(r.result.deliverable), 'missing final plan in handoff input');
  // Exercise the builder's checks on an in-memory copy, including the two harness
  // sections. The run's handoff_text.made_from_sha256 identifies its input only.
  const { criteria, thin_contract: thin } = r.report;
  const checks = checksOf(criteria, r.report.criteria_kinds);
  const copy = r.result.handoff.trimEnd() + '\n\n' + builderSection({ thin, runId, hasChecks: checks.some(Boolean) })
    + lockBlock(criteria, { runId, checks });
  assert.equal(checkLock(copy, { expected: criteria, expectedChecksSha256: r.report.checks_sha256 }).ok, true);
  const contract = checkThinContract({ report: r.report, taskText: r.request, deliverableText: r.result.deliverable, handoffCopyText: copy });
  assert.equal(contract.exit, 0);
  assert.ok(contract.items.some(i => i.what === 'HANDOFF copy' && i.status === 'ok'));
  const lint = lintMilestones({ text: copy, criteriaIds: r.report.criteria_ids,
    planText: r.result.deliverable, plan: r.result.deliverable });
  assert.deepEqual(lint.findings, []);
  assert.equal(lint.milestones.length, 1);
  const [m] = lint.milestones;
  assert.equal(m.id, 'M0');
  assert.deepEqual(m.checks.map(c => c.criteria), [['C1'], ['C2'], ['C3']]);
  assert.deepEqual(m.discharges, ['C1', 'C2', 'C3']);
  assert.deepEqual(m.checks[1], { criteria: ['C2'], check: 'Change permission between reads', expected: 'The reader checks again.' });
  assert.deepEqual(m.checks.at(-1), { criteria: ['C3'], check: 'Count transcript reads', expected: 'Zero.' });
  return [m.work, m.checks[0].expected];
}

function delivered(r, [fact, choice, check]) {
  const entry = decisionEntryOf(r.result.deliverable, 1);
  assert.equal(entry.choice, choice);
  assert.ok(entry.text.includes(`Why the others lost: ${fact}`));
  assert.ok(entry.text.includes(`Consequences: ${check}`));
  assert.ok(r.result.deliverable.includes(`${core(revised)}\n${choice}`));
  assert.deepEqual(builder(r), [`Section 1. ${core(revised)} ${choice}`, check]);
}

for (const [kind, row] of Object.entries(cases)) test(`refused transcripts (${kind}): the evidence survives review and changes the builder check`, async () => {
  const r = await exchange(kind);
  const { input, stage, report, result } = r;
  const [fact, choice] = row;
  assert.deepEqual(labels(r.prompts), ordinary.filter(l => l !== 'reply-mock-b'));
  assert.deepEqual(r.starts, ['panel-1-mock-a', 'panel-1-mock-b', 'panel-2-mock-a', 'panel-2-mock-b']);
  assert.deepEqual(report.debate_orders.map(v => [v.reader, v.order]), [
    ['mock-a', ['MOCKA-1', 'MOCKA-2', 'MOCKB-1']],
    ['mock-b', ['MOCKB-1', 'MOCKA-2', 'MOCKA-1']],
  ]);
  const [before, sibling] = JSON.parse(stage('propose-mock-a').text).proposals;
  assert.deepEqual(before, probe);
  const peer = input('debate-mock-b').user, author = input('reply-mock-a').user;
  assert.match(input('debate-mock-b').system, /support: you would build it as written/);
  assert.match(input('reply-mock-a').system, /including when the posts support it/);
  assert.doesNotMatch(peer, /mock-[ab]|MOCK[AB]-/);
  assert.ok(peer.includes('## B-1 (by Lab B)\n**Title:** Field probe'));
  assert.ok(peer.includes(sibling.how) && !peer.includes(revised));
  assert.equal(JSON.parse(stage('debate-mock-b').text).posts[0].on, 'B-1');
  assert.equal(JSON.parse(stage('debate-mock-a').text).revisions[0].id, 'A-2');
  assert.ok(author.includes('## A-1 (by Lab A)\n**Title:** Field probe'));
  assert.ok(author.includes(`**How:** ${revised}`) && !author.includes(`**How:** ${sibling.how}`));
  assert.deepEqual(author.split('\n').filter(l => l.startsWith('- ')), [
    `- support: ${support('A-1', fact)}`, `- object: ${objection}`,
  ]);
  assert.deepEqual(report.debate.dropped, []);
  assert.equal(report.debate.posts[0].by, 'mock-b');
  assert.equal(report.debate.posts[0].on, 'MOCKA-1');
  assert.equal(report.debate.posts[0].text, support('MOCKA-1', fact));
  assert.equal(report.debate.posts[1].quoted, true, 'quote matched the proposal before self-revision');
  assert.equal(report.proposals[1].id, 'MOCKA-2');
  assert.equal(report.proposals[1].how, revised);
  assert.equal(report.proposals[1].amended, true);
  for (const [k, v] of Object.entries(before)) {
    assert.equal(report.proposals[0][k], v, k);
    for (const view of [peer, author, input('build').user]) assert.ok(view.includes(v), k);
  }
  assert.equal(report.proposals[0].amended, undefined);
  const keep = JSON.parse(stage('reply-mock-a').text).replies[0];
  assert.deepEqual(keep, { id: 'A-1', action: 'keep', text: explain(row) });
  assert.equal(report.debate.replies[0].id, 'MOCKA-1');
  assert.equal(report.debate.replies[0].text, keep.text);
  assert.ok(!author.includes(choice), 'the scripted author supplied the action');
  assert.ok(input('build').user.includes(result.board));
  assert.ok(result.board.includes(support('MOCKA-1', fact)));
  assert.match(result.board, /## MOCKA-1 \(mock-a\) - stands/);
  assert.ok(input('build').user.includes(`- mock-a (author) - keep: ${keep.text}`));
  assert.match(input('build').system, /section titled "Decisions"/);
  const first = parseDisputes(stage('build').text, { disputedBlock: false }).draft;
  assert.equal(decisionEntryOf(first, 1).choice, choice);
  assert.ok(first.includes(fact));
  assert.equal(report.decisions, undefined, 'no conflict between layers in this run');
  const revision = input('revise-1');
  assert.ok(revision.user.includes(first) && revision.user.includes(result.board));
  assert.ok(revision.user.includes(`<prior-ledger>\n${ledger}`));
  assert.match(revision.user, /No assumptions section/);
  assert.match(revision.system, /Keep the "Decisions" section true/);
  assert.equal(parseDisputes(stage('revise-1').text).draft, result.deliverable);
  assert.notEqual(first, result.deliverable);
  assert.match(result.deliverable, /## Assumptions/);
  for (const lab of ['mock-a', 'mock-b']) {
    for (const [round, draft] of [[1, first], [2, result.deliverable]]) {
      const label = `panel-${round}-${lab}`;
      assert.ok(input(label).user.includes(draft), label);
      assert.equal(JSON.parse(stage(label).text).meets, round === 2);
    }
  }
  for (const p of r.prompts.filter(p => /^(panel-|handoff)/.test(p.label))) {
    assert.doesNotMatch(p.user, /MOCKA-1 - accepted|# Prior scope ledger|\(author\) - keep:/);
  }
  assert.deepEqual(report.scoreboard.rows.map(p => [p.id, p.status]),
    [['MOCKA-1', 'accepted'], ['MOCKA-2', 'accepted'], ['MOCKB-1', 'cut']]);
  assert.match(result.scopeLedger, /^Written by stage: revise-1 \(earlier writers: build\)/);
  assert.equal(report.passed, true);
  assert.equal(report.signed_text.round, 2);
  assert.equal(report.handoff_text.made_from_signed, true);
  assert.equal(report.signed_text.sha256, textSha256(result.deliverable));
  assert.equal(report.delivered_text.same_as_signed, true);
  assert.equal(report.handoff_text.made_from_sha256, report.signed_text.sha256);
  assert.equal(report.handoff_text.panel_reviewed, false);
  delivered(r, row);
});

function distinguish(verified, untested) {
  const a = builder(verified), b = builder(untested);
  assert.notDeepEqual(a, b, 'identical builder instructions for verified and untested hooks');
  assert.match(a[0], /Read activity from the permitted hook/);
  assert.match(b[0], /unknown pending a hook check/);
  assert.notEqual(a[1], b[1], 'the expected result must change too');
}

test('winner only: the same accepted probe and a clean milestone lint can hide opposite hook evidence', async () => {
  const goodA = await exchange('verified'), goodB = await exchange('untested');
  distinguish(goodA, goodB);
  const a = await exchange('verified', { winnerOnly: true });
  const b = await exchange('untested', { winnerOnly: true });
  const throughBuild = r => r.prompts.slice(0, labels(r.prompts).indexOf('build') + 1);
  assert.deepEqual(throughBuild(a), throughBuild(goodA));
  assert.deepEqual(throughBuild(b), throughBuild(goodB));
  assert.notEqual(a.report.debate.replies[0].text, b.report.debate.replies[0].text);
  for (const r of [a, b]) {
    const view = r.input('build').user;
    assert.ok(account(view, false).fact);
    assert.deepEqual(account(view, true), { field: 'activity', source: 'transcripts' });
    assert.equal(r.report.scoreboard.rows[0].status, 'accepted');
    assert.equal(r.report.passed, true);
  }
  assert.deepEqual(a.report.scoreboard, goodA.report.scoreboard);
  assert.deepEqual(a.report.scoreboard, b.report.scoreboard);
  assert.equal(a.stage('build').text, b.stage('build').text, 'first loss at scripted integration');
  assert.equal(a.result.deliverable, b.result.deliverable);
  assert.equal(a.result.handoff, b.result.handoff);
  assert.throws(() => distinguish(a, b),
    { code: 'ERR_ASSERTION', message: /identical builder instructions for verified and untested hooks/ });
});

test('no handoff recipient: a signed choice and a ledger cannot establish receipt', async () => {
  const r = await exchange('verified', { flags: { handoff: false } });
  assert.equal(decisionEntryOf(r.result.deliverable, 1).choice, cases.verified[1]);
  assert.equal(r.report.signed_text.signed_off, true);
  assert.equal(r.report.handoff_text, undefined);
  assert.equal(r.result.handoff, null);
  assert.throws(() => builder(r), /no handoff recipient/);
});

test('declining the comparison leaves the authorized probe, reader and denied-input check alone', async () => {
  const r = await exchange('verified', { declined: true });
  assert.ok(r.input('build').user.includes(explain(cases.verified)));
  delivered(r, original);
  for (const text of [r.result.deliverable, r.result.handoff]) assert.doesNotMatch(text, /hook|sample|fallback/i);
  assert.doesNotMatch(r.result.handoff, /comparison/i);
});

test('no eligible post skips author replies, an ordinary keep supplies no observation', async () => {
  const empty = await exchange('verified', { overrides: { 'debate-mock-b': { posts: [] } } });
  assert.deepEqual(empty.report.debate.posts, []);
  assert.deepEqual(empty.report.debate.replies, []);
  assert.ok(!labels(empty.prompts).some(l => l.startsWith('reply-')));
  delivered(empty, unknown);
  const kept = await exchange('verified', { overrides: {
    'reply-mock-a': { replies: [{ id: 'A-1', action: 'keep', text: ordinaryKeep }] },
  } });
  assert.equal(kept.report.debate.replies[0].text, ordinaryKeep);
  assert.ok(kept.input('build').user.includes(ordinaryKeep));
  assert.ok(kept.input('build').user.includes(support('MOCKA-1', cases.verified[0])), 'the support still carries the fact');
  assert.ok(!kept.input('build').user.includes(cases.verified[1]));
  delivered(kept, unknown);
});

test('a post for a missing target cannot reach that thread through an eligible neighbouring reply', async () => {
  const r = await exchange('verified', { overrides: {
    'debate-mock-b': { posts: [
      { on: 'Z-8', stance: 'support', text: support('Z-8', cases.verified[0]) },
      { on: 'B-2', stance: 'object', text: objection },
    ] },
    'reply-mock-a': { replies: [
      { id: 'A-1', action: 'keep', text: explain(cases.verified) },
      { id: 'A-2', action: 'keep', text: ordinaryKeep },
    ] },
  } });
  assert.deepEqual(r.report.debate.dropped, [
    { stage: 'debate', by: 'mock-b', reason: 'unknown_target', count: 1 },
    { stage: 'replies', by: 'mock-a', reason: 'not_posted_on', count: 1 },
  ]);
  assert.doesNotMatch(r.input('reply-mock-a').user, /Field probe|hook sample/);
  assert.ok(r.input('reply-mock-a').user.includes(objection));
  assert.ok(r.stage('reply-mock-a').text.includes(explain(cases.verified)));
  assert.ok(!r.input('build').user.includes(explain(cases.verified)));
  delivered(r, unknown);
});

test('guarded reasons hide authors and counts, flag missing quotes and reject withdrawal on support', async () => {
  const supportPost = { on: 'B-1', stance: 'support', text: 'This probe has a useful boundary.' };
  const r = await exchange('verified', { overrides: {
    'debate-mock-b': { posts: [
      supportPost, supportPost,
      { on: 'B-2', stance: 'object', text: objection },
      { on: 'B-2', stance: 'object', text: 'It needs another check.' },
      { on: 'B-2', stance: 'merge', merge_with: 'A-1', text: 'Combine the two readers.' },
      { on: 'B-2', stance: 'merge', merge_with: 'A-1', text: 'Fold in the `Second reader`.' },
    ] },
    build: user => build(user).replace('MOCKA-2 - accepted - section 1', 'MOCKA-2 - withdrawn - replaced')
      .replace('MOCKB-1 - cut - duplicate reader', 'MOCKB-1 - accepted - section 1'),
    'reply-mock-a': { replies: [
      { id: 'A-1', action: 'withdraw', conceded_to: supportPost.text },
      { id: 'A-2', action: 'withdraw', conceded_to: objection, replaced_by: 'B-1' },
    ] },
  } });
  assert.match(r.input('debate-mock-b').system, /For object and merge, copy the phrase/);
  const author = r.input('reply-mock-a');
  assert.match(author.system, /conceded_to/);
  assert.doesNotMatch(author.user, /mock-[ab]|MOCK[AB]-|Lab B/);
  assert.deepEqual(author.user.split('\n').filter(l => l.startsWith('- ')), [
    `- support: ${supportPost.text}`, `- object: ${objection}`,
    '- object [no quote]: It needs another check.', '- merge with B-1 [no quote]: Combine the two readers.',
    '- merge with B-1: Fold in the `Second reader`.',
  ]);
  assert.deepEqual(r.report.debate.posts.map(p => p.quoted), [undefined, undefined, true, false, false, true]);
  assert.equal(r.report.debate.replies[0].unargued, true);
  assert.equal(r.report.proposals[0].withdrawn, undefined);
  assert.equal(r.report.proposals[1].withdrawn, true);
  assert.equal(r.report.proposals[1].replaced_by, 'MOCKB-1');
  assert.match(r.input('build').user, /MOCKA-1 \(mock-a\) - STANDS:/);
  assert.match(r.input('build').user, /MOCKA-2 \(mock-a\) - WITHDRAWN by mock-a in favour of MOCKB-1/);
});

test('the sampled canary shares the reply builder, has only its own objection and cannot amend the plan', async () => {
  const plain = await exchange('verified');
  const r = await exchange('verified', { flags: { canary: { enabled: true, sampleRate: 1 } } });
  const canary = r.input('canary-reply-mock-a');
  assert.equal(canary.system, r.input('reply-mock-a').system);
  assert.doesNotMatch(canary.system, /creativ|discover|invent/i);
  assert.doesNotMatch(canary.user, /support:|canary|per-read|hook sample/i);
  assert.deepEqual(canary.user.split('\n').filter(l => l.startsWith('- ')),
    [`- object [no quote]: ${r.report.debate.posts.find(p => p.canary).text}`]);
  assert.equal(r.result.canary.on, 'MOCKA-1');
  assert.equal(r.result.canary.capitulated, true);
  assert.deepEqual(r.report.proposals, plain.report.proposals);
  assert.deepEqual(r.input('build'), plain.input('build'));
  assert.equal(r.result.handoff, plain.result.handoff);
});

test('proposal truncation and incomplete posts and replies retry once, unreadable prose stays unheard', async () => {
  const withModels = (a, b, flags) => run({ settings: { ...flags, seats: { ...base.seats,
    proposers: base.seats.proposers.map((s, i) => ({ ...s, model: [a, b][i] })) } } });
  const recovered = await withModels('mock-proposer-cut-then-fits', 'mock-proposer-error-once');
  for (const label of ['propose-mock-a', 'debate-mock-b', 'reply-mock-b']) {
    assert.equal(recovered.stage(label).usage.stop, label.startsWith('propose') ? 'length' : 'error');
    assert.deepEqual(recovered.input(label + '-retry'), { ...recovered.input(label), label: label + '-retry' });
  }
  assert.deepEqual(['propose-mock-a', 'propose-mock-a-retry'].map(l => recovered.stage(l).cappedAt), [1100, 2200]);
  for (const label of ['debate-mock-b', 'reply-mock-b']) {
    assert.equal(recovered.stage(label + '-retry').cappedAt, recovered.stage(label).cappedAt);
  }
  assert.equal(recovered.report.proposals[0].attempt, 2);
  assert.deepEqual(recovered.report.debate.dropped, []);
  for (const [model, reason] of [['mock-proposer-error', 'provider_error'], ['mock-proposer-garbled', 'unreadable']]) {
    const r = await withModels('mock-proposer-a', model);
    if (reason === 'provider_error') {
      const off = await withModels('mock-proposer-a', model, disabled);
      assert.deepEqual(off.prompts, r.prompts);
      assert.deepEqual(off.report, r.report);
    }
    assert.deepEqual(r.starts.filter(l => l.endsWith('-retry')),
      reason === 'provider_error' ? ['debate-mock-b-retry', 'reply-mock-b-retry'] : []);
    assert.deepEqual(r.report.debate.dropped, ['debate', 'replies'].map(stage => ({ stage, by: 'mock-b', reason, count: 1 })));
    assert.deepEqual(r.report.debate.replies, []);
    assert.equal(r.report.proposals[1].withdrawn, undefined);
  }
});

test('an empty reply list, broken JSON and an unsupported pass action have distinct records', async () => {
  for (const [reply, reason] of [
    [{ replies: [] }, null],
    ['{"replies":[', 'unreadable'],
    [{ replies: [{ id: 'A-1', action: 'pass' }] }, 'bad_action'],
  ]) {
    const r = await exchange('verified', { overrides: { 'reply-mock-a': reply } });
    assert.deepEqual(r.report.debate.dropped, reason ? [{ stage: 'replies', by: 'mock-a', reason, count: 1 }] : []);
    assert.deepEqual(r.report.debate.replies, []);
    assert.ok(!r.input('reply-mock-a-retry'));
    assert.doesNotMatch(r.input('build').user, /\(author\) - /);
    delivered(r, unknown);
  }
});
