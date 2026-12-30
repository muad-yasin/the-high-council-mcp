import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import './helpers/approved-session.js';
import { CANDIDATE_RUN } from '../src/run-revision.js';
import { openForHumanReview } from '../src/review-record.js';
import { reviewObligations } from '../src/owner-provenance.js';
import { anchorSentence } from '../src/anchor.js';
import { roundChoiceEntry } from '../src/overseer-rounds.js';
import { notDebatedNext } from '../src/escalation.js';
import { renderBoardHtml } from '../src/board-export.js';
import { setSpendFinish, setOutboundScan, RoundStopped, ExternalPause } from '../src/chain.js';
import { openObjectionsOf } from '../src/acceptance.js';
import { reportJsonShape, renderBoardMd } from '../src/report-shape.js';
import { scenario, FINAL_READ_OK, idOf, repeatOf, CRITERION, bareFailureOf, failureOf } from './helpers/layer-two-run.js';
import { objectionId } from '../src/objection-ids.js';

// Exercise the real panel, exchange, carry and finish paths with label-keyed answers.
const ajv = new Ajv2020({ allErrors: true, allowUnionTypes: true });
ajv.addKeyword({ keyword: 'x-stability', schemaType: 'string' });
const validate = ajv.compile(JSON.parse(readFileSync(new URL('../schemas/report-v1.json', import.meta.url))));
const critics = [['la', 1], ['lb', 1], ['lx', 2], ['lc', 3]];
const dispute = { enabled: true, stall_rounds: 2 };
const reportOf = result => JSON.parse(JSON.stringify(reportJsonShape({
  runId: 'r-l2', chain: 'fixture-l2', task: 't.md', taskText: 'x', result,
  config: { signoff: 'unanimous', seats: { critics: critics.map(([lab, layer]) => ({ lab, layer })) } },
})));
const A = idOf(5);
const B = { ...failureOf(5), problem: 'No back-off is specified.', quote: 'The worker' };
const b = objectionId('la', B);
const C = { ...bareFailureOf(3), problem: 'Every retry needs its own timeout.', quote: 'failed requests' };
const c = objectionId('lb', C);
const D = { ...bareFailureOf(5), problem: 'No retry queue capacity.', quote: 'worker retries' };
const d = objectionId('lb', D);
const quote = 'The worker retries failed requests';
const raise = (...failures) => JSON.stringify({ meets: false, criteria: [{ criterion: CRITERION, verdict: 'FAILED', evidence: 'Missing.' }], failures, verdict_line: 'no' });
const contest = on => ({ on, stance: 'contest', text: 'The passage covers it.', quote });
const support = on => ({ on, stance: 'support', text: 'It holds.' });
const post = (posts, ...news) => JSON.stringify({ posts, new_objections: news });
const withdraw = id => JSON.stringify({ replies: [{ id, action: 'withdraw', text: 'The passage answers it.', quote }] });
const review = (pass = 1) => ({
  ...FINAL_READ_OK,
  ...(pass === 2 ? { 'panel-2-la': raise(repeatOf(5), { ...B, relation: `continues ${b}` }) } : {}),
  [`ldebate-${pass}-lb`]: post([contest(A), support(b)], C),
  [`lreply-${pass}-la`]: withdraw(A),
  [`ldebate-${pass}-x2-la`]: post([contest(c)]),
  [`ldebate-${pass}-x2-lb`]: post([contest(b)], D),
  [`lreply-${pass}-x2-lb`]: withdraw(c),
  [`lreply-${pass}-x2-la`]: JSON.stringify({ replies: [{ id: b, action: 'keep', text: 'Still open.' }] }),
});
const run = async (label, { runExtra = {}, ...options } = {}, kind = 'spend') => {
  if (label) {
    if (kind === 'spend') setSpendFinish({ capName: null });
    else setOutboundScan({ finish: true });
  }
  try {
    const out = await scenario({ critics, extra: { dispute }, extraFailures: [B], overrides: review(), cutLabels: label ? [label] : [], ...options, runExtra: { runRevision: CANDIDATE_RUN, ...runExtra } });
    if (label) assert.equal(out.result.stop?.label, label);
    const report = reportOf(out.result);
    assert.ok(validate(report), JSON.stringify(validate.errors?.slice(0, 3)));
    return { ...out, report };
  } finally { setSpendFinish(null); setOutboundScan({}); }
};

