// 3 Nov 2026 (owner's pick "Auto + handler tool": "At a pause, the handler gets the MCP repair tool for cases that need judgment: ... a paraphrased row"; "Everything else is re-asked as today"): a sign-off whose table is
// complete but that row matching cannot read pauses for a repair (kind table_rows) instead of being re-asked. The repair may only set a row's criterion text to the exact text of the criterion at its position; writing the
// original back is a decline, read as before (the seat is re-asked). Stubbed OpenRouter seats with a fake key; synthetic shapes (run output never enters the repo). The new functions are imported inside each test, so on a
// tree without them each test fails on its own rather than the file failing to load.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChain, setBudget, setCache, setRepairPauses, ExternalPause } from '../src/chain.js';
import { makeStageCache } from '../src/stage-cache.js';
import { setAsideOriginal } from '../src/near-json.js';

const C = ['The plan states its assumptions about the venue.', 'Every step names who does it and by when.', 'The budget adds up and names its sources.'];
const retype = c => c.replace(/^\S+/, 'Restated');
const row = (criterion, verdict = 'MET') => ({ criterion, verdict, evidence: 'The draft covers it.' });
// complete, in order, but rows 2 and 3 carry each other's words: no position fits, so neither the text match nor position reads it
const SWAPPED = { meets: true, criteria: [row(retype(C[0])), row(retype(C[2])), row(retype(C[1]))], failures: [], verdict_line: 'All criteria met.' };
const EXACT = { meets: true, criteria: C.map(c => row(c)), failures: [], verdict_line: 'All criteria met.' };
const A = { provider: 'openrouter', model: 'openai/gpt-6.1-sol', maxTokens: 20000, lab: 'seat-a' };
const LABEL = 'panel-1-seat-a';
const FP = 'fingerprint-table-pause';
const config = { name: 'table-pause', signoff: 'unanimous', maxRounds: 1, criteria: C, signoff_table: { required: true }, seats: { critics: [A] } };

async function withStub(replyFor, fn) {
  const had = process.env.OPENROUTER_API_KEY; process.env.OPENROUTER_API_KEY = 'sk-or-test-not-a-key';
  setRepairPauses(true);
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { const body = JSON.parse(opts.body); calls.push(body.model); return { ok: true, json: async () => ({ model: body.model, choices: [{ message: { content: replyFor(calls.length) }, finish_reason: 'stop' }], usage: { prompt_tokens: 30, completion_tokens: 20 } }) }; };
  try { return await fn(calls); } finally { globalThis.fetch = original; setCache(null); setBudget(null); setRepairPauses(false); if (had === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = had; }
}
const onStageFor = dir => s => { if (s.cached) return; writeFileSync(join(dir, `${s.label}.usage.json`), JSON.stringify({ provider: s.provider, model: s.model, usage: s.usage, usd: s.usd, ms: s.ms, inputsFingerprint: FP, promptHash: s.promptHash })); writeFileSync(join(dir, `${s.label}.md`), s.text); };
async function sitting(dir) {
  setCache(makeStageCache({ dir, fingerprint: FP }));
  try { return await runChain({ request: 'Plan a bake sale.', config, draft: 'REVISED MOCK DELIVERABLE', log: () => {}, onStage: onStageFor(dir) }); } catch (e) { return e; }
}
const pauseOnDisk = (dir, err) => setAsideOriginal({ runDir: dir, label: err.label, promptHash: err.promptHash, fingerprint: FP, kind: err.repair.kind, criteria: err.repair.criteria, rows: err.repair.rows });   // what the CLI does

// One assertion per test (C&C, units 4 to 8): each fails on its own on the tree without the table pause (red tree 5); T-2's refusals also on the known-bad tree whose check accepts anything (KB-5).
const summary = (err, calls) => (err instanceof ExternalPause && err.repair ? { pause: true, label: err.label, kind: err.repair.kind, criteria: err.repair.criteria, rows: err.repair.rows, calls: calls.length } : { pause: false, passed: err?.passed ?? null, calls: calls.length });

// A complete table refused by each guard of src/criteria-ledger.js byPosition (C&C: one test per guard) pauses for a TABLE repair; the criteria and the unmatched rows are carried; the seat is not re-asked.
const GUARD_CASES = [
  ['G2 (rows 2 and 3 carry each other\'s words)', SWAPPED, [1, 2, 3]],
  ['G3 (row 1 says it is criterion 2)', { ...SWAPPED, criteria: [row(`2. ${retype(C[0])}`), row(retype(C[1])), row(retype(C[2]))] }, [1, 2, 3]],
  ['G4 (row 1 is the exact text of criterion 2)', { ...SWAPPED, criteria: [row(C[1]), row(retype(C[0])), row(retype(C[2]))] }, [1, 3]],
  ['G5 (row 2 is shorter than 12 characters)', { ...SWAPPED, criteria: [row(retype(C[0])), row('Owner, date'), row(retype(C[2]))] }, [1, 2, 3]],
];
for (const [i, [name, reply, rows]] of GUARD_CASES.entries()) {
  test(`T-1${'abcd'[i]} a complete table refused by ${name} pauses for a table repair (kind table_rows, the criteria and rows ${rows.join(', ')} carried), not a re-ask`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'table-pause-'));
    await withStub(() => JSON.stringify(reply), async calls => {
      const err = await sitting(dir);
      assert.deepEqual(summary(err, calls), { pause: true, label: LABEL, kind: 'table_rows', criteria: C, rows, calls: 1 });
    });
  });
}

