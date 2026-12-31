// Items 176 and 177. Use separate folders and the actual CLI and replay path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runCouncilReplay } from '../src/council-replay.js';
import { estimateChainRows } from '../src/cost.js';

const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const id = '2026-11-18T16-30-00-000Z';
const read = f => JSON.parse(readFileSync(f, 'utf8'));
const write = (f, obj) => writeFileSync(f, JSON.stringify(obj));
const ladder = { block: 3, visits: 3, credit: 0, exchange: 0 };

function project(config) {
  const work = mkdtempSync(join(tmpdir(), 'saved-settings-'));
  const chainsDir = join(work, 'chains');
  mkdirSync(chainsDir);
  mkdirSync(join(work, 'tasks'));
  const file = join(chainsDir, config.name + '.json');
  const dir = join(work, 'runs', id);
  const meta = join(dir, 'run.json');
  write(file, config);
  writeFileSync(join(work, 'tasks', 'x.md'), 'Plan a tiny change.\n');
  const args = ['--task', 'tasks/x.md', '--chain', config.name, '--run-id', id];
  function run(expected, ...input) {
    const p = spawnSync(process.execPath, [cli, ...input], {
      cwd: work, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: work }, timeout: 90000,
    });
    const output = p.stdout + p.stderr;
    assert.equal(p.status, expected, p.error?.message ?? output.slice(-1800));
    return output;
  }
  function side(type) {
    const keys = type === 'rematch' ? ['--rematch-seed', '7'] : ['--replay-date', '2026-11-19'];
    return { flags: ['--' + type, dir, ...keys], destination: dir + '.' + type + '-' + keys[1] };
  }
  return { work, chainsDir, config, dir, file, meta, run, args, side };
}

function layered() {
  const writer = { provider: 'mock', model: 'mock-builder', lab: 'author' };
  return {
    name: 'local-layers', signoff: 'unanimous', estimate: { promptTokens: 500, draftTokens: 500, critiqueTokens: 200 },
    maxOverseerRounds: 1, layerRevisions: { 1: 2, 2: 2 },
    seats: {
      criteria: { provider: 'mock', model: 'mock-criteria' }, builder: writer, reviser: writer,
      critics: [1, 2, 3].map(layer => ({ provider: 'mock', model: 'mock-critic-script-o-t' + layer, lab: 'l' + layer, layer })),
    },
  };
}

function asLadder(config) {
  const { maxOverseerRounds, layerRevisions, ...rest } = config;
  return { ...rest, ladder: { block: 3, visits: 3 } };
}

function person(name) {
  const config = read(new URL('../chains/mock-' + name + '.json', import.meta.url));
  config.name = 'person-local';
  config.seat_personas = { enabled: true, form: 'title' };
  for (const [i, seat] of config.seats.critics.entries()) seat.persona = ['Moses', 'Noah'][i];
  for (const [i, seat] of (config.seats.proposers ?? []).entries()) seat.persona = ['Husayn', 'Abraham'][i];
  return config;
}

function checkEstimate(output, config, reads) {
  const total = maximum => estimateChainRows(asLadder(config), { maximum, typedReads: reads }).reduce((n, r) => n + r.output, 0);
  assert.equal(Number(output.match(/TOTAL\s+\d+ in\s+(\d+) out/)?.[1]), total(false));
  assert.equal(Number(output.match(/UPPER ESTIMATE\s+(\d+) out/)?.[1]), total(true));
}

