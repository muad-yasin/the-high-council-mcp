// Receipts and settlement lines are two observations of the same call.
// An unreadable amount is not a new invoice or a reason to clear one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { openReservations, RESERVATIONS_FILE, unsettledReservations, inFlightReservations } from '../src/spend-reservations.js';
import { countedRecordsOf, countedSummaryOf, observePayments } from '../src/counted-spend.js';
import { budgetOf } from '../src/run-budget.js';
import { capSpentOf, costToday, runSpendOf, spendReport } from '../src/spend.js';
import { buildPolicyContext, evaluatePolicy } from '../src/policy.js';
import { budgetState, countSavedStage, restoreEarlierSpend, setBudget } from '../src/chain.js';

const label = 'criteria', when = Date.UTC(2026, 8, 24, 12, 0), id = '2026-09-24T11-56-00-000Z';
const stage = label + '.usage.json';
const seat = { provider: 'mock', model: 'mock-priced' };
const put = (d, f, o) => writeFileSync(join(d, f), typeof o === 'string' ? o : JSON.stringify(o), { flag: 'wx' });
const near = (usd, expected, what) => assert.ok(Math.abs(usd - expected) < 1e-8, what + ' ' + usd + ' expected ' + expected);

function fixture({ legacy = false } = {}) {
  const parent = mkdtempSync(join(tmpdir(), 'thc-once-'));
  const d = join(parent, id);
  mkdirSync(join(d, 'superseded'), { recursive: true });
  put(d, 'run.json', { chain: 'example', maxUsd: 1 });
  const sink = openReservations(d, { now: () => when - 10, usageById: !legacy });
  const reserve = () => sink.reserve({ label, seat: 'mock/mock-priced', capName: 'openrouter', usd: 1.25 });
  const pay = (amount = 0.9, outcome = 'recorded') => {
    const reservationId = reserve();
    sink.settle(reservationId, { outcome, usd: amount, basis: 'token_priced' });
    return { ...seat, usd: amount, basis: 'token_priced', capName: 'openrouter', reservationId };
  };
  return { parent, d, reserve, pay };
}

function check({ parent, d }, amount, unknown, charged = amount) {
  const before = readFileSync(join(d, RESERVATIONS_FILE));
  const card = budgetOf(d, null);
  const spend = runSpendOf(d);
  const counted = countedSummaryOf(d);
  const report = spendReport(parent, { days: 1, now: when });
  const today = costToday(parent, { now: when, date: new Date(when) });
  const config = { name: 'example', seats: { critics: [{ ...seat, lab: 'a' }] }, maxRounds: 1 };
  const ctx = buildPolicyContext(config, [], parent, when);
  for (const [k, value] of Object.entries({
    counted: counted?.usd ?? 0, budget: card.spentUsd, spend: spend.usd, report: report.totalUsd,
    today: today.totalUsd, month: ctx.monthToDateUsd,
  })) near(value, amount, k);
  near(capSpentOf(d, 'openrouter'), charged, 'account');
  for (const n of [card.unknownFigures, spend.unknownFigures, report.unknownFigures, today.unknownFigures, ctx.monthUnknownFigures]) {
    assert.equal(n ?? 0, unknown);
  }
  near(card.remainingUsd, unknown ? 0 : Math.max(0, 1 - amount), 'available');
  const fails = limit => evaluatePolicy({ max_usd_per_month: limit }, ctx).reasons.some(r => r.startsWith('max_usd_per_month'));
  assert.equal(fails(100), unknown > 0);
  assert.equal(fails(0.5), true);
  assert.deepEqual(readFileSync(join(d, RESERVATIONS_FILE)), before);
}