// The table check (src/near-json.js tableRowsAcceptance), one case per test. SWAPPED's pause flags all three rows (T-1a), so every case below passes them (4 Nov 2026: the check takes the flagged rows).
const ORIG = JSON.stringify(SWAPPED);
const ALL_FLAGGED = [1, 2, 3];
const withRows = rows => JSON.stringify({ ...SWAPPED, criteria: rows });
const CHECK_CASES = [
  ['refuses an unverified retyping, even if the replacement is exact', withRows([row(C[0]), SWAPPED.criteria[1], SWAPPED.criteria[2]]), false],
  ['takes no change at all (a decline)', ORIG, { ok: true, changed: [] }],
  ['refuses a changed verdict', withRows([row(C[0], 'FAILED'), SWAPPED.criteria[1], SWAPPED.criteria[2]]), false],
  ['refuses changed evidence', withRows([{ ...row(C[0]), evidence: 'Other evidence.' }, SWAPPED.criteria[1], SWAPPED.criteria[2]]), false],
  ['refuses another criterion\'s text in a row', withRows([SWAPPED.criteria[0], row(C[2]), SWAPPED.criteria[2]]), false],
  ['refuses two rows swapped', withRows([SWAPPED.criteria[0], SWAPPED.criteria[2], SWAPPED.criteria[1]]), false],
  ['refuses a row removed', withRows([SWAPPED.criteria[0], SWAPPED.criteria[1]]), false],
  ['refuses a failure added', JSON.stringify({ ...SWAPPED, failures: [{ criterion: C[1], problem: 'p' }] }), false],
  ['refuses a changed verdict flag', JSON.stringify({ ...SWAPPED, meets: false }), false],
];
for (const [i, [name, repaired, expected]] of CHECK_CASES.entries()) {
  test(`T-2${'abcdefghi'[i]} the table check ${name}`, async () => {
    const N = await import('../src/near-json.js');
    const got = typeof N.tableRowsAcceptance === 'function' ? N.tableRowsAcceptance(ORIG, repaired, C, ALL_FLAGGED) : null;
    if (expected === false) assert.equal(got?.ok, false, `refused (got ${JSON.stringify(got)})`);
    else assert.deepEqual(got, expected);
  });
}
test('T-2j acceptanceFor picks the table check for a table pause', async () => {
  const N = await import('../src/near-json.js');
  const numbered = withRows([row('C1'), SWAPPED.criteria[1], SWAPPED.criteria[2]]);
  const canonical = withRows([row(C[0]), SWAPPED.criteria[1], SWAPPED.criteria[2]]);
  // An old pause that named a valid ID can still be resolved to the exact text. No retyping on faith.
  assert.deepEqual(N.acceptanceFor({ kind: 'table_rows', criteria: C, rows: ALL_FLAGGED }, numbered, canonical), { ok: true, changed: [1] });
});
// 4 Nov 2026 (C&C's review of unit 6): a table pause record with no rows list, or an empty one, refuses every answer, a decline included (fail closed: the marker sits in a project-writable file).
test('T-2l a table pause record with no rows list refuses even a decline', async () => {
  const N = await import('../src/near-json.js');
  assert.equal(N.acceptanceFor({ kind: 'table_rows', criteria: C }, ORIG, ORIG).ok, false);
});
test('T-2m a table pause record with an empty rows list refuses even a decline', async () => {
  const N = await import('../src/near-json.js');
  assert.equal(N.acceptanceFor({ kind: 'table_rows', criteria: C, rows: [] }, ORIG, ORIG).ok, false);
});
test('T-2k acceptanceFor keeps the punctuation check for a near-JSON pause', async () => {
  const N = await import('../src/near-json.js');
  assert.equal(typeof N.acceptanceFor === 'function' ? N.acceptanceFor({ kind: 'near_json' }, '{"a": [1}', '{"a": [1]}').ok : null, true);
});

