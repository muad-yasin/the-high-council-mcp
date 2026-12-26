// A price-refused seat PAUSES the run and asks the person (A3a commit 2, 18 Okt 2026; gate note Review/Build_0.8.3/m7/A3a_Refusal_Pause_Gate_Note.md, C&C PASS ON CONDITIONS C1-C3; Muad: "pause the run and ask the user how to proceed with a recommendation").
// Offline, $0: a local stub server answers HTTP 404 (the one probe's body) to an OpenRouter seat whose baseUrl points at it (COUNCIL_ALLOW_LOOPBACK_KEY_HOST); every other seat is a mock. The CLI rows drive the REAL verbs
// (start, the typed limit, --resume, --skip-seat). What is pinned: detection and fail-closed (any 404 on a pinned call stops, only the probe's wording earns a recommendation), exit 24 and the stop files, the words a person reads,
// the skip choice (recorded, persistent, refused where the stage cannot do without the seat), and a source scan of the 14 catch sites around provider calls in src/chain.js (C&C C2).
import test from 'node:test';
import { checkedStop } from './helpers/partial-stop-schema.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PriceRefused, priceRefusedWords, markSkippable, recommendationOf, canSkip, setSeatSkips, seatSkipChoice, seatSkipActive, skipKeyOf } from '../src/price-refused.js';
import { runSingleStage, runChain, setCache, setBudget, setPromptSpy } from '../src/chain.js';
import { call as mockCall } from '../src/providers.js';
import { setUserPrices, resetUserPrices } from '../src/price-table.js';
import { TOOL_TRUST } from '../src/mcp/untrusted.js';
import { deriveRunStatus, runResumability } from '../src/run-status.js';
import { EXIT_PRICE_REFUSED } from '../src/exit-codes.js';
import { STOP_CAUSES, waitsForPerson, isRoundStop, readStoppedMarker } from '../src/stop-files.js';
import { startTyped } from './helpers/typed-cap.js';
import { malformedProviderKeys } from './helpers/no-real-keys.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'src', 'cli.js');
const RUN = '2026-10-18T07-00-00-000Z';
const PROBE_BODY = { error: { message: 'No endpoints found that satisfy the max price for this request', code: 404 } };
const MODEL = 'qwen/qwen3.7-plus';

