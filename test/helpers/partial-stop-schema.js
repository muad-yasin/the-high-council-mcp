// Exercise report-v1 on partial records written by the CLI. Keep the two
// exceptional shapes exclusive to their own stop, with the older fields
// still required at a round stop.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';

const schema = JSON.parse(readFileSync(new URL('../../schemas/report-v1.json', import.meta.url), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

export function checkedStop(report, cause) {
  assert.equal(report.partial, true);
  assert.equal(report.stoppedBy, cause);
  assert.equal(report.stop.kind, cause);
  assert.ok(validate(report), JSON.stringify(validate.errors));
  const other = cause === 'price_refused' ? 'conflict' : 'price_refused';
  assert.equal(validate({ ...report, stoppedBy: other }), false);
  assert.equal(validate({ ...report, partial: undefined }), false);
  const omit = (...fields) => Object.fromEntries(Object.entries(report.stop).filter(([k]) => !fields.includes(k)));
  for (const k of cause === 'price_refused' ? ['seatKeys', 'labels', 'label', 'skippable'] : ['pass', 'conflicts']) {
    assert.equal(validate({ ...report, stop: omit(k) }), false, k);
  }
  for (const k of ['pass', 'overseer_round']) {
    const stop = { kind: 'layer_bound', pass: 1, overseer_round: 1 };
    delete stop[k];
    assert.equal(validate({ ...report, stoppedBy: stop.kind, stop }), false, k);
  }
  return report.stop;
}