test('T-3 a decline is taken once, leaving a mismatched sign-off unresolved without buying another call', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'table-decline-'));
  await withStub(n => JSON.stringify(n === 1 ? SWAPPED : EXACT), async calls => {
    const first = await sitting(dir);
    const firstKind = first instanceof ExternalPause ? first.repair?.kind : null;
    if (firstKind === 'table_rows') { pauseOnDisk(dir, first); writeFileSync(join(dir, `${LABEL}.md`), first.repair.original); }
    const second = firstKind === 'table_rows' ? await sitting(dir) : null;
    assert.deepEqual({ firstKind, secondPaused: second instanceof ExternalPause, passed: second?.passed ?? null, calls: calls.length }, { firstKind: 'table_rows', secondPaused: false, passed: false, calls: 1 });
  });
});

// Item 194 supersedes position as authority for a sign-off (formerly T-4 accepted a paraphrase).
test('T-4 a short ambiguous paraphrase cannot be made authoritative through a hand-written table repair', async () => {
  const PARAPHRASED = { meets: true, criteria: [row(retype(C[0])), row('Owner, date'), row(retype(C[2]))], failures: [], verdict_line: 'All criteria met.' };
  const dir = mkdtempSync(join(tmpdir(), 'table-repair-'));
  await withStub(() => JSON.stringify(PARAPHRASED), async calls => {
    const first = await sitting(dir);
    const firstKind = first instanceof ExternalPause ? first.repair?.kind : null;
    if (firstKind === 'table_rows') { pauseOnDisk(dir, first); writeFileSync(join(dir, `${LABEL}.md`), JSON.stringify({ ...PARAPHRASED, criteria: [PARAPHRASED.criteria[0], row(C[1]), PARAPHRASED.criteria[2]] })); }
    const second = firstKind === 'table_rows' ? await sitting(dir) : null;
    assert.deepEqual({ firstKind, passed: second?.passed ?? null, calls: calls.length }, { firstKind: 'table_rows', passed: null, calls: 1 });
    assert.ok(second instanceof ExternalPause);
    assert.match(second.repair.refusal, /row 2/);
  });
});

test('T-5 the real CLI says what a table pause is: the terminal line names a sign-off table (not "almost JSON") and the NEEDS file is the table request', () => {
  const cli = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src/cli.js');
  const work = mkdtempSync(join(tmpdir(), 'table-pause-cli-'));
  mkdirSync(join(work, 'tasks')); mkdirSync(join(work, 'chains'));
  writeFileSync(join(work, 'tasks', 't.md'), '# A plan\n\nPlan a small bake sale.\n');
  // two criteria that differ only in their first word: mock-retyped-table replaces first words, so its rows fit both and the complete table cannot be read
  writeFileSync(join(work, 'chains', 'table-pause-cli.json'), JSON.stringify({ name: 'table-pause-cli', description: 'Test: a complete table that cannot be read.', maxRounds: 2, signoff: 'unanimous', signoff_table: { required: true }, criteria: ['Alpha names the venue, the date and the stand layout.', 'Omega names the venue, the date and the stand layout.', 'The budget adds up and names its sources.'], seats: { builder: { provider: 'mock', model: 'mock-builder' }, reviser: { provider: 'mock', model: 'mock-builder' }, critics: [{ provider: 'mock', model: 'mock-retyped-table', lab: 'rt' }] } }));
  const p = spawnSync(process.execPath, [cli, '--chain', 'table-pause-cli', '--task', 'tasks/t.md'], { cwd: work, env: { PATH: process.env.PATH, HOME: work }, encoding: 'utf8', timeout: 60_000 });
  const run = join(work, 'runs', readdirSync(join(work, 'runs'))[0]);
  const needs = (() => { try { return readFileSync(join(run, 'NEEDS-panel-1-rt.md'), 'utf8').split('\n')[0]; } catch { return null; } })();
  // CHANGED ACCEPTED TEST (0.8.5): OLD: every pause needs an edit. NEW: an ambiguous label must remain unchanged.
  assert.deepEqual({ exit: p.status, line: /PAUSED: stage "panel-1-rt" got a sign-off table whose rows could not be matched to the criteria\. Keep an ambiguous label unchanged\./.test(p.stdout), needs }, { exit: 3, line: true, needs: '# Repair needed: panel-1-rt (a sign-off table)' }, p.stdout.slice(-600));
});