const ids = rows => rows.map(o => o.id).sort();
const first = report => report.layer_debates?.find(r => r.pass === 1 && r.layer === 1);
const objection = (row, id) => row.objections.find(o => o.id === id);
const reason = 'The passage answers it.';

test('a later finish keeps the completed prefix, separates post and reply cuts, and commits no partial reply batch', async () => {
  const full = first((await run(null)).report);
  assert.deepEqual(full.rounds.map(r => [r.round, r.withdrawn, r.new_objections]), [[1, 1, 1], [2, 1, 1], [3, 0, 0]]);
  assert.equal(objection(full, A).reply.text, reason);
  for (const [phase, label, expected] of [['posts', 'ldebate-1-x2-lb', [b, c]], ['replies', 'lreply-1-x2-la', [b, c, d]]]) {
    const { result, report, prompts, served } = await run(label, { extra: { dispute, handoff: true } }, phase === 'posts' ? 'secret' : 'spend');
    const cut = first(report);
    assert.equal(cut?.cut, true);
    assert.deepEqual(cut.interrupted, { round: 2, phase });
    assert.deepEqual(cut.rounds, full.rounds.slice(0, 1));
    assert.deepEqual(objection(cut, A), objection(full, A));
    assert.equal(objection(cut, c).raised_in, 'ldebate-1-lb');
    assert.equal(objection(cut, c).reply, undefined);
    assert.equal(objection(cut, b).posts.length, phase === 'posts' ? 1 : 2);
    assert.equal(objection(cut, d)?.added_round, phase === 'posts' ? undefined : 2);
    assert.equal(served.includes('lreply-1-x2-lb'), phase === 'replies', 'even a returned sibling is not a settled reply batch');
    assert.deepEqual(ids(report.answer_back_replies.filter(r => r.effect === 'withdrawn_exchange')), [A]);
    assert.deepEqual(ids(report.severity.withdrawn), [A]);
    const obligations = reviewObligations(report);
    assert.deepEqual(ids(obligations.open), expected.slice().sort());
    assert.deepEqual(obligations.withdrawn.map(w => [w.id, w.pass, w.round, w.reason, w.verified]),
      [[A, 1, 1, reason, true]]);
    const { original } = obligations.withdrawn[0];
    assert.equal(original.problem, failureOf(5).problem);
    assert.equal(original.criterion, CRITERION);
    assert.ok(!obligations.open.some(row => row.id === A));
    assert.deepEqual(ids(report.dispute.open_objections), expected.sort());
    assert.deepEqual(ids(openObjectionsOf(report)), expected);
    assert.deepEqual(ids(openForHumanReview(result)), expected);
    assert.equal(anchorSentence(result.lastCritique?.failures), '');
    assert.equal(report.signed_text.open_objections, expected.length);
    assert.ok(report.dispute.open_objections.every(o => o.cut_off && o.first_raised_round === 1));
    assert.equal(report.ending_word, 'finish_chosen');
    assert.equal(result.passed, false);
    assert.ok(!prompts.has('dispute'));
    assert.ok(prompts.get('handoff').user.includes(C.problem));
    assert.ok(!prompts.get('handoff').user.includes(failureOf(5).problem));
    assert.ok(renderBoardMd({ runId: 'r-l2', result }).includes(`${expected.length} open objection`));
    assert.ok(!renderBoardHtml(report).includes(reason), 'the HTML board covers proposals');
  }
});

