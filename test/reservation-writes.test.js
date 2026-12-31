// An append is one complete UTF-8 record or a stop. A flush cannot
// complete a short write, and a later append cannot settle a torn line.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openReservations, reservationLinesOf, unsettledUsd, RESERVATIONS_FILE } from '../src/spend-reservations.js';
import { runSpentUsd } from '../src/spend.js';
import { appendTreeEvent, readTreeRecord, treeDirOf } from '../src/tree-record.js';
import { newTree, ROOT_ID } from './helpers/tree-fixture.js';

const fresh = () => fs.mkdtempSync(join(tmpdir(), 'thc-reservation-'));
const ask = { label: 'résumé', seat: 'mock/mock-priced', usd: 1.25 };
const settle = { outcome: 'recorded', usd: 0.125 };

function replaceDuring(name, replacement, action) {
  const prior = fs[name];
  fs[name] = replacement(prior);
  syncBuiltinESMExports();
  try { return action(); }
  finally { fs[name] = prior; syncBuiltinESMExports(); }
}

function shorten(event, keep, action) {
  let part;
  replaceDuring('writeSync', original => function (fd, text, ...args) {
    if (part || typeof text !== 'string' || !text.includes('"event":"' + event + '"')) return original(fd, text, ...args);
    const bytes = Buffer.from(text);
    part = bytes.subarray(0, keep(bytes.length));
    return original(fd, part);
  }, action);
  assert.ok(part);
  return part;
}

for (const [where, keep] of [['zero bytes', () => 0], ['middle', n => Math.floor(n / 2)], ['newline missing', n => n - 1]]) {
  test('a reservation cut at ' + where + ' stops before mirroring or dispatch', () => {
    const dir = fresh(), copy = [];
    const sink = openReservations(dir, { mirror: line => copy.push(line) });
    const tail = shorten('reserved', keep, () => assert.throws(() => sink.reserve(ask)));
    assert.deepEqual(copy, []);
    assert.deepEqual(reservationLinesOf(dir), []);
    const id = openReservations(dir).reserve(ask);
    assert.deepEqual(reservationLinesOf(dir).map(l => l.id), [id]);
    assert.deepEqual(fs.readFileSync(join(dir, RESERVATIONS_FILE)).subarray(0, tail.length), tail);
    assert.equal(runSpentUsd(dir), ask.usd);
  });

  test('a settlement cut at ' + where + ' stays charged after another reservation', () => {
    const dir = fresh(), copy = [];
    const sink = openReservations(dir, { mirror: line => copy.push(line) });
    const id = sink.reserve(ask);
    shorten('settled', keep, () => sink.settle(id, settle));
    assert.deepEqual(copy.map(l => l.event), ['reserved']);
    assert.equal(unsettledUsd(dir), ask.usd);
    const next = openReservations(dir);
    next.settle(next.reserve(ask), settle);
    assert.equal(unsettledUsd(dir), ask.usd);
    assert.equal(runSpentUsd(dir), ask.usd + settle.usd);
  });
}

test('two handles used in sequence cannot let a closed call release an unrelated one', () => {
  const dir = fresh();
  const a = openReservations(dir), b = openReservations(dir);
  a.settle(a.reserve(ask), settle);
  assert.equal(b.reserve(ask), 'r2');
  assert.equal(a.reserve(ask), 'r3');
  assert.equal(unsettledUsd(dir), ask.usd * 2);
  assert.equal(runSpentUsd(dir), ask.usd * 2 + settle.usd);
});

test('a writer must be able to read the prior ledger before choosing an id', () => {
  const dir = fresh(), file = join(dir, RESERVATIONS_FILE);
  const a = openReservations(dir);
  a.settle(a.reserve(ask), settle);
  const previous = fs.readFileSync(file);
  replaceDuring('readFileSync', original => function (path, ...args) {
    if (path === file) throw Object.assign(new Error('temporary read error'), { code: 'EIO' });
    return original(path, ...args);
  }, () => assert.throws(() => openReservations(dir).reserve(ask)));
  assert.deepEqual(fs.readFileSync(file), previous);
  assert.equal(openReservations(dir).reserve(ask), 'r2');
});

test('a short tree mirror refuses the issue and the next append retains the fragment', () => {
  const { rootDir } = newTree();
  const sink = openReservations(rootDir, { mirror: line => appendTreeEvent(rootDir,
    { event: 'reservation_mirrored', runId: ROOT_ID, node: 'R', generation: 1, line }) });
  const tail = shorten('reservation_mirrored', n => n - 1, () => assert.throws(() => sink.reserve(ask)));
  assert.equal(unsettledUsd(rootDir), ask.usd);
  assert.deepEqual(readTreeRecord(rootDir).fragment, tail);
  const id = sink.reserve(ask);
  assert.deepEqual(fs.readFileSync(join(treeDirOf(rootDir), 'events.torn-1.txt')), tail);
  const record = readTreeRecord(rootDir);
  assert.deepEqual(record.corrupt, []);
  assert.deepEqual(record.events.filter(e => e.event === 'reservation_mirrored').map(e => e.line.id), [id]);
  assert.equal(unsettledUsd(rootDir), 2 * ask.usd);
});

test('a tree reservation never turns a torn suffix into a corrupt committed line', () => {
  const dir = fresh(), copy = [];
  const writer = () => openReservations(dir, { mirror: line => copy.push(line) });
  const a = writer();
  const id = a.reserve(ask);
  shorten('settled', n => Math.floor(n / 2), () => a.settle(id, settle));
  const file = join(dir, RESERVATIONS_FILE);
  const bytes = fs.readFileSync(file);
  const mirrored = copy.length;
  assert.throws(() => writer().reserve(ask));
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal(copy.length, mirrored);
  assert.equal(unsettledUsd(dir), ask.usd);
});

test('a failed settlement pauses new reservations on that writer while others can still settle', () => {
  const dir = fresh(), writer = openReservations(dir);
  const a = writer.reserve(ask), b = writer.reserve(ask);
  shorten('settled', () => 0, () => writer.settle(a, settle));
  assert.throws(() => writer.reserve(ask));
  writer.settle(b, settle);
  assert.equal(runSpentUsd(dir), ask.usd + settle.usd);
  assert.equal(unsettledUsd(dir), ask.usd);
  assert.equal(openReservations(dir).reserve(ask), 'r3');
  assert.equal(unsettledUsd(dir), ask.usd * 2);
});