// 4 Nov 2026 (C&C's review of unit 6): the hand path is as narrow as the MCP tool. G4's pause flags rows 1 and 3 (row 1 holds criterion 2's exact text, so criterion 2 has its row); a reply written by hand that sets row 2's
// criterion text to criterion 2 would give that criterion a second row. The stage cache checks it with the shared check, refuses it, keeps it in originals/ and writes the reason into the marker; the run pauses again.
test('T-6 a hand-written repair that changes a row the pause did not flag is refused by the stage cache (the reason is in the marker)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'table-pause-hand-'));
  const g4 = GUARD_CASES[2][1];
  const byHand = JSON.stringify({ ...g4, criteria: [g4.criteria[0], { ...g4.criteria[1], criterion: C[1] }, g4.criteria[2]] });
  await withStub(() => JSON.stringify(g4), async () => {
    pauseOnDisk(dir, await sitting(dir));
    writeFileSync(join(dir, `${LABEL}.md`), byHand);
    await sitting(dir);
  });
  // CHANGED ACCEPTED TEST (0.8.4 apply, recorded state): OLD: `...names only rows 1, 3, the criteria the table left without a row`. NEW: `...names only rows 1, 3, where the row's words did not fit the criterion at that position` (K5). WHY: the reviewed refusal of src/near-json.js:87.
  assert.equal(JSON.parse(readFileSync(join(dir, `${LABEL}.repair.json`), 'utf8')).refusal, "row 2's criterion text may not change: this pause names only rows 1, 3, where the row's words did not fit the criterion at that position");
});

test('a table repair cannot restore a verdict on a contrary requirement or an explicit different id', async () => {
  const { acceptanceFor } = await import('../src/near-json.js');
  const reply = criterion => JSON.stringify({ ...EXACT, criteria: [row(criterion)] });
  for (const [criterion, other] of [
    ['Never send private drafts to the public board', 'Send private drafts to the public board'],
    ['The service permits a maximum of 20', 'The service permits a maximum of 2'],
    ['The rate is at most three per hour', 'The rate is at least three per hour'],
    ['Only allow the administrator to publish', 'C2. Only allow the administrator to publish'],
  ]) {
    const marker = { kind: 'table_rows', rows: [1], criteria: [criterion] };
    const original = reply(other);
    assert.deepEqual(acceptanceFor(marker, original, original), { ok: true, changed: [] });
    assert.equal(acceptanceFor(marker, original, reply(criterion)).ok, false, other);
  }
});

