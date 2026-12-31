// The run id generator (0.8.3 M6, C&C ruling 12 Oct): ONE copy, in src/run-files.js, the lowest layer. It had three identical copies (src/api.js nextRunId, src/mcp/server.js nextRunId, src/tree-start.js newRunId), each with its own
// "last millisecond handed out"; now one module-level counter is shared by every caller in a process, which is the intended improvement (two ids can no longer collide across the three entry points).
// The shape is pinned because spend.js and the secret scanner key off that exact shape (src/mcp/server.js comment: run ids stay plain ISO timestamps).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = rel => readFileSync(join(import.meta.dirname, '..', 'src', rel), 'utf8');
const SHAPE = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/;

test('RID-1 nextRunId (src/run-files.js) makes an id of the exact shape YYYY-MM-DDTHH-MM-SS-mmmZ that is the current time, and two calls in the same millisecond give different, increasing ids', async () => {
  const { nextRunId } = await import('../src/run-files.js');
  assert.equal(typeof nextRunId, 'function');
  const before = Date.now(); const a = nextRunId(); const after = Date.now();
  assert.match(a, SHAPE);
  const parsed = Date.parse(a.replace(/^(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, '$1:$2:$3.$4Z'));
  assert.ok(parsed >= before - 1 && parsed <= after + 1000, 'the id is the clock, not an invented time');
  const ids = Array.from({ length: 2000 }, () => nextRunId());   // far more calls than milliseconds elapse: the monotonic bump has to carry them
  assert.equal(new Set(ids).size, ids.length, 'no id twice'); assert.deepEqual([...ids].sort(), ids, 'increasing');
  for (const id of ids) assert.match(id, SHAPE);
});

test('RID-2 the three call sites use that ONE function: none defines its own (no "last millisecond" counter, no timestamp-to-id replace) and each imports nextRunId from run-files.js', () => {
  for (const rel of ['api.js', 'mcp/server.js', 'tree-start.js']) {
    const text = src(rel).split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.equal(/lastRunMs|lastMs\b/.test(text), false, `${rel} keeps its own counter`);
    assert.equal(/toISOString\(\)\.replace\(\/\[:\.\]\/g, '-'\)/.test(text), false, `${rel} turns a timestamp into an id itself`);
    assert.match(text, /import \{[^}]*\bnextRunId\b[^}]*\} from '(\.\.\/|\.\/)run-files\.js'/, `${rel} imports nextRunId from run-files.js`);
  }
  assert.equal((src('run-files.js').match(/export function nextRunId/g) ?? []).length, 1, 'exactly one definition');
});

// CHANGED ACCEPTED TEST (0.8.5). The old guard allowed only return-path.js
// and its hidden character table. A run reader must also identify a protected
// record. Pin every local edge, including the deferred read, and check that
// the whole graph stays acyclic below the API, MCP and tree entry points.
test('RID-3 no import cycle: every local dependency of the file reader is accounted for', async () => {
  const edges = {
    'run-files.js': ['./atomic-publication.js', './return-path.js', './route-store.js', './stage-view.js', './submission-record.js'],
    'atomic-publication.js': [],
    'submission-record.js': ['./json-keys.js'],
    'json-keys.js': [],
    'route-store.js': ['./run-lock.js', './run-revision.js'],
    'run-lock.js': [],
    'run-revision.js': ['./inactive-boundary.js'],
    'inactive-boundary.js': [],
    'stage-view.js': ['./route-readiness.js', './route-store.js', './run-revision.js'],
    'route-readiness.js': ['./handling.js', './route-store.js'],
    'handling.js': ['./route-store.js'],
    'return-path.js': ['./hidden-chars.js'],
    'hidden-chars.js': [],
  };
  const reached = new Set();
  function inspect(file, parents = []) {
    assert.ok(!parents.includes(file), [...parents, file].join(' -> '));
    if (reached.has(file)) return;
    reached.add(file);
    const code = src(file).replace(/^\s*\/\/.*$/gm, '');
    const imports = [...code.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?|(?:require|local)\s*\(\s*)['"]([^'"]+)['"]/g)]
      .map(m => m[1]);
    assert.doesNotMatch(code, /\b(?:import|require|local)\s*\((?!\s*['"])/, file);
    const local = [...new Set(imports.filter(s => !s.startsWith('node:')))].sort();
    assert.deepEqual(local, edges[file], file);
    for (const dep of local) inspect(dep.slice(2), [...parents, file]);
  }
  inspect('run-files.js');
  assert.deepEqual([...reached].sort(), Object.keys(edges).sort());
  await import('../src/api.js'); await import('../src/tree-start.js');
});
