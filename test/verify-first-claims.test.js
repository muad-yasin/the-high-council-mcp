// Item 208. The legend is data about the vocabulary, not a second decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unverifiedMarkers } from '../src/claim-markers.js';
import { verifyFirstGaps } from '../src/verify-first.js';
import { malformedProviderKeys } from './helpers/no-real-keys.js';

const key = 'Markers: [UNVERIFIED: <the one reading that would settle it>].';
const prefix = 'The station uses the same cache_ttl setting when it is';
const plan = [
  '# Plan', '## 1. Scope', key,
  "The team's key keeps its case [UNVERIFIED: read the guide].",
  'F1: The map fits indoors [UNVERIFIED: measure the wall].',
  prefix + ' connected [UNVERIFIED: inspect the setting].',
  prefix + ' offline [UNVERIFIED: inspect the setting].',
  'The winter route is open [UNVERIFIED: ask the operator].',
].join('\n') + '\n';
const list = [
  '## Verify first',
  '- The team’s key keeps its case - check - stop',
  '- F1 - check - stop',
  '- ' + prefix + ' connected - inspect the setting - stop',
].join('\n');
const gaps = (p, handoff) => verifyFirstGaps({ plan: p, handoff }).map(g => g.message);
const marked = (claim, read = 'ask') => claim + ' [UNVERIFIED: ' + read + '].';

test('skip the vocabulary entry but keep the neighboring assertion and concrete checks with angle brackets', () => {
  const extracted = unverifiedMarkers('## 2. Scope\n' + key + ' ' + marked("It's safe", 'inspect <key>') + '\n' + marked('It still fails', '<timeout>'));
  assert.deepEqual(extracted.map(({ claim, body }) => [claim, body]), [["It's safe.", 'inspect <key>'], ['It still fails.', '<timeout>']]);
  assert.equal(unverifiedMarkers(plan).length, 5);
});

test('both directions of apostrophe matching keep the full claim and preserve identifiers', () => {
  for (const [a, b] of [["'", '’'], ['’', "'"]]) {
    const claim = `The team${a}s "short" path is the only one`;
    assert.equal(unverifiedMarkers(marked(claim))[0].claim, claim + '.');
    assert.deepEqual(gaps(marked(claim), 'Verify first: ' + claim.replace(a, b)), []);
    assert.equal(gaps(marked(claim), 'Verify first: The team').length, 1);
  }
  assert.equal(gaps(marked('The cache_ttl is stale'), 'Verify first: The cachettl is stale').length, 1);
  assert.equal(gaps(marked('The cache_ttl is stale'), 'Verify first: cache_ttl_old').length, 1);
  assert.deepEqual(gaps(marked('The cache_ttl is stale'), 'Verify first: `cache_ttl`.'), []);
});

test('a shared first 40 characters, shared identifier and shared check cannot cover an omission', () => {
  const missing = gaps(plan, list);
  assert.equal(missing.length, 2);
  assert.ok(missing[0].includes(prefix + ' offline.'));
  assert.ok(missing[1].includes('The winter route'));
  const check = 'inspect the field at the end of the assembly for ';
  const both = marked('No wind today', check + 'frost') + '\n' + marked('No rain today', check + 'dust');
  assert.equal(gaps(both, 'Verify first: ' + check + 'frost').length, 1);
  assert.equal(gaps(both, 'Verify first: ' + check).length, 2);
});

test('only an unambiguous explicit label in Verify first counts, and naming a longer identifier is insufficient', () => {
  const p = marked('**F1:** This is the first') + '\n' + marked('F10: This is the tenth');
  assert.equal(gaps(p, '## Verify first\n- F10 - read - stop\n## Later\nF1').length, 1);
  assert.equal(gaps(p, 'Verify first: F1, F10').length, 0);
  assert.equal(gaps(p.replace('F10', 'F1'), 'Verify first: F1').length, 2);
  assert.equal(gaps(marked('Type F1 to continue'), 'Verify first: F1').length, 1);
  assert.equal(gaps(marked('F1: Type the number'), 'Verify first: F10').length, 1);
  assert.equal(gaps(marked('The plan marks no claim'), 'Verify first: nothing - the plan marks no claim UNVERIFIED.').length, 1);
  assert.equal(gaps(marked('It fits', 'read their notes'), '## Verify first\n- Read their notes.').length, 0);
});