test('a saved table repair must preserve the identity of the destination as well as the original', async t => {
  const { acceptRepair, tableRowsAcceptance } = await import('../src/near-json.js');
  const original = JSON.stringify({ ...EXACT, criteria: [row('C1'), row('C2')] });
  for (const [titles, ok] of [
    [['C2', 'C1'], false],
    [['C1 The plan names an owner', 'C2 The plan has a rollback'], true],
    [['Keep copies.', 'Keep copies.'], false],
  ]) {
    const text = JSON.stringify({ ...EXACT, criteria: titles.map(title => row(title)) });
    const path = mkdtempSync(join(tmpdir(), 'saved-labels-'));
    t.after(() => rmSync(path, { recursive: true, force: true }));
    const answer = join(path, LABEL + '.md');
    writeFileSync(answer, original);
    const usage = JSON.stringify({ usd: 0.01, promptHash: 'first', inputsFingerprint: FP });
    writeFileSync(join(path, LABEL + '.usage.json'), usage);
    setAsideOriginal({ runDir: path, label: LABEL, promptHash: 'first', fingerprint: FP,
      kind: 'table_rows', criteria: titles, rows: [1, 2] });
    writeFileSync(answer, text);
    acceptRepair(path, LABEL);
    const cache = makeStageCache({ dir: path, fingerprint: FP });
    if (ok) assert.equal(cache.get(LABEL, 'first').text, text);
    else assert.throws(() => cache.get(LABEL, 'first'), { code: 'UNBOUND_TABLE_REPAIR', controlFlow: true });
    assert.equal(tableRowsAcceptance(original, text, titles, [1, 2]).ok, ok);
    assert.equal(readFileSync(answer, 'utf8'), text);
    assert.equal(readFileSync(join(path, 'originals', LABEL + '.1.md'), 'utf8'), original);
    assert.equal(readFileSync(join(path, LABEL + '.usage.json'), 'utf8'), usage);
  }
});

test('restoring an old numbered row does not make a contradiction authoritative on replay', async () => {
  const { acceptRepair } = await import('../src/near-json.js');
  const C1 = 'Allow at most 3 retries and 30 seconds';
  for (const [source,canRead] of [['C1: Allow at most 30 retries and 3 seconds', false], ['C1', true]]) {
    const dir = mkdtempSync(join(tmpdir(), 'old-repair-'));
    const original = JSON.stringify({ ...EXACT, criteria: [row(source)] });
    const text = JSON.stringify({ ...EXACT, criteria: [row(C1)] });
    const path = join(dir, LABEL + '.md');
    writeFileSync(path, original);
    const usage = JSON.stringify({ usd: 0.01, promptHash: 'first', inputsFingerprint: FP });
    writeFileSync(join(dir, LABEL + '.usage.json'), usage);
    setAsideOriginal({ runDir: dir, label: LABEL, promptHash: 'first', fingerprint: FP, kind: 'table_rows', criteria: [C1], rows: [1] });
    writeFileSync(path, text);
    acceptRepair(dir, LABEL);
    const cache = makeStageCache({ dir, fingerprint: FP });
    if (canRead) assert.equal(cache.get(LABEL, 'first').text, text);
    else assert.throws(() => cache.get(LABEL, 'first'), { code: 'UNBOUND_TABLE_REPAIR', controlFlow: true });
    assert.equal(readFileSync(path, 'utf8'), text);
    assert.equal(readFileSync(join(dir, 'originals', LABEL + '.1.md'), 'utf8'), original);
    assert.equal(readFileSync(join(dir, LABEL + '.usage.json'), 'utf8'), usage);
  }
});

test('a short row after reordering remains unresolved through interruption, decline and replay', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'reordered-pause-'));
  const original = JSON.stringify({ ...EXACT, criteria: [row('C2'), row('The plan states'), row('C3')] });
  await withStub(() => original, async calls => {
    const first = await sitting(dir);
    assert.ok(first instanceof ExternalPause);
    assert.ok(first.system.includes('Use each listed ID exactly once'));
    pauseOnDisk(dir, first);
    const paid = readFileSync(join(dir, LABEL + '.usage.json'), 'utf8');
    const cache = makeStageCache({ dir, fingerprint: FP });
    assert.throws(() => cache.get(LABEL, 'another draft'), /saved question/);
    assert.throws(() => cache.awaitingRepair(LABEL, 'another review'), /saved question/);
    const again = await sitting(dir);
    assert.equal(again.promptHash, first.promptHash);
    assert.equal(again.repair.original, original);
    writeFileSync(join(dir, LABEL + '.md'), original);
    for (let i = 0; i < 2; i++) {
      const ended = await sitting(dir);
      assert.equal(ended.passed, false);
      assert.deepEqual(ended.signoffTableGaps[0].criterion_ids, ['C1']);
      assert.ok(ended.panelVerdicts.every(v => v.verdict !== 'signed_off'));
      assert.equal(calls.length, 1);
      assert.equal(readFileSync(join(dir, LABEL + '.usage.json'), 'utf8'), paid);
      assert.equal(readFileSync(join(dir, 'originals', LABEL + '.1.md'), 'utf8'), original);
    }
  });
});