test('a judge can name and withdraw the same defect before a cut, even with no answer-back ledger', async () => {
  const { report } = await run('ldebate-1-x3-lb', { answerBack: false });
  const row = first(report);
  assert.equal(row?.rounds.length, 2);
  const closed = objection(row, c);
  assert.deepEqual([closed.raised_by, closed.added_round, closed.severity, closed.outcome], ['lb', 1, 3, 'withdrawn_argued']);
  assert.deepEqual([closed.reply.text, closed.reply.quote, closed.reply.round], [reason, quote, 2]);
  assert.equal(report.answer_back_replies, undefined);
  assert.deepEqual(reviewObligations(report).withdrawn.map(w => w.id).sort(), [A, c].sort());
  assert.deepEqual(ids(openObjectionsOf(report)), [b, d].sort());
});

test('without dispute, the same count can cover the wrong identities in the last critique', async () => {
  const { report } = await run('ldebate-2-x2-lb', { overrides: review(2), extra: {} });
  assert.equal(report.dispute, undefined);
  assert.deepEqual(ids(report.lastCritique.failures), [A, b].sort(), 'keep the previous critique as history');
  assert.equal(report.signed_text.open_objections, 2);
  assert.deepEqual(ids(openObjectionsOf(report)), [b, c].sort());
  assert.equal(report.signed_text.review.version, CANDIDATE_RUN.version);
  assert.deepEqual(ids(openForHumanReview(report)), [b, c].sort());
});

test('an external reply pause resumes with identical inputs, or explicitly finishes at that reply', async () => {
  const seat = ([lab, layer]) => ({ lab, layer, maxTokens: 3000, model: 'mock-review-fixture', provider: lab === 'la' ? 'external' : 'mock' });
  const config = { name: 'fixture-l2', criteria: [CRITERION], maxRounds: 1, signoff: 'unanimous', answer_back: { enabled: true }, dispute,
    seats: { builder: seat(['writer']), reviser: seat(['writer']), critics: critics.map(seat) } };
  const label = 'lreply-1-x2-la';
  const options = { runExtra: { config } };
  let paused;
  await assert.rejects(run(null, { ...options, cutLabels: [label] }), err => {
    paused = err;
    return err instanceof ExternalPause && err.label === label;
  });
  const resumed = await run(null, options);
  for (const [stage, sent] of paused.prompts) assert.deepEqual(resumed.prompts.get(stage), sent, stage);
  const cut = await run(label, options);
  assert.deepEqual(first(cut.report)?.rounds, first(resumed.report).rounds.slice(0, 1));
  assert.deepEqual(ids(openObjectionsOf(resumed.report)), [b, d].sort());
  assert.deepEqual(ids(openObjectionsOf(cut.report)), [b, c, d].sort());
});

test('an incomplete exchange leaves the send-back disposition pending even after posts', async () => {
  const { report } = await run('lreply-1-x2-la');
  assert.ok(first(report)?.cut);
  const disposition = (row, signoff = null) => notDebatedNext({ id: b }, { pass: 1 }, { layerDebates: [{ ...row, pass: 2 }], escalatedSignoff: signoff });
  assert.equal(disposition(first(report)), 'pending');
  assert.equal(disposition(first(report), { pass: 3 }), 'standing_dissent');
  assert.equal(disposition(first((await run(null)).report)), 'debated_after_send_back');
});

const gap = key => Object.fromEntries(['', '-reask1', '-reask2', '-solo'].map(end => [`panel-1-${key}${end}`, 'unreadable']));
const D1 = { ...D, severity: 3 };
const added = objectionId('la', C);
const carried = (old = 3, severity = 3) => ({
  extraFailures: [], l1Severity: old,
  overrides: { ...FINAL_READ_OK, ...gap('lb'),
    'panel-2-lb': raise({ ...D1, relation: 'new' }),
    'ldebate-2-la': post([support(d)], { ...C, severity }),
    'ldebate-2-lb': post([support(A)]),
  },
});

const overruled = {
  critics, extra: { dispute, handoff: true }, l1Severity: 3, extraFailures: [],
  overrides: { ...FINAL_READ_OK, ...gap('lc'),
    // A gets no post, so the unchanged draft is debated again. C sits on a clean sign-off.
    'ldebate-1-lb': post([], C), 'ldebate-1-x2-la': post([support(c)]),
    'panel-1-lx': JSON.stringify({ ...JSON.parse(FINAL_READ_OK['final-read-lc']),
      rulings: [{ id: c, ruling: 'overrule', reason: 'The owner already specified it.' }] }),
  },
};

