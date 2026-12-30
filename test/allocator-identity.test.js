// Paid extra work must have a single approved target. No call leaves this process.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isOfflineMockChain, pickContestedCriterion, runChain, setCache, setPromptSpy } from '../src/chain.js';
import { promptHashOf } from '../src/cache-integrity.js';
import { reportJsonShape } from '../src/report-shape.js';
import { tableOptions } from '../src/near-json.js';

const labels = ['List owners.', 'Export photos locally.'];
const vote = (lab, ...refs) => ({ seat: { provider: 'mock', model: 'judge', lab },
  critique: { failures: refs.map(criterion => ({ criterion })) } });
const allocation = (refs, list = labels) =>
  pickContestedCriterion(refs.map((items, i) => vote('lab-' + i, ...items)), list);

test('one vote per seat on its own list, with approved order deciding tied splits', () => {
  const [, title] = labels;
  const a = vote('a', 'C2', title);
  const input = [a, a, vote('b', title)];
  const saved = structuredClone(input);
  assert.equal(pickContestedCriterion(input, labels), null);
  const split = pickContestedCriterion([...input, vote('c')], labels);
  assert.deepEqual(split, { criterion: title, criterionId: 'C2', failedBy: ['a', 'b'], votingCount: 3, score: 1 });
  assert.deepEqual(input, saved);
  assert.equal(allocation([['C2'], []], [...labels].reverse()).criterion, labels[0]);
  for (const refs of [['C1', 'C2'], ['C2', 'C1']]) assert.equal(allocation([refs, []]).criterionId, 'C1');
  const sameTitle = [title, title];
  assert.equal(allocation([[title], []], sameTitle), null);
  assert.equal(allocation([['C2'], []], sameTitle).criterionId, 'C2');
  const different = allocation([['C2'], ['C1']], sameTitle);
  assert.equal(different.criterionId, 'C1');
  assert.deepEqual(different.failedBy, ['lab-1']);
});

test('unlisted or ambiguous prose never authorizes extra work when a list exists', () => {
  for (const name of ['C1. Export photos locally.', 'C3', 'c2', 'C02', '**C2**', 'C2:', 'C2.',
    'Keep all photos on the same device.', 'Sort photos by year.', 'Export photos remotely.']) {
    assert.equal(allocation([[name], []]), null, name);
  }
  const old = [vote('a', '4. Export photos locally.'), vote('b', 'export photos locally'), vote('c')];
  for (const list of [undefined, []]) {
    const picked = pickContestedCriterion(old, list);
    assert.deepEqual(picked.failedBy, ['a', 'b']);
    assert.equal(picked.criterion, labels[1]);
    assert(!('criterionId' in picked));
  }
});

const met = (criterion, evidence = 'x') => ({ criterion, verdict: 'MET', evidence });
async function exercise({ failures = [null, null], rows, list = labels, kinds = ['checkable', 'checkable'],
  serial = false, dispute = false } = {}) {
  const c = JSON.parse(readFileSync(new URL('../chains/mock-unanimous.json', import.meta.url), 'utf8'));
  if (serial) delete c.signoff;
  else c.allocator = { enabled: true, tools: [{ tool: 'grep_repo', keywords: ['photos'] }] };
  if (dispute) { c.maxRounds = 1; c.dispute = { enabled: true, stall_rounds: 3 }; }
  c.criteria_kinds = { enabled: true };
  c.criteria = list.map((criterion, i) => ({ criterion, kind: kinds[i], check: 'look for explicit text', on: 'plan' }));
  const prompts = new Map(), replies = new Map(), tools = [];
  c.verify = { runTool(name) { tools.push(name); return { ok: true }; } };
  assert(isOfflineMockChain(c));
  setPromptSpy(p => prompts.set(p.label, p));
  setCache({ get(label) {
    const p = prompts.get(label);
    if (!p || !(serial ? label === 'critique-1' : label.startsWith('panel-1-'))) return null;
    const value = failures[label.endsWith('-b') ? 1 : 0];
    const criteria = rows ?? [met('C1'), { criterion: value ?? 'C2', verdict: value ? 'FAILED' : 'MET', evidence: 'x' }];
    const text = JSON.stringify({ meets: !value, criteria,
      failures: value ? [{ criterion: value, problem: 'missing export example', fix: 'supply one' }] : [] });
    replies.set(label, text);
    return { text, promptHash: promptHashOf(p.system, p.user), usage: { input: 1, output: 1 }, usd: 0 };
  } });
  try {
    const result = await runChain({ config: c, request: 'Write a photo organizer plan.', log() {} });
    const report = reportJsonShape({ runId: 'r', chain: c.name, task: 't', result });
    assert.equal(replies.size, serial ? 1 : 2);
    assert.equal(report.totals.usd, 0);
    for (const [label, text] of replies) {
      const stage = result.stages.find(s => s.label === label);
      assert(stage.cached);
      assert.equal(stage.text, text);
    }
    const warnings = report.criteria_met_without_evidence.filter(w => w.round === 1).map(w => w.criterion);
    const targets = report.allocator?.targetedRounds ?? [];
    const calls = result.stages.filter(s => s.label.startsWith('allocator-'));
    assert.equal(targets.length, calls.length);
    return { targets, warnings, tools, report, draft: result.deliverable, prompt: prompts.get('allocator-1')?.user };
  } finally { setCache(null); setPromptSpy(null); }
}

