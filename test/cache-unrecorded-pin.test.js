// 0.8.4 cache part (b)1, C&C's ruling on commit 4: with the cache-shaped order's words NOT recorded, the dry run (both figures, the marks of ruling B, an explicit lifetime of 5m and 1h) is exactly what the parent f039a88a priced.
// The fixture is the parent's own output, captured through the box by test/helpers/cache-unrecorded-figures.js (a probe run on the parent's tree) and pinned like the switch-off pin. The default-lifetime flip is outside it: every lifetime is explicit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unrecordedFigures } from './helpers/cache-unrecorded-figures.js';

// The fixture also rests on the price table (src/price-table.js): a price refresh moves it and means a re-capture on the parent, like the switch-off pin.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// The ladder fixture fixes the original unrecorded cache layout. The
// December price changes and numbered instructions have separate tables.
// Keep each step exact so an unrelated change still fails this comparison.
test('the unrecorded cache layout preserves the earlier rows and prices only the added numbered instructions', () => {
  const fixture = JSON.parse(readFileSync(new URL('./fixtures/cache-unrecorded-f039a88a.json', import.meta.url), 'utf8'));
  const now = JSON.parse(JSON.stringify(unrecordedFigures(root, fixture.configs)));   // the parent's own chain files: a change of chains/ (another unit's) is not drift in the cost code
  assert.deepEqual(Object.keys(now.synthetic), Object.keys(fixture.synthetic));
  // Longer numbered instructions add 44 characters to a discussion post
  // and 222 to a review. These synthetic reviews all have the same rounding
  // and the most expensive review also prices all three network resumes.
  const review = JSON.parse(readFileSync(new URL('./fixtures/cache-unrecorded-review.json', import.meta.url), 'utf8'));
  const charges = new Map(review.synthetic);
  const used = new Set();
  const counts = { panel: 0, ldebate: 0, final: 0, network: 0 };
  assert.equal(charges.size, 39);
  assert.equal(review.synthetic.length, charges.size);
  for (const [key, rows] of Object.entries(fixture.synthetic)) {
    const expected = rows.map(row => {
      const kind = row.label.split('-')[0];
      if (!Object.hasOwn(counts, kind)) return row;
      counts[kind]++;
      const extra = (kind === 'ldebate' ? 11 : 55) * (row.times ?? 1);
      const usd = charges.get(row.usd);
      assert.ok(usd > row.usd && Number.isFinite(usd), row.label);
      used.add(row.usd);
      return { ...row, input: row.input + extra, usd };
    });
    assert.deepEqual(now.synthetic[key], expected, `synthetic ${key}`);
  }
  assert.equal(used.size, charges.size);
  assert.deepEqual(counts, { panel: 192, ldebate: 78, final: 18, network: 9 });
  assert.deepEqual(Object.keys(now.shipped), Object.keys(fixture.shipped), 'the same shipped chains are priced');
  // CHANGED ACCEPTED. Keep the original synthetic rows and chain configs.
  // The December prices and per-call tiers move the exact sums. In six
  // maximums they also change which one call prices the three network
  // resumes. No other input, output or row count moved. Check both pins.
  const moves = JSON.parse(readFileSync(new URL('./fixtures/cache-unrecorded-tier.json', import.meta.url), 'utf8'));
  assert.equal(Object.keys(moves).length, 54);
  assert.equal(Object.values(moves).filter(x => 'input' in x).length, 6);
  for (const [key, move] of Object.entries(moves)) {
    const row = fixture.shipped[key];
    assert.equal(row.usd, move.usd[0], key);
    row.usd = move.usd[1];
    if ('input' in move) {
      assert.ok(key.endsWith('|maximum'), key);
      row.input += move.input;
      row.output += move.output;
    }
  }
  // Apply the numbered review differences to the checked December totals.
  // Entries give extra input, previous USD and new USD. The output sizes,
  // row counts, original price changes and every other field stay pinned.
  assert.equal(Object.keys(review.shipped).length, 96);
  assert.deepEqual(Object.keys(review.shipped).sort(), Object.keys(fixture.shipped).sort());
  let higher = 0;
  for (const [key, row] of Object.entries(fixture.shipped)) {
    const [extra, before, usd] = review.shipped[key];
    assert.equal(row.usd, before, key);
    assert.ok(Number.isSafeInteger(extra) && extra > 0 && usd >= before && Number.isFinite(usd), key);
    if (usd > before) higher++;
    assert.deepEqual(now.shipped[key], { ...row, input: row.input + extra, usd }, `shipped ${key}`);
  }
  assert.equal(higher, 58);
});