test('a signed, carried own objection already closed by layer two cannot reopen at a cut or on completion', async () => {
  let choice;
  await assert.rejects(run(null, overruled), err => {
    if (!(err instanceof RoundStopped) || err.stop.layer !== 3 || err.stop.why !== 'unheard') return false;
    choice = roundChoiceEntry(err.stop, 'continue', { maxOverseerRounds: 3, layerRevisions: { 1: 7, 2: 5 } });
    return true;
  });
  const resumed = { ...overruled, runExtra: { roundChoices: [choice] } };
  const { report, prompts } = await run('ldebate-2-lb', resumed);
  const old = report.panelVerdicts.find(v => v.lab === 'lb' && v.round === 1);
  assert.ok(old.defect_named && old.verdict === 'signed_off');
  assert.ok(report.panelVerdicts.some(v => v.lab === 'lb' && v.cut && v.carried));
  const ruling = report.layers.find(l => l.layer === 2).rulings_in_call.find(o => o.id === c);
  assert.deepEqual([ruling.outcome, ruling.stays_open], ['overruled', false]);
  assert.deepEqual(ids(openObjectionsOf(report)), [A]);
  assert.ok(!prompts.get('handoff').user.includes(C.problem));
  const complete = await run(null, resumed);
  assert.ok(!complete.result.handoff.includes(C.problem));
  const fresh = await run('ldebate-2-x2-lb', { ...resumed, overrides: { ...resumed.overrides, 'ldebate-2-lb': post([support(A)], D) } });
  assert.deepEqual(ids(openObjectionsOf(fresh.report)), [A, d].sort());
  assert.equal(fresh.report.dispute.open_objections.find(o => o.id === d).cut_off, true);
});

test('the first raise and a real addition to a carried objecting verdict each count once through a floor change', async () => {
  const high = carried(5, 5);
  const { report, prompts } = await run(null, { ...high, runExtra: { ladderSteps: [{ pass: 3, floor: 3, at: '2026-10-30T00:00:00Z' }] } });
  assert.ok(report.panelVerdicts.some(v => v.lab === 'la' && v.carried && v.verdict === 'objected' && v.exchange_changed));
  assert.ok(prompts.get('revise-2').user.includes(added));
  const ledger = prompts.get('panel-3-lc').user;
  assert.ok(ledger.includes(added) && ledger.includes(C.problem));
  assert.ok(ledger.includes(A));
  const raised = report.dispute.open_objections.filter(f => f.lab === 'la');
  assert.deepEqual(raised.map(o => [o.id, o.first_raised_round]).sort(), [[A, 1], [added, 2]].sort());
  const tagged = await run('panel-3-la', { ...high, runExtra: { retags: [{ pass: 3, id: added, severity: 3, reason: 'The timeout is optional.' }] } });
  assert.deepEqual(tagged.result.severityRun.retags.map(r => [r.id, r.from, r.to]), [[added, 5, 3]]);
});

test('the middle layer receives the new, lower-rated issue after the carried objector withdraws the old one', async () => {
  const low = carried(5, 3);
  const { report, prompts } = await run(null, { ...low, overrides: { ...low.overrides, 'ldebate-2-lb': post([contest(A)]),
    'lreply-2-la': withdraw(A), 'ldebate-2-x2-lb': post([support(added)]) } });
  const input = prompts.get('panel-2-lx').user;
  assert.ok(input.includes(added) && input.includes(C.problem));
  const row = report.layers.find(l => l.round === 2 && l.layer === 2);
  assert.deepEqual(ids(row.rulings_in_call), [added, d].sort());
  assert.deepEqual(ids(report.severity.withdrawn), [A]);
});

