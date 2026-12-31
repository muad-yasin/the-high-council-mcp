// A request is admitted for a specific destination. Exercise only loopback fixtures.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { call, isAutoResumable, isRetryable } from '../src/providers.js';
import { setBudget, setChargeHook, setReservationSink, runSingleStage, budgetState } from '../src/chain.js';
import { openReservations, RESERVATIONS_FILE } from '../src/spend-reservations.js';

async function local(t, reply) {
  const calls = [];
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      calls.push(request.method);
      reply(response);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return { calls, url: 'http://127.0.0.1:' + server.address().port };
}

const answer = r => r.end(JSON.stringify({
  choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 4, completion_tokens: 1 },
}));
const prompt = { system: 's', messages: [{ role: 'user', content: 'u' }], model: 'local', maxTokens: 40 };

for (const status of [301, 302, 303, 307, 308]) {
  test('ordinary request stops at the admitted destination on HTTP ' + status, async t => {
    const other = await local(t, answer);
    const first = await local(t, r => {
      r.writeHead(status, { Location: other.url + '/private-path-marker' });
      r.end('private-body-marker');
    });
    const error = await call('ollama', { ...prompt, baseUrl: first.url }).then(() => null, e => e);
    assert.deepEqual(first.calls, ['POST']);
    assert.deepEqual(other.calls, []);
    assert.equal(error?.status, status);
    assert.equal(error.maybeBilled, true);
    assert.doesNotMatch(error.message, /private-|127\.0\.0\.1:\d+/);
    assert.equal(isAutoResumable(error), false);
    assert.equal(isRetryable(error), false);
  });
}

test('an ordinary successful response still needs just one request', async t => {
  const server = await local(t, answer);
  assert.equal((await call('ollama', { ...prompt, baseUrl: server.url })).text, 'ok');
  assert.deepEqual(server.calls, ['POST']);
});

test('one attempted paid stage, one uncertain cost, no redirection or automatic resume', async t => {
  const previous = process.env.OPENROUTER_API_KEY;
  const dir = mkdtempSync(join(tmpdir(), 'redirect-stage-'));
  const other = await local(t, answer);
  const first = await local(t, r => {
    r.writeHead(307, { Location: other.url });
    r.end();
  });
  const charges = [];
  try {
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-' + 'd'.repeat(40);
    setBudget(5);
    setReservationSink(openReservations(dir));
    setChargeHook(charge => charges.push(charge));
    const error = await runSingleStage({
      provider: 'openrouter', model: 'anthropic/claude-opus-5', baseUrl: first.url, maxTokens: 500,
    }, { system: 's', user: 'u', label: 'bound', log: () => {} }).then(() => null, e => e);
    assert.deepEqual(first.calls, ['POST']);
    assert.deepEqual(other.calls, []);
    assert.equal(error?.status, 307);
    const events = readFileSync(join(dir, RESERVATIONS_FILE), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(events.map(x => x.event), ['reserved', 'settled']);
    assert.equal(events[1].outcome, 'billed_unreadable');
    assert.equal(events[1].basis, 'worst_case');
    assert.ok(events[1].usd > 0);
    assert.equal(charges.length, 1);
    assert.equal(charges[0].usd, events[1].usd);
    assert.equal(budgetState().spent, events[1].usd);
  } finally {
    setBudget(null);
    setChargeHook(null);
    setReservationSink(null);
    if (previous === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = previous;
  }
});
