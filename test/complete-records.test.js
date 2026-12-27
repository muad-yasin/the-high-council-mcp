// Writing a prefix must not publish that prefix as the entire decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestRuling } from '../src/gate.js';
import { requestTreeGate, TREE_GATE_KINDS } from '../src/tree-gate.js';
import { createTreeFile } from '../src/tree-record.js';
import { writeBundle } from '../src/tree-derive.js';
import { writeAtomic } from '../src/stop-files.js';
import { appendExcerpt, readExcerpts } from '../src/excerpt-record.js';
import { finishDraft } from '../src/contract-draft.js';
import { writeDerived } from '../src/handler-notes.js';
import { summaryAddCommand } from '../src/summary-add.js';
import { textSha256 } from '../src/text-labels.js';

const fresh = () => fs.mkdtempSync(join(tmpdir(), 'thc-prefix-'));
const read = (dir, name) => fs.readFileSync(join(dir, name), 'utf8');
const save = (dir, name, data) => fs.writeFileSync(join(dir, name), data, { flag: 'wx' });
const text = 'Add a shelf only if the aisle is still clear.';
const short = 'Add a shelf';

// Complete a real write of fewer bytes and report the actual count.
function interrupt(contains, action) {
  const prior = fs.writeSync;
  let hit = false;
  try {
    fs.writeSync = function (fd, data, ...rest) {
      if (hit || typeof data !== 'string' || !data.includes(contains)) return prior(fd, data, ...rest);
      hit = true;
      const end = data.includes(text) ? data.indexOf(text) + short.length : Math.floor(data.length / 2);
      return prior(fd, data.slice(0, end), ...rest);
    };
    syncBuiltinESMExports();
    action();
  } finally {
    fs.writeSync = prior;
    syncBuiltinESMExports();
    assert.ok(hit, 'the selected write must be exercised');
  }
}

for (const [kind, request] of [
  ['ruling', dir => requestRuling(dir, { pass: 1, text })],
  ['tree', dir => requestTreeGate(dir, { kind: TREE_GATE_KINDS.frontier, text })],
]) {
  test('a ' + kind + ' question cannot lose its condition before the approval request', () => {
    const dir = fresh();
    interrupt(text, () => assert.throws(() => request(dir)));
    assert.equal(fs.existsSync(join(dir, 'gate-ledger.jsonl')), false);
    const { ok, gate } = request(dir);
    assert.ok(ok);
    assert.equal(gate.id, 'g1');
    assert.ok(read(dir, gate.text).includes(text));
  });
}

test('stop notices retain the earlier copy when replacement runs short', () => {
  const dir = fresh();
  save(dir, 'STOPPED.md', 'earlier');
  interrupt(text, () => assert.throws(() => writeAtomic(join(dir, 'STOPPED.md'), text)));
  assert.equal(read(dir, 'STOPPED.md'), 'earlier');
});

test('a tree cannot start with a truncated budget', () => {
  const dir = fresh();
  const options = { rootCapUsd: 4, chains: [{ name: 'fixture', depth: 0, sha256: 'b'.repeat(64) }] };
  interrupt('"rootCapUsd"', () => assert.throws(() => createTreeFile(dir, options)));
  assert.equal(fs.existsSync(join(dir, 'tree/tree.json')), false);
});

test('a child bundle never publishes a shortened task', () => {
  const dir = fresh();
  const derived = { node: 'R/M1', generation: 1, files: { 'task.md': text } };
  interrupt(text, () => assert.throws(() => writeBundle(dir, derived)));
  const retry = writeBundle(dir, derived);
  assert.equal(retry.written, true);
  assert.equal(read(retry.dir, 'task.md'), text);
});

test('a partial draft reply cannot be followed by a successful contract view', () => {
  const dir = fresh();
  const reply = JSON.stringify({ obligations: [{ id: 'O1', text, criterion: 'C1' }] });
  interrupt(text, () => assert.throws(() => finishDraft(dir, reply)));
  assert.equal(fs.existsSync(join(dir, 'contract/draft-reply.md')), false);
  assert.equal(fs.existsSync(join(dir, 'contract/draft.json')), false);
  assert.equal(finishDraft(dir, reply).ok, true);
  assert.equal(read(dir, 'contract/draft-reply.md'), reply);
});

for (const cut of ['handoff', 'report']) {
  test('the original handoff and report survive a short ' + cut + ' write', () => {
    const dir = fresh();
    const oldHandoff = 'earlier';
    save(dir, 'HANDOFF.md', oldHandoff);
    save(dir, 'report.json', '{}');
    const report = '{"description":"updated"}';
    interrupt(cut === 'handoff' ? text : report, () => {
      const result = writeDerived(dir, { handoff: text, report, oldHandoff });
      assert.equal(result.ok, false);
    });
    assert.equal(read(dir, 'HANDOFF.md'), oldHandoff);
    assert.equal(read(dir, 'report.json'), '{}');
  });
}

test('summary-add retains the original plan after a short replacement', () => {
  const dir = fresh();
  save(dir, 'run.json', '{}');
  save(dir, 'report.json', JSON.stringify({ outcome: 'no_consensus', delivered_text: { sha256: textSha256(text) } }));
  save(dir, 'deliverable.md', text);
  save(dir, 'summary.md', 'The aisle needs a measurement.');
  let message = '';
  const quiet = { write(s) { message += s; } };
  const add = () => summaryAddCommand([dir], { work: dir, summaryFile: 'summary.md', stdout: quiet, stderr: quiet,
    chainOf: () => ({ seats: { builder: { provider: 'external' } } }) });
  interrupt(text, () => assert.equal(add(), 1));
  assert.match(message, /recorded in handler-summary\.json.*\(EIO\).*again/);
  assert.equal(JSON.parse(read(dir, 'handler-summary.json')).text, 'The aisle needs a measurement.');
  assert.ok(JSON.parse(read(dir, 'report.json')).delivered_text.summary_block);
  assert.equal(read(dir, 'deliverable.md'), text);
  assert.equal(add(), 0);
  assert.ok(read(dir, 'deliverable.md').endsWith(text));
});

test('a short excerpt write cannot claim the complete text was saved', () => {
  const dir = fresh();
  const input = {
    request_kind: 'seat_request', requested_by: 'lab-a', objection_id: 'O-1a2b3c4d', origin: 'panel-1-lab-a',
    why: 'To check the condition.', source_kind: 'repository_file', path: 'example.md', lines: '1-1', text,
    file_sha256: textSha256(text), edited: false, pasted_by: 'claude-code-session', advisor: 'consulted', advisor_said: 'Checked.',
    answered_stage: 'revise-1', scans: { key_shape: 'clear', personal_data: 'clear' },
    approval: { status: 'not_required', at: '2026-11-04T05:00:00.000Z' },
  };
  interrupt(text, () => assert.throws(() => appendExcerpt(dir, input)));
  const after = readExcerpts(dir);
  assert.deepEqual(after.entries, []);
  assert.equal(after.problems.length, 1);
});