test('a historic run and an ordinary complete exchange keep the existing presentation', async () => {
  const old = await run(null, { runExtra: { runRevision: null } });
  const current = await run(null);
  assert.deepEqual(first(current.report), first(old.report));
  assert.equal(old.report.signed_text.review, undefined);
  assert.deepEqual(ids(openObjectionsOf(old.report)), [b, d].sort());
  await assert.rejects(run(null, { runExtra: { runRevision: { ...CANDIDATE_RUN } } }), /Unsupported run revision/);
});

test('a carried clean sign-off keeps its own new concern separate from what stood before', async () => {
  const others = [['la', 1], ['lb', 1], ['lt', 1], ['lx', 2], ['lc', 3]];
  const options = {
    critics: others, l1Severity: 3, extraFailures: [], extra: { dispute, maxOverseerRounds: null, layerRevisions: null },
    overrides: { ...FINAL_READ_OK, ...gap('lt'), 'ldebate-1-lb': post([support(A)], C),
      'panel-2-lt': raise({ ...D, relation: 'new' }), 'ldebate-2-lb': post([support(objectionId('lt', D))], D) },
  };
  const cut = await run('panel-2-lt', options);
  assert.deepEqual(ids(openForHumanReview(cut.result)), [A, c].sort());
  assert.ok(cut.report.dispute.open_objections.every(o => o.first_raised_round === 1 && !o.cut_off));
  const { report, prompts } = await run(null, { ...options, runExtra: { ladderSteps: [{ pass: 3, floor: 3, at: '2026-10-30T00:00:00Z' }] } });
  const carriedRow = report.panelVerdicts.find(v => v.lab === 'lb' && v.round === 2);
  assert.ok(carriedRow.carried && carriedRow.exchange_changed && carriedRow.verdict === 'signed_off' && carriedRow.defect_named);
  const ledger = prompts.get('panel-3-lc').user;
  assert.ok(ledger.includes(`${c}, raised by lb (layer 1) in round 1`));
  assert.ok(ledger.includes(`${d}, raised by lb (layer 1) in round 2`));
  assert.deepEqual(report.dispute.open_objections.filter(f => f.id === d).map(f => [f.lab, f.first_raised_round]), [['lb', 2]]);
});

test('the closing summary and acceptance agree on a first-pass cut even when the previous critique is absent', async () => {
  const { result, report } = await run('ldebate-1-x2-lb', { extra: {} });
  assert.equal(report.lastCritique, null);
  assert.deepEqual(ids(openForHumanReview(result)), [b, c].sort());
  assert.deepEqual(ids(openObjectionsOf(report)), [b, c].sort());
  assert.equal(anchorSentence(result.lastCritique?.failures), '');
  const old = { lastCritique: { failures: [{ id: A }, { id: b }] }, dispute: { open_objections: [{ id: A, closed_by: 'final_read' }, { id: b }] } };
  assert.deepEqual(ids(openForHumanReview(old)), [b]);
  assert.deepEqual(ids(openObjectionsOf(old)), [b]);
  report.signed_text.review.open.pop();
  assert.throws(() => openObjectionsOf(report), /incomplete closing review/);
});

test('withdrawal of the stated defect cannot approve a different, unrated FAILED row', async () => {
  for (const linked of [true, false]) {
    const issue = { ...failureOf(5), criterion: linked ? CRITERION : 'Another independent issue.' };
    const id = objectionId('la', issue);
    const { result, served, report } = await run(null, {
      extra: { dispute, signoff_table: { required: true } },
      overrides: { ...FINAL_READ_OK, 'panel-1-la': raise(issue),
        'ldebate-1-lb': post([contest(id)]), 'lreply-1-la': withdraw(id) },
    });
    assert.equal(result.passed, linked);
    assert.ok(first(report), 'the judge kept the right to argue its own objection');
    assert.equal(objection(first(report), id).outcome, 'withdrawn_argued');
    assert.deepEqual(served.filter(l => l.startsWith('panel-1-la')), ['panel-1-la']);
    const v = result.panelVerdicts.find(v => v.lab === 'la');
    assert.equal(v.verdict, linked ? 'signed_off' : 'unheard');
    assert.equal(!!v.exchange_cleared, linked);
  }
});