for (const kind of ['intact', 'absent', 'legacy', 'empty', 'archived', 'missing', 'repaid', 'null', 'wrong type', 'less', 'more', 'zero']) {
  test('a $0.90 settlement is counted once across readers with a receipt that is ' + kind, t => {
    const f = fixture({ legacy: kind === 'legacy' });
    const first = f.pay();
    let current = first;
    if (kind === 'legacy') delete current.reservationId;
    if (kind === 'missing') delete current.usd;
    if (kind === 'null') current.usd = null;
    if (kind === 'wrong type') current.usd = '0.90';
    if (kind === 'less') current.usd = 0.02;
    if (kind === 'more') current.usd = 0.95;
    if (kind === 'zero') current.usd = 0;
    if (['archived', 'repaid'].includes(kind)) put(f.d, 'superseded/criteria.1.usage.json', '');
    if (kind === 'repaid') current = f.pay();
    if (!['absent', 'archived'].includes(kind)) put(f.d, stage, kind === 'empty' ? '' : current);
    const amount = kind === 'repaid' ? 1.80 : kind === 'more' ? 0.95 : 0.90;
    const unknown = ['intact', 'absent', 'legacy'].includes(kind) ? 0 : 1;
    check(f, amount, unknown);

    // Re-reading the positive part of an orphan at archive time must
    // neither undo the other cost nor charge the same receipt twice.
    setBudget(1);
    t.after(() => setBudget(null));
    restoreEarlierSpend(countedRecordsOf(f.d), []);
    if (!['absent', 'archived', 'empty'].includes(kind)) {
      countSavedStage(label, current, Number.isFinite(current.usd) ? current.usd : 0, current.capName);
    }
    near(budgetState().spent, amount, 'live');
  });
}

test('two independently settled attempts, one damaged receipt and a third outstanding hold remain separate', () => {
  const f = fixture();
  const first = f.pay();
  put(f.d, 'superseded/criteria.1.usage.json', { ...first, usd: null });
  put(f.d, stage, f.pay());
  f.reserve();
  check(f, 3.05, 1);
});

test('a waste charge is independent of the missing billed amount on the same reservation', () => {
  const f = fixture(), call = f.pay(0.90, 'billed_unreadable');
  put(f.d, 'superseded/criteria.charge-1.usage.json', { ...call, kind: 'waste', usd: 0.17 });
  put(f.d, 'superseded/criteria.charge-2.usage.json', { ...call, kind: 'billed', usd: null });
  check(f, 1.07, 1);
});

test('a single old receipt can cover only one of two equal settlements under the same label', () => {
  const f = fixture({ legacy: true }), first = f.pay();
  delete first.reservationId;
  put(f.d, stage, first);
  f.pay();
  check(f, 1.80, 0);
});

test('an unpriced historical file without a receipt id is still free', () => {
  const f = fixture();
  put(f.d, stage, f.pay());
  put(f.d, 'handler.usage.json', { provider: 'external', model: 'host' });
  check(f, 0.90, 0);
});

test('a broken amount on an unsettled call preserves the whole hold', () => {
  const f = fixture();
  put(f.d, stage, { ...seat, capName: 'openrouter', reservationId: f.reserve() });
  check(f, 1.25, 1);
});

