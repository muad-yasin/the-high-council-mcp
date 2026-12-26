// Guard against charging both the restored payment and its replay.
// Real mock stages exercise the billing account fallback and budget reset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runChain, budgetState, setBudget, setCache, setCapBudgets, restoreEarlierSpend, countSavedStage } from '../src/chain.js';

const config = JSON.parse(readFileSync(new URL('./fixtures/caps/mock-bills-two-caps.json', import.meta.url), 'utf8'));
const arm = () => { setBudget(null); setCapBudgets({ anthropic: 100, openrouter: 100 }); };
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-9, `${x} vs ${y}`);
const reset = () => { setBudget(null); setCache(null); };

test('restore once, before replay, in the recorded account and across missing legacy account fields', async t => {
  t.after(reset);
  arm();
  const paid = [];
  await runChain({ request: 'Req.', config, log: () => {}, onStage: row => paid.push(row) });
  assert.equal(paid.length, 5);
  const old = budgetState();
  const saved = new Map(paid.map((r, i) => [r.label, { ...r, reservationId: 'r' + i }]));
  const criteria = saved.get('criteria');
  const build = saved.get('build');
  const critique = saved.get('critique-1');
  criteria.capName = 'anthropic';
  delete build.capName;
  assert.ok(build.usd > 0 && critique.usd > 0);
  const rows = [...saved.values()].map(row => ({ ...row, source: 'stage' }));
  rows.push({ source: 'stage', label: 'some-earlier-turn', usd: 1, capName: 'anthropic', reservationId: null });
  rows.push({ source: 'unsettled', usd: 2, capName: 'openrouter', reservationId: critique.reservationId });
  rows.push({ source: 'charge', usd: 3, capName: 'openrouter', reservationId: critique.reservationId, kind: 'waste' });
  const held = [{ id: critique.reservationId, capName: 'openrouter', usd: critique.usd + 2 }];
  arm();
  restoreEarlierSpend(rows, held);
  assert.throws(() => restoreEarlierSpend(rows, held));
  const before = budgetState();
  close(before.spent, old.spent + 6);
  close(before.caps.openrouter.spent, old.caps.openrouter.spent + 5);
  close(before.caps.anthropic.spent, old.caps.anthropic.spent + criteria.usd - build.usd + 1);
  setCache({ get: label => saved.get(label) });
  const used = [];
  await runChain({ request: 'Req.', config, log: () => {}, onStage: row => used.push(row) });
  assert.equal(used.length, paid.length);
  assert.ok(used.every(r => r.cached));
  const after = budgetState();
  close(after.spent, before.spent);
  close(after.caps.openrouter.spent, before.caps.openrouter.spent);
  close(after.caps.anthropic.spent, before.caps.anthropic.spent + build.usd);
  arm();
  await runChain({ request: 'Req.', config, log: () => {} });
  close(budgetState().spent, old.spent);
});

test('same label alone, an untrusted flag, changed identifiers, changed amounts or changed accounts give no discount', t => {
  t.after(reset);
  arm();
  const row = { source: 'stage', label: 'a', usd: 4, capName: 'openrouter', reservationId: 'r1' };
  const legacy = { source: 'stage', label: 'b', usd: 2, reservationId: null };
  restoreEarlierSpend([row, legacy], []);
  countSavedStage('a', row, 4, 'openrouter');
  countSavedStage('b', {}, 2, null);
  close(budgetState().spent, 6);
  countSavedStage('c', { ...row, counted: true }, 4, 'openrouter');
  countSavedStage('a', { ...row, reservationId: 'r2' }, 4, 'openrouter');
  countSavedStage('a', { ...row, usd: 3 }, 3, 'openrouter');
  countSavedStage('a', { ...row, capName: 'anthropic' }, 4, 'anthropic');
  const after = budgetState();
  close(after.spent, 21);
  close(after.caps.openrouter.spent, 15);
  close(after.caps.anthropic.spent, 4);
});

test('unsettled holds survive missing or inconsistent account data and duplicate reservations', t => {
  t.after(reset);
  arm();
  const reservation = { id: 'one', capName: 'openrouter', usd: 5 };
  const file = { source: 'stage', label: 'c', usd: 3, reservationId: reservation.id };
  const remainder = { source: 'unsettled', usd: 2, reservationId: reservation.id, capName: reservation.capName };
  for (const capName of [undefined, 'anthropic', 'openrouter']) {
    arm();
    restoreEarlierSpend([{ ...file, capName }, remainder], [reservation]);
    const now = budgetState();
    close(now.spent, 5);
    close(now.caps.openrouter.spent, 5);
    close(now.caps.anthropic.spent, capName === 'anthropic' ? 3 : 0);
  }
  arm();
  restoreEarlierSpend([remainder, file], [reservation, reservation]);
  close(budgetState().spent, 10);
  close(budgetState().caps.openrouter.spent, 10);
});
