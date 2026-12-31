import assert from 'node:assert/strict';
import { isOfflineMockChain, runChain, setPromptSpy, setBudget, setCache, setProgressHook, budgetState } from '../../src/chain.js';
import { promptHashOf, promptSha256Of } from '../../src/cache-integrity.js';
import { reportJsonShape } from '../../src/report-shape.js';
import { setHeldForTest } from '../../src/held-roles.js';
import './approved-session.js';
import { CANDIDATE_RUN } from '../../src/run-revision.js';

// One whole reply per scripted stage. The script sees only the actual packet,
// after the same preparation and transformations as the ordinary mock call.
export async function controlledChain({ request, script, config, overrides, runId = 'first', args = {} }) {
  assert.ok(isOfflineMockChain(config));
  const asked = [], started = [], answers = new Map(), exceptions = [];
  const prompt = label => asked.find(p => p.label === label);
  setBudget(null);
  setHeldForTest(overrides);
  setPromptSpy(p => { assert.equal(p.provider, 'mock'); asked.push(p); });
  setProgressHook(p => { if (p.startedAt) started.push(p.label); });
  setCache({ get(label, hash) {
    const p = prompt(label);
    if (!p || !Object.hasOwn(script, label)) return null;
    if (answers.has(label)) return answers.get(label);
    try {
      const expected = promptHashOf(p.system, p.user);
      if (hash) assert.equal(hash, expected);
      const x = script[label];
      const raw = typeof x === 'function' ? x(p.user, p.system) : x;
      const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
      const answer = { text, usd: 0, promptHash: expected, promptSha256: promptSha256Of(p.system, p.user),
        usage: { input: Math.ceil(p.user.length / 4), output: Math.ceil(text.length / 4) } };
      answers.set(label, answer);
      return answer;
    } catch (e) { exceptions.push(e); throw e; }
  } });
  try {
    const result = await runChain({ runRevision: CANDIDATE_RUN, config, request, runId, log: () => {}, ...args });
    if (exceptions.length) throw exceptions[0];
    const report = reportJsonShape({ runId, chain: config.name, task: 'example.md', taskText: request, result, config });
    const stage = label => result.stages.find(row => row.label === label);
    assert.deepEqual(started, asked.filter(p => !answers.has(p.label)).map(p => p.label));
    for (const p of asked) {
      assert.equal(stage(p.label).promptHash, promptHashOf(p.system, p.user));
      assert.equal(!!stage(p.label).cached, answers.has(p.label));
    }
    assert.equal(budgetState().reserved, 0);
    assert.equal(budgetState().spent, 0);
    return { result, report, asked, started, prompt, stage, answers };
  } finally {
    setHeldForTest(null);
    setPromptSpy(null);
    setCache(null);
    setProgressHook(null);
    setBudget(null);
  }
}