// Replace only the text of one canned mock reply, after normal dispatch.
// The real two CLI paths must decide for themselves which checks are missing.
function preload() {
  const moduleUrl = text => 'data:text/javascript,' + encodeURIComponent(text);
  const src = new URL('../src/', import.meta.url).href;
  const provider = JSON.stringify(src + 'providers.js');
  const response = moduleUrl(`
    export * from ${provider};
    import { call as upstream } from ${provider};
    export async function call(p, options) {
      if (p !== 'mock') throw Error('mock only');
      const response = await upstream(p, options);
      if (options.model !== 'mock-handoff-milestones') return response;
      return { ...response, text: response.text.replace('## Milestones', ${JSON.stringify(list + '\n\n## Milestones')}) };
    }`);
  return moduleUrl(`
    import { registerHooks } from 'node:module';
    registerHooks({ resolve(name, context, next) {
      if (name === './providers.js' && context.parentURL?.startsWith(${JSON.stringify(src)}))
        return { shortCircuit: true, url: ${JSON.stringify(response)} };
      return next(name, context);
    } });`);
}

test('original and regenerated milestone handoffs each record the same two genuine omissions', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'thc-verify-'));
  for (const dir of ['tasks', 'plans', 'chains']) mkdirSync(join(cwd, dir));
  writeFileSync(join(cwd, 'tasks/t.md'), 'Plan a map for the station.\n');
  writeFileSync(join(cwd, 'plans/plan.md'), plan);
  const mock = model => ({ provider: 'mock', model });
  writeFileSync(join(cwd, 'chains/wire.json'), JSON.stringify({
    name: 'wire', description: 'fixture', maxRounds: 2, stopOnPass: true, handoff: true, handoff_contract: { milestones: true },
    estimate: { promptTokens: 100, draftTokens: 100, critiqueTokens: 100 },
    seats: { criteria: mock('mock-criteria'), builder: mock('mock-builder'), reviser: mock('mock-builder'),
      handoff: mock('mock-handoff-milestones'), critics: [{ ...mock('mock-critic-passer'), lab: 'a' }] },
  }));
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  function run(expected, ...args) {
    const p = spawnSync(process.execPath, ['--import', preload(), cli, ...args], {
      cwd, env: { HOME: cwd, PATH: process.env.PATH, ...malformedProviderKeys() }, timeout: 90000, encoding: 'utf8',
    });
    assert.ifError(p.error);
    assert.equal(p.status, expected, p.stdout + p.stderr);
  }
  run(22, '--chain', 'wire', '--task', 'tasks/t.md', '--draft', 'plans/plan.md');
  const dir = join('runs', readdirSync(join(cwd, 'runs'))[0]);
  const read = name => readFileSync(join(cwd, dir, name), 'utf8');
  const original = read('HANDOFF.md');
  run(0, 'handoff', '--from-run', dir);
  assert.equal(read('HANDOFF.md'), original);
  for (const text of [original, read('HANDOFF-from-run.md')]) {
    assert.ok(text.includes(list));
    const entries = text.split('\n').filter(line => line.includes('verify_first_missing:'));
    assert.equal(entries.length, 2, entries.join('\n'));
    assert.ok(entries[0].includes(prefix + ' offline.'));
    assert.ok(entries[1].includes('winter route'));
  }
  assert.equal(JSON.parse(read('report.json')).handoff_milestones.findings.filter(f => f.kind === 'verify_first_missing').length, 2);
});