test('the actual mock panel agrees across spellings and buys no extra revision', async () => {
  const [, title] = labels;
  for (const pair of [[title, title], ['C2', title], [title, 'C2'], ['C2', 'C2']]) {
    const r = await exercise({ failures: pair });
    assert.deepEqual(r.targets, []);
    assert.deepEqual(r.tools, []);
    assert.equal(r.prompt, undefined);
    assert.deepEqual(r.warnings, [labels[0], labels[0]]);
  }
});

test('the same true split targets the approved requirement and tool either way', async () => {
  const byId = await exercise({ failures: ['C2', null] });
  const byTitle = await exercise({ failures: [labels[1], null] });
  for (const r of [byId, byTitle]) {
    assert.equal(r.targets.length, 1);
    assert.equal(r.targets[0].criterion, labels[1]);
    assert.equal(r.targets[0].criterionId, 'C2');
    assert.deepEqual(r.tools, ['grep_repo']);
    assert.match(r.prompt, /C2\. Export photos locally\./);
    assert.equal(r.warnings.length, 3);
  }
  assert.deepEqual(byId.targets, byTitle.targets);
  assert.equal(byId.prompt, byTitle.prompt);
});

for (const serial of [false, true]) {
  test((serial ? 'rotating critic' : 'panel') + ' uses the bound kind, never the row position', async () => {
    const times = serial ? 1 : 2;
    const cases = [
      { ids: ['C2', 'C1'], titles: [labels[1], labels[0]], expected: [labels[0], labels[1]] },
      { ids: ['C2'], titles: [labels[1]], expected: [labels[1]] },
      { ids: ['C2', 'C2', 'C1'], titles: [labels[1], 'C2', labels[0]], expected: [labels[0]] },
      { ids: ['C1', 'C2', 'C2'], titles: [labels[0], 'C2', labels[1]], expected: [labels[0]] },
    ];
    for (const { ids, titles, expected } of cases) {
      for (const names of [ids, titles]) {
        const r = await exercise({ serial, rows: names.map(k => met(k)) });
        assert.deepEqual(r.warnings.sort(), Array(times).fill(expected).flat().sort());
      }
    }
    for (const kinds of [['checkable', 'judgement'], ['judgement', 'checkable']]) {
      const list = [labels[1], labels[1]];
      const r = await exercise({ serial, list, kinds, rows: [met('C2'), met('C1')] });
      assert.deepEqual(r.warnings, Array(times).fill(list[0]));
      const proved = kinds[0] === 'checkable' ? 'C1' : 'C2';
      const other = proved === 'C1' ? 'C2' : 'C1';
      const ok = await exercise({ serial, list, kinds, rows: [met(other), met(proved, 'See the export example.')] });
      assert.deepEqual(ok.warnings, []);
    }
  });
}

test('a standing dissent retains the exact label beside its approved title', async () => {
  const r = await exercise({ dispute: true, failures: ['C2', 'C2'] });
  const objections = r.report.dispute.open_objections;
  assert.equal(objections.length, 2);
  assert(objections.every(o => o.criterion === 'C2' && o.criterion_title === labels[1]));
  assert.match(r.draft, /### C2\nRequirement — Export photos locally\./);
  const original = JSON.stringify({ criteria: [met('C1'), met('C2')] });
  assert.deepEqual(tableOptions(original, { criteria: [labels[1], labels[1]], rows: [1, 2] }).expand, []);
});