for (const type of ['rematch', 'replay']) {
  test(type + ' runs the saved ladder, quotes the typed limit and keeps the original intact', () => {
    const { run, args, config, meta, side } = project(layered());
    const first = run(0, ...args, '--ladder', '--rounds', '4');
    assert.match(first, /ladder: pass 1 starts at layer 1/);
    const original = read(meta);
    assert.deepEqual(original.ladder, ladder);
    assert.equal(original.ladderRounds, 4);
    const { flags, destination } = side(type);
    const quote = run(0, ...flags, '--dry-run');
    assert.equal(existsSync(destination), false);
    const again = run(0, ...flags);
    assert.match(again, /ladder: pass 1 starts at layer 1/);
    checkEstimate(quote, config, 4);
    assert.deepEqual(read(meta), original);
    assert.ok(read(join(destination, 'report.json')).passed);
  });

  test(type + ' carries the effective default across a file edit and refuses an incompatible file', () => {
    const { run, args, config, file, side } = project(person('unanimous'));
    run(0, ...args);
    config.seat_personas.form = 'voice';
    write(file, config);
    const { flags, destination } = side(type);
    run(0, ...flags);
    assert.equal(read(join(destination, 'report.json')).seat_personas.form, 'title');
    config.seat_personas.enabled = false;
    write(file, config);
    const fresh = [...flags.slice(0, -1), type === 'replay' ? '2026-11-20' : '8'];
    assert.match(run(2, ...fresh, '--dry-run'), /form|persona/i);
  });
}

test('direct replay uses the same saved traversal and refuses inconsistent records before onReady', async () => {
  const { run, args, meta, dir, work, chainsDir } = project(layered());
  run(0, ...args, '--ladder', '--rounds', '4');
  const log = [];
  const opts = { chainsDir, workDir: work, date: new Date('2026-11-27'), log: value => log.push(value) };
  await runCouncilReplay(dir, opts);
  assert.match(log.join('\n'), /ladder: pass 1 starts at layer 1/);
  const original = read(meta);
  let ready = false;
  for (const bad of [{ ladder: { ...ladder, visits: 0 } }, { ladderRounds: -2 }, { ladder: null }]) {
    write(meta, { ...original, ...bad });
    await assert.rejects(runCouncilReplay(dir, { ...opts, onReady: () => { ready = true; } }), /ladder/i);
    assert.equal(ready, false);
  }
});

test('resume preserves the effective default without inventing a typed flag or silently disabling personas', () => {
  const { run, args, config, dir, file, meta } = project(person('external'));
  run(3, ...args);
  const original = read(meta);
  assert.equal(Object.hasOwn(original, 'persona_form'), false);
  config.seat_personas.form = 'voice';
  write(file, config);
  assert.match(run(2, '--resume', dir, '--persona-form', 'voice'), /uses the title form/);
  assert.match(run(3, '--resume', dir), /title form for this run/);
  assert.equal(read(meta).persona_form_default, 'title');
  delete config.seat_personas;
  write(file, config);
  assert.match(run(2, '--resume', dir), /form|persona/i);
});

test('invalid saved ladder is refused on both side commands without taking a directory', () => {
  const { run, args, meta, side } = project(layered());
  run(0, ...args, '--ladder', '--rounds', '4');
  const original = read(meta);
  for (const type of ['replay', 'rematch']) {
    const { flags, destination } = side(type);
    for (const bad of [{ ladder: { ...ladder, block: -3 } }, { ladderRounds: 1.5 }]) {
      write(meta, { ...original, ...bad });
      assert.match(run(2, ...flags), /ladder/i);
      assert.equal(existsSync(destination), false);
    }
  }
});

test('a command-line ladder uses the same price basis as a ladder in the file', () => {
  const { run, config } = project(layered());
  const quote = run(0, '--chain', config.name, '--ladder', '--rounds', '4', '--dry-run');
  checkEstimate(quote, config, 4);
  const json = JSON.parse(run(0, '--chain', config.name, '--ladder', '--rounds', '4', '--dry-run', '--json'));
  assert.equal(json.previewReads.upper, 4);
});

test('a missing switch or conflicting saved form cannot drop a typed choice', () => {
  const { run, args, config, dir, file, meta } = project(person('external'));
  run(3, ...args, '--persona-form', 'voice');
  const original = read(meta);
  write(meta, { ...original, persona_form_default: 'title' });
  assert.match(run(2, '--resume', dir), /form|persona/i);
  write(meta, original);
  delete config.seat_personas;
  write(file, config);
  assert.match(run(2, '--resume', dir), /form|persona/i);
});