function history(f, change) {
  const name = join(f.d, RESERVATIONS_FILE);
  const old = readFileSync(name, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  writeFileSync(name, change(old).map(r => JSON.stringify(r) + '\n').join(''));
}

for (const receipts of [0, 1, 2]) {
  test('two distinct closed payments with a reused identifier, receipts ' + receipts, () => {
    const f = fixture();
    const old = f.pay(0.056);
    const fresh = f.pay(0.042);
    history(f, rows => rows.map(r => ({ ...r, id: old.reservationId })));
    if (receipts === 2) put(f.d, 'superseded/criteria.1.usage.json', old);
    if (receipts) put(f.d, stage, { ...fresh, reservationId: old.reservationId });
    check(f, 0.098, 1);
  });
}

test('two equal completed attempts remain two even if the second reused the identifier', () => {
  const f = fixture();
  const first = f.pay();
  f.pay();
  history(f, rows => rows.map(r => ({ ...r, id: first.reservationId })));
  put(f.d, stage, first);
  check(f, 1.8, 1);
});

for (const order of ['settled first', 'two open', 'last open']) {
  test('one close cannot release another hold after an identifier collision, ' + order, () => {
    const f = fixture();
    const a = f.pay();
    f.reserve();
    history(f, ([start, end, extra]) => {
      extra.id = a.reservationId;
      return order === 'settled first' ? [end, start, extra]
        : order === 'two open' ? [start, extra, end] : [start, end, extra];
    });
    const usd = order === 'last open' ? 2.15 : 2.5;
    check(f, usd, 1);
    const { pending } = observePayments(f.d);
    assert.deepEqual(pending.map(r => r.usd), order === 'last open' ? [1.25] : [1.25, 1.25]);
    assert.deepEqual(unsettledReservations(f.d), pending);
    assert.equal(inFlightReservations(f.d).length, pending.length);
  });
}

for (const kind of ['unknown', 'missing', 'unsupported', 'negative', 'bad failure']) {
  test('a settlement cannot clear the reservation if its cost is ' + kind, () => {
    const f = fixture();
    put(f.d, stage, f.pay());
    history(f, ([a, b]) => {
      if (kind === 'missing') delete b.usd;
      if (kind === 'unknown') b.usd = null;
      if (kind === 'negative') b.usd = -1;
      if (kind === 'unsupported') b.outcome = 'unsupported';
      if (kind === 'bad failure') b.outcome = 'failed';
      return [a, b];
    });
    check(f, 1.25, 1);
    assert.equal(unsettledReservations(f.d).length, 1);
  });
}

test('two settlement versions do not release an amount or authorize another payment', () => {
  for (const largerFirst of [true, false]) {
    const f = fixture();
    const first = f.pay(largerFirst ? 0.95 : 0.90);
    put(f.d, stage, first);
    history(f, ([a, b]) => [a, b, { ...b, usd: largerFirst ? 0.90 : 0.95 }]);
    check(f, 0.95, 1);
  }
});

test('a later unpaired settlement is damage, never a new amount or permission', () => {
  const f = fixture();
  put(f.d, stage, f.pay());
  history(f, ([a, b]) => [a, b, { ...b, id: 'r3' }]);
  check(f, 0.90, 1);
});

for (const cut of ['missing', 'contradictory']) {
  test('the original account retains its charge if the usage account is ' + cut, () => {
    const f = fixture(), call = f.pay();
    if (cut === 'missing') delete call.capName;
    else call.capName = 'anthropic';
    put(f.d, stage, call);
    check(f, 0.90, cut === 'missing' ? 0 : 1);
    near(budgetOf(f.d, null).spentUsd, 0.90, 'run');
  });
}

for (const counted of [false, true]) {
  test('the payment record sets a lower bound even with a smaller historical report, counted ' + counted, () => {
    const f = fixture();
    f.pay();
    put(f.d, 'report.json', { stages: [], totals: { usd: 0.15, ...(counted && { counted: { usd: 0.15 } }) } });
    check(f, 0.90, 0);
  });
}

for (const kind of ['different seat', 'different account', 'before payment', 'second substitute', 'absent target', 'malformed id']) {
  test('an inconsistent substitute cannot discount a paid attempt, ' + kind, () => {
    const f = fixture();
    const call = f.pay();
    const sink = openReservations(f.d);
    const hold = () => sink.reserve({ label, seat: kind === 'different seat' ? 'mock/other' : 'mock/mock-priced',
      capName: kind === 'different account' ? 'anthropic' : 'openrouter', usd: 1.25,
      standsFor: kind === 'absent target' ? 'r99' : call.reservationId });
    hold();
    if (kind === 'second substitute') hold();
    if (kind === 'before payment') history(f, ([start, paid, next]) => [start, next, paid]);
    if (kind === 'malformed id') history(f, ([start, paid, next]) => [
      { ...start, id: 'bad' }, { ...paid, id: 'bad' }, { ...next, standsFor: 'bad' },
    ]);
    const amount = kind === 'second substitute' ? 3.40 : 2.15;
    check(f, amount, 1, kind === 'different account' ? 0.90 : amount);
    if (kind === 'different account') near(capSpentOf(f.d, 'anthropic'), 1.25, 'other account');
  });
}

test('a hold without a cap inherits the account of the payment it covers', () => {
  const f = fixture(), call = f.pay();
  openReservations(f.d).reserve({ label, seat: 'mock/mock-priced', usd: 1.25, standsFor: call.reservationId });
  check(f, 1.25, 0);
});

for (const paid of ['original', 'hold']) test('a receipt against the ' + paid + ' conflicts with a fallback', () => {
  const f = fixture(), call = f.pay();
  const id = openReservations(f.d).reserve({ label, seat: 'mock/mock-priced', usd: 1.25, standsFor: call.reservationId });
  put(f.d, stage, paid === 'hold' ? { ...call, reservationId: id } : call);
  check(f, 2.15, 1);
});

test('a substitute hold cannot hide a larger known payment or a later charge', () => {
  for (const amount of [0.50, 1.25]) {
    const f = fixture(), call = f.pay();
    const sink = openReservations(f.d);
    sink.reserve({ label, seat: 'mock/mock-priced', capName: 'openrouter', usd: amount, standsFor: call.reservationId });
    check(f, Math.max(amount, 0.90), amount < 0.90 ? 1 : 0);
  }
});

for (const kind of ['malformed', 'array', 'wrong schema', 'empty id', 'unexpected event']) {
  test('an unreadable committed reservation line stops admission, ' + kind, () => {
    const f = fixture();
    put(f.d, stage, f.pay());
    const path = join(f.d, RESERVATIONS_FILE);
    const start = JSON.parse(readFileSync(path, 'utf8').split('\n')[0]);
    const next = { ...start, id: 'r2' };
    if (kind === 'empty id') next.id = '';
    if (kind === 'wrong schema') next.schema = 'spend-reservations/0';
    if (kind === 'unexpected event') next.event = 'misspelt';
    const extra = kind === 'malformed' ? '{' : JSON.stringify(kind === 'array' ? [next] : next);
    writeFileSync(path, extra + '\n', { flag: 'a' });
    check(f, 0.9, 1);
    assert.deepEqual(runSpendOf(f.d).unknownFiles, [RESERVATIONS_FILE]);
  });
}

test('the writer can still set aside a torn, uncommitted reservation without creating a charge', () => {
  const f = fixture();
  put(f.d, stage, f.pay());
  const path = join(f.d, RESERVATIONS_FILE);
  writeFileSync(path, '{"schema":"spend-reservations/1","event":"reserved","id":"r2"', { flag: 'a' });
  assert.equal(f.reserve(), 'r3');
  check(f, 2.15, 0);
});


// The run and account figures overlap the same payment. A stop cannot be
// quietly erased when the underlying records no longer support it.
for (const [name, kept, stop, total, unknown] of [
  ['only the stop remains', null, { spentUsd: 0.9 }, 0.9, 1],
  ['a smaller settlement remains', 0.02, { spentUsd: 0.9 }, 0.9, 1],
  ['a lower partial total is corroborated', 0.9, { spentUsd: 0.02 }, 0.9, 0],
  ['identical records', 0.9, { spentUsd: 0.9 }, 0.9, 0],
  ['damaged stop', 0.9, '{', 0.9, 1],
  ['missing figure', 0.9, {}, 0.9, 1],
  ['invalid figure', 0.9, { spentUsd: '0.2' }, 0.9, 1],
  ['invalid assumption', 0.9, { spentUsd: 0.9, assumedAtWorstCase: { usd: '0.1' } }, 0.9, 1],
  ['estimate beside a payment', 0.9, { spentUsd: 0.9, assumedAtWorstCase: { usd: 0.06, replayedStages: 1 } }, 0.9, 0],
]) test('prior budget stop, ' + name, () => {
  const { parent, d, pay } = fixture();
  if (kept !== null) put(d, stage, pay(kept));
  const file = 'STOPPED-budget.json';
  put(d, file, typeof stop === 'string' ? stop : { stoppedAt: 'build', capUsd: 1, ...stop });
  const raw = readFileSync(join(d, file));
  const card = budgetOf(d, null), spend = runSpendOf(d);
  const daily = costToday(parent, { now: when, date: new Date(when) });
  const ctx = buildPolicyContext({ name: 'example', seats: { critics: [{ ...seat, lab: 'a' }] }, maxRounds: 1 }, [], parent, when);
  for (const n of [card.spentUsd, spend.usd, daily.totalUsd, ctx.monthToDateUsd]) near(n, total, name);
  for (const n of [card.unknownFigures, spend.unknownFigures, daily.unknownFigures, ctx.monthUnknownFigures]) assert.equal(n ?? 0, unknown);
  assert.deepEqual(spend.unknownFiles, unknown ? [file] : []);
  near(card.remainingUsd, unknown ? 0 : 1 - total - (stop.assumedAtWorstCase?.usd ?? 0), 'room to spend');
  assert.deepEqual(readFileSync(join(d, file)), raw);
});

for (const [name, capSpentUsd, assumed, expected, blocked] of [
  ['marker below the payment', 0.02, 0, 0.9, false],
  ['cap above the surviving records', 0.98, 0, 0.98, true],
  ['account assignment lost', 0.9, 0, 0.9, true],
  ['assumed against this account', 0.9, 0.06, 0.96, false],
  ['bad estimate', 0.9, '0.06', 0.9, true],
]) test('prior account stop, ' + name, () => {
  const f = fixture();
  const paid = f.pay();
  if (name === 'account assignment lost') {
    delete paid.capName;
    history(f, rows => rows.map(({ capName, ...rest }) => rest));
  }
  put(f.d, stage, paid);
  writeFileSync(join(f.d, 'run.json'), JSON.stringify({ chain: 'example', caps: { openrouter: { maxUsd: 1 } } }));
  put(f.d, 'STOPPED-budget.json', { stoppedAt: 'build', capUsd: 1, spentUsd: 0.9, capName: 'openrouter',
    capSpentUsd, capAssumedUsd: assumed, ...(assumed > 0 && { assumedAtWorstCase: { usd: 0.06, replayedStages: 1 } }) });
  const b = budgetOf(f.d, null);
  const own = b.caps.openrouter;
  assert.equal(!!b.unknownFigures, blocked);
  assert.equal(!!runSpendOf(f.d).unknownFigures, blocked);
  near(b.spentUsd, Math.max(0.9, capSpentUsd), 'paid');
  near(own.spentUsd, expected, 'against this account');
  near(own.remainingUsd, blocked ? 0 : 1 - expected, 'room to spend');
});

test('a committed unreadable line ending in punctuation is not a torn writer prefix', () => {
  for (const text of ['unreadable!', '!', '{"schema":"other"!']) {
    const f = fixture();
    put(f.d, stage, f.pay());
    writeFileSync(join(f.d, RESERVATIONS_FILE), text + '\n', { flag: 'a' });
    check(f, 0.9, 1);
  }
});

test('early writer fragments still have no debit after the separator was committed', () => {
  for (const text of ['{', '{"schema":"spend-', '{"schema":"spend-reservations/1","event":"settled","id":"r']) {
    const f = fixture();
    put(f.d, stage, f.pay());
    writeFileSync(join(f.d, RESERVATIONS_FILE), text, { flag: 'a' });
    f.reserve();
    check(f, 2.15, 0);
  }
});