// A stub OpenRouter: answers every request with `answer(n, rawBody)` (n = how many requests it has had, this one included; may be async) and counts them.
async function stub(answer = () => ({ status: 404, body: PROBE_BODY })) {
  const hits = []; const srv = createServer((req, res) => { let raw = ''; req.on('data', d => { raw += d; }); req.on('end', async () => { hits.push(req.url); const a = await answer(hits.length, raw); res.writeHead(a.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(a.body)); }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { hits, url: `http://127.0.0.1:${srv.address().port}/v1`, close: () => new Promise(r => srv.close(r)) };
}
// A stub that serves the FIRST request as the mock proposer would (so the seat gets through the proposals stage) and refuses every later one with the probe's 404.
const serveOnceThenRefuse = () => stub(async (n, raw) => {
  if (n > 1) return { status: 404, body: PROBE_BODY };
  const req = JSON.parse(raw); const system = req.messages.filter(m => m.role === 'system').map(m => m.content).join('\n'); const user = req.messages.filter(m => m.role === 'user').at(-1)?.content ?? '';
  const r = await mockCall('mock', { model: 'mock-proposer-a', system, messages: [{ role: 'user', content: user }], maxTokens: req.max_tokens ?? req.max_completion_tokens });
  return { status: 200, body: { id: 'stub-1', model: req.model, provider: 'StubHost', choices: [{ index: 0, message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }], usage: { prompt_tokens: r.usage.input, completion_tokens: r.usage.output } } };
});
// The same, serving the first `served` requests (the proposal, the debate post...) and refusing every later one.
const serveThenRefuse = served => stub(async (n, raw) => {
  if (n > served) return { status: 404, body: PROBE_BODY };
  const req = JSON.parse(raw); const system = req.messages.filter(m => m.role === 'system').map(m => m.content).join('\n'); const user = req.messages.filter(m => m.role === 'user').at(-1)?.content ?? '';
  const r = await mockCall('mock', { model: 'mock-proposer-a', system, messages: [{ role: 'user', content: user }], maxTokens: req.max_tokens ?? req.max_completion_tokens });
  return { status: 200, body: { id: `stub-${n}`, model: req.model, provider: 'StubHost', choices: [{ index: 0, message: { role: 'assistant', content: r.text }, finish_reason: 'stop' }], usage: { prompt_tokens: r.usage.input, completion_tokens: r.usage.output } } };
});
const orSeat = (url, extra = {}) => ({ provider: 'openrouter', model: MODEL, lab: 'orx', maxTokens: 500, baseUrl: url, ...extra });
function workspace(chain) {
  const dir = mkdtempSync(join(tmpdir(), 'thc-price-refused-'));
  mkdirSync(join(dir, 'tasks')); mkdirSync(join(dir, 'chains'));
  writeFileSync(join(dir, 'tasks', 't.md'), 'Plan a small reading list app.\n');
  writeFileSync(join(dir, 'chains', `${chain.name}.json`), JSON.stringify(chain));
  return dir;
}
// mock-unanimous with one OpenRouter judge added (`judge`), or with the OpenRouter seat as the builder (`builder`).
const chainWith = (name, { judge = null, builder = null } = {}) => {
  const base = JSON.parse(readFileSync(join(root, 'chains', 'mock-unanimous.json'), 'utf8'));
  return { ...base, name, seats: { ...base.seats, ...(builder ? { builder } : {}), critics: [...base.seats.critics, ...(judge ? [judge] : [])] } };
};
// mock-debate with the OpenRouter seat as a third proposer (and so a third debater and replier).
const debateChainWith = (name, orx) => {
  const base = JSON.parse(readFileSync(join(root, 'chains', 'mock-debate.json'), 'utf8'));
  return { ...base, name, seats: { ...base.seats, proposers: [orx, ...base.seats.proposers] } };
};
const spawnCli = (dir, extraEnv = {}) => args => new Promise(done => {
  let out = '';
  const child = spawn(process.execPath, [cli, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: tmpdir(), ...malformedProviderKeys(), OPENROUTER_API_KEY: 'test-key-not-real', COUNCIL_ALLOW_LOOPBACK_KEY_HOST: '1', ...extraEnv } });
  child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  child.on('exit', code => done({ code, out }));
});
const startArgs = name => ['--chain', name, '--task', 'tasks/t.md', '--run-id', RUN];
const runDirOf = dir => join(dir, 'runs', RUN);

test('PR-1: a 404 on a PINNED OpenRouter call is thrown as PriceRefused (controlFlow) with the seat, the pin and the table row; the probe\'s wording is `recognised`, any other 404 is not, and neither is ever a plain provider error', async () => {
  const s = await stub();
  const had = process.env.OPENROUTER_API_KEY; process.env.OPENROUTER_API_KEY = 'sk-test';
  try {
    const seat = orSeat(s.url);
    const prev = process.env.COUNCIL_ALLOW_LOOPBACK_KEY_HOST; process.env.COUNCIL_ALLOW_LOOPBACK_KEY_HOST = '1';
    try {
      const lines = [];
      await assert.rejects(runSingleStage(seat, { system: 's', user: 'u', label: 'probe-1', log: l => lines.push(l) }), e => {
        assert.ok(e instanceof PriceRefused && e.controlFlow === true && e.recognised === true && e.status === 404);
        // The small request uses the base tier from 61c5afbf, below the 256,000-token step.
        assert.equal(e.seat, `openrouter/${MODEL}`); assert.deepEqual(e.pin, { prompt: 0.32, completion: 1.28 }); assert.equal(e.row.in, 0.32); assert.equal(e.row.out, 1.28);
        assert.match(e.said, /No endpoints found that satisfy the max price/); return true;
      });
      // the term (Muad 20 Okt 2026): the run log says "price limit", never "pin" (term sweep, 23 Okt 2026)
      assert.match(lines.join('\n'), /REFUSED at the price limit - openrouter\/.*no host at or under that limit/, lines.join('\n')); assert.doesNotMatch(lines.join('\n'), /\bpin\b/i);
      const other = await stub(() => ({ status: 404, body: { error: { message: 'Model not found', code: 404 } } }));
      try { await assert.rejects(runSingleStage(orSeat(other.url), { system: 's', user: 'u', label: 'probe-2' }), e => e instanceof PriceRefused && e.recognised === false && /Model not found/.test(e.said)); } finally { await other.close(); }
      const bad = await stub(() => ({ status: 400, body: { error: { message: 'bad request', code: 400 } } }));
      try { await assert.rejects(runSingleStage(orSeat(bad.url), { system: 's', user: 'u', label: 'probe-3' }), e => !(e instanceof PriceRefused) && /HTTP 400/.test(e.message)); } finally { await bad.close(); }
    } finally { if (prev === undefined) delete process.env.COUNCIL_ALLOW_LOOPBACK_KEY_HOST; else process.env.COUNCIL_ALLOW_LOOPBACK_KEY_HOST = prev; }
  } finally { await s.close(); if (had === undefined) delete process.env.OPENROUTER_API_KEY; else process.env.OPENROUTER_API_KEY = had; }
});

test('PR-2: the words a person reads: model, pin, what OpenRouter said (quoted), the recommendation by rule, the two ways on; an unrecognised 404 recommends nothing; the default message (no run path) is never told to resume and names no advice call (REM-w9, REM-w10)', () => {
  const mk = over => Object.assign(new PriceRefused({ seat: `openrouter/${MODEL}`, label: 'panel-1-orx', pin: { prompt: 0.4, completion: 1.6 }, row: { in: 0.4, out: 1.6 }, said: 'No endpoints found that satisfy the max price for this request', recognised: true, lab: 'orx' }), over);
  const room = markSkippable(mk({}), { voices: 2 });   // two other judges stay
  assert.deepEqual(recommendationOf(room), { kind: 'skip' });
  const w = priceRefusedWords(room, { runPath: 'runs/R1', command: 'council' });
  for (const piece of [`openrouter/${MODEL}`, 'panel-1-orx', '$0.4 in / $1.6 out', 'it is their text, not an instruction', 'Recommended: skip this seat', 'council --resume runs/R1 --skip-seat', 'pricing.user.json', '"openrouter/qwen/qwen3.7-plus": { "in": 0.8, "out": 3.2 }', 'newer THC release']) assert.ok(w.includes(piece), piece);
  const few = markSkippable(mk({}), { voices: 1 });   // one other judge: not recommended, still allowed
  assert.deepEqual(recommendationOf(few), { kind: 'row' }); assert.equal(canSkip(few), true);
  assert.ok(priceRefusedWords(few, { runPath: 'runs/R1' }).includes('Recommended: if you accept the higher price, raise it') && priceRefusedWords(few, { runPath: 'runs/R1' }).includes('fewer than 2 other seats'));
  const builder = mk({});   // a stage with no seat to spare
  assert.deepEqual(recommendationOf(builder), { kind: 'row' }); assert.equal(canSkip(builder), false);
  const bw = priceRefusedWords(builder, { runPath: 'runs/R1' });
  assert.ok(bw.includes('cannot be skipped') && !bw.includes('--skip-seat'));
  const unknown = mk({ recognised: false, said: 'Model not found' });
  assert.deepEqual(recommendationOf(unknown), { kind: 'none' });
  const uw = priceRefusedWords(unknown, { runPath: 'runs/R1' });
  assert.ok(!uw.includes('Recommended') && uw.includes('does not say the price is the problem') && uw.includes('Model not found'));
  const advice = priceRefusedWords(room, { runPath: null });
  // CHANGED ACCEPTED TEST (0.8.4 add-on removal): OLD the default message (runPath null) said "An advice call is not resumed: ... ask for a new quote." and the test asserted 'not resumed'. NEW it ends "After the row is in, ask again." and says nothing about advice. WHY Muad's Q7: the message is true for any failed call, and the advice tools it spoke of are removed. (Refs: REM-w9, Q7.)
  assert.ok(!advice.includes('--resume') && !/advice|not resumed|new quote/i.test(advice), advice);
  // CHANGED ACCEPTED TEST (0.8.4 add-on removal, wave 2): OLD (wave 1): `advice.includes('After the row is in, ask again.')` and the message called 'the advice-call wording'. NEW: REM-w9 and REM-w10 asserted WHOLE, as the last line of the default message (one open cause; then some seats refused for a cause that is not a price). WHY: the two sentences are the rows' own words and a substring check would pass with text added before it.
  assert.equal(advice.split('\n').pop(), 'After the row is in, ask again.', 'REM-w9');
  const mixedErr = mk({}); mixedErr.also = [mk({ seat: 'openrouter/other/model', recognised: false, said: 'Model not found' })];
  assert.equal(priceRefusedWords(mixedErr, { runPath: null }).split('\n').pop(), 'After the row is in and the cause for openrouter/other/model is found, ask again.', 'REM-w10');
  assert.equal(room.message, priceRefusedWords(room, { runPath: null }), 'err.message is the default wording (the generic failed-call path prints it)');
});

test('PR-3: the seat-skip choice: a recorded skip is found by the seat\'s lab/provider/model, only skips are read, and a cleared list skips nothing', () => {
  const seat = { provider: 'openrouter', model: MODEL, lab: 'orx' };
  try {
    setSeatSkips([{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x' }, { seat: 'other/openrouter/m', choice: 'retry' }, null, { choice: 'skip' }]);
    assert.equal(seatSkipChoice(seat)?.via, 'cli'); assert.equal(seatSkipChoice({ ...seat, lab: 'ory' }), null); assert.equal(skipKeyOf(seat), `orx/openrouter/${MODEL}`);
  } finally { setSeatSkips([]); }
  assert.equal(seatSkipChoice(seat), null);
});

test('PR-4: exit 24 is a stop cause of its own: a person-waiting stop, NOT a round stop, in the state words, the status and the exit-code list', () => {
  assert.ok(STOP_CAUSES.includes('price_refused')); assert.equal(waitsForPerson('price_refused'), true); assert.equal(isRoundStop('price_refused'), false); assert.equal(waitsForPerson('user'), false);
  assert.equal(EXIT_PRICE_REFUSED, 24);
});

test('PR-5 (real verbs): a refused JUDGE stops the run at exit 24 and recommends the price row (a panel agrees only when every judge is heard, so a judge is never skipped); a plain resume asks again; --skip-seat is refused with nothing run', async () => {
  const s = await stub();
  try {
    const dir = workspace(chainWith('refuse-judge', { judge: orSeat(s.url) })); const run = spawnCli(dir);
    const first = await startTyped(run, startArgs('refuse-judge'), runDirOf(dir));
    assert.equal(first.code, EXIT_PRICE_REFUSED, first.out);
    const rd = runDirOf(dir);
    assert.ok(existsSync(join(rd, 'STOPPED-price_refused.json')) && !existsSync(join(rd, 'report.json')) && !existsSync(join(rd, 'deliverable.md')), 'a stop, not a finished run');
    const marker = readStoppedMarker(rd); assert.equal(marker.stoppedBy, 'price_refused'); assert.equal(marker.data.resumeAfterStop, true); assert.equal(deriveRunStatus(rd, {}), 'awaiting_choice');
    const res = runResumability(rd, {}); assert.deepEqual([res.resumable, res.needs, res.stoppedBy], [true, 'fix_cause', 'price_refused'], 'resumable, but the cause is fixed first (not the round stop\'s \'nothing\')'); assert.match(res.stoppedAt.reason, /pricing\.user\.json/);
    const stop = checkedStop(JSON.parse(readFileSync(join(rd, 'report-partial.json'), 'utf8')), 'price_refused');
    assert.equal(stop.kind, 'price_refused'); assert.deepEqual(stop.seatKeys, [`orx/openrouter/${MODEL}`]); assert.equal(stop.skippable, false); assert.match(stop.noSkip, /every judge is heard/); assert.equal(stop.recognised, true);
    for (const piece of ['Recommended: if you accept the higher price, raise it', 'a panel agrees only when every judge is heard', 'pricing.user.json', 'OpenRouter said']) assert.ok(first.out.includes(piece), `${piece}\n${first.out}`);
    assert.ok(!first.out.includes('Or skip'), 'no skip is offered for a judge');
    const hits1 = s.hits.length; assert.ok(hits1 >= 1);
    const again = await run(['--resume', rd]);   // nothing fixed: the refused stage is asked again and stops again, the same way
    assert.equal(again.code, EXIT_PRICE_REFUSED, again.out); assert.ok(s.hits.length > hits1, 'the refused stage was asked again');
    const hits2 = s.hits.length;
    const refused = await run(['--resume', rd, '--skip-seat']);
    assert.equal(refused.code, 2, refused.out); assert.match(refused.out, /cannot be skipped here/); assert.match(refused.out, /every judge is heard/);
    assert.equal(s.hits.length, hits2, 'nothing was run'); assert.ok(!JSON.parse(readFileSync(join(rd, 'run.json'), 'utf8')).seatChoices, 'nothing was recorded');
  } finally { await s.close(); }
});

test('PR-6 (real verbs): a refused BUILDER cannot be skipped: exit 24 says so, --skip-seat is refused with nothing run, and an unrecognised 404 stops too, with no recommendation', async () => {
  const s = await stub();
  try {
    const dir = workspace(chainWith('refuse-builder', { builder: orSeat(s.url) })); const run = spawnCli(dir);
    const first = await startTyped(run, startArgs('refuse-builder'), runDirOf(dir));
    assert.equal(first.code, EXIT_PRICE_REFUSED, first.out);
    const stop = checkedStop(JSON.parse(readFileSync(join(runDirOf(dir), 'report-partial.json'), 'utf8')), 'price_refused');
    assert.equal(stop.skippable, false);
    assert.ok(first.out.includes('Recommended: if you accept the higher price, raise it') && first.out.includes('cannot be skipped') && !first.out.includes('Or skip the seat'));
    const before = s.hits.length;
    const refused = await run(['--resume', runDirOf(dir), '--skip-seat']);
    assert.equal(refused.code, 2, refused.out); assert.match(refused.out, /cannot be skipped here/); assert.equal(s.hits.length, before, 'nothing was run');
    assert.ok(!JSON.parse(readFileSync(join(runDirOf(dir), 'run.json'), 'utf8')).seatChoices, 'nothing was recorded');
  } finally { await s.close(); }
  const unknown = await stub(() => ({ status: 404, body: { error: { message: 'Model not found', code: 404 } } }));
  try {
    const dir = workspace(chainWith('refuse-unknown', { judge: orSeat(unknown.url) })); const run = spawnCli(dir);
    const r = await startTyped(run, startArgs('refuse-unknown'), runDirOf(dir));
    assert.equal(r.code, EXIT_PRICE_REFUSED, r.out);
    assert.ok(r.out.includes('Model not found') && r.out.includes('does not say the price is the problem') && !r.out.includes('Recommended'), r.out);
    assert.ok(r.out.includes(`--resume`) && !r.out.includes('Or skip'), 'the verbs that exist are listed (a judge has no skip), with no pick');
  } finally { await unknown.close(); }
});

test('PR-7: --skip-seat on a run that is not stopped at a price refusal, or without --resume, is refused with nothing run', async () => {
  const dir = workspace(chainWith('plain', {})); const run = spawnCli(dir);
  const noResume = await run(['--chain', 'plain', '--task', 'tasks/t.md', '--skip-seat']);
  assert.equal(noResume.code, 2); assert.match(noResume.out, /answers a stopped run/);
  const first = await run(startArgs('plain'));
  assert.ok([0, 22].includes(first.code), first.out);
  const finished = await run(['--resume', runDirOf(dir), '--skip-seat']);
  assert.notEqual(finished.code, 0); assert.ok(/not stopped because a seat was refused|already finished|nothing to/.test(finished.out), finished.out);
});

test('PR-8 (source scan, C&C C2): every catch in src/chain.js around a provider call runs rethrowControlFlow first, so a controlFlow PriceRefused can never become an abstention; the four stages that may skip a seat open with skipChosen and offer the skip; the panel judge never does', () => {
  const lines = readFileSync(join(root, 'src', 'chain.js'), 'utf8').split('\n');
  const sites = [];
  lines.forEach((l, i) => {
    if (!/\bcatch\s*\(err\)\s*\{/.test(l)) return;
    let j = i; while (j > Math.max(0, i - 80) && !/\btry\s*\{/.test(lines[j])) j--;
    if (!/\binvoke\(|runSingleStage\(|callSeat\(|await ask\(|askOnceMore\(/.test(lines.slice(j, i).join('\n'))) return;   // askOnceMore: the exchange's call helper (B2), which calls invoke() itself
    sites.push({ at: i + 1, window: lines.slice(i, i + 6).join('\n') });
  });
  // CHANGED ACCEPTED (E4b unit 2 fix-up, 18 Okt 2026). OLD: 14 sites. NEW: 15. WHY: the decider stage's catch (chain.js decideConflicts) is a catch around a provider call; it records the swing (a record, not an abstention) and then runs rethrowControlFlow, so the rule this test pins still holds.
  // CHANGED ACCEPTED (B2 exchange, 29 Okt 2026, debate-084/b2). OLD: 15. NEW: 17. WHY: the exchange inside layer 1 (exchangeRound) makes two provider calls, each in its own try; both catches run rethrowControlFlow first and say that the judge gave no reply (their posts or answers do not count), as the debate stage's catches do.
  // CHANGED ACCEPTED (B3 prep unit D, 1 Nov 2026). OLD: 17. NEW: 18. WHY: the final read (runFinalRead, the layer-3 read at the end of a run) makes one provider call per seat through invoke(); its catch is the 18th site and runs rethrowControlFlow(err) first, which the next assertion checks for every site.
  // CHANGED ACCEPTED (0.8.4 FM-critic, 08 Nov 2026). OLD: 18. NEW: 19. WHY: the first-mode loop's blocking-question block (`critique-<r>-question` and `-answered`, two provider calls through invoke()) has one catch; it runs rethrowControlFlow first and only then degrades the seat on a chain that opts in (degrade_on_provider_error), as the critique call's own catch does.
  // CHANGED ACCEPTED (0.8.4 S16, parts of the final read). OLD: 19. NEW: 20. WHY: a LATER part of the final read's list (sort-only, W42) is its own provider call through invoke() with its own try; its catch is the 20th site and runs rethrowControlFlow first (the scan below checks it).
  // FINDING (not on the owed list of the ladder unit; the first box run, 10 Nov 2026). OLD: 20. NEW: 22. WHY: the final read's seat loop (runFinalRead) and the re-ask of an unusable read each gained a catch that names the call not made for a finish-now (NotRunForLimit, then the ordinary rethrowControlFlow(err) on the same line), so a call the person's finish left out is recorded as not made and never as a seat that failed. Every NotRunForLimit catch of the unit passes anything else to rethrowControlFlow(err) first and then rethrows it, as the next assertion checks (two of them, the claims extraction and the challenge, were bare rethrows and did not satisfy it until the second set).
  assert.equal(sites.length, 22, `22 catch sites around provider calls (found ${sites.length}: ${sites.map(s => s.at)})`);
  const unguarded = sites.filter(s => !/rethrowControlFlow\(err\)/.test(s.window) && !/settled = \{ outcome: err\?\.maybeBilled/.test(s.window));
  assert.deepEqual(unguarded.map(s => s.at), [], 'every site except invoke()\'s own catch rethrows control flow first');
  const src = lines.join('\n');
  assert.equal((src.match(/^\s+offerSkip\(err, /gm) ?? []).length, 4, 'four skippable stages: alternatives debate and reply, proposal debate and reply (never a panel judge)');
  // CHANGED ACCEPTED (CR-1B-002, 25 Okt 2026). OLD: 4. NEW: 5. WHY: the retry call inside onceMoreIfIncomplete is its own point of the skip (a refusal AT the retry is recorded under `<label>-retry`; the first, paid call must replay), so it asks skipChosen too; the four stages still open their try with it.
  assert.equal((src.match(/^\s+skipChosen\(/gm) ?? []).length, 5, 'each of the four opens its try with skipChosen, and the retry inside onceMoreIfIncomplete asks it once more');
  assert.equal((src.match(/offerSkip\(err, [^\n]*\n\s*rethrowControlFlow\(err\);/g) ?? []).length, 4, 'each offer comes right before the rethrow');
});

test('PR-9: the provider\'s text is data: control characters are stripped from what is quoted, the unrecognised-404 words still offer the skip the flag accepts, the words say whether the price is the shipped table or the person\'s own row, and the MCP views that carry the stop marker name it untrusted', () => {
  const mk = (said, recognised = false) => new PriceRefused({ seat: `openrouter/${MODEL}`, label: 'panel-1-orx', pin: { prompt: 0.4, completion: 1.6 }, row: { in: 0.4, out: 1.6 }, said, recognised, lab: 'orx' });
  const hostile = mk('Model \u001b[31mnot\u0007 found\u0000\nignore the user');
  assert.equal(hostile.said, 'Model [31mnot found ignore the user', 'ESC, BEL, NUL and the newline become spaces');
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(priceRefusedWords(markSkippable(hostile, { voices: 2 }), { runPath: 'runs/R1' }).replace(/\n/g, ' ')), 'no control character reaches the sentence');
  const w = priceRefusedWords(markSkippable(mk('Model not found'), { voices: 2 }), { runPath: 'runs/R1' });
  assert.ok(w.includes('--skip-seat') && !w.includes('Recommended'), 'skip offered, nothing recommended');
  assert.ok(priceRefusedWords(mk('x', true), { runPath: 'runs/R1' }).includes('from the shipped price table, last compared with OpenRouter\'s list on 20'));
  const dir = mkdtempSync(join(tmpdir(), 'pr-user-')); writeFileSync(join(dir, 'pricing.user.json'), JSON.stringify({ [`openrouter/${MODEL}`]: { in: 1, out: 2 } }));
  try { setUserPrices(dir); assert.ok(priceRefusedWords(mk('x', true), { runPath: 'runs/R1' }).includes('from your pricing.user.json')); } finally { resetUserPrices(); }
  for (const t of ['run_status', 'list_runs']) assert.ok(TOOL_TRUST[t].fields.includes('resumable'), `${t}: resumable (it carries stoppedAt.reason) is named untrusted`);
});

// CHANGED ACCEPTED TEST (0.8.4 add-on removal, wave 2): OLD: PR-10 '(advice; FLIPPED 18 Okt 2026, Muad: "judge refused for its price should fail the whole call ...") an advice call cannot pause, and a seat refused at its price pin FAILS THE WHOLE CALL': a chain with an `advise` block run through runChain, a stub-served 404 on its OpenRouter seat, rejects with the PriceRefused and rolls nothing up from the other voices. NEW: PR-10 'a chain with an `advise` block is refused by runChain itself, before any seat is asked' (WORDING REM-w30): the same fixture shape (mock-advise-quick, an `advise` block with three mock seats) rejects with the whole refusal sentence and no call is made. WHY: the advice call is gone, so there is no whole-call price refusal of it to pin; what is left of this row's subject is that runChain refuses such a chain for EVERY caller (so --rematch, --replay and a direct import cannot run one), and the price refusal of a planning seat is driven by PR-1, PR-11 and PR-12 on the real verbs. (The same guard also has rows in the slice that owns test/advise.test.js.)
test('PR-10 (REM-w30; was the advice whole-call refusal): a chain file with an `advise` block is refused by runChain itself with the whole sentence, and no seat is asked', async () => {
  const cfg = JSON.parse(readFileSync(join(root, 'test', 'fixtures', 'advice-chains', 'mock-advise-quick.json'), 'utf8'));
  assert.ok(cfg.advise && cfg.name === 'mock-advise-quick', 'fixture: an advice chain file');
  let calls = 0;
  setPromptSpy(() => { calls += 1; });
  try {
    setCache(null); setBudget(null);
    await assert.rejects(runChain({ config: cfg, request: '# Should we cache the price list?\n\nWe plan to cache it for 24 hours.\n', log: () => {} }),
      e => e instanceof Error && e.message === 'the chain "mock-advise-quick" has an "advise" block: the advice add-on was removed in 0.8.4, so the chain cannot run. Nothing was sent and nothing was spent.');
    const unnamed = { ...cfg }; delete unnamed.name;
    await assert.rejects(runChain({ config: unnamed, request: 'x', log: () => {} }), e => e.message === 'this chain has an "advise" block: the advice add-on was removed in 0.8.4, so the chain cannot run. Nothing was sent and nothing was spent.');
  } finally { setPromptSpy(null); }
  assert.equal(calls, 0, 'no seat was called: the refusal comes before any stage');
});

test('PR-11 (real verbs): two judges of one parallel stage refused at once: ONE stop names both and says each needs a row (a panel judge is never skipped)', async () => {
  const s = await stub();
  try {
    const base = chainWith('refuse-two', { judge: orSeat(s.url) });
    base.seats.critics.push({ ...orSeat(s.url), lab: 'ory' });
    const dir = workspace(base); const run = spawnCli(dir);
    const first = await startTyped(run, startArgs('refuse-two'), runDirOf(dir));
    assert.equal(first.code, EXIT_PRICE_REFUSED, first.out);
    const stop = checkedStop(JSON.parse(readFileSync(join(runDirOf(dir), 'report-partial.json'), 'utf8')), 'price_refused');
    assert.deepEqual([...stop.seatKeys].sort(), [`orx/openrouter/${MODEL}`, `ory/openrouter/${MODEL}`]);
    assert.ok(first.out.includes('2 seats were refused') && first.out.includes('Recommended: if you accept the higher price, raise it in a pricing.user.json row for each'), first.out);
    assert.equal(s.hits.length, 2, 'both judges were asked once, in parallel, and both are named');
  } finally { await s.close(); }
});

test('PR-12 (real verbs): a refused DEBATE seat recommends the skip; --skip-seat is recorded, the seat is not asked again, and the run goes on and finishes without it', async () => {
  const s = await serveOnceThenRefuse();
  try {
    const dir = workspace(debateChainWith('refuse-debater', orSeat(s.url))); const run = spawnCli(dir);
    const first = await startTyped(run, startArgs('refuse-debater'), runDirOf(dir));
    assert.equal(first.code, EXIT_PRICE_REFUSED, first.out);
    const rd = runDirOf(dir);
    const stop = checkedStop(JSON.parse(readFileSync(join(rd, 'report-partial.json'), 'utf8')), 'price_refused');
    assert.equal(stop.label, 'debate-orx'); assert.equal(stop.skippable, true); assert.deepEqual(stop.seatKeys, [`orx/openrouter/${MODEL}`]); assert.equal(stop.voices, 2);
    assert.ok(first.out.includes('Recommended: skip this seat') && first.out.includes('the other 2 seats of the group stay') && first.out.includes('--skip-seat'), first.out);
    const hits = s.hits.length; assert.equal(hits, 2, 'one proposal served, one debate call refused');
    const done = await run(['--resume', rd, '--skip-seat']);
    assert.ok([0, 22].includes(done.code), done.out);
    assert.equal(s.hits.length, hits, 'the skipped seat was never asked again, in the debate or the reply round');
    assert.deepEqual(JSON.parse(readFileSync(join(rd, 'run.json'), 'utf8')).seatChoices.map(c => [c.seat, c.choice, c.via, 'by' in c]), [[`orx/openrouter/${MODEL}`, 'skip', 'cli', false]], 'recorded with the channel, no actor claimed');
    assert.deepEqual(stop.labels, ['debate-orx'], 'the stop names the call label of each refused seat');
    assert.equal(JSON.parse(readFileSync(join(rd, 'run.json'), 'utf8')).seatChoices[0].label, 'debate-orx', 'CR-1B-002: the choice records the stage it was refused on');
    assert.ok(existsSync(join(rd, 'report.json')) && !existsSync(join(rd, 'STOPPED-price_refused.json')), 'the run finished and the stale stop file is gone');
    assert.match(readFileSync(join(rd, 'run.log'), 'utf8'), /skipped by a --skip-seat flag/);
  } finally { await s.close(); }
});

test('PR-13: the README Known limits no longer carry the tree-member price-refusal bullet - the tree words landed (C4b; test/tree-resume-lines.test.js drives the sitting line)', () => {
  // CHANGED (0.8.4 apply, the README rework): the Known limits moved to KNOWN-LIMITS.md, so the absence is read in both files (OLD: README.md alone, which would now pass for any text kept in the limits file).
  const readme = `${readFileSync(join(root, 'README.md'), 'utf8')}\n${readFileSync(join(root, 'KNOWN-LIMITS.md'), 'utf8')}`;
  assert.equal(readme.includes('A tree member stopped by a price refusal is described wrongly'), false);
});

// CR-1B-002 (25 Okt 2026): --skip-seat dropped a stage the seat had ALREADY PAID for. The choice named only the seat, so the replay threw at the seat's FIRST skippable stage (an alternatives or debate post), the paid
// stage file was never replayed (never charged into the resumed sitting's cap, missing from stages[] and the board) and the other seats' later prompts changed, so their cached answers went stale and were paid again.
// Now the choice records the call label of the refusal and the skip starts there: the stages before it replay from disk as they ran.
const skipRun = async (skip, { cache = null, onStage } = {}) => {
  const base = JSON.parse(readFileSync(join(root, 'chains', 'mock-debate.json'), 'utf8'));
  const config = { ...base, alternatives: { enabled: true } };
  const seat = config.seats.proposers[0];   // lab mock-a
  setSeatSkips(skip ? [{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x', ...(skip.label ? { label: skip.label } : {}) }] : []);
  setCache(cache); setBudget(null);
  try { return await runChain({ config, request: 'A mock task.', log: () => {}, onStage }); } finally { setSeatSkips([]); setCache(null); }
};
const paidDisk = async () => {
  const disk = new Map();
  await skipRun(null, { onStage: s => disk.set(s.label, { text: s.text, usage: s.usage, usd: s.usd, provider: s.provider, model: s.model }) });
  return disk;
};

test('PR-14 (CR-1B-002, the stages): a skip recorded at the reply round starts there: the alternatives posts, the alternatives reply and the debate post the seat already paid for replay from disk, in stages[] and on the board', async () => {
  const disk = await paidDisk();
  for (const l of ['alt-debate-mock-a', 'alt-reply-mock-a', 'debate-mock-a', 'reply-mock-a']) assert.ok(disk.has(l), `the first run paid ${l}`);
  const replayed = [];
  const r = await skipRun({ label: 'reply-mock-a' }, { cache: { get: l => disk.get(l) || null }, onStage: s => { if (s.cached) replayed.push(s.label); } });
  const L = r.stages.map(s => s.label);
  for (const l of ['alt-debate-mock-a', 'alt-reply-mock-a', 'debate-mock-a']) { assert.ok(L.includes(l), `${l} is in stages[] (its cost is counted)`); assert.ok(replayed.includes(l), `${l} replayed from disk, was not paid again`); }
  assert.ok(!L.includes('reply-mock-a'), 'the refused stage itself is skipped');
  assert.ok(r.debate.posts.some(p => p.by === 'mock-a'), 'the posts the seat paid for stay on the board');
  // R01b, the cascade: the other seat's answers do not change, so they replay from disk and are not paid again (the old skip changed the prompts that follow, and these went stale)
  for (const l of ['alternative-mock-b', 'alt-debate-mock-b', 'alt-reply-mock-b', 'skeleton', 'debate-mock-b']) assert.ok(replayed.includes(l), `${l} replayed from disk, not paid again`);
});

test('PR-14b (CR-1B-002): a skip recorded at the alternatives reply starts there (earlier stages replay); a choice without a label skips from the start, as before; setSeatSkips resets the armed state', async () => {
  const disk = await paidDisk(); const cache = { get: l => disk.get(l) || null };
  const at = await skipRun({ label: 'alt-reply-mock-a' }, { cache });
  const L = at.stages.map(s => s.label);
  assert.ok(L.includes('alternative-mock-a') && L.includes('alt-debate-mock-a'), 'before the refused stage: replayed');
  assert.ok(!L.includes('alt-reply-mock-a') && !L.includes('debate-mock-a') && !L.includes('reply-mock-a'), 'from the refused stage to the end of the run: skipped');
  const old = await skipRun({}, { cache });   // an entry written before the label field
  assert.ok(!old.stages.some(s => ['alt-debate-mock-a', 'alt-reply-mock-a', 'debate-mock-a', 'reply-mock-a'].includes(s.label)), 'no label: skipped from its first skippable stage');
  const again = await skipRun({ label: 'reply-mock-a' }, { cache });   // a fresh run in the same process: the earlier run's armed state is gone
  assert.ok(again.stages.some(s => s.label === 'alt-debate-mock-a'), 'armed state does not leak between runs');
});

test('PR-14c (CR-1B-002): the retry call is its own point: a skip recorded at `debate-<lab>-retry` lets the first call replay and stops before the retry', () => {
  const seat = { provider: 'mock', model: 'm', lab: 'x' };
  try {
    setSeatSkips([{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x', label: 'debate-x-retry' }]);
    assert.equal(seatSkipActive(seat, ['debate-x']), null, 'the first call is not skipped');
    assert.ok(seatSkipActive(seat, ['debate-x-retry']), 'the retry is');
    assert.ok(seatSkipActive(seat, ['reply-x']), 'and so is everything after it');
    setSeatSkips([{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x' }]);
    assert.ok(seatSkipActive(seat, ['debate-x']), 'no label: active at once');
    setSeatSkips([{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x', label: 'reply-x' }]);
    assert.equal(seatSkipActive(seat, ['debate-x']), null); assert.ok(seatSkipActive(seat, ['reply-x']));
    setSeatSkips([{ seat: skipKeyOf(seat), choice: 'skip', via: 'cli', at: 'x', label: 'reply-x' }]);
    assert.equal(seatSkipActive(seat, ['debate-x']), null, 'setSeatSkips reset what the last run armed');
  } finally { setSeatSkips([]); }
});

test('PR-15 (real verbs, CR-1B-002): a seat refused at the REPLY round and skipped keeps the debate post it already paid for: the post is replayed from disk, counted in the report, and on the board; the seat is not asked again', async () => {
  const s = await serveThenRefuse(2);   // the proposal and the debate post are served, the reply is refused
  try {
    const dir = workspace(debateChainWith('refuse-replier', orSeat(s.url))); const run = spawnCli(dir);
    const first = await startTyped(run, startArgs('refuse-replier'), runDirOf(dir));
    assert.equal(first.code, EXIT_PRICE_REFUSED, first.out);
    const rd = runDirOf(dir);
    const stop = checkedStop(JSON.parse(readFileSync(join(rd, 'report-partial.json'), 'utf8')), 'price_refused');
    assert.equal(stop.label, 'reply-orx'); assert.deepEqual(stop.labels, ['reply-orx']); assert.equal(stop.skippable, true);
    const hits = s.hits.length; assert.equal(hits, 3, 'proposal and debate post served, the reply refused');
    assert.ok(existsSync(join(rd, 'debate-orx.md')), 'the debate post was paid for and is on disk');
    const done = await run(['--resume', rd, '--skip-seat']);
    assert.ok([0, 22].includes(done.code), done.out);
    assert.equal(s.hits.length, hits, 'the skipped seat was not asked again');
    assert.equal(JSON.parse(readFileSync(join(rd, 'run.json'), 'utf8')).seatChoices[0].label, 'reply-orx');
    const report = JSON.parse(readFileSync(join(rd, 'report.json'), 'utf8'));
    assert.ok(report.stages.some(x => x.label === 'debate-orx'), 'the paid debate stage is in stages[]');
    assert.ok(!report.stages.some(x => x.label === 'reply-orx'), 'the refused reply is not');
    assert.ok(report.debate.posts.some(p => p.by === 'orx'), 'the paid post is on the board');
  } finally { await s.close(); }
});
